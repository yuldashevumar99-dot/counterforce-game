import { EARTH_EQUATOR_KM, GRID_W, TICK_HZ } from '@/sim/constants';
import { quoteProduction, pendingProductionQuotes, productionCapacity } from '@/sim/production';
import type { BuildOrder, ReadonlySimState, WeaponSystem } from '@/sim/types';
import type { ProductView } from './types';
import { availableIndustry, availableStock, queueHasRoom } from './orders';
import { batchCostSummary } from './cost-summary';
import { exactUSD } from './currency';

const esc = (s: string | number): string => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const text = (el: Element, value: string): void => { if (el.textContent !== value) el.textContent = value; };
const duration = (ticks: number, speed = 1): string => {
  const seconds = ticks / TICK_HZ / speed;
  return seconds < 10 ? `${Math.max(.1, seconds).toFixed(1)}s` : seconds < 60 ? `${Math.ceil(seconds)}s` : `${Math.floor(seconds / 60)}m ${Math.ceil(seconds % 60)}s`;
};
const kind = (s: WeaponSystem): string => s.archetype === 'INTERCEPTOR_SITE' ? 'SAM_SITE' : s.archetype === 'STRUCTURE' ? s.installationType : s.archetype === 'AMMUNITION' ? 'AMMO' : 'MISSILE';
const isStructure = (s: WeaponSystem): boolean => s.archetype === 'STRUCTURE' || s.archetype === 'INTERCEPTOR_SITE';

/** Illustrations deliberately use different silhouettes, not repeated category glyphs. */
const drawing: Record<string, string> = {
  SAM_SITE: '<path d="M7 43h43l6 6v7H7V43Zm34 0v-7h9l6 13M12 39 27 10l5 3-15 28m7-2 15-29 5 3-15 28m7-2 15-29 5 3-15 28"/><circle cx="16" cy="57" r="4"/><circle cx="43" cy="57" r="4"/><circle cx="54" cy="57" r="4"/>',
  RELOAD_DEPOT: '<path d="M8 29 32 13l24 16v29H8V29Zm7 1h34M23 21V9h18v12M18 42h13v16H18V42Zm15-9h13v25H33V33M18 48h13m2-8h13m-23 2v16m16-25v25"/>',
  SILO: '<path d="M24 52V20l8-14 8 14v32H24Zm0-22L12 47v12l12-9m16-20 12 17v12l-12-9M24 22h16M8 61h48M29 53v8m6-8v8"/><path opacity=".4" d="M7 9v23m-4-4h8m42-20v24m-4-4h8"/>',
  FACTORY: '<path d="M6 58V28l15 8V25l15 11V14h9v23l13 7v14H6Zm5-15h7v7h-7v-7Zm14 0h7v7h-7v-7Zm17 4h8v11h-8V47M36 23h9M38 9c-7-7 10-4 8-9"/>',
  RADAR: '<path d="M11 13q3 36 38 29L11 13Zm9 10 25-15m-6 10 6-10-11 1M32 41v17M21 59h24M37 44l4 14"/><path opacity=".6" d="M49 6q12 2 12 14M49 12q6 1 6 8"/>',
  AIRBASE: '<path d="m32 5 4 18 23 12v6l-23-6v14l9 7v4H19v-4l9-7V35L5 41v-6l23-12 4-18Z"/><path opacity=".35" stroke-dasharray="3 4" d="M11 5v18m42-18v18M11 48v15m42-15v15"/>',
  COMMAND: '<path d="M9 28h46v32H9V28Zm23 0V3l20 8-20 8M5 61h54M16 36h8v8h-8v-8Zm24 0h8v8h-8v-8M27 60V47h10v13M14 24h36"/>',
  CITY: '<path d="M5 59V30h16V15h21v22h16v22H5Zm16-29v29m21-22v22M27 23h9m-9 8h9m-9 8h9M11 38h4m-4 9h4m34-2h3m-3 8h3M27 59V48h9v11"/>',
  AMMO: '<path d="m10 21 7-14 7 14v38H10V21Zm30 0 7-14 7 14v38H40V21M10 43h14m16 0h14M10 24h14m16 0h14"/>',
  MISSILE: '<path d="m45 7 12 1-1 12-28 31-14-14L45 7Zm-31 30-10 2v13l10-1m14 0-2 11H13l1-11m25-31 11 11M4 61l7-8"/>',
};
export const installationArt = (system: WeaponSystem): string => `<svg class="cf-installation-art" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${drawing[kind(system)] ?? drawing.MISSILE}</svg>`;

