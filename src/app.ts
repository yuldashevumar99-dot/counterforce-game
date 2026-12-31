import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import { loadWorldMap } from '@/data/map/loader';
import type { LoadedMap } from '@/data/map/types';
import { deriveWeaponSystem } from '@/design/derive';
import { isDesignError } from '@/design/validate';
import { designIdForBuild } from '@/design/commands';
import { createCampaign, wireCampaignHooks, campaignAction, campaignStatus, groundOrder, stopGroundOrder, groundStatus } from '@/game/campaign';
import type { Campaign } from '@/game/campaign';
import { createAtlas } from '@/render/atlas';
import type { Atlas } from '@/render/atlas';
import { createTheaterPanel } from '@/theater/panel';
import { projectTheater } from '@/theater/projection';
import type { TheaterFrame } from '@/theater/types';
import { GRID_W, OWNER_MASK, TICK_MS } from '@/sim/constants';
import { isTracked, installationTracked, distanceSqCells } from '@/sim/detection';
import { RECON_COST, AIR_SUPPORT_COST } from '@/sim/tactical';
import { samSupplyStatus, SAM_AMMO_ID } from '@/sim/supply';
import { quoteProduction } from '@/sim/production';
import { nextCommandSeq, pushCommand, step, drainCellDeltas } from '@/sim/sim';
import { hashState } from '@/sim/hash';
import type { ComponentBuild, Installation, ProjectileSystem } from '@/sim/types';
import { createProductUI } from '@/product/ui';
import { CommandAudio } from '@/product/audio';
import { BackgroundMusic } from '@/product/music';
import { previewOrder, availableIndustry, availableStock, queueHasRoom } from '@/product/orders';
import { exactUSD, presentIndustryText } from '@/product/currency';
import type { ProductView } from '@/product/types';

const root = document.getElementById('app');
if (!root) throw new Error('The game mount is missing.');
const audio = new CommandAudio();
const music = new BackgroundMusic();
const view: ProductView = {
  screen: 'menu', loading: true, mode: 'operation', sim: null, nationId: 'FRA', nationName: 'France', difficulty: 'standard',
  speed: 1, paused: false, sound: true, selected: null, selectedWeapon: null, quantity: 10,
  preview: null, activeTab: 'strike', showDesigner: false, showHelp: false,
  blueprint: { airframe: 'compact', propulsion: 'turbojet', warhead: 'he_unitary', guidance: 'inertial', signature: 'terrain_following' },
  placement: '', objective: { title: 'Operation First Light', detail: 'Establish control of the theatre.', progress: 0, checklist: [] },
  notices: [], knownInstallations: [], reconSeconds: 0, airSupportSeconds: 0, mapLayer: 'political', result: null,
  groundTargeting: false,
  ground: { active: false, targetCell: -1, remainingSeconds: 0, captured: 0, label: 'No offensive', reason: 'Choose a foreign land objective.' },
  sam: { reserve: 0, queued: 0, capacity: 0, loaded: 0, coveredSites: 0, totalSites: 0 },
};
try {
  const prefs = JSON.parse(localStorage.getItem('counterforce.preferences') ?? '{}') as { sound?: boolean; nation?: string; mode?: string };
  view.sound = prefs.sound !== false;
  // Sovereignty is off while the ground war is off, so never restore it from an old preference.
  if (prefs.mode === 'sovereignty') view.mode = 'operation';
  if (['FRA', 'USA', 'RUS', 'CHN', 'GBR', 'IND', 'TUR'].includes(prefs.nation ?? '')) view.nationId = prefs.nation ?? 'FRA';
} catch { /* A blocked or obsolete preference store cannot prevent playing. */ }
audio.enable(view.sound);
music.setMasterEnabled(view.sound);
let map: LoadedMap | null = null;
let atlas: Atlas | null = null;
let campaign: Campaign | null = null;
let selectedId: number | null = null;
let selectedWeaponId = 'shahed_136';
let hoverCell = -1;
let accumulator = 0;
let lastTime = performance.now();
let lastUiTime = 0;
let testing = false;
let noticeId = 0;
const awaitingPlacements = new Set<string>();
let lastEvent = 0;
let lastImpactId = 0;
let groundTargetCell = -1;
let resultRevealAt = -1;
let recentEnemyTracks = 0;
const oldHp = new Map<number, number>();
const productionHeld = new Map<string, number>();
const actionLog: { tick: number; action: string; value?: string | number | ComponentBuild }[] = [];
const ui = createProductUI(root, { action: handleAction });
const musicToggle = root.querySelector<HTMLInputElement>('#cf-music-toggle');
const musicVolume = root.querySelector<HTMLInputElement>('#cf-music-volume');
if (musicToggle) {
  musicToggle.checked = music.enabled;
  musicToggle.addEventListener('change', () => { music.enable(musicToggle.checked); music.unlock(); });
}
if (musicVolume) {
  musicVolume.value = String(Math.round(music.volume * 100));
  musicVolume.addEventListener('input', () => { music.setVolume(Number(musicVolume.value) / 100); music.unlock(); });
}
const canvas = document.createElement('canvas');
canvas.id = 'battlefield';
canvas.setAttribute('aria-label', 'Interactive world map. Drag to pan, scroll to zoom, click an installation to select it.');
canvas.tabIndex = 0;
ui.mapHost.append(canvas);

