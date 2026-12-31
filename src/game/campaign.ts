import { CAMPAIGN_ARSENAL } from '@/data/arsenal/campaign';
import { applyDesignCommand } from '@/design/commands';
import { GRID_W, GRID_H, OWNER_MASK, TERRAIN_LAND_BIT, TERRAIN_MAGNITUDE_MASK } from '@/sim/constants';
import { rebuildDetection, distanceSqCells } from '@/sim/detection';
import { applyCombatCommand, placeInstallation } from '@/sim/installations';
import { launcherCapacity, loadReadyRound } from '@/sim/launchers';
import { createSim, nextCommandSeq, pushCommand, simHooks } from '@/sim/sim';
import { applyTacticalCommand, tacticalActionReason, tickTactical } from '@/sim/tactical';
import { initializeOperationTempo, tickCampaignWithOperationTempo } from './operation-tempo';
import { setOwner } from '@/sim/world';
import { applyGroundCommand, groundOrderReason, offensivePath } from '@/sim/offensive';
import { chooseCountries, countryHome, seedCountries, nearestOwnedCell } from './countries';
import type { MapManifest } from '@/data/map/types';
import type { Installation, SimState, TacticalState, VictoryResult, WorldMapData } from '@/sim/types';
import { exactUSD } from '@/product/currency';

export const CAMPAIGN_NATIONS = [
  { id: 'FRA', name: 'France', lon: 2.35, lat: 48.86 },
  { id: 'USA', name: 'United States', lon: -77.04, lat: 38.91 },
  { id: 'GBR', name: 'United Kingdom', lon: -0.12, lat: 51.51 },
  { id: 'RUS', name: 'Russia', lon: 37.62, lat: 55.75 },
  { id: 'CHN', name: 'China', lon: 116.41, lat: 39.9 },
  { id: 'IND', name: 'India', lon: 77.21, lat: 28.61 },
  { id: 'TUR', name: 'Türkiye', lon: 32.86, lat: 39.93 },
] as const;

export interface Campaign {
  mode: 'operation' | 'sovereignty';
  sim: SimState;
  nationName: string;
  homeCell: number;
  camera: { x: number; y: number; zoom: number };
}

function passable(map: WorldMapData, cell: number): boolean {
  const t = map.terrain[cell] ?? 0;
  return (t & TERRAIN_LAND_BIT) !== 0 && (t & TERRAIN_MAGNITUDE_MASK) !== 31;
}

function nearestLand(map: WorldMapData, x: number, y: number, excluded: readonly number[] = []): number {
  let best = -1;
  let bestScore = Infinity;
  for (let dy = -45; dy <= 45; dy++) {
    for (let dx = -45; dx <= 45; dx++) {
      const xx = Math.max(0, Math.min(GRID_W - 1, x + dx));
      const yy = Math.max(0, Math.min(GRID_H - 1, y + dy));
      const cell = yy * GRID_W + xx;
      if (!passable(map, cell) || excluded.some(e => distanceSqCells(e, cell) < 28 * 28)) continue;
      let nearbyLand = 0;
      for (let sy = -8; sy <= 8; sy += 4) for (let sx = -8; sx <= 8; sx += 4) {
        if (passable(map, (yy + sy) * GRID_W + xx + sx)) nearbyLand++;
      }
      const score = dx * dx + dy * dy + (25 - nearbyLand) * 22;
      if (score < bestScore) { bestScore = score; best = cell; }
    }
  }
  if (best < 0) throw new Error('This theater has no suitable headquarters location.');
  return best;
}

function claimStart(s: SimState, owner: number, center: number): void {
  const cx = center % GRID_W;
  const cy = (center / GRID_W) | 0;
  for (let y = cy - 12; y <= cy + 12; y++) for (let x = cx - 12; x <= cx + 12; x++) {
    if (y < 0 || y >= GRID_H || x < 0 || x >= GRID_W) continue;
    const cell = y * GRID_W + x;
    if (distanceSqCells(cell, center) > 144 || !passable(s.config.map, cell)) continue;
    if (((s.world.ownership[cell] ?? 0) & OWNER_MASK) !== 0) continue;
    setOwner(s.world, s.players, cell, owner);
    s.world.troopDensity[cell] = 140;
  }
}