function description(s: WeaponSystem, mode: ProductView['mode']): { summary: string; details: string; tag: string } {
  if (s.archetype === 'INTERCEPTOR_SITE') return { tag: s.rangeCells > 10 ? 'AREA DEFENSE' : 'POINT DEFENSE', summary: s.rangeCells > 10 ? 'A wide defensive umbrella.' : 'Close protection for critical sites.', details: `Engages detected ${s.minAltitude.toLowerCase()}–${s.maxAltitude.toLowerCase()} altitude threats within ${Math.round(s.rangeCells * EARTH_EQUATOR_KM / GRID_W)} km. Starts with ${s.interceptors} rounds; every engagement spends one. Needs produced SAM ammunition and a nearby reload depot to refill.` };
  if (s.archetype !== 'STRUCTURE') return { tag: 'STRIKE STOCK', summary: 'Produce, then launch from Strike.', details: 'Delivered weapons enter inventory. A surviving launch battery and a target within weapon range are required.' };
  switch (s.installationType) {
    case 'RELOAD_DEPOT': return { tag: 'SUPPLY', summary: 'Moves reserve rounds into SAMs.', details: `Transfers 1 round to each of up to ${s.maxConcurrentSites} sites per ${s.reloadIntervalTicks / TICK_HZ}s window within ${s.reloadRadiusKm} km. Requires SAM ammunition in reserve and a depleted magazine. Does not produce free ammunition.` };
    case 'SILO': return { tag: 'MISSILE LAUNCH', summary: 'Launch point for your strike inventory.', details: 'Place a forward battery to reach distant targets. Strike uses the nearest surviving battery to the target. Requires missiles in inventory; this installation does not make them.' };
    case 'FACTORY': return { tag: 'ECONOMY', summary: 'Adds income and production capacity.', details: `A full-health works adds ${exactUSD(20)} per game second and 20 standard-capacity munition slots. At half health or below these fall to ${exactUSD(10)} and 10 slots; destroyed works provide neither. Capacity reduces overload on new orders, not the locked price or build time of accepted orders.` };
    case 'RADAR': return { tag: 'DETECTION', summary: `Tracks threats within ${s.detectionKm} km.`, details: 'Extends local sensor coverage and provides a base for paid reconnaissance in Intel. Stealth reduces effective detection range. Radar spots threats; SAMs intercept them.' };
    case 'AIRBASE': return { tag: 'AIR SUPPORT', summary: 'Stages your tactical support aircraft.', details: `A surviving airbase is required for the ${exactUSD(240)} Air support action in Intel. The aircraft can be intercepted. The airbase itself does not launch a free sortie or manufacture missiles.` };
    case 'COMMAND': return { tag: 'HARDENED COMMAND', summary: 'Buried core; penetrating strikes required.', details: 'The scenario models a hardened underground core, immune to drones and ordinary blast. Suitable penetrating missiles apply 85% payload damage. A surviving headquarters doubles production throughput; extra headquarters do not stack. Losing your original headquarters still ends the campaign.' };
    case 'CITY': return { tag: 'MANPOWER', summary: `Adds ${mode === 'sovereignty' ? '12,000' : '250,000'} manpower capacity.`, details: 'Raises the manpower storage limit while standing. It does not grant troops instantly; manpower fills from your normal territorial income.' };
    default: return { tag: 'INSTALLATION', summary: 'Establish infrastructure on your land.', details: 'Requires a free, owned, passable land cell.' };
  }
}