const theaterToggle = document.createElement('button');
theaterToggle.type = 'button'; theaterToggle.id = 'cf-theater-toggle';
theaterToggle.className = 'cf-icon-button'; theaterToggle.textContent = '3D';
theaterToggle.title = 'Open the local 3D theater';
theaterToggle.setAttribute('aria-label', 'Open local 3D theater');
theaterToggle.setAttribute('aria-pressed', 'false');
document.querySelector('.cf-map-tools')?.append(theaterToggle);
function theaterFrame(): TheaterFrame | null {
  if (!campaign || view.screen !== 'game') return null;
  // Retain observed wrecks: the ordinary target selector excludes zero-HP installations.
  return projectTheater(campaign, campaign.sim.tactical?.known[1] ?? view.knownInstallations,
    selectedId, Math.min(1, accumulator / TICK_MS));
}
const theater = createTheaterPanel(ui.mapHost, {
  getFrame: theaterFrame,
  onSelect: id => { selectTarget(id, false); synchronize(); },
  onChange: active => {
    canvas.hidden = active; root.classList.toggle('cf-theater-active', active);
    theaterToggle.textContent = active ? '2D' : '3D';
    theaterToggle.setAttribute('aria-pressed', String(active));
    theaterToggle.setAttribute('aria-label', active ? 'Return to strategic map' : 'Open local 3D theater');
    theaterToggle.title = active ? 'Return to strategic map' : 'Open the local 3D theater';
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-action="zoom-in"], [data-action="zoom-out"]')) button.disabled = active;
  },
  onError: message => notify(message, 'warning'),
});
theaterToggle.addEventListener('click', () => {
  if (view.screen !== 'game') return;
  if (view.placement || view.groundTargeting) {
    notify('Complete or cancel the map placement before opening the local theater.', 'warning'); return;
  }
  void theater.toggle();
});

function notify(text: string, tone: 'info' | 'warning' | 'success' = 'info'): void {
  view.notices.unshift({ id: ++noticeId, text, tone });
  view.notices = view.notices.slice(0, 7);
}

function persistPreferences(): void {
  try { localStorage.setItem('counterforce.preferences', JSON.stringify({ sound: view.sound, nation: view.nationId, mode: view.mode })); } catch { /* Optional. */ }
}

function currentWeapon(): ProjectileSystem | null {
  const row = campaign?.sim.arsenal.get(selectedWeaponId) ?? campaign?.sim.designs.get(selectedWeaponId);
  return row?.archetype === 'PROJECTILE' ? row : null;
}

function synchronize(): void {
  if (view.screen !== 'game' || view.placement || view.groundTargeting) theater.close();
  if (!campaign) { ui.render(view); return; }
  const status = campaignStatus(campaign);
  view.sim = campaign.sim;
  view.objective = status.objective;
  view.knownInstallations = status.knownInstallations;
  view.reconSeconds = status.reconSeconds;
  view.airSupportSeconds = status.airSupportSeconds;
  view.ground = groundStatus(campaign);
  if (!view.ground.active && groundTargetCell >= 0) {
    view.ground.targetCell = groundTargetCell;
    const country = map?.manifest.nations.find(n => n.id === campaign!.sim.world.nations[groundTargetCell]);
    view.ground.label = `${country?.name ?? 'Foreign land'} objective · ${groundTargetCell % GRID_W}, ${Math.floor(groundTargetCell / GRID_W)}`;
    const previous = campaign.sim.tactical?.groundOrders[1];
    if (!previous || previous.targetCell !== groundTargetCell) view.ground.reason = 'Objective selected. Authorize an offensive to mobilize ground forces.';
  }
  view.sam = samSupplyStatus(campaign.sim);
  view.selected = selectedId === null ? null : view.knownInstallations.find(i => i.id === selectedId) ?? null;
  view.selectedWeapon = currentWeapon();
  view.preview = previewOrder(campaign.sim, view.selectedWeapon, view.selected, view.quantity, view.knownInstallations);
  if (status.result && view.screen === 'game') {
    // Freeze the simulation immediately, but let the final detonation read before covering the map.
    view.paused = true;
    if (resultRevealAt < 0) resultRevealAt = performance.now() + 1200;
    if (performance.now() >= resultRevealAt) {
      view.result = status.result; view.screen = 'result';
      audio.cue(status.result.won ? 'victory' : 'alarm');
    }
  }
  ui.render(view);
}

