import { deriveWeaponSystem, isDesignError } from '@/design/derive';
import { designIdForBuild } from '@/design/identity';
import { MAX_BUILD_QUEUE_LENGTH } from './constants';
import { placeInstallation } from './installations';
import { AIR_SUPPORT_COST, RECON_COST } from './tactical';
import type { ReadonlySimState, SimState, WeaponSystem } from './types';

/** A bounded batch also bounds its locked per-unit schedule. Multiple batches remain possible. */
export const MAX_PRODUCTION_BATCH = 10000;
export const BASE_PRODUCTION_CAPACITY = 40;
export const FACTORY_PRODUCTION_CAPACITY = 20;

export interface ProductionQuote {
  readonly valid: boolean;
  readonly quantity: number;
  readonly baseCost: number;
  readonly totalCost: number;
  readonly surcharge: number;
  readonly baseWorkTicks: number;
  readonly workTicks: number;
  readonly unitTicks: readonly number[];
  readonly capacity: number;
  readonly queuedUnits: number;
  readonly overloadedUnits: number;
  readonly maxCostPermille: number;
  readonly maxTimePermille: number;
}

export interface PendingProductionQuote {
  readonly seq: number;
  readonly row: WeaponSystem;
  readonly quote: ProductionQuote;
}

/** Campaign abstraction: finite assembly/supplier capacity, not a claim about factory economics. */
export function productionCapacity(s: ReadonlySimState, playerId: number): number {
  let capacity = BASE_PRODUCTION_CAPACITY;
  for (const inst of s.installations) {
    if (inst.ownerId !== playerId || inst.type !== 'FACTORY' || inst.hp <= 0) continue;
    capacity += inst.hp * 2 > inst.maxHp ? FACTORY_PRODUCTION_CAPACITY : FACTORY_PRODUCTION_CAPACITY / 2;
  }
  return capacity;
}

function usesAssemblyCapacity(row: WeaponSystem): boolean {
  return row.archetype === 'PROJECTILE' || row.archetype === 'AMMUNITION';
}

function queuedUnits(s: ReadonlySimState, playerId: number): number {
  let units = 0;
  for (const order of s.players[playerId]?.buildQueue ?? []) {
    const row = s.arsenal.get(order.weaponId) ?? s.designs.get(order.weaponId);
    if (row && usesAssemblyCapacity(row)) units += order.quantity;
  }
  return units;
}

function quoteAtLoad(row: WeaponSystem, quantity: number, capacity: number, load: number, campaign: boolean): ProductionQuote {
  const valid = Number.isSafeInteger(quantity) && quantity > 0 && quantity <= MAX_PRODUCTION_BATCH;
  const count = valid ? quantity : 0;
  const unitTicks: number[] = [];
  let totalCost = 0, workTicks = 0, overloadedUnits = 0, maxCostPermille = 1000, maxTimePermille = 1000;
  for (let i = 0; i < count; i++) {
    const tier = campaign && usesAssemblyCapacity(row) ? Math.floor((load + i) / capacity) : 0;
    const costPermille = 1000 + Math.min(2000, tier * 250);
    const timePermille = 1000 + Math.min(3000, tier * 500);
    const ticks = Math.max(1, Math.ceil(row.buildTicks * timePermille / 1000));
    totalCost += Math.ceil(row.costInd * costPermille / 1000);
    workTicks += ticks;
    unitTicks.push(ticks);
    if (tier > 0) overloadedUnits++;
    maxCostPermille = Math.max(maxCostPermille, costPermille);
    maxTimePermille = Math.max(maxTimePermille, timePermille);
  }
  const baseCost = row.costInd * count;
  return { valid, quantity: count, baseCost, totalCost, surcharge: totalCost - baseCost,
    baseWorkTicks: row.buildTicks * count, workTicks, unitTicks, capacity, queuedUnits: load,
    overloadedUnits, maxCostPermille, maxTimePermille };
}

