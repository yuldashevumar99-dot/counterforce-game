import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { nextCommandSeq, pushCommand, step, drainCellDeltas } from '../src/sim/sim';
import { samSupplyStatus, siteSupplyStatus, SAM_AMMO_ID } from '../src/sim/supply';
import { launchMunition } from '../src/sim/strike';
import { placeInstallation } from '../src/sim/installations';
import type { ProjectileSystem, SimState, WorldMapData } from '../src/sim/types';

const dir = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${dir}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${dir}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/ocean.bin.gz`))).buffer),
};
function setup() { wireCampaignHooks(); return createCampaign(map, 'FRA', 'relaxed'); }
function run(s: SimState, ticks: number) { for (let n = 0; n < ticks; n++) { step(s); drainCellDeltas(s); } }

describe('SAM ammunition supply chain', () => {
  it('never deploys installations on owned but impassable national terrain', () => {
    const { sim, homeCell } = setup();
    const cell = homeCell + 50;
    sim.world.ownership[cell] = 1; sim.world.terrain[cell] = 128 | 31;
    const held = sim.players[1]!.inventory.get('radar');
    expect(placeInstallation(sim, 1, cell, 'radar')).toBe(false);
    expect(sim.players[1]!.inventory.get('radar')).toBe(held);
    expect(sim.installationIdByCell.has(cell)).toBe(false);
  });

  it('depot coverage and transfers agree across the wrapped world seam', () => {
    const { sim } = setup();
    const site = sim.installations.find(i => i.ownerId === 1 && i.type === 'SAM_SITE')!;
    const depot = sim.installations.find(i => i.ownerId === 1 && i.type === 'RELOAD_DEPOT')!;
    depot.cell = 500 * 2048 + 2047; site.cell = 500 * 2048 + 1;
    site.interceptors = 0; sim.players[1]!.inventory.set(SAM_AMMO_ID, 1);
    expect(siteSupplyStatus(sim, site).covered).toBe(true);
    run(sim, 100);
    expect(site.interceptors).toBe(1);
    expect(sim.players[1]!.inventory.get(SAM_AMMO_ID)).toBe(0);
  });

  it('produces actual interceptor inventory through a paid timed build order', () => {
    const { sim } = setup(); const player = sim.players[1]!;
    const initial = player.inventory.get(SAM_AMMO_ID) ?? 0;
    expect(initial).toBe(40);
    const industry = player.industry;
    pushCommand(sim, { kind: 'BUILD', playerId: 1, seq: nextCommandSeq(sim), weaponId: SAM_AMMO_ID, quantity: 12 });
    expect(samSupplyStatus(sim).queued).toBe(12);
    step(sim);
    expect(player.industry).toBe(industry - 48 + player.industryPerTick);
    expect(player.inventory.get(SAM_AMMO_ID)).toBe(initial);
    run(sim, 40);
    expect(player.inventory.get(SAM_AMMO_ID)).toBe(initial + 12);
    expect(samSupplyStatus(sim).queued).toBe(0);
  });

  it('a depot consumes reserves exactly once per reload, then stops when they run out', () => {
    const { sim } = setup(); const player = sim.players[1]!;
    const site = sim.installations.find(i => i.ownerId === 1 && i.type === 'SAM_SITE')!;
    site.interceptors = 0; player.inventory.set(SAM_AMMO_ID, 2);
    expect(siteSupplyStatus(sim, site).covered).toBe(true);
    run(sim, 200);
    expect(site.interceptors).toBe(2);
    expect(player.inventory.get(SAM_AMMO_ID)).toBe(0);
    run(sim, 180);
    expect(site.interceptors).toBe(2);
    expect(siteSupplyStatus(sim, site).status).toMatch(/reserve empty/i);
  });

  it('ammo cannot reach sites without a living in-range depot', () => {
    const { sim } = setup();
    const site = sim.installations.find(i => i.ownerId === 1 && i.type === 'SAM_SITE')!;
    site.interceptors = 0;
    for (const i of sim.installations) if (i.ownerId === 1 && i.type === 'RELOAD_DEPOT') i.hp = 0;
    run(sim, 200);
    expect(site.interceptors).toBe(0);
    expect(sim.players[1]!.inventory.get(SAM_AMMO_ID)).toBe(40);
    expect(siteSupplyStatus(sim, site).status).toMatch(/no depot/i);
  });

  it('reserve ammunition cannot be placed as a building or launched as an offensive missile', () => {
    const { sim } = setup();
    const silo = sim.installations.find(i => i.ownerId === 1 && i.type === 'SILO')!;
    const target = sim.installations.find(i => i.ownerId === 2 && i.type === 'COMMAND')!;
    pushCommand(sim, { kind: 'LAUNCH_MUNITION', playerId: 1, seq: nextCommandSeq(sim), weaponId: SAM_AMMO_ID,
      launcherInstallationId: silo.id, targetCell: target.cell });
    pushCommand(sim, { kind: 'PLACE_INSTALLATION', playerId: 1, seq: nextCommandSeq(sim), weaponId: SAM_AMMO_ID, cell: silo.cell + 1 });
    step(sim);
    expect(sim.munitions.some(m => m.active && m.weaponId === SAM_AMMO_ID)).toBe(false);
    expect(sim.installations.some(i => i.weaponId === SAM_AMMO_ID)).toBe(false);
    expect(sim.players[1]!.inventory.get(SAM_AMMO_ID)).toBe(40);
  });
});

describe('authoritative explosion events', () => {
  it('emits a nonfatal impact at the struck location, not only on destruction', () => {
    const { sim } = setup();
    for (const i of sim.installations) if (i.type === 'SAM_SITE') i.interceptors = 0;
    // An exposed installation isolates event semantics from the campaign's buried-HQ protection.
    const target = sim.installations.find(i => i.ownerId === 2 && i.type === 'FACTORY')!;
    const original = sim.arsenal.get('tomahawk_blk_v') as ProjectileSystem;
    sim.designs.set('impact_fixture', { ...original, id: 'impact_fixture', damageHp: 20, accuracy: 65536 });
    launchMunition(sim, 1, 'impact_fixture', target.cell - 1, target.cell);
    run(sim, 6);
    expect(target.hp).toBe(target.maxHp - 20);
    expect(sim.impacts).toHaveLength(1);
    expect(sim.impacts[0]).toMatchObject({ id: 1, cell: target.cell, ownerId: 1, damageHp: 20, structuralDamageHp: 20, hit: true });
  });

  it('marks a harmless near miss separately and does not damage the selected building', () => {
    const { sim } = setup();
    for (const i of sim.installations) if (i.type === 'SAM_SITE') i.interceptors = 0;
    const target = sim.installations.find(i => i.ownerId === 2 && i.type === 'COMMAND')!;
    const original = sim.arsenal.get('tomahawk_blk_v') as ProjectileSystem;
    sim.designs.set('miss_fixture', { ...original, id: 'miss_fixture', accuracy: 0 });
    launchMunition(sim, 1, 'miss_fixture', target.cell - 1, target.cell);
    run(sim, 6);
    expect(target.hp).toBe(target.maxHp);
    expect(sim.impacts[0]).toMatchObject({ hit: false, ownerId: 1 });
    expect(sim.impacts[0]!.cell).not.toBe(target.cell);
  });
});