function startMatch(): void {
  if (!map) return;
  theater.close();
  wireCampaignHooks();
  campaign = createCampaign(map, view.nationId, view.difficulty, 20260909, view.mode, map.manifest);
  view.screen = 'game'; view.paused = false; view.speed = 1; view.result = null; view.sim = campaign.sim;
  view.nationName = campaign.nationName;
  view.showDesigner = false; view.showHelp = false; view.placement = ''; view.quantity = 10;
  view.activeTab = 'strike'; view.notices = []; view.mapLayer = 'political';
  view.groundTargeting = false; groundTargetCell = -1; resultRevealAt = -1;
  selectedId = null; selectedWeaponId = campaign.sim.arsenal.has('shahed_136') ? 'shahed_136' : '';
  if (!selectedWeaponId) selectedWeaponId = [...campaign.sim.arsenal.values()].find(w => w.archetype === 'PROJECTILE')?.id ?? '';
  accumulator = 0; testing = false; lastTime = performance.now(); lastEvent = 0; lastImpactId = 0; recentEnemyTracks = 0; awaitingPlacements.clear();
  oldHp.clear(); productionHeld.clear(); actionLog.length = 0;
  for (const i of campaign.sim.installations) oldHp.set(i.id, i.hp);
  for (const [id, count] of campaign.sim.players[1]?.inventory ?? []) productionHeld.set(id, count);
  atlas?.destroy();
  atlas = createAtlas(canvas, map.terrain, map.nations, map.manifest);
  resizeMap();
  atlas.setCamera(campaign.camera.x, campaign.camera.y, campaign.camera.zoom);
  atlas.applyDeltas(drainCellDeltas(campaign.sim));
  notify('Command established. Select an enemy contact, then recon its defense network.', 'success');
  notify(view.mode === 'sovereignty' ? 'National borders are held. Use Ground to order a deliberate troop offensive.' : 'Your first drone salvo and precision missiles are ready in the arsenal.');
  audio.cue('order'); persistPreferences(); synchronize();
}

function produce(weaponId: string, structure: boolean, requestedQuantity?: number): void {
  const sim = campaign?.sim, player = sim?.players[1];
  if (!sim || !player) return;
  const row = sim.arsenal.get(weaponId) ?? sim.designs.get(weaponId);
  if (!row) return;
  if (structure && availableStock(sim, weaponId) > 0) {
    view.placement = weaponId; view.showDesigner = false; view.groundTargeting = false;
    awaitingPlacements.delete(weaponId);
    notify(`Place ${row.displayName} on your territory. Esc cancels.`); audio.cue('select'); return;
  }
  if (structure && (player.buildQueue.some(q => q.weaponId === weaponId) ||
    sim.pendingCommands.some(c => c.playerId === 1 && c.kind === 'BUILD' && c.weaponId === weaponId))) {
    notify(`${row.displayName} is already in production. Its progress is shown in Build.`, 'info'); return;
  }
  const quantity = structure ? 1 : requestedQuantity ?? view.quantity;
  const cost = quoteProduction(sim, player.id, row, quantity).totalCost;
  if (availableIndustry(sim) < cost) { notify(`Requires ${exactUSD(cost)}; ${exactUSD(availableIndustry(sim))} unreserved budget.`, 'warning'); audio.cue('error'); return; }
  if (!queueHasRoom(sim)) { notify('Production queue is full. Let an order finish first.', 'warning'); return; }
  pushCommand(sim, { kind: 'BUILD', playerId: 1, seq: nextCommandSeq(sim), weaponId, quantity });
  if (structure) awaitingPlacements.add(weaponId);
  notify(`${quantity} × ${row.displayName} queued · ${exactUSD(cost)} total.`, 'success'); audio.cue('order');
}

