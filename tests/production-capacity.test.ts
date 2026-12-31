import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { deriveWeaponSystem, isDesignError } from '../src/design/derive';
import { designIdForBuild } from '../src/design/commands';
import { availableIndustry } from '../src/product/orders';
import { queueCompletionTicks } from '../src/product/build-panel';
import { tickEconomy } from '../src/sim/economy';
import { hashState } from '../src/sim/hash';
import { groundOrderReason } from '../src/sim/offensive';
import { placeInstallation } from '../src/sim/installations';
import { MAX_BUILD_QUEUE_LENGTH } from '../src/sim/constants';
import { MAX_PRODUCTION_BATCH, pendingProductionQuotes, productionCapacity, quoteProduction } from '../src/sim/production';
import { nextCommandSeq, pushCommand, step } from '../src/sim/sim';
import type { ComponentBuild, SimState, WeaponSystem, WorldMapData } from '../src/sim/types';

const dir = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${dir}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${dir}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/ocean.bin.gz`))).buffer),
};
const blueprint: ComponentBuild = { airframe: 'compact', propulsion: 'turbojet', warhead: 'he_unitary', guidance: 'inertial', signature: 'none' };

function fixture(): SimState {
  wireCampaignHooks();
  const s = createCampaign(map, 'FRA', 'standard', 771).sim;
  s.players[1]!.industry = 1000000;
  s.tactical!.nextBotStrike.fill(999999);
  return s;
}

function build(s: SimState, row: WeaponSystem, quantity: number): void {
  pushCommand(s, { kind: 'BUILD', playerId: 1, seq: nextCommandSeq(s), weaponId: row.id, quantity });
}

describe('campaign production capacity and locked batch quotes', () => {
  it('keeps normal small batches at base price/time, while thousand-unit overload raises both transparently', () => {
    const s = fixture(), row = s.arsenal.get('shahed_136')!;
    expect(productionCapacity(s, 1)).toBe(60);
    const normal = quoteProduction(s, 1, row, 20);
    expect(normal.totalCost).toBe(row.costInd * 20);
    expect(normal.unitTicks).toEqual(Array(20).fill(row.buildTicks));
    expect(normal.overloadedUnits).toBe(0);
    const bulk = quoteProduction(s, 1, row, 1000);
    expect(bulk.totalCost).toBeGreaterThan(bulk.baseCost);
    expect(bulk.workTicks).toBeGreaterThan(bulk.baseWorkTicks);
    expect(bulk.overloadedUnits).toBe(940);
    expect(bulk.surcharge).toBe(bulk.totalCost - bulk.baseCost);
    expect(bulk.maxCostPermille).toBe(3000);
    expect(bulk.maxTimePermille).toBe(4000);
    expect(bulk.unitTicks.at(-1)).toBe(row.buildTicks * 4);
    expect(bulk.unitTicks.every(Number.isInteger)).toBe(true);
  });

  it('splitting paused batches preserves total cost and the per-unit schedule and cannot double-spend', () => {
    const s = fixture(), row = s.arsenal.get('shahed_136')!, p = s.players[1]!;
    const bulk = quoteProduction(s, 1, row, 200);
    let quotedCost = 0;
    const units: number[] = [];
    for (let i = 0; i < 10; i++) {
      const quote = quoteProduction(s, 1, row, 20);
      quotedCost += quote.totalCost;
      units.push(...quote.unitTicks);
      build(s, row, 20);
    }
    expect(quotedCost).toBe(bulk.totalCost);
    expect(units).toEqual(bulk.unitTicks);
    const pending = pendingProductionQuotes(s, 1);
    expect(pending.reduce((n, e) => n + e.quote.totalCost, 0)).toBe(bulk.totalCost);
    const before = p.industry;
    expect(availableIndustry(s)).toBe(before - bulk.totalCost);
    expect(p.buildQueue).toHaveLength(0);
    step(s);
    expect(before + p.industryPerTick - p.industry).toBe(bulk.totalCost);
    expect(p.buildQueue.flatMap(o => o.unitTicks ?? [])).toEqual(bulk.unitTicks);
    expect(availableIndustry(s)).toBe(p.industry);
    const following = quoteProduction(s, 1, row, 20);
    expect(following.queuedUnits).toBe(200);
    expect(following.surcharge).toBeGreaterThan(0);
  });

  it('combines missile and ammunition pressure, but construction remains base price and does not consume capacity', () => {
    const s = fixture(), drone = s.arsenal.get('shahed_136')!, ammo = s.arsenal.get('sam_interceptor')!;
    build(s, drone, productionCapacity(s, 1));
    expect(quoteProduction(s, 1, ammo, 20).surcharge).toBeGreaterThan(0);
    for (const id of ['factory', 's400_triumf', 'reload_depot']) {
      const row = s.arsenal.get(id)!, quote = quoteProduction(s, 1, row, 1);
      expect(quote.totalCost).toBe(row.costInd);
      expect(quote.unitTicks).toEqual([row.buildTicks]);
      build(s, row, 1);
    }
    expect(quoteProduction(s, 1, drone, 1).queuedUnits).toBe(60);
  });

  it('surviving factory health raises capacity for future quotes without repricing work already accepted', () => {
    const s = fixture(), row = s.arsenal.get('shahed_136')!, p = s.players[1]!;
    const factory = s.installations.find(i => i.ownerId === 1 && i.type === 'FACTORY')!;
    const full = quoteProduction(s, 1, row, 100);
    factory.hp = Math.floor(factory.maxHp / 2);
    expect(productionCapacity(s, 1)).toBe(50);
    expect(quoteProduction(s, 1, row, 100).totalCost).toBeGreaterThan(full.totalCost);
    factory.hp = 0;
    expect(productionCapacity(s, 1)).toBe(40);
    const damaged = quoteProduction(s, 1, row, 100);
    build(s, row, 100);
    step(s);
    const accepted = p.buildQueue[0]!;
    expect(accepted.unitTicks).toEqual(damaged.unitTicks);
    factory.hp = factory.maxHp;
    expect(accepted.unitTicks).toEqual(damaged.unitTicks);
    const queued = quoteProduction(s, 1, row, 40);
    s.installations.push({ ...factory, id: s.installations.length });
    expect(productionCapacity(s, 1)).toBe(80);
    expect(quoteProduction(s, 1, row, 40).totalCost).toBeLessThan(queued.totalCost);
  });

  it('releases capacity as units finish, not when stocked ammunition is fired, and executes locked later-unit work', () => {
    const s = fixture(), p = s.players[1]!, row = s.arsenal.get('shahed_136')!;
    const beforeStock = p.inventory.get(row.id) ?? 0;
    const quote = quoteProduction(s, 1, row, 70);
    build(s, row, 70);
    step(s);
    const order = p.buildQueue[0]!;
    let elapsed = 0;
    while (order.quantity > 10 && elapsed++ < 2000) tickEconomy(s);
    expect(order.quantity).toBe(10);
    expect(order.unitIndex).toBe(60);
    expect(order.unitTicks?.[order.unitIndex!]).toBe(Math.ceil(row.buildTicks * 1.5));
    expect(quoteProduction(s, 1, row, 20).surcharge).toBe(0);
    while (p.buildQueue.length && elapsed++ < 4000) tickEconomy(s);
    expect(p.buildQueue).toHaveLength(0);
    expect(p.inventory.get(row.id)).toBe(beforeStock + 70);
    expect(quoteProduction(s, 1, row, 70)).toEqual(quote);
  });

  it('reserves custom orders and can project an immediately following BUILD of the newly saved design', () => {
    const s = fixture(), p = s.players[1]!, drone = s.arsenal.get('shahed_136')!;
    const derived = deriveWeaponSystem(blueprint, designIdForBuild(blueprint));
    if (isDesignError(derived)) throw new Error('Invalid fixture design');
    build(s, drone, 60);
    const custom = quoteProduction(s, 1, derived, 20);
    expect(custom.surcharge).toBeGreaterThan(0);
    pushCommand(s, { kind: 'COMMIT_DESIGN', build: blueprint, quantity: 20, playerId: 1, seq: nextCommandSeq(s) });
    const repeat = quoteProduction(s, 1, derived, 20);
    build(s, derived, 20);
    const pending = pendingProductionQuotes(s, 1);
    expect(pending).toHaveLength(3);
    expect(pending[1]?.quote).toEqual(custom);
    expect(pending[2]?.quote).toEqual(repeat);
    const before = p.industry, reserved = before - availableIndustry(s);
    expect(s.designs.has(derived.id)).toBe(false);
    step(s);
    expect(before + p.industryPerTick - p.industry).toBe(reserved);
    expect(s.designs.has(derived.id)).toBe(true);
    expect(p.buildQueue[1]?.unitTicks).toEqual(custom.unitTicks);
    expect(p.buildQueue[2]?.unitTicks).toEqual(repeat.unitTicks);
  });

  it('rejects oversize/non-integer orders, preserves queue bounds, and avoids reserving refused builds', () => {
    const s = fixture(), p = s.players[1]!, row = s.arsenal.get('shahed_136')!;
    for (const quantity of [0, -1, 1.5, NaN, Infinity, MAX_PRODUCTION_BATCH + 1]) {
      expect(quoteProduction(s, 1, row, quantity).valid).toBe(false);
      build(s, row, quantity);
    }
    p.industry = row.costInd;
    build(s, row, 20);
    expect(pendingProductionQuotes(s, 1)).toHaveLength(0);
    expect(availableIndustry(s)).toBe(row.costInd);
    step(s);
    expect(p.buildQueue).toHaveLength(0);
    p.industry = 1000000;
    for (let i = 0; i < MAX_BUILD_QUEUE_LENGTH + 5; i++) build(s, row, 1);
    expect(pendingProductionQuotes(s, 1)).toHaveLength(MAX_BUILD_QUEUE_LENGTH);
    step(s);
    expect(p.buildQueue).toHaveLength(MAX_BUILD_QUEUE_LENGTH);
  });

  it('preserves legacy non-campaign prices and schedules even for large batches', () => {
    const s = fixture(), row = s.arsenal.get('shahed_136')!;
    delete s.tactical;
    const quote = quoteProduction(s, 1, row, 1000);
    expect(quote.totalCost).toBe(row.costInd * 1000);
    expect(quote.workTicks).toBe(row.buildTicks * 1000);
    expect(quote.surcharge).toBe(0);
  });

  it('cannot promise mobilization funds already reserved by an overloaded paused production order', () => {
    const s = fixture(), row = s.arsenal.get('shahed_136')!, p = s.players[1]!;
    s.tactical = { ...s.tactical!, mode: 'sovereignty' };
    const enemy = s.installations.find(i => i.ownerId === 2 && i.type === 'COMMAND')!;
    const quote = quoteProduction(s, 1, row, 100);
    p.industry = quote.totalCost + 179;
    expect(p.industry - quote.baseCost).toBeGreaterThanOrEqual(180);
    build(s, row, 100);
    const actualIndustry = p.industry;
    expect(availableIndustry(s)).toBe(179);
    expect(groundOrderReason(s, 1, enemy.cell)).toBe('Mobilization requires 180 industry.');
    expect(p.industry).toBe(actualIndustry);
    p.industry++;
    expect(groundOrderReason(s, 1, enemy.cell)).toBeNull();
  });

  it.each([1, 2])('predicts exact mixed-tier FIFO completions with a partly built later unit at throughput %i', throughput => {
    const s = fixture(), p = s.players[1]!, template = s.arsenal.get('shahed_136')!;
    const row = { ...template, id: 'capacity_eta', buildTicks: 6 };
    s.designs.set(row.id, row);
    build(s, row, 100);
    build(s, row, 20);
    step(s);
    const orders = [...p.buildQueue], first = orders[0]!;
    let guard = 0;
    while ((first.unitIndex ?? 0) < 59 && guard++ < 1000) tickEconomy(s);
    expect(first.unitIndex).toBe(59);
    expect(first.ticksRemaining).toBeLessThan(first.unitTicks![59]!);
    expect(first.unitTicks![60]).toBeGreaterThan(first.unitTicks![59]!);
    if (throughput === 1) for (const inst of s.installations) {
      if (inst.ownerId === 1 && inst.type === 'COMMAND') inst.hp = 0;
    }
    const prediction = queueCompletionTicks(orders.map(order => ({ system: row, quantity: order.quantity,
      ticks: order.ticksRemaining, unitTicks: order.unitTicks ?? [], unitIndex: order.unitIndex ?? 0 })), throughput);
    const actual = orders.map(() => -1);
    for (let elapsed = 1; actual.includes(-1) && elapsed < 2000; elapsed++) {
      tickEconomy(s);
      orders.forEach((order, index) => { if (actual[index] === -1 && !p.buildQueue.includes(order)) actual[index] = elapsed; });
    }
    expect(actual.every(t => t > 0)).toBe(true);
    expect(prediction).toEqual(actual);
  });

  it('projects valid pending factory placements in command order without changing live installations or inventory', () => {
    const s = fixture(), p = s.players[1]!, row = s.arsenal.get('shahed_136')!;
    p.inventory.set('factory', 1);
    const placementCheck: SimState = { ...s, installations: [...s.installations],
      installationIdByCell: new Map(s.installationIdByCell), players: s.players.map(player => ({ ...player, inventory: new Map(player.inventory) })) };
    const cell = [...p.cells.toSortedArray()].find(candidate => placeInstallation(placementCheck, 1, candidate, 'factory'));
    if (cell === undefined) throw new Error('Missing free factory cell');
    const before = quoteProduction(s, 1, row, 80);
    pushCommand(s, { kind: 'PLACE_INSTALLATION', playerId: 1, seq: nextCommandSeq(s), weaponId: 'factory', cell });
    const quoted = quoteProduction(s, 1, row, 80);
    expect(quoted.capacity).toBe(80);
    expect(quoted.surcharge).toBe(0);
    expect(quoted.totalCost).toBeLessThan(before.totalCost);
    build(s, row, 80);
    // A duplicate cell/empty-stock placement must not add a second phantom factory.
    pushCommand(s, { kind: 'PLACE_INSTALLATION', playerId: 1, seq: nextCommandSeq(s), weaponId: 'factory', cell });
    const original = hashState(s), industry = p.industry;
    expect(pendingProductionQuotes(s, 1)[0]?.quote).toEqual(quoted);
    expect(quoteProduction(s, 1, row, 1).capacity).toBe(80);
    expect(productionCapacity(s, 1)).toBe(60);
    expect(p.inventory.get('factory')).toBe(1);
    expect(hashState(s)).toBe(original);
    step(s);
    expect(productionCapacity(s, 1)).toBe(80);
    expect(industry + p.industryPerTick - p.industry).toBe(quoted.totalCost);
    expect(p.buildQueue[0]?.unitTicks).toEqual(quoted.unitTicks);
    expect(p.inventory.get('factory') ?? 0).toBe(0);
  });

  it('is read-only and deterministic across arrival order, including quote-locked work in the state hash', () => {
    const a = fixture(), b = fixture(), row = a.arsenal.get('shahed_136')!;
    for (const s of [a, b]) for (let seq = 0; seq < 4; seq++) {
      pushCommand(s, { kind: 'BUILD', weaponId: row.id, quantity: 40, playerId: 1, seq });
    }
    b.pendingCommands.reverse();
    const before = hashState(a);
    expect(pendingProductionQuotes(a, 1)).toEqual(pendingProductionQuotes(b, 1));
    expect(quoteProduction(a, 1, row, 20)).toEqual(quoteProduction(b, 1, row, 20));
    expect(hashState(a)).toBe(before);
    for (let i = 0; i < 20; i++) { step(a); step(b); }
    expect(hashState(a)).toBe(hashState(b));
    const order = b.players[1]!.buildQueue[0]!;
    b.players[1]!.buildQueue[0] = { ...order, unitTicks: [...(order.unitTicks ?? []), 99] };
    expect(hashState(a)).not.toBe(hashState(b));
  });
});