function deploy(s: SimState, owner: number, id: string, desired: number): number {
  const player = s.players[owner];
  if (!player) return -1;
  const cells = Array.from(player.cells.toSortedArray());
  cells.sort((a, b) => distanceSqCells(a, desired) - distanceSqCells(b, desired) || a - b);
  player.inventory.set(id, (player.inventory.get(id) ?? 0) + 1);
  for (const cell of cells) {
    if (!passable(s.config.map, cell)) continue;
    if (placeInstallation(s, owner, cell, id)) {
      player.inventory.set(id, (player.inventory.get(id) ?? 1) - 1);
      return s.installations.length - 1;
    }
  }
  return -1;
}

function seedBase(s: SimState, owner: number, center: number): number {
  const direction = owner === 1 ? 1 : -1;
  const commandId = deploy(s, owner, 'command', center);
  deploy(s, owner, 'silo', center + direction * 7);
  deploy(s, owner, 'silo', center + direction * 9 + GRID_W * 5);
  deploy(s, owner, 's400_triumf', center + direction * 5 - GRID_W * 4);
  deploy(s, owner, 'reload_depot', center - direction * 3 - GRID_W * 4);
  deploy(s, owner, 'radar', center + GRID_W * 7);
  deploy(s, owner, 'factory', center - direction * 5 + GRID_W * 3);
  deploy(s, owner, 'airbase', center - direction * 6 - GRID_W);
  if (owner === 1) deploy(s, owner, 'pantsir_s1', center + GRID_W * 3);
  const p = s.players[owner];
  if (p) {
    p.industry = 1200;
    p.manpower = 24000;
    p.forceRatioPermille = owner === 3 ? 450 : 350;
    p.inventory.set('shahed_136', 60);
    p.inventory.set('tomahawk_blk_v', 6);
    p.inventory.set('iskander_m', 2);
    p.inventory.set('ghost', 1);
    p.inventory.set('decoy', 6);
    p.inventory.set('silo', 1);
    p.inventory.set('radar', 1);
    p.inventory.set('reload_depot', 1);
    p.inventory.set('sam_interceptor', 40);
    primeLaunchBatteries(s, owner);
  }
  return commandId;
}

/**
 * Give each new operation two dispersed, mixed launch loads. Inventory records total unexpended
 * stock; this maps each round to a battery while preserving the existing production ledger.
 */
function primeLaunchBatteries(s: SimState, owner: number): void {
  const player = s.players[owner];
  if (!player) return;
  const batteries = s.installations.filter(inst => inst.ownerId === owner && inst.type === 'SILO' && inst.hp > 0)
    .sort((a, b) => a.id - b.id);
  const initialMix = ['shahed_136', 'tomahawk_blk_v', 'iskander_m', 'decoy', 'ghost'];
  for (const weaponId of initialMix) {
    for (const battery of batteries) {
      if ((player.inventory.get(weaponId) ?? 0) <= 0 || battery.magazine >= launcherCapacity(s, battery)) continue;
      loadReadyRound(battery, weaponId);
    }
  }
  let cursor = 0;
  for (const weaponId of [...player.inventory.keys()].filter(id => id !== 'sam_interceptor' && id !== 'silo' && id !== 'radar' && id !== 'reload_depot').sort()) {
    let remaining = Math.max(0, (player.inventory.get(weaponId) ?? 0) - batteries.reduce((total, battery) =>
      total + (battery.readyRounds?.get(weaponId) ?? 0), 0));
    while (remaining > 0 && batteries.some(battery => battery.magazine < launcherCapacity(s, battery))) {
      const battery = batteries[cursor++ % batteries.length];
      if (!battery) break;
      if (battery.magazine >= launcherCapacity(s, battery)) continue;
      loadReadyRound(battery, weaponId);
      remaining--;
    }
  }
}

