import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { deriveWeaponSystem, isDesignError } from '../src/design/derive';
import { resolveImpacts } from '../src/sim/damage';
import { installationProtection, structuralDamage, warheadProfile } from '../src/sim/hardening';
import { hashState } from '../src/sim/hash';
import { launchMunition, tickStrike } from '../src/sim/strike';
import type { ComponentBuild, Installation, ProjectileSystem, SimState, WorldMapData } from '../src/sim/types';

const dir = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${dir}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${dir}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/ocean.bin.gz`))).buffer),
};

function setup(seed = 731204) { wireCampaignHooks(); return createCampaign(map, 'FRA', 'relaxed', seed).sim; }
function projectile(s: SimState, id: string): ProjectileSystem {
  const row = s.arsenal.get(id);
  if (row?.archetype !== 'PROJECTILE') throw new Error('Expected projectile fixture');
  return row;
}
function site(s: SimState, type: Installation['type'], ownerId = 2): Installation {
  const target = s.installations.find(i => i.type === type && i.ownerId === ownerId);
  if (!target) throw new Error('Expected installation fixture');
  return target;
}
function directHits(s: SimState, row: ProjectileSystem, target: Installation, count = 1, ownerId = 1): void {
  const id = `${row.id}_direct_hit`;
  s.designs.set(id, { ...row, id, accuracy: 65536 });
  // Isolate hardening from detection, hit probability and magazines: every weapon reaches the cell.
  for (let n = 0; n < count; n++) expect(launchMunition(s, ownerId, id, target.cell, target.cell)).toBeGreaterThanOrEqual(0);
  tickStrike(s);
  resolveImpacts(s);
}
function design(partial: Partial<ComponentBuild>): ProjectileSystem {
  const row = deriveWeaponSystem({ airframe: 'standard', propulsion: 'turbofan', warhead: 'he_unitary', guidance: 'gps_ins', signature: 'none', ...partial });
  if (isDesignError(row)) throw new Error(row.message);
  return row;
}

describe('fictional campaign buried command hardening', () => {
  it('survives 1,000 direct Wisp hits and 1,000 direct decoy hits without chip damage', () => {
    const s = setup(), target = site(s, 'COMMAND');
    const lastDamaged = target.lastDamagedTick;
    s.world.troopDensity[target.cell] = 1000;
    directHits(s, projectile(s, 'shahed_136'), target, 1000);
    directHits(s, projectile(s, 'decoy'), target, 1000);
    expect(target.hp).toBe(target.maxHp);
    expect(target.lastDamagedTick).toBe(lastDamaged);
    expect(s.installationIdByCell.get(target.cell)).toBe(target.id);
    expect(s.world.troopDensity[target.cell]).toBe(0);
    expect(s.impacts).toHaveLength(256);
    expect(s.impactSeq).toBe(2000);
    expect(s.impacts.every(e => e.hit && e.structuralDamageHp === 0)).toBe(true);
  });

  it('drones still destroy exposed radar and damage its troops', () => {
    const s = setup(), target = site(s, 'RADAR');
    const count = Math.ceil(target.hp / 14);
    s.world.troopDensity[target.cell] = 100;
    directHits(s, projectile(s, 'shahed_136'), target, count);
    expect(target.hp).toBe(0);
    expect(s.installationIdByCell.has(target.cell)).toBe(false);
    expect(s.world.troopDensity[target.cell]).toBe(0);
    expect(s.impacts.reduce((sum, e) => sum + (e.structuralDamageHp ?? 0), 0)).toBe(target.maxHp);
  });

  it('uses penetrating payloads for HQ strikes and reports actual damage separately from blast yield', () => {
    const s = setup(), target = site(s, 'COMMAND');
    directHits(s, projectile(s, 'tomahawk_blk_v'), target);
    expect(target.hp).toBe(target.maxHp - 153);
    expect(s.impacts[0]).toMatchObject({ damageHp: 180, structuralDamageHp: 153, hit: true });
    directHits(s, projectile(s, 'iskander_m'), target, 4);
    expect(target.hp).toBe(0);
    expect(s.impacts.reduce((sum, e) => sum + (e.structuralDamageHp ?? 0), 0)).toBe(target.maxHp);
    expect(s.impacts.at(-1)?.structuralDamageHp).toBe(0); // already-destroyed target, not phantom HP
  });

  it('applies identical hardening when an AI owner attacks the player', () => {
    const s = setup(), target = site(s, 'COMMAND', 1);
    directHits(s, projectile(s, 'shahed_136'), target, 1000, 2);
    expect(target.hp).toBe(target.maxHp);
    directHits(s, projectile(s, 'iskander_m'), target, 1, 2);
    expect(target.hp).toBe(target.maxHp - 178);
  });

  it('preserves the custom payload and prevents airframe, speed or class from granting HE penetration', () => {
    const s = setup(), target = site(s, 'COMMAND');
    for (const row of [design({ airframe: 'compact' }), design({}), design({ airframe: 'heavy', propulsion: 'solid_rocket' }),
      design({ airframe: 'heavy', propulsion: 'boost_glide' })]) {
      expect(row.warheadEffect).toBe('blast');
      expect(warheadProfile(row).canDamageHardened).toBe(false);
      expect(structuralDamage(s, row, target)).toBe(0);
      directHits(s, row, target, 10);
    }
    expect(target.hp).toBe(target.maxHp);
    const penetrating = design({ warhead: 'penetrator' });
    expect(penetrating.warheadEffect).toBe('penetrator');
    expect(warheadProfile(penetrating).canDamageHardened).toBe(true);
    directHits(s, penetrating, target);
    expect(target.hp).toBe(target.maxHp - Math.floor(penetrating.damageHp * 0.85));
  });

  it('does not grant buried-target capability to a slow drone with a nominal penetrator', () => {
    const s = setup(), target = site(s, 'COMMAND');
    const slow = design({ propulsion: 'turbojet', warhead: 'penetrator' });
    expect(slow.munitionClass).toBe('DRONE');
    expect(slow.warheadEffect).toBe('penetrator');
    expect(warheadProfile(slow).canDamageHardened).toBe(false);
    directHits(s, slow, target, 1000);
    expect(target.hp).toBe(target.maxHp);
  });

  it('keeps ordinary surface-blast missiles ineffective against the core and helpful elsewhere', () => {
    const s = setup(), headquarters = site(s, 'COMMAND'), radar = site(s, 'RADAR');
    const ghost = projectile(s, 'ghost');
    expect(structuralDamage(s, ghost, headquarters)).toBe(0);
    expect(structuralDamage(s, ghost, radar)).toBe(150);
    expect(installationProtection(s, headquarters).kind).toBe('hardened');
    expect(installationProtection(s, radar).kind).toBe('surface');
  });

  it('preserves friendly air support protection and ground effects, while a hostile pass cannot destroy the core', () => {
    const s = setup(), friendly = site(s, 'COMMAND', 1), enemy = site(s, 'COMMAND');
    const support = projectile(s, 'air_support');
    s.world.troopDensity[friendly.cell] = 600;
    s.world.troopDensity[enemy.cell] = 600;
    directHits(s, support, friendly);
    directHits(s, support, enemy);
    expect(friendly.hp).toBe(friendly.maxHp);
    expect(s.world.troopDensity[friendly.cell]).toBe(600);
    expect(enemy.hp).toBe(enemy.maxHp);
    expect(s.world.troopDensity[enemy.cell]).toBeLessThan(600);
    expect(s.tactical?.airZones.some(z => z.cell === enemy.cell)).toBe(true);
    expect(s.impacts.every(e => e.structuralDamageHp === 0)).toBe(true);
  });

  it('preserves legacy non-tactical direct damage calibration', () => {
    const s = setup(), target = site(s, 'COMMAND');
    delete s.tactical;
    directHits(s, projectile(s, 'shahed_136'), target);
    expect(target.hp).toBe(target.maxHp - 14);
    expect(installationProtection(s, target).kind).toBe('surface');
  });

  it('is deterministic across damage, bounded impact events and installation removal', () => {
    const a = setup(732), b = setup(732);
    for (const s of [a, b]) {
      directHits(s, projectile(s, 'shahed_136'), site(s, 'COMMAND'), 1000);
      directHits(s, projectile(s, 'iskander_m'), site(s, 'COMMAND'), 4);
      directHits(s, projectile(s, 'ghost'), site(s, 'FACTORY'), 2);
    }
    expect(hashState(a)).toBe(hashState(b));
    expect(a.impacts).toEqual(b.impacts);
  });
});
