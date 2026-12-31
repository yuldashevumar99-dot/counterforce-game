import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { MapManifest } from '../src/data/map/types';
import { CAMPAIGN_NATIONS, createCampaign, groundOrder, groundStatus, stopGroundOrder, wireCampaignHooks } from '../src/game/campaign';
import { OWNER_MASK, TERRAIN_LAND_BIT, TERRAIN_MAGNITUDE_MASK } from '../src/sim/constants';
import { offensivePath } from '../src/sim/offensive';
import { neighbours4, setOwner } from '../src/sim/world';
import { drainCellDeltas, nextCommandSeq, pushCommand, simHooks, step } from '../src/sim/sim';
import { hashState } from '../src/sim/hash';
import type { SimState, WorldMapData } from '../src/sim/types';

const root = `${process.cwd()}/public/maps/world`;
const manifest = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8')) as MapManifest;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${root}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${root}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${root}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${root}/ocean.bin.gz`))).buffer),
};
function create(iso = 'FRA', seed = 613) {
  wireCampaignHooks();
  return createCampaign(map, iso, 'standard', seed, 'sovereignty', manifest);
}
function run(s: SimState, ticks: number) {
  for (let i = 0; i < ticks; i++) { step(s); if (i % 20 === 0) drainCellDeltas(s); }
}
function foreignBorder(s: SimState, owner = 1): number {
  const adjacent = new Int32Array(4);
  for (const cell of s.players[owner]?.borders.toSortedArray() ?? []) {
    const count = neighbours4(cell, adjacent);
    for (let i = 0; i < count; i++) {
      const next = adjacent[i] ?? 0;
      const word = (s.world.ownership[next] ?? 0) & OWNER_MASK;
      if (word !== owner && !!((s.world.terrain[next] ?? 0) & TERRAIN_LAND_BIT)) return next;
    }
  }
  throw new Error('No foreign border');
}