function launch(): void {
  const sim = campaign?.sim;
  if (!sim || !view.selectedWeapon || !view.selected) return;
  const order = previewOrder(sim, view.selectedWeapon, view.selected, view.quantity, view.knownInstallations);
  if (!order.valid) { notify(order.reason, 'warning'); audio.cue('error'); return; }
  for (const launcher of order.launchers) for (let i = 0; i < launcher.quantity; i++) pushCommand(sim, {
    kind: 'LAUNCH_MUNITION', playerId: 1, seq: nextCommandSeq(sim), weaponId: view.selectedWeapon.id,
    targetCell: view.selected.cell, launcherInstallationId: launcher.id,
  });
  const sourceText = order.launchers.length > 1 ? ` from ${order.launchers.length} launch batteries` : '';
  notify(`${view.paused ? 'Salvo queued for resume' : 'Salvo ordered'}: ${view.quantity} × ${view.selectedWeapon.displayName}${sourceText}. Flight ${Math.ceil(order.flightSeconds)}s.`, 'success');
  audio.cue('launch');
}

function commitDesign(): void {
  if (!campaign) return;
  const derived = deriveWeaponSystem(view.blueprint);
  if (isDesignError(derived)) { notify(derived.message, 'warning'); return; }
  const total = quoteProduction(campaign.sim, 1, derived, view.quantity).totalCost;
  if (availableIndustry(campaign.sim) < total) { notify(`This production order requires ${exactUSD(total)} unreserved budget.`, 'warning'); return; }
  if (!queueHasRoom(campaign.sim)) { notify('Production queue is full. Let an order finish first.', 'warning'); return; }
  pushCommand(campaign.sim, { kind: 'COMMIT_DESIGN', playerId: 1, seq: nextCommandSeq(campaign.sim), build: { ...view.blueprint }, quantity: view.quantity });
  selectedWeaponId = designIdForBuild(view.blueprint);
  view.showDesigner = false; view.activeTab = 'strike';
  notify(`Custom design committed. ${view.quantity} missiles entering production.`, 'success'); audio.cue('order');
}

function handleAction(name: string, value?: string | number | ComponentBuild): void {
  audio.unlock();
  music.unlock();
  if (theater.active && name === 'home') { theater.overview(); return; }
  if (theater.active && (name === 'zoom-in' || name === 'zoom-out')) return;
  if (campaign && view.screen === 'game') actionLog.push(value === undefined ? { tick: campaign.sim.tick, action: name } : { tick: campaign.sim.tick, action: name, value });
  if (name === 'start' || name === 'restart') { startMatch(); return; }
  if (name === 'nation' && typeof value === 'string') { view.nationId = value; persistPreferences(); }
  if (name === 'mode' && (value === 'operation' || value === 'sovereignty') && view.screen === 'menu') { view.mode = value; persistPreferences(); }
  if (name === 'difficulty' && typeof value === 'string') view.difficulty = value;
  if (name === 'menu') { campaign = null; view.sim = null; view.screen = 'menu'; view.result = null; view.showHelp = false; view.showDesigner = false; atlas?.setCamera(1080, 265, 2.5); }
  if (name === 'pause') { view.paused = !view.paused; accumulator = 0; audio.cue('select'); }
  if (name === 'speed') { view.speed = Math.max(1, Math.min(3, Number(value))); view.paused = false; }
  if (name === 'sound') { view.sound = !view.sound; audio.enable(view.sound); music.setMasterEnabled(view.sound); persistPreferences(); audio.cue('select'); }
  if (name === 'home' && campaign) atlas?.home(campaign.camera.x, campaign.camera.y, campaign.camera.zoom);
  if (name === 'zoom-in') atlas?.zoom(1.25);
  if (name === 'zoom-out') atlas?.zoom(0.8);
  if (name === 'layer' && (value === 'political' || value === 'defense' || value === 'radar')) view.mapLayer = value;
  if (name === 'tab' && (value === 'strike' || value === 'build' || value === 'intel' || value === 'ground')) {
    view.activeTab = value;
    if (value !== 'build') view.placement = '';
  }
  if (name === 'select-target') selectTarget(Number(value), true);
  if (name === 'weapon' && typeof value === 'string') { selectedWeaponId = value; audio.cue('select'); }
  if (name === 'quantity') view.quantity = Math.max(1, Math.min(60, Math.floor(Number(value)) || 1));
  if (name === 'produce' && typeof value === 'string') produce(value, false);
  if (name === 'produce-ammo') produce(SAM_AMMO_ID, false, Math.max(1, Math.min(60, Math.floor(Number(value)) || 10)));
  if (name === 'build' && typeof value === 'string') produce(value, true);
  if (name === 'ground-target' && campaign && view.mode === 'sovereignty') {
    view.groundTargeting = !view.groundTargeting; view.placement = ''; view.activeTab = 'ground';
    if (view.groundTargeting) notify('Choose a foreign land objective on the map. Troops must reach it over connected land.');
  }
  if (name === 'ground-launch' && campaign) {
    const cell = groundTargetCell >= 0 ? groundTargetCell : view.selected?.cell ?? -1;
    if (availableIndustry(campaign.sim) < 180) notify(`Mobilization needs ${exactUSD(180)} unreserved budget.`, 'warning');
    else {
      const response = groundOrder(campaign, cell);
      notify(presentIndustryText(response.message), response.ok ? 'success' : 'warning'); audio.cue(response.ok ? 'order' : 'error');
      if (response.ok) view.groundTargeting = false;
    }
  }
  if (name === 'ground-stop' && campaign) {
    const response = stopGroundOrder(campaign); notify(response.message, response.ok ? 'info' : 'warning');
  }
  if (name === 'launch' && view.screen === 'game' && !view.showHelp) launch();
  if ((name === 'recon' || name === 'air') && campaign) {
    if (campaign.sim.pendingCommands.some(c => c.playerId === 1 && c.kind === 'TACTICAL_ACTION' && c.action === name)) {
      notify('That support order is already queued for the next tick.', 'warning'); synchronize(); return;
    }
    const supportCost = name === 'recon' ? RECON_COST : AIR_SUPPORT_COST;
    if (availableIndustry(campaign.sim) < supportCost) {
      notify(`Insufficient unreserved budget for this support order: ${exactUSD(supportCost)} required.`, 'warning'); synchronize(); return;
    }
    const target = view.selected?.cell ?? (atlas ? Math.floor(atlas.camera.y) * GRID_W + Math.floor(atlas.camera.x) : campaign.homeCell);
    const response = campaignAction(campaign, name, target);
    notify(presentIndustryText(response.message) + (response.ok && view.paused ? ' · queued until resume' : ''), response.ok ? 'success' : 'warning'); audio.cue(response.ok ? name === 'recon' ? 'scan' : 'launch' : 'error');
    if (response.ok && name === 'recon') view.mapLayer = 'radar';
  }
  if (name === 'designer') { view.showDesigner = !view.showDesigner; audio.cue('select'); }
  if (name === 'blueprint' && typeof value === 'object') view.blueprint = { ...value };
  if (name === 'commit-design') commitDesign();
  if (name === 'help') view.showHelp = !view.showHelp;
  if (name === 'cancel-place') { view.placement = ''; awaitingPlacements.clear(); view.groundTargeting = false; }
  if (name === 'force' && campaign) pushCommand(campaign.sim, { kind: 'SET_FORCE_RATIO', playerId: 1, seq: nextCommandSeq(campaign.sim), forceRatioPermille: Math.round(Number(value)) });
  activateReadyPlacement(); synchronize(); renderMap();
}