interface QueueEntry { key: string; system: WeaponSystem; quantity: number; ticks: number; pending: boolean; unitTicks?: readonly number[]; unitIndex?: number; }
/** Exact ETA for economy's FIFO per-unit budget, including carry into the next unit. */
export function queueCompletionTicks(entries: readonly { ticks: number; quantity: number; system: WeaponSystem; unitTicks?: readonly number[]; unitIndex?: number }[], throughput: number): number[] {
  let elapsed = 0, budget = 0;
  return entries.map(entry => {
    for (let i = 0; i < entry.quantity; i++) {
      const work = i === 0 ? entry.ticks : entry.unitTicks?.[(entry.unitIndex ?? 0) + i] ?? entry.system.buildTicks;
      if (budget === 0) { elapsed++; budget = throughput; }
      if (work > budget) { elapsed += Math.ceil((work - budget) / throughput); budget = throughput; }
      budget--;
    }
    return elapsed;
  });
}

export function createBuildPanel(root: HTMLElement): { render(view: ProductView): void } {
  const queueHost = root.querySelector<HTMLElement>('#cf-production-queue')!;
  const structuresHost = root.querySelector<HTMLElement>('#cf-structure-list')!;
  const missileHost = root.querySelector<HTMLElement>('#cf-production-list')!;
  const badge = root.querySelector<HTMLElement>('#cf-build-badge')!;
  const productionStatus = document.createElement('button');
  productionStatus.type = 'button'; productionStatus.id = 'cf-production-status'; productionStatus.className = 'cf-production-status'; productionStatus.dataset.local = 'queue';
  productionStatus.innerHTML = '<span class="cf-production-pulse"></span><span class="cf-production-status-text"></span><span class="cf-production-status-link">View queue ↑</span>';
  root.querySelector('.cf-tabs')!.after(productionStatus);
  queueHost.innerHTML = '<div class="cf-production-heading"><div><span class="cf-eyebrow">PRODUCTION CONTROL</span><h3>Production queue <span id="cf-queue-count"></span></h3></div><span id="cf-line-state" class="cf-line-state"></span></div><p id="cf-line-help"></p><div id="cf-queue-orders"></div><div id="cf-ready-stock"></div>';
  const queueNodes = new Map<string, HTMLElement>();
  const cards = new Map<string, HTMLElement>();
  const readyNodes = new Map<string, HTMLButtonElement>();
  const orderIds = new WeakMap<BuildOrder, number>();
  let orderSerial = 0, lastSim: ReadonlySimState | null = null;
  const queueList = queueHost.querySelector<HTMLElement>('#cf-queue-orders')!;
  const readyList = queueHost.querySelector<HTMLElement>('#cf-ready-stock')!;
  const lineState = queueHost.querySelector<HTMLElement>('#cf-line-state')!;
  const lineHelp = queueHost.querySelector<HTMLElement>('#cf-line-help')!;

  function ensureCard(system: WeaponSystem, mode: ProductView['mode']): HTMLElement {
    const cached = cards.get(system.id);
    if (cached) return cached;
    const structure = isStructure(system), copy = description(system, mode);
    const card = document.createElement('article');
    card.className = structure ? 'cf-installation-card' : 'cf-munition-card';
    card.dataset.system = system.id;
    card.innerHTML = `<div class="cf-installation-top"><span class="cf-installation-picture cf-kind-${kind(system).toLowerCase()}">${installationArt(system)}</span><div><span class="cf-equipment-tag">${esc(copy.tag)}</span><h4>${esc(system.displayName)}</h4>${structure ? `<p>${esc(copy.summary)}</p>` : ''}</div></div><div class="cf-installation-facts"><span class="cf-equipment-cost"></span><span class="cf-equipment-time"></span><span class="cf-equipment-stock"></span></div><div class="cf-equipment-order"><span class="cf-equipment-status"></span><button type="button" data-action="${structure ? 'build' : 'produce'}" data-value="${esc(system.id)}"></button></div>${structure ? `<details class="cf-equipment-details"><summary>How it works <span>+</span></summary><p>${esc(copy.details)}</p><div>Queue → wait for delivery → Place on the map.</div><small>Placement: your passable land, at least 2 cells from another installation. ${system.archetype === 'STRUCTURE' && system.requiresShoreline ? 'Requires shoreline.' : ''}</small></details>` : ''}`;
    const budget = document.createElement('div'); budget.className = 'cf-batch-budget';
    budget.innerHTML = '<span class="cf-batch-available"></span><small class="cf-batch-breakdown"></small>';
    card.querySelector('.cf-equipment-order')!.before(budget);
    (structure ? structuresHost : missileHost).append(card);
    cards.set(system.id, card);
    return card;
  }

  return { render(view): void {
    const sim = view.sim, player = sim?.players[1];
    if (!sim || !player) return;
    if (lastSim !== sim) { queueNodes.forEach(n => n.remove()); queueNodes.clear(); lastSim = sim; }
    const throughput = sim.tactical && sim.installations.some(i => i.ownerId === player.id && i.type === 'COMMAND' && i.hp > 0) ? 2 : 1;
    const entries: QueueEntry[] = [];
    for (const order of player.buildQueue) {
      const system = sim.arsenal.get(order.weaponId) ?? sim.designs.get(order.weaponId);
      if (!system) continue;
      if (!orderIds.has(order)) orderIds.set(order, ++orderSerial);
      entries.push({ key: `active-${orderIds.get(order)}`, system, quantity: order.quantity, ticks: order.ticksRemaining, pending: false,
        ...(order.unitTicks ? { unitTicks: order.unitTicks, unitIndex: order.unitIndex ?? 0 } : {}) });
    }
    for (const pending of pendingProductionQuotes(sim, player.id)) {
      const custom = sim.pendingCommands.some(c => c.playerId === player.id && c.seq === pending.seq && c.kind === 'COMMIT_DESIGN');
      entries.push({ key: `pending-${pending.seq}`, system: custom ? { ...pending.row, displayName: 'Custom missile design' } : pending.row, quantity: pending.quote.quantity,
        ticks: pending.quote.unitTicks[0] ?? pending.row.buildTicks, pending: true, unitTicks: pending.quote.unitTicks, unitIndex: 0 });
    }
    const systems = [...sim.arsenal.values(), ...sim.designs.values()].filter(s => (isStructure(s) || s.archetype === 'PROJECTILE') && s.id !== 'air_support');
    const readyStructures = systems.filter(s => isStructure(s) && availableStock(sim, s.id) > 0);
    const pendingPlacements = sim.pendingCommands.filter(c => c.playerId === player.id && c.kind === 'PLACE_INSTALLATION').length;
    const queuedCount = entries.length + pendingPlacements;
    const productionPaused = view.paused || view.showHelp || view.showDesigner || view.screen !== 'game';
    const totalTicks = queueCompletionTicks(entries, throughput);
    const first = entries[0];
    const readyCount = readyStructures.reduce((n, s) => n + availableStock(sim, s.id), 0);
    productionStatus.hidden = !queuedCount && !readyCount;
    productionStatus.dataset.state = productionPaused && queuedCount ? 'paused' : queuedCount ? 'building' : 'ready';
    text(productionStatus.querySelector('.cf-production-status-text')!, queuedCount ? `${queuedCount} order${queuedCount === 1 ? '' : 's'} · ${productionPaused ? 'Paused' : first?.pending ? 'Received' : first ? 'Building' : 'Deploying'}${first ? ` · ${duration(totalTicks[0] ?? 0, view.speed)}` : ''}` : `${readyCount} installation${readyCount === 1 ? '' : 's'} ready to place`);
    text(productionStatus.querySelector('.cf-production-status-link')!, queuedCount ? 'View queue ↑' : 'View stock ↑');
    text(badge, String(queuedCount || readyStructures.reduce((n, s) => n + availableStock(sim, s.id), 0)));
    badge.hidden = !queuedCount && !readyStructures.length;
    badge.classList.toggle('is-ready', queuedCount === 0);
    badge.title = queuedCount ? `${queuedCount} production / placement orders` : 'Installations ready to place';
    badge.parentElement?.setAttribute('aria-label', queuedCount ? `Build, ${queuedCount} orders` : 'Build');
    // Hidden tab updates only its badge. Cards and queue nodes survive every tick and tab switch.
    if (view.activeTab !== 'build' || view.screen === 'menu') return;
    text(queueHost.querySelector('#cf-queue-count')!, entries.length ? String(entries.length) : '');
    const pendingOnly = entries.length > 0 && entries.every(e => e.pending);
    text(lineState, productionPaused ? 'Paused' : pendingOnly ? 'Order received' : entries.length ? 'Building' : 'Ready');
    lineState.dataset.state = productionPaused ? 'paused' : entries.length ? 'active' : 'ready';
    text(lineHelp, productionPaused ? view.showHelp || view.showDesigner ? 'Production is paused while this panel is open.' : 'Production is paused. Press Space or ▶ to resume.' : pendingPlacements ? `${pendingPlacements} map placement${pendingPlacements === 1 ? '' : 's'} received · deploying on the next tick.` : pendingOnly ? 'Order received. Reserved budget; production begins next tick.' : entries.length ? `One line · orders finish in sequence · ETA at ${view.speed}× speed` : 'Queue equipment below. Finished installations need map placement.');
    const activeKeys = new Set<string>();
    entries.forEach((entry, index) => {
      activeKeys.add(entry.key);
      let row = queueNodes.get(entry.key);
      if (!row) {
        row = document.createElement('div'); row.className = 'cf-live-order'; row.dataset.queueKey = entry.key;
        row.innerHTML = `<span class="cf-order-picture">${installationArt(entry.system)}</span><div class="cf-live-order-copy"><strong>${esc(entry.system.displayName)}</strong><span class="cf-live-order-state"></span><div class="cf-order-track" role="progressbar" aria-label="Current unit production" aria-valuemin="0" aria-valuemax="100"><i></i></div></div><span class="cf-live-order-eta"></span>`;
        queueNodes.set(entry.key, row);
      }
      if (queueList.children[index] !== row) queueList.insertBefore(row, queueList.children[index] ?? null);
      const first = index === 0 && !entry.pending;
      row.dataset.state = entry.pending ? 'pending' : productionPaused ? 'paused' : first ? 'building' : 'waiting';
      const currentUnitTicks = entry.unitTicks?.[entry.unitIndex ?? 0] ?? entry.system.buildTicks;
      const progress = first ? Math.max(0, Math.min(100, Math.round((currentUnitTicks - entry.ticks) / currentUnitTicks * 100))) : 0;
      text(row.querySelector('.cf-live-order-state')!, `${entry.quantity} remaining · ${entry.pending ? productionPaused ? 'received · resume to start' : 'received · starting' : productionPaused ? 'paused' : first ? 'building next unit' : 'waiting in line'}`);
      text(row.querySelector('.cf-live-order-eta')!, `${productionPaused ? 'On resume' : 'ETA'}\n${duration(totalTicks[index] ?? 0, view.speed)}`);
      const track = row.querySelector<HTMLElement>('.cf-order-track')!;
      if (track.getAttribute('aria-valuenow') !== String(progress)) { track.setAttribute('aria-valuenow', String(progress)); track.firstElementChild!.setAttribute('style', `width:${progress}%`); }
    });
    for (const [key, row] of queueNodes) if (!activeKeys.has(key)) { row.remove(); queueNodes.delete(key); }
    const readyIds = new Set<string>();
    readyStructures.forEach((system, index) => {
      readyIds.add(system.id);
      let button = readyNodes.get(system.id);
      if (!button) { button = document.createElement('button'); button.type = 'button'; button.dataset.action = 'build'; button.dataset.value = system.id; button.className = 'cf-ready-equipment'; button.innerHTML = `${installationArt(system)}<span></span><b>Place →</b>`; readyNodes.set(system.id, button); }
      text(button.querySelector('span')!, `${availableStock(sim, system.id)} ${system.displayName} ready`);
      if (readyList.children[index] !== button) readyList.insertBefore(button, readyList.children[index] ?? null);
    });
    for (const [id, button] of readyNodes) if (!readyIds.has(id)) { button.remove(); readyNodes.delete(id); }
    const industry = availableIndustry(sim), room = queueHasRoom(sim);
    const currentSystemIds = new Set(systems.map(s => s.id));
    for (const [id, card] of cards) if (!currentSystemIds.has(id)) { card.remove(); cards.delete(id); }
    for (const system of systems) {
      const card = ensureCard(system, view.mode), structure = isStructure(system), ready = availableStock(sim, system.id);
      if (structure) text(card.querySelector('.cf-installation-top p')!, description(system, view.mode).summary);
      const ordered = entries.filter(entry => entry.system.id === system.id);
      const pending = ordered.some(entry => entry.pending);
      const qty = structure ? 1 : view.quantity;
      const quote = quoteProduction(sim, player.id, system, qty);
      const cost = batchCostSummary(quote, qty, industry);
      const ownTicks = queueCompletionTicks([{ ticks: quote.unitTicks[0] ?? system.buildTicks, quantity: qty, system, unitTicks: quote.unitTicks }], throughput)[0] ?? 0;
      text(card.querySelector('.cf-equipment-cost')!, cost.total);
      text(card.querySelector('.cf-batch-available')!, cost.budget);
      text(card.querySelector('.cf-batch-breakdown')!, structure ? 'Installation orders are not subject to munition overload.' : cost.breakdown);
      card.querySelector('.cf-batch-budget')!.classList.toggle('is-unaffordable', !cost.affordable);
      text(card.querySelector('.cf-equipment-time')!, `${duration(ownTicks, view.speed)} build`);
      text(card.querySelector('.cf-equipment-stock')!, `${ready} ready`);
      const button = card.querySelector<HTMLButtonElement>('button[data-action]')!;
      const isPlacing = structure && view.placement === system.id;
      button.disabled = structure && ready > 0 ? isPlacing : (structure && ordered.length > 0) || !room || !quote.valid || !cost.affordable;
      text(button, structure ? isPlacing ? 'Placing…' : ready > 0 ? 'Place' : ordered.length ? pending ? 'Queued' : 'Building' : 'Queue' : `Queue +${qty}`);
      button.setAttribute('aria-label', structure ? `${button.textContent} ${system.displayName}` : `Produce ${qty} ${system.displayName}`);
      const reason = isPlacing ? 'Choose a free cell on your land' : structure && ready > 0 ? 'Delivered · ready to place' : ordered.length ? `${ordered.reduce((n, e) => n + e.quantity, 0)} in production${productionPaused ? ' · paused' : ''}` : !room ? 'Production queue full' : !cost.affordable ? `Need ${exactUSD(quote.totalCost - industry)} more` : structure ? 'Delivery, then map placement' : 'Delivered to strike inventory';
      text(card.querySelector('.cf-equipment-status')!, reason);
      card.classList.toggle('is-ready', ready > 0 && structure);
      card.classList.toggle('is-producing', ordered.length > 0);
    }
    const capacity = productionCapacity(sim, player.id);
    const capacityInfo = queueHost.querySelector('.cf-capacity-help') ?? queueHost.appendChild(document.createElement('details'));
    if (!capacityInfo.classList.contains('cf-capacity-help')) {
      capacityInfo.className = 'cf-capacity-help';
      capacityInfo.innerHTML = '<summary>Production capacity <span></span></summary><p>Queued missiles and SAM rounds share capacity. Each extra capacity-worth adds 25% cost and 50% work, capped at +200% cost / +300% work. Factories add capacity; completed rounds free it. Accepted prices and times stay locked. This models overloaded production, not a penalty on stored inventory.</p>';
    }
    const capacityRow = systems.find(s => s.archetype === 'PROJECTILE');
    const capacityQuote = capacityRow ? quoteProduction(sim, player.id, capacityRow, 1) : null;
    const load = capacityQuote?.queuedUnits ?? 0, quotedCapacity = capacityQuote?.capacity ?? capacity;
    text(capacityInfo.querySelector('summary span')!, `· ${load} queued / ${quotedCapacity} standard${quotedCapacity !== capacity ? ' after placement' : ''}`);
  } };
}