// The ground war is switched off in src/sim/ground.ts. The four skipped tests need troops that move.
describe('Sovereignty mode', () => {
  it('seeds all seven full countries exactly, with every base inside its owner country', () => {
    for (const nation of CAMPAIGN_NATIONS) {
      const c = create(nation.id);
      expect(c.mode).toBe('sovereignty');
      for (let owner = 1; owner < c.sim.players.length; owner++) {
        const countryId = c.sim.tactical?.countryIds[owner];
        const country = manifest.nations.find(n => n.id === countryId);
        expect(c.sim.players[owner]?.cells.size).toBe(country?.cells);
        const ownedCells = c.sim.players[owner]?.cells.toSortedArray() ?? [];
        expect(ownedCells.every(cell => map.nations[cell] === countryId)).toBe(true);
        for (const base of c.sim.installations.filter(i => i.ownerId === owner)) expect(map.nations[base.cell]).toBe(countryId);
      }
      expect(c.sim.players[1]?.inventory.get('sam_interceptor')).toBe(40);
    }
  }, 30000);

  it('owns national mountains while keeping bases and troop offensives off impassable terrain', () => {
    const country = manifest.nations.find(n => n.iso === 'FRA');
    const foreignCountry = manifest.nations.find(n => n.iso === 'DEU');
    if (!country || !foreignCountry) throw new Error('Missing test countries');
    const localMountain = country.spawnCell;
    const foreignMountain = foreignCountry.spawnCell;
    const terrain = map.terrain.slice();
    terrain[localMountain] = TERRAIN_LAND_BIT | TERRAIN_MAGNITUDE_MASK;
    terrain[foreignMountain] = TERRAIN_LAND_BIT | TERRAIN_MAGNITUDE_MASK;
    wireCampaignHooks();
    const c = createCampaign({ ...map, terrain }, 'FRA', 'standard', 613, 'sovereignty', manifest);
    expect((c.sim.world.ownership[localMountain] ?? 0) & OWNER_MASK).toBe(1);
    expect((c.sim.world.ownership[foreignMountain] ?? 0) & OWNER_MASK).toBe(2);
    expect(c.sim.players[1]?.cells.size).toBe(country.cells);
    expect(c.sim.world.troopDensity[localMountain]).toBe(0);
    expect(c.sim.installations.every(i => (terrain[i.cell] ?? 0) !== (TERRAIN_LAND_BIT | TERRAIN_MAGNITUDE_MASK))).toBe(true);
    const before = c.sim.players[1]?.industry;
    expect(groundOrder(c, foreignMountain).ok).toBe(false);
    expect(c.sim.pendingCommands).toHaveLength(0);
    expect(c.sim.players[1]?.industry).toBe(before);
  });

  it('keeps every border fixed during the opening when no offensive has been ordered', () => {
    const c = create();
    const counts = c.sim.players.map(p => p.cells.size);
    const ownership = c.sim.world.ownership.slice();
    run(c.sim, 500);
    expect(c.sim.players.map(p => p.cells.size)).toEqual(counts);
    expect(Buffer.from(c.sim.world.ownership.buffer).equals(Buffer.from(ownership.buffer))).toBe(true);
    expect(c.sim.tactical?.groundOrders.filter(Boolean)).toHaveLength(0);
  });

  it.skip('charges a command, captures adjacent foreign ground, and stops all further expansion when halted', () => {
    const c = create();
    const s = c.sim;
    const target = foreignBorder(s);
    const original = s.players[1]?.cells.size ?? 0;
    const industry = s.players[1]?.industry ?? 0;
    expect(groundOrder(c, target).ok).toBe(true);
    expect(s.players[1]?.industry).toBe(industry);
    step(s);
    expect((s.world.ownership[target] ?? 0) & OWNER_MASK).toBe(1);
    expect(s.players[1]?.cells.size).toBeGreaterThan(original);
    expect(s.tactical?.groundOrders[1]?.manpowerSpent).toBeGreaterThan(0);
    expect(s.players[1]?.industry).toBe(industry - 182 + (s.players[1]?.industryPerTick ?? 0));
    expect(stopGroundOrder(c).ok).toBe(true);
    step(s);
    const stoppedCount = s.players[1]?.cells.size;
    run(s, 100);
    expect(s.players[1]?.cells.size).toBe(stoppedCount);
    expect(groundStatus(c).active).toBe(false);
  });

  it.skip('routes a selected deep headquarters through connected land without capturing a third country', () => {
    const c = create();
    const s = c.sim;
    const target = s.installations[s.tactical?.commandIds[2] ?? -1];
    if (!target) throw new Error('Missing German headquarters');
    expect(groundOrder(c, target.cell).ok).toBe(true);
    run(s, 220);
    const order = s.tactical?.groundOrders[1];
    expect(order?.captured).toBeGreaterThan(1);
    expect(order?.path.slice(1).every(cell => map.nations[cell] === map.nations[target.cell])).toBe(true);
    for (let i = 1; i < (order?.path.length ?? 0); i++) {
      const a = order?.path[i - 1] ?? 0, b = order?.path[i] ?? 0;
      expect(Math.abs(a % 2048 - b % 2048) + Math.abs(Math.floor(a / 2048) - Math.floor(b / 2048))).toBe(1);
    }
  });

  it('rejects sea targets and overseas countries without charging resources', () => {
    const c = create('GBR');
    const before = c.sim.players[1]?.industry;
    expect(groundOrder(c, 0).ok).toBe(false);
    const frenchHQ = c.sim.installations[c.sim.tactical?.commandIds[3] ?? -1];
    if (!frenchHQ) throw new Error('Missing French headquarters');
    expect(offensivePath(c.sim, 1, frenchHQ.cell)).toBeNull();
    expect(groundOrder(c, frenchHQ.cell).ok).toBe(false);
    expect(c.sim.pendingCommands).toHaveLength(0);
    expect(c.sim.players[1]?.industry).toBe(before);
  });

  it('rejects queued duplicate orders and reserves previously queued production costs', () => {
    const c = create();
    const s = c.sim;
    const target = foreignBorder(s);
    pushCommand(s, { kind: 'BUILD', weaponId: 'tomahawk_blk_v', quantity: 6, playerId: 1, seq: nextCommandSeq(s) });
    expect(groundOrder(c, target).ok).toBe(false);
    s.pendingCommands.length = 0;
    expect(groundOrder(c, target).ok).toBe(true);
    expect(groundOrder(c, target).ok).toBe(false);
  });

  it.skip('halts an active rival offensive when its headquarters is destroyed', () => {
    const c = create();
    const s = c.sim;
    const target = c.homeCell;
    pushCommand(s, { kind: 'GROUND_OFFENSIVE', targetCell: target, playerId: 2, seq: nextCommandSeq(s) });
    step(s);
    expect(s.tactical?.groundOrders[2]?.active).toBe(true);
    const headquarters = s.installations[s.tactical?.commandIds[2] ?? -1];
    if (!headquarters) throw new Error('Missing German headquarters');
    headquarters.hp = 0;
    const captured = s.tactical?.groundOrders[2]?.captured;
    run(s, 20);
    expect(s.tactical?.groundOrders[2]?.active).toBe(false);
    expect(s.tactical?.groundOrders[2]?.captured).toBe(captured);
    expect(s.tactical?.groundOrders[2]?.reason).toMatch(/command was lost/);
  });

  it.skip('makes bots mobilize paid offensives after the opening, not passive territorial growth', () => {
    const c = create();
    const s = c.sim;
    if (!s.tactical) throw new Error('Missing campaign state');
    s.tactical.nextBotStrike.fill(99999);
    run(s, 1400);
    expect(s.tactical.groundOrders[2]).toBeNull();
    run(s, 100);
    const order = s.tactical.groundOrders[2];
    expect(order?.captured).toBeGreaterThan(0);
    expect(order?.industrySpent).toBeGreaterThan(180);
    expect(order?.manpowerSpent).toBeGreaterThan(0);
    expect(order?.startedTick).toBeGreaterThanOrEqual(1400);
  });

  it('scores the 30-minute deadline by gains and cannot award a defeated headquarters the win', () => {
    const c = create();
    const s = c.sim;
    expect(s.config.matchTickCap).toBe(18000);
    setOwner(s.world, s.players, foreignBorder(s, 2), 2);
    s.tick = s.config.matchTickCap;
    expect(simHooks.checkVictory(s)?.winnerPlayerId).toBe(2);
    const headquarters = s.installations[s.tactical?.commandIds[2] ?? -1];
    if (!headquarters) throw new Error('Missing German headquarters');
    headquarters.hp = 0;
    expect(simHooks.checkVictory(s)).toMatchObject({ kind: 'TIMEOUT', winnerPlayerId: 1 });
  });

  it('preserves determinism for paid ground orders and capped national economies', () => {
    const a = create('RUS', 146), b = create('RUS', 146);
    const target = foreignBorder(a.sim);
    groundOrder(a, target); groundOrder(b, target);
    run(a.sim, 300); run(b.sim, 300);
    expect(hashState(a.sim)).toBe(hashState(b.sim));
    expect(a.sim.players[1]?.industryPerTick).toBeLessThanOrEqual(8);
    expect(a.sim.players[1]?.manpowerPerTick).toBeLessThanOrEqual(60);
  }, 15000);
});