function selectTarget(id: number, center: boolean): void {
  const inst = view.knownInstallations.find(i => i.id === id);
  if (!inst) return;
  selectedId = id; view.selected = inst;
  if (theater.active) {
    const frame = theaterFrame(); if (frame) theater.render(frame);
    if (center) theater.focusSelected();
  }
  if (inst.ownerId !== 1) groundTargetCell = inst.cell;
  if (center && atlas) atlas.home(inst.cell % GRID_W, Math.floor(inst.cell / GRID_W), Math.max(3, atlas.camera.zoom));
  audio.cue('select');
}

function renderMap(): void {
  if (theater.active) {
    const frame = theaterFrame(); if (frame) theater.render(frame);
    return;
  }
  canvas.style.cursor = view.groundTargeting || view.placement ? 'crosshair' : 'grab';
  atlas?.render(campaign?.sim ?? null, { selectedId, hoverCell, selectedWeapon: currentWeapon(), knownInstallations: view.knownInstallations,
    mapLayer: view.mapLayer, placement: view.placement, alpha: Math.min(1, accumulator / TICK_MS) });
}

function resizeMap(): void {
  const box = ui.mapHost.getBoundingClientRect();
  atlas?.resize(Math.max(320, box.width), Math.max(300, box.height), Math.min(2, window.devicePixelRatio || 1));
  theater.resize();
  renderMap();
}
new ResizeObserver(resizeMap).observe(ui.mapHost);

