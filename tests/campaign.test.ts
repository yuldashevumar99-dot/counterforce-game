import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CAMPAIGN_NATIONS, campaignAction, campaignStatus, createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { nextCommandSeq, pushCommand, step, drainCellDeltas } from '../src/sim/sim';
import { deriveWeaponSystem, isDesignError } from '../src/design/derive';
import { designIdForBuild } from '../src/design/commands';
import { distanceSqCells, isTracked } from '../src/sim/detection';
import { hashState } from '../src/sim/hash';
import { kmToCells } from '../src/sim/fixed';
import { allocateLaunchers } from '../src/sim/launchers';
import type { ComponentBuild, SimState, WorldMapData } from '../src/sim/types';

const root = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${root}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${root}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${root}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${root}/ocean.bin.gz`))).buffer),
};
function run(s: SimState, ticks: number): void {
  for (let i = 0; i < ticks; i++) { step(s); if (i % 20 === 0) drainCellDeltas(s); }
}
const build: ComponentBuild = { airframe: 'standard', propulsion: 'turbofan', warhead: 'he_unitary', guidance: 'tercom', signature: 'terrain_following' };

describe('standalone operation', () => {
  it('seats all seven nations on land with usable local forces and reachable objectives', () => {
    wireCampaignHooks();
    for (const nation of CAMPAIGN_NATIONS) {
      const c = createCampaign(map, nation.id, 'standard');
      expect(c.nationName).toBe(nation.name);
      expect(c.sim.players[1]?.cells.size).toBeGreaterThan(100);
      expect(c.sim.installations.filter(i => i.ownerId === 1)).toHaveLength(9);
      const launchers = c.sim.installations.filter(i => i.ownerId === 1 && i.type === 'SILO');
      expect(launchers).toHaveLength(2);
      const launcher = launchers[0];
      for (const target of c.sim.installations.filter(i => i.ownerId !== 1 && i.type === 'COMMAND')) {
        expect(distanceSqCells(launcher?.cell ?? 0, target.cell)).toBeLessThan(75 * 75);
      }
    }
  });

  it('recon spends industry, changes real tracking, and rejects orders during cooldown', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'standard');
    const s = c.sim;
    const cell = c.homeCell + 55;
    if (s.tactical) s.tactical.reconUntil[1] = 0;
    const entity = { ownerId: 2, xFp: (cell % 2048) * 65536, yFp: Math.floor(cell / 2048) * 65536,
      stealthFp: 0, domain: 'AIR' as const, altitudeBand: 'LOW' as const };
    expect(isTracked(s, 1, entity)).toBe(false);
    const before = s.players[1]?.industry ?? 0;
    expect(campaignAction(c, 'recon', cell).ok).toBe(true);
    step(s);
    expect(s.players[1]?.industry).toBe(before - 90 + (s.players[1]?.industryPerTick ?? 0));
    expect(isTracked(s, 1, entity)).toBe(true);
    expect(campaignAction(c, 'recon', cell).ok).toBe(false);
    expect(campaignStatus(c).reconSeconds).toBe(45);
  });

  it('reloads an empty finite magazine, bills supplies, and stops when the depot is destroyed', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'relaxed');
    const s = c.sim;
    const site = s.installations.find(i => i.ownerId === 1 && i.weaponId === 's400_triumf');
    const depot = s.installations.find(i => i.ownerId === 1 && i.type === 'RELOAD_DEPOT');
    if (!site || !depot) throw new Error('Missing start supply chain');
    site.interceptors = 0;
    run(s, 100);
    expect(site.interceptors).toBeGreaterThan(0);
    depot.hp = 0;
    const rounds = site.interceptors;
    run(s, 180);
    expect(site.interceptors).toBe(rounds);
  });

  it('stores custom blueprints via a command and pays for each produced unit', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'standard');
    const s = c.sim;
    const id = designIdForBuild(build);
    const row = deriveWeaponSystem(build, id);
    if (isDesignError(row)) throw new Error(row.message);
    const before = s.players[1]?.industry ?? 0;
    pushCommand(s, { kind: 'COMMIT_DESIGN', build, quantity: 2, playerId: 1, seq: nextCommandSeq(s) });
    step(s);
    expect(s.designs.has(id)).toBe(true);
    expect(s.players[1]?.industry).toBe(before - row.costInd * 2 + (s.players[1]?.industryPerTick ?? 0));
    run(s, row.buildTicks * 2);
    expect(s.players[1]?.inventory.get(id)).toBe(2);
  });

  it('air support must fly through defenses before it weakens local ground forces', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'relaxed');
    const s = c.sim;
    for (const i of s.installations) if (i.ownerId !== 1 && (i.type === 'SAM_SITE' || i.type === 'RELOAD_DEPOT')) i.hp = 0;
    const target = s.installations.find(i => i.ownerId === 2 && i.type === 'COMMAND');
    if (!target) throw new Error('Missing target');
    s.world.troopDensity[target.cell] = 600;
    expect(campaignAction(c, 'air', target.cell).ok).toBe(true);
    step(s);
    expect(s.munitions.some(m => m.active && m.munitionClass === 'AIRCRAFT')).toBe(true);
    expect(s.world.troopDensity[target.cell]).toBe(600);
    run(s, 220);
    expect(s.world.troopDensity[target.cell]).toBeLessThan(300);
    expect(s.tactical?.airZones.some(z => z.cell === target.cell)).toBe(true);
    expect(s.victory).toBeNull();
  });

  it('is deterministic with bot orders and has actual victory and defeat conditions', () => {
    wireCampaignHooks();
    const a = createCampaign(map, 'FRA', 'standard', 514);
    const b = createCampaign(map, 'FRA', 'standard', 514);
    run(a.sim, 1100);
    run(b.sim, 1100);
    expect(hashState(a.sim)).toBe(hashState(b.sim));
    expect(a.sim.engagements.length).toBeGreaterThan(0);
    for (const i of a.sim.installations) if (i.type === 'COMMAND' && i.ownerId !== 1) i.hp = 0;
    run(a.sim, 100);
    expect(campaignStatus(a).result?.won).toBe(true);
    const humanHq = b.sim.installations.find(i => i.type === 'COMMAND' && i.ownerId === 1);
    if (humanHq) humanHq.hp = 0;
    run(b.sim, 100);
    expect(campaignStatus(b).result?.won).toBe(false);
  });

  it('wins the operation using only paid production, recon and legitimate launch commands', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'standard', 903);
    const s = c.sim;
    const launcher = s.installations.find(i => i.ownerId === 1 && i.type === 'SILO');
    const targets = s.installations.filter(i => i.ownerId !== 1 && i.type === 'COMMAND');
    if (!launcher) throw new Error('No launcher');
    pushCommand(s, { kind: 'BUILD', weaponId: 'tomahawk_blk_v', quantity: 6, playerId: 1, seq: nextCommandSeq(s) });
    for (const target of targets) {
      campaignAction(c, 'recon', target.cell);
      for (const allocation of allocateLaunchers(s, 1, 'shahed_136', target.cell, 30)) for (let n = 0; n < allocation.quantity; n++) pushCommand(s, {
        kind: 'LAUNCH_MUNITION', weaponId: 'shahed_136', launcherInstallationId: allocation.launcherId,
        targetCell: target.cell, playerId: 1, seq: nextCommandSeq(s),
      });
    }
    run(s, 180);
    for (const target of targets) for (const allocation of allocateLaunchers(s, 1, 'tomahawk_blk_v', target.cell, 6)) for (let n = 0; n < allocation.quantity; n++) pushCommand(s, {
      kind: 'LAUNCH_MUNITION', weaponId: 'tomahawk_blk_v', launcherInstallationId: allocation.launcherId,
      targetCell: target.cell, playerId: 1, seq: nextCommandSeq(s),
    });
    run(s, 220);
    // Swarms exhaust defense but no longer chip a buried command core. Commit the initial heavy
    // penetrating reserve against any surviving HQ after assessing the cruise strike's damage.
    for (const target of targets.filter(t => t.hp > 0)) for (const allocation of allocateLaunchers(s, 1, 'iskander_m', target.cell, 2)) for (let n = 0; n < allocation.quantity; n++) pushCommand(s, {
      kind: 'LAUNCH_MUNITION', weaponId: 'iskander_m', launcherInstallationId: allocation.launcherId,
      targetCell: target.cell, playerId: 1, seq: nextCommandSeq(s),
    });
    run(s, 220);
    expect(campaignStatus(c).result?.won, `Remaining HQ HP: ${targets.map(t => t.hp).join(', ')}`).toBe(true);
    expect(s.tactical?.magazineDrained).toBe(true);
    expect(s.players[1]?.inventory.get('shahed_136') ?? 0).toBe(0);
  });

  it('launch range accepts the last reachable cell and rejects one beyond it without consuming inventory', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'standard');
    const s = c.sim;
    const launcher = s.installations.find(i => i.ownerId === 1 && i.type === 'SILO');
    const row = s.arsenal.get('shahed_136');
    if (!launcher || row?.archetype !== 'PROJECTILE') throw new Error('Missing loadout');
    const range = kmToCells(row.rangeKm);
    for (const offset of [range, range + 1]) pushCommand(s, {
      kind: 'LAUNCH_MUNITION', weaponId: row.id, targetCell: launcher.cell + offset,
      launcherInstallationId: launcher.id, playerId: 1, seq: nextCommandSeq(s),
    });
    step(s);
    expect(s.players[1]?.inventory.get(row.id)).toBe(59);
    expect(s.munitions.filter(m => m.active && m.ownerId === 1)).toHaveLength(1);
  });

  it('punishes an idle player with real bot strikes and a finished defeat', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'standard', 815);
    run(c.sim, 4801);
    expect(campaignStatus(c).result?.won).toBe(false);
    expect(c.sim.engagements.length).toBeGreaterThan(20);
    expect(c.sim.installations.some(i => i.ownerId === 1 && i.hp < i.maxHp)).toBe(true);
    console.info('[CAMPAIGN] idle outcome', c.sim.victory?.kind, 'tick', c.sim.tick,
      'engagements', c.sim.engagements.length, 'HQ HP', c.sim.installations[c.sim.tactical?.commandIds[1] ?? -1]?.hp);
  });

  it('denies the local support effect when an enemy battery intercepts the support aircraft', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'relaxed', 512);
    const s = c.sim;
    const target = s.installations.find(i => i.ownerId === 2 && i.type === 'COMMAND');
    if (!target) throw new Error('Missing target');
    const originalHp = target.hp;
    s.world.troopDensity[target.cell] = 600;
    expect(campaignAction(c, 'air', target.cell).ok).toBe(true);
    step(s);
    const aircraft = s.munitions.find(m => m.active && m.munitionClass === 'AIRCRAFT');
    expect(aircraft).toBeDefined();
    run(s, 220);
    expect(s.engagements.some(e => e.munitionId === aircraft?.id && e.hit)).toBe(true);
    expect(s.tactical?.airZones).toHaveLength(0);
    expect(target.hp).toBe(originalHp);
    expect(s.world.troopDensity[target.cell]).toBe(600);
    expect(s.tactical?.airReadyAt[1]).toBe(600);
  });

  it('protects friendly headquarters and troops when support is tasked overhead', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'relaxed', 935);
    const s = c.sim;
    const headquarters = s.installations.find(i => i.ownerId === 1 && i.type === 'COMMAND');
    if (!headquarters) throw new Error('Missing headquarters');
    const hp = headquarters.hp;
    s.world.troopDensity[headquarters.cell] = 600;
    expect(campaignAction(c, 'air', headquarters.cell).ok).toBe(true);
    run(s, 60);
    expect(s.tactical?.airZones.some(z => z.ownerId === 1 && z.cell === headquarters.cell)).toBe(true);
    expect(headquarters.hp).toBe(hp);
    expect(s.world.troopDensity[headquarters.cell]).toBe(600);
    expect(campaignStatus(c).result).toBeNull();
  });

  it('ends an otherwise surviving idle operation at the reinforcement deadline', () => {
    wireCampaignHooks();
    const c = createCampaign(map, 'FRA', 'relaxed', 224);
    // Isolate the deadline branch: delay AI strikes beyond the timer while all economies/fronts run.
    c.sim.tactical?.nextBotStrike.fill(6000);
    run(c.sim, 4801);
    expect(c.sim.victory?.kind).toBe('TIMEOUT');
    expect(c.sim.victory?.tick).toBe(4800);
    expect(campaignStatus(c).result?.won).toBe(false);
    expect(campaignStatus(c).result?.detail).toContain('reinforcements');
  });
});