function tacticalState(homes: number[], commandIds: number[], s: SimState,
  mode: 'operation' | 'sovereignty' = 'operation', countryIds: number[] = []): TacticalState {
  const t: TacticalState = {
    mode, groundOrders: Array.from({ length: 8 }, () => null), nextBotGround: new Int32Array(8), countryIds,
    reconCells: new Int32Array(8), reconUntil: new Int32Array(8), reconReadyAt: new Int32Array(8),
    airReadyAt: new Int32Array(8), airZones: [], known: Array.from({ length: 8 }, () => []),
    commandIds, homeCells: homes, initialCells: s.players.map(p => p.cells.size),
    nextBotStrike: new Int32Array(8), pendingBotFollowup: new Int32Array(8), botTargets: new Int32Array(8),
    reconUsed: false, magazineDrained: false, supportUsed: false, blueprintsSaved: 0, playerLaunches: 0,
  };
  t.pendingBotFollowup.fill(-1);
  t.botTargets.fill(-1);
  for (let id = 1; id < s.players.length; id++) {
    // Initial theater intelligence lasts 20 seconds, then radar/recon must refresh tactical readings.
    t.reconCells[id] = homes[1] ?? 0;
    t.reconUntil[id] = 200;
    t.nextBotStrike[id] = 500 + id * 110;
    t.nextBotGround[id] = 1000 + id * 200;
  }
  return t;
}

export function createCampaign(map: WorldMapData, nationId: string, difficulty: string, seed = 731204,
  mode: 'operation' | 'sovereignty' = 'operation', manifest?: MapManifest): Campaign {
  const choice = nationId.toLowerCase();
  const nation = CAMPAIGN_NATIONS.find(n => n.id.toLowerCase() === choice || n.name.toLowerCase() === choice) ?? CAMPAIGN_NATIONS[0];
  const level = ['easy', 'relaxed'].includes(difficulty.toLowerCase()) ? 0 : difficulty.toLowerCase() === 'hard' ? 4 : 2;
  if (mode === 'sovereignty') {
    const metadata = manifest ?? (map as WorldMapData & { manifest?: MapManifest }).manifest;
    if (!metadata) throw new Error('Sovereignty requires the map country manifest.');
    return createSovereignty(map, nation.id, level, seed, metadata);
  }
  const x = Math.round((nation.lon + 180) / 360 * GRID_W);
  const y = Math.round((90 - nation.lat) / 180 * GRID_H);
  const home = nearestLand(map, x, y);
  const hx = home % GRID_W;
  const hy = (home / GRID_W) | 0;
  const enemyA = nearestLand(map, hx + 34, hy - 10, [home]);
  const enemyB = nearestLand(map, hx + 26, hy + 30, [home, enemyA]);
  const homes = [0, home, enemyA, enemyB];
  const s = createSim({ seed, map, arsenal: CAMPAIGN_ARSENAL, matchTickCap: 4800,
    seats: [
      { nationId: nation.name, doctrine: 'AIR_DOMINANCE', isHuman: true, difficulty: level },
      { nationId: 'Northern coalition', doctrine: 'TURTLE', isHuman: false, difficulty: level },
      { nationId: 'Eastern coalition', doctrine: 'SATURATION', isHuman: false, difficulty: level },
    ],
  });
  for (let id = 1; id <= 3; id++) claimStart(s, id, homes[id] ?? home);
  const commandIds = [-1];
  for (let id = 1; id <= 3; id++) commandIds[id] = seedBase(s, id, homes[id] ?? home);
  s.tactical = tacticalState(homes, commandIds, s);
  initializeOperationTempo(s);
  rebuildDetection(s);
  return { mode, sim: s, nationName: nation.name, homeCell: home,
    camera: { x: hx + 13, y: hy + 8, zoom: 7.3 } };
}