let pointer: { x: number; y: number; startX: number; startY: number; moved: number } | null = null;
function pointerPosition(e: PointerEvent | WheelEvent): { x: number; y: number } {
  const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top };
}
canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0 && e.button !== 1) return;
  audio.unlock(); const p = pointerPosition(e);
  pointer = { x: p.x, y: p.y, startX: p.x, startY: p.y, moved: 0 }; canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
  const p = pointerPosition(e);
  hoverCell = atlas?.screenToCell(p.x, p.y) ?? -1;
  if (pointer) {
    const dx = p.x - pointer.x, dy = p.y - pointer.y;
    pointer.moved += Math.abs(dx) + Math.abs(dy);
    atlas?.pan(dx, dy); pointer.x = p.x; pointer.y = p.y;
  }
});
canvas.addEventListener('pointerup', e => {
  if (!pointer) return;
  const p = pointerPosition(e), clicked = pointer.moved < 6;
  pointer = null;
  if (!clicked || !campaign || !atlas || view.screen !== 'game') return;
  const cell = atlas.screenToCell(p.x, p.y);
  if (view.groundTargeting) {
    if (cell < 0 || (campaign.sim.world.terrain[cell]! & 128) === 0 || (campaign.sim.world.ownership[cell]! & OWNER_MASK) === 1) {
      notify('Choose foreign land, not your own territory or water.', 'warning'); synchronize(); return;
    }
    groundTargetCell = cell; view.groundTargeting = false;
    notify('Ground objective selected. Authorize the offensive in Ground to mobilize troops.'); audio.cue('select');
  } else if (view.placement) {
    if (cell < 0 || ((campaign.sim.world.ownership[cell] ?? 0) & OWNER_MASK) !== 1) { notify('Place installations inside your controlled territory.', 'warning'); synchronize(); return; }
    const terrain = campaign.sim.world.terrain[cell] ?? 0;
    if ((terrain & 128) === 0 || (terrain & 31) === 31) { notify('Choose accessible land. Installations cannot be built on water or impassable mountains.', 'warning'); synchronize(); return; }
    if (campaign.sim.installationIdByCell.has(cell) || campaign.sim.pendingCommands.some(c => c.kind === 'PLACE_INSTALLATION' && c.cell === cell)) { notify('That location is occupied or reserved. Choose a free cell.', 'warning'); synchronize(); return; }
    const tooClose = campaign.sim.installations.some(i => i.hp > 0 && i.ownerId === 1 && distanceSqCells(i.cell, cell) < 4) ||
      campaign.sim.pendingCommands.some(c => c.kind === 'PLACE_INSTALLATION' && c.playerId === 1 && distanceSqCells(c.cell, cell) < 4);
    if (tooClose) { notify('Leave space between installations.', 'warning'); synchronize(); return; }
    pushCommand(campaign.sim, { kind: 'PLACE_INSTALLATION', playerId: 1, seq: nextCommandSeq(campaign.sim), weaponId: view.placement, cell });
    notify('Construction team dispatched. Installation is being deployed.', 'success'); view.placement = ''; audio.cue('order');
  } else {
    let best: Installation | null = null, distance = 22;
    for (const inst of view.knownInstallations) {
      const screen = atlas.cellToScreen(inst.cell), d = Math.hypot(screen.x - p.x, screen.y - p.y);
      if (d < distance) { distance = d; best = inst; }
    }
    if (best) selectTarget(best.id, false);
    else { selectedId = null; view.selected = null; }
  }
  synchronize();
});
canvas.addEventListener('pointercancel', () => { pointer = null; });
canvas.addEventListener('wheel', e => { e.preventDefault(); const p = pointerPosition(e); atlas?.zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, p.x, p.y); }, { passive: false });
canvas.addEventListener('contextmenu', e => { e.preventDefault(); view.placement = ''; awaitingPlacements.clear(); view.groundTargeting = false; synchronize(); });