/** Replay pending commands in their real order without changing state or spending income early. */
function pendingProjection(s: ReadonlySimState, playerId: number): {
  orders: PendingProductionQuote[]; industry: number; load: number; capacity: number;
} {
  const player = s.players[playerId];
  let industry = player?.industry ?? 0, load = queuedUnits(s, playerId);
  let slots = player?.buildQueue.length ?? 0;
  const orders: PendingProductionQuote[] = [];
  let capacity = productionCapacity(s, playerId);
  if (!player?.alive) return { orders, industry, load, capacity };
  let placements: SimState | undefined;
  const designs = new Map(s.designs);
  const commands = s.pendingCommands.filter(c => c.playerId === playerId).sort((a, b) => a.seq - b.seq);
  for (const c of commands) {
    let row: WeaponSystem | undefined, quantity = 0;
    if (c.kind === 'BUILD') {
      row = s.arsenal.get(c.weaponId) ?? designs.get(c.weaponId);
      quantity = c.quantity;
    } else if (c.kind === 'COMMIT_DESIGN') {
      const derived = deriveWeaponSystem(c.build, designIdForBuild(c.build));
      if (isDesignError(derived)) continue;
      row = derived;
      quantity = Math.max(0, Math.min(99, c.quantity | 0));
      if (quantity === 0) { designs.set(row.id, row); continue; }
    } else {
      if (c.kind === 'PLACE_INSTALLATION') {
        // Placement itself changes no world cells. Clone precisely its mutable inputs, then use
        // the real validation so invalid cells, spacing, empty stock and earlier placements agree.
        placements ??= { ...s, installations: [...s.installations], installationIdByCell: new Map(s.installationIdByCell),
          players: s.players.map(p => p.id === playerId ? { ...p, inventory: new Map(p.inventory) } : p) };
        if (placeInstallation(placements, playerId, c.cell, c.weaponId)) {
          const inventory = placements.players[playerId]!.inventory;
          inventory.set(c.weaponId, (inventory.get(c.weaponId) ?? 1) - 1);
          capacity = productionCapacity(placements, playerId);
        }
      }
      // Match the existing conservative reservation of support/mobilization requests. These
      // commands have their own additional checks at acceptance; reserving cannot overpromise IND.
      if (c.kind === 'TACTICAL_ACTION') industry = Math.max(0, industry - (c.action === 'recon' ? RECON_COST : AIR_SUPPORT_COST));
      if (c.kind === 'GROUND_OFFENSIVE') industry = Math.max(0, industry - 180);
      continue;
    }
    if (!row || slots >= MAX_BUILD_QUEUE_LENGTH) continue;
    const quote = quoteAtLoad(row, quantity, capacity, load, Boolean(s.tactical));
    if (!quote.valid || quote.totalCost > industry) continue;
    industry -= quote.totalCost;
    slots++;
    if (usesAssemblyCapacity(row)) load += quote.quantity;
    if (c.kind === 'COMMIT_DESIGN') designs.set(row.id, row);
    orders.push({ seq: c.seq, row, quote });
  }
  return { orders, industry, load, capacity };
}

/** Includes paused accepted orders, so splitting a large batch does not avoid congestion. */
export function quoteProduction(s: ReadonlySimState, playerId: number, row: WeaponSystem, quantity: number,
  includePending = true): ProductionQuote {
  const projection = includePending ? pendingProjection(s, playerId) :
    { load: queuedUnits(s, playerId), capacity: productionCapacity(s, playerId) };
  return quoteAtLoad(row, quantity, projection.capacity, projection.load, Boolean(s.tactical));
}

export function pendingProductionQuotes(s: ReadonlySimState, playerId: number): readonly PendingProductionQuote[] {
  return pendingProjection(s, playerId).orders;
}

export function availableIndustryAfterPending(s: ReadonlySimState, playerId: number): number {
  return pendingProjection(s, playerId).industry;
}