function createSovereignty(map: WorldMapData, nationId: string, level: number, seed: number, manifest: MapManifest): Campaign {
  const countries = chooseCountries(nationId, manifest);
  const nation = countries[0];
  if (!nation) throw new Error('No nation selected.');
  const home = countryHome(map, nation);
  const homes = [0, ...countries.map((n, index) => {
    const capital = countryHome(map, n);
    // Distant adversaries establish a theater command inside their actual territory near our frontier.
    return index > 0 && distanceSqCells(capital, home) > 85 * 85 ? countryHome(map, n, home) : capital;
  })];
  const s = createSim({ seed, map, arsenal: CAMPAIGN_ARSENAL, matchTickCap: 18000,
    seats: countries.map((n, index) => ({ nationId: n.name, doctrine: index === 2 ? 'SATURATION' : 'TURTLE',
      isHuman: index === 0, difficulty: level })),
  });
  seedCountries(s, countries);
  const commandIds = [-1];
  for (let id = 1; id <= countries.length; id++) commandIds[id] = seedBase(s, id, homes[id] ?? home);
  s.tactical = tacticalState(homes, commandIds, s, 'sovereignty', [-1, ...countries.map(n => n.id)]);
  // Large national geometries need frontline launch infrastructure, not artificial range increases.
  for (let id = 1; id <= countries.length; id++) {
    const targets = id === 1 ? homes.slice(2) : [home];
    for (const target of targets) {
      const front = nearestOwnedCell(s, id, target);
      if (front < 0 || distanceSqCells(front, homes[id] ?? home) < 40 * 40) continue;
      deploy(s, id, 'silo', front);
      deploy(s, id, 's400_triumf', front + 3);
      deploy(s, id, 'reload_depot', front + GRID_W * 3);
      deploy(s, id, 'radar', front - GRID_W * 3);
    }
  }
  rebuildDetection(s);
  const xs = homes.slice(1).map(c => c % GRID_W), ys = homes.slice(1).map(c => Math.floor(c / GRID_W));
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  return { mode: 'sovereignty', sim: s, nationName: nation.name, homeCell: home,
    camera: { x: (minX + maxX) / 2, y: (minY + maxY) / 2,
      zoom: Math.max(1.5, Math.min(7, 650 / Math.max(70, maxX - minX + 40, maxY - minY + 35))) } };
}

function lostHeadquarters(s: SimState, playerId: number): boolean {
  const command = s.installations[s.tactical?.commandIds[playerId] ?? -1];
  return !command || command.hp <= 0 || command.ownerId !== playerId;
}

function campaignVictory(s: SimState): VictoryResult | null {
  if (!s.tactical) return null;
  if (s.victory) return s.victory;
  if (lostHeadquarters(s, 1)) return { kind: 'ELIMINATION', winnerPlayerId: 2, tick: s.tick };
  if (lostHeadquarters(s, 2) && lostHeadquarters(s, 3)) return { kind: 'ELIMINATION', winnerPlayerId: 1, tick: s.tick };
  if (s.tick >= s.config.matchTickCap) {
    if (s.tactical.mode === 'sovereignty') {
      const ranked = s.players.slice(1).filter(p => p.alive && !lostHeadquarters(s, p.id)).sort((a, b) =>
        (b.cells.size - (s.tactical?.initialCells[b.id] ?? 0)) - (a.cells.size - (s.tactical?.initialCells[a.id] ?? 0)) || a.id - b.id);
      return { kind: 'TIMEOUT', winnerPlayerId: ranked[0]?.id ?? 2, tick: s.tick };
    }
    return { kind: 'TIMEOUT', winnerPlayerId: 2, tick: s.tick };
  }
  return null;
}

export function wireCampaignHooks(): void {
  simHooks.rebuildDetection = rebuildDetection;
  simHooks.tickAir = tickTactical;
  simHooks.tickBots = tickCampaignWithOperationTempo;
  simHooks.checkVictory = campaignVictory;
  simHooks.applyCommand = (s, c) => applyGroundCommand(s, c) || applyDesignCommand(s, c) || applyTacticalCommand(s, c) || applyCombatCommand(s, c);
}

export function campaignAction(campaign: Campaign, action: 'recon' | 'air', targetCell: number): { ok: boolean; message: string } {
  const s = campaign.sim;
  const reason = tacticalActionReason(s, 1, action, targetCell);
  if (reason) return { ok: false, message: reason };
  pushCommand(s, { kind: 'TACTICAL_ACTION', action, targetCell, playerId: 1, seq: nextCommandSeq(s) });
  return { ok: true, message: action === 'recon' ? `Recon sweep tasked · 30 seconds of fresh intelligence · ${exactUSD(90)}` :
    `Air support dispatched · clear enemy defenses to protect the aircraft · ${exactUSD(240)}` };
}