window.addEventListener('keydown', e => {
  const element = e.target as HTMLElement | null;
  if (element && (['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName) || element.isContentEditable)) return;
  const key = e.key.toLowerCase();
  // Focused controls own their native activation keys (including disclosure hints).
  if ((key === ' ' || key === 'enter') && element?.closest('button, summary, a[href], [role="button"]')) return;
  if (key === 'f') { e.preventDefault(); if (document.fullscreenElement) void document.exitFullscreen(); else void document.documentElement.requestFullscreen().catch(() => {}); return; }
  if (key === 'escape') { if (!view.showHelp && !view.showDesigner) theater.close(); view.showHelp = false; view.showDesigner = false; view.placement = ''; awaitingPlacements.clear(); view.groundTargeting = false; synchronize(); return; }
  if (view.screen !== 'game') return;
  if (view.showDesigner || view.showHelp) return;
  const keys: Record<string, string> = { ' ': 'pause', r: 'recon', a: 'air', d: 'designer', l: 'launch', g: 'ground-target', h: 'home', '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out', '?': 'help' };
  const action = keys[key]; if (action) { e.preventDefault(); handleAction(action); }
  if (['1', '2', '3'].includes(key)) handleAction('speed', Number(key));
});
document.addEventListener('visibilitychange', () => { lastTime = performance.now(); accumulator = 0; music.suspend(document.hidden); });
window.addEventListener('pagehide', () => music.suspend(true));
window.addEventListener('pageshow', () => music.suspend(document.hidden));

function activateReadyPlacement(): void {
  const sim = campaign?.sim;
  if (!sim || view.screen !== 'game' || view.activeTab !== 'build' || view.placement || view.groundTargeting || view.showHelp || view.showDesigner) return;
  for (const id of awaitingPlacements) {
    if (availableStock(sim, id) <= 0) continue;
    view.placement = id; awaitingPlacements.delete(id);
    notify('Ready to deploy: click a free location on your territory.');
    break;
  }
}

function observeSim(): void {
  if (!campaign) return;
  const sim = campaign.sim;
  for (const inst of sim.installations) {
    const hp = oldHp.get(inst.id);
    if (hp !== undefined && hp > 0 && inst.hp <= 0 && (inst.ownerId === 1 || installationTracked(sim, 1, inst))) {
      const label = sim.arsenal.get(inst.weaponId)?.displayName ?? inst.type;
      notify(`${inst.ownerId === 1 ? 'Your' : 'Enemy'} ${label} neutralized.`, inst.ownerId === 1 ? 'warning' : 'success');
    }
    oldHp.set(inst.id, inst.hp);
  }
  const fresh = sim.engagements.slice(lastEvent); lastEvent = sim.engagements.length;
  const visibleEvents = fresh.filter(e => {
    const site = sim.installations[e.siteInstallationId];
    return site && (site.ownerId === 1 || installationTracked(sim, 1, site));
  });
  if (visibleEvents.length) {
    audio.cue('intercept');
    if (visibleEvents.some(e => e.interceptorsLeft === 0 && sim.installations[e.siteInstallationId]?.ownerId === 1)) notify('Your defense magazine is empty. Protect the supply depot and reinforce the belt.', 'warning');
    if (visibleEvents.some(e => e.interceptorsLeft === 0 && sim.installations[e.siteInstallationId]?.ownerId !== 1)) notify('An enemy magazine is empty. The corridor is open until resupply.', 'success');
  }
  let enemyTracks = 0;
  for (const m of sim.munitions) if (m.active && m.ownerId !== 1 && isTracked(sim, 1, { ...m, domain: 'AIR' })) enemyTracks++;
  if (enemyTracks > recentEnemyTracks) { notify('Incoming tracks detected. Monitor your air-defense reserves.', 'warning'); audio.cue('alarm'); }
  recentEnemyTracks = enemyTracks;
  const impacts = sim.impacts.filter(e => e.id > lastImpactId);
  lastImpactId = sim.impactSeq;
  for (const impact of impacts) {
    if (sim.tick - impact.tick > 15) continue; // Fast-forward must not replay minutes of explosions at once.
    const ownedGround = ((sim.world.ownership[impact.cell] ?? 0) & OWNER_MASK) === 1;
    if (impact.ownerId !== 1 && !ownedGround && !isTracked(sim, 1, { xFp: (impact.cell % GRID_W) * 65536,
      yFp: Math.floor(impact.cell / GRID_W) * 65536, stealthFp: 0, ownerId: impact.ownerId, domain: 'SURFACE', altitudeBand: 'LOW' })) continue;
    const p = atlas?.cellToScreen(impact.cell);
    const width = ui.mapHost.clientWidth || 1;
    audio.impact(impact.damageHp, p ? Math.max(-1, Math.min(1, p.x / width * 2 - 1)) : 0);
  }
  for (const [id, count] of sim.players[1]?.inventory ?? []) {
    if (count > (productionHeld.get(id) ?? 0)) {
      const label = (sim.arsenal.get(id) ?? sim.designs.get(id))?.displayName ?? 'Custom system';
      if (id !== SAM_AMMO_ID || !sim.players[1]?.buildQueue.some(q => q.weaponId === SAM_AMMO_ID)) notify(`${label} delivered to inventory.`, 'success');
    }
  }
  // Inventory removes exhausted IDs. Snapshot the whole map, including those transitions to zero.
  productionHeld.clear();
  for (const [id, count] of sim.players[1]?.inventory ?? []) productionHeld.set(id, count);
  activateReadyPlacement();
}

function advance(milliseconds: number): void {
  if (!campaign || view.screen !== 'game' || view.paused || view.showDesigner || view.showHelp) return;
  accumulator += milliseconds * view.speed;
  let count = 0;
  while (accumulator >= TICK_MS && count < 6000) {
    step(campaign.sim); accumulator -= TICK_MS; count++;
    if (campaign.sim.victory) break;
  }
  if (count) { atlas?.applyDeltas(drainCellDeltas(campaign.sim)); observeSim(); }
}

function frame(now: number): void {
  const elapsed = Math.min(250, now - lastTime); lastTime = now;
  if (!testing) advance(elapsed);
  renderMap();
  if (now - lastUiTime > 100) { synchronize(); lastUiTime = now; }
  requestAnimationFrame(frame);
}

Object.assign(window, {
  advanceTime: (milliseconds: number): void => { testing = true; advance(milliseconds); synchronize(); renderMap(); },
  render_game_to_text: (): string => JSON.stringify({
    coordinateSystem: 'World grid 2048×1024, x east, y south; map camera uses CSS pixels per cell.',
    screen: view.screen, paused: view.paused, speed: view.speed, tick: campaign?.sim.tick ?? 0,
    theater: { active: theater.active, loading: theater.loading, sites: theater.active ? theaterFrame()?.sites.length ?? 0 : 0 },
    nation: view.nationName, mode: view.mode, industry: campaign?.sim.players[1]?.industry ?? 0,
    ground: view.ground, groundTargeting: view.groundTargeting, sam: view.sam,
    impacts: campaign?.sim.impacts.filter(e => (campaign?.sim.tick ?? 0) - e.tick < 30) ?? [],
    manpower: campaign?.sim.players[1]?.manpower ?? 0, controlledCells: campaign?.sim.players[1]?.cells.size ?? 0,
    forcePermille: campaign?.sim.players[1]?.forceRatioPermille ?? 0,
    unreservedIndustry: campaign ? availableIndustry(campaign.sim) : 0,
    pendingOrders: campaign?.sim.pendingCommands.filter(c => c.playerId === 1).length ?? 0,
    objective: view.objective, selected: view.selected ? { id: view.selected.id, type: view.selected.type, hp: view.selected.hp, rounds: view.selected.interceptors } : null,
    weapon: currentWeapon()?.id, quantity: view.quantity, preview: view.preview,
    productionQuote: (() => {
      const weapon = currentWeapon();
      if (!campaign || !weapon) return null;
      const quote = quoteProduction(campaign.sim, 1, weapon, view.quantity);
      return { quantity: quote.quantity, totalCost: quote.totalCost, baseCost: quote.baseCost,
        surcharge: quote.surcharge, capacity: quote.capacity, queuedUnits: quote.queuedUnits, workTicks: quote.workTicks };
    })(),
    inventory: Object.fromEntries(campaign?.sim.players[1]?.inventory ?? []),
    queue: campaign?.sim.players[1]?.buildQueue ?? [],
    pendingProduction: campaign?.sim.pendingCommands.filter(c => c.playerId === 1 && (c.kind === 'BUILD' || c.kind === 'COMMIT_DESIGN')) ?? [],
    awaitingPlacement: [...awaitingPlacements], placement: view.placement,
    known: view.knownInstallations.map(i => ({ id: i.id, type: i.type, owner: i.ownerId, hp: i.hp, rounds: i.interceptors, cell: i.cell, screen: atlas?.cellToScreen(i.cell) })),
    inFlight: campaign?.sim.munitions.filter(m => m.active).length ?? 0,
    designer: view.showDesigner, help: view.showHelp, result: view.result, notices: view.notices.slice(0, 3),
  }),
  CF: {
    action: handleAction,
    get campaign(): Campaign | null { return campaign; },
    get view(): ProductView { return view; },
    get atlas(): Atlas | null { return atlas; },
    get theater() { return { active: theater.active, loading: theater.loading, stats: theater.stats(), frame: theater.active ? theaterFrame() : null }; },
    get actions(): typeof actionLog { return actionLog; },
    get audioStats() { return audio.stats; },
    get musicStats() { return music.stats; },
    resumeRealtime: (): void => { testing = false; accumulator = 0; lastTime = performance.now(); },
    hash: (): number => campaign ? hashState(campaign.sim) : 0,
  },
});

synchronize();
requestAnimationFrame(frame);
void loadWorldMap(`${import.meta.env.BASE_URL}maps/world`).then(loaded => {
  map = loaded; atlas = createAtlas(canvas, map.terrain, map.nations, map.manifest);
  resizeMap(); atlas.setCamera(1090, 262, 2.5); view.loading = false; synchronize();
}).catch(error => {
  view.loading = false; notify(`Map loading failed: ${String(error)}`, 'warning');
  const panel = document.createElement('div'); panel.className = 'load-error';
  panel.textContent = 'The map could not load. Refresh this page to retry.'; root.append(panel);
  console.error(error);
});