export function campaignStatus(campaign: Campaign): {
  objective: { title: string; detail: string; progress: number; checklist: { text: string; done: boolean }[] };
  knownInstallations: Installation[]; reconSeconds: number; airSupportSeconds: number;
  result: { won: boolean; title: string; detail: string } | null;
} {
  const s = campaign.sim;
  const t = s.tactical;
  const sovereignty = campaign.mode === 'sovereignty';
  const defeated = Number(lostHeadquarters(s, 2)) + Number(lostHeadquarters(s, 3));
  const result = s.victory ? { won: s.victory.winnerPlayerId === 1,
    title: s.victory.winnerPlayerId === 1 ? (sovereignty ? 'Campaign secured' : 'Operation complete') : (sovereignty ? 'Campaign lost' : 'Operation lost'),
    detail: sovereignty && s.victory.kind === 'TIMEOUT' ? 'The campaign deadline was reached. Territorial gains determine the winner.' :
      s.victory.winnerPlayerId === 1 ? 'Both opposing command centers are disabled. The theater is secure.' :
      s.victory.kind === 'TIMEOUT' ? 'Coalition reinforcements arrived. Disable both enemy headquarters within eight minutes.' :
        'Your headquarters has fallen. Protect it with layered defense and a supplied reload depot.',
  } : null;
  return {
    objective: { title: sovereignty ? 'Sovereignty' : 'Operation Glass Horizon',
      detail: sovereignty ? `Command your borders. Disable rival headquarters ${defeated}/2 or lead territorial gains at 30 minutes.` : `Disable both enemy headquarters · ${defeated}/2 · protect your own`,
      progress: defeated / 2,
      checklist: [
        { text: sovereignty ? 'Issue an offensive to capture foreign land' : 'Refresh the enemy picture with a recon sweep',
          done: sovereignty ? (t?.groundOrders[1]?.captured ?? 0) > 0 : t?.reconUsed ?? false },
        { text: 'Drain an enemy defense magazine', done: t?.magazineDrained ?? false },
        { text: sovereignty ? 'Disable both rival headquarters' : 'Disable both coalition headquarters', done: defeated === 2 },
      ] },
    knownInstallations: (t?.known[1] ?? []).filter(i => i !== undefined && i.hp > 0),
    reconSeconds: Math.max(0, Math.ceil(((t?.reconReadyAt[1] ?? 0) - s.tick) / 10)),
    airSupportSeconds: Math.max(0, Math.ceil(((t?.airReadyAt[1] ?? 0) - s.tick) / 10)), result,
  };
}

export function groundOrder(campaign: Campaign, targetCell: number): { ok: boolean; message: string } {
  const s = campaign.sim;
  const reason = groundOrderReason(s, 1, targetCell);
  if (reason) return { ok: false, message: reason };
  if (!offensivePath(s, 1, targetCell)) return { ok: false, message: 'No adjoining land route to that country. Ground forces cannot cross oceans or a third country.' };
  pushCommand(s, { kind: 'GROUND_OFFENSIVE', targetCell, playerId: 1, seq: nextCommandSeq(s) });
  return { ok: true, message: `Offensive queued · ${exactUSD(180)} mobilization · 45 seconds of advance with manpower and supply costs.` };
}

export function stopGroundOrder(campaign: Campaign): { ok: boolean; message: string } {
  if (campaign.mode !== 'sovereignty') return { ok: false, message: 'Ground orders are only used in Sovereignty mode.' };
  pushCommand(campaign.sim, { kind: 'STOP_GROUND', playerId: 1, seq: nextCommandSeq(campaign.sim) });
  return { ok: true, message: 'Halt order queued. Captured ground remains under your control.' };
}

export function groundStatus(campaign: Campaign): { active: boolean; targetCell: number; remainingSeconds: number; captured: number; label: string; reason: string } {
  const s = campaign.sim, order = s.tactical?.groundOrders[1];
  return { active: order?.active ?? false, targetCell: order?.targetCell ?? -1,
    remainingSeconds: order?.active ? Math.max(0, Math.ceil((order.endsTick - s.tick) / 10)) : 0,
    captured: order?.captured ?? 0, label: order?.active ? 'Ground offensive underway' : 'Ground forces holding',
    reason: order?.reason ?? 'Select foreign land or a hostile headquarters, then order an offensive.' };
}
