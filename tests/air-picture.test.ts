// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { createAirPictureStatus } from '../src/product/ui';
import { TICK_HZ } from '../src/sim/constants';
import type { EngagementEvent, Munition, SimState, WorldMapData } from '../src/sim/types';

const folder = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${folder}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${folder}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${folder}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${folder}/ocean.bin.gz`))).buffer),
};

function fixture(): SimState {
  wireCampaignHooks();
  return createCampaign(map, 'FRA', 'standard', 529).sim;
}

function contact(sim: SimState, slot = 0): Munition {
  const sensor = sim.installations.find(site => site.ownerId === 1 && site.type === 'SAM_SITE')!;
  const flight = sim.munitions[slot]!;
  Object.assign(flight, { active: true, ownerId: 2, xFp: (sensor.cell % 2048) * 65536,
    yFp: Math.floor(sensor.cell / 2048) * 65536, stealthFp: 0, altitudeBand: 'LOW', munitionClass: 'DRONE' });
  return flight;
}

describe('observed air picture', () => {
  it('does not read hostile target intent or count undetected and friendly flights', () => {
    const sim = fixture(), status = createAirPictureStatus();
    const observed = contact(sim);
    Object.defineProperty(observed, 'targetCell', { configurable: true, get() { throw new Error('Hidden intent must not be read'); } });
    const friendly = contact(sim, 1); friendly.ownerId = 1;
    const hidden = contact(sim, 2); hidden.xFp = 0; hidden.yFp = 0;
    const first = status(sim, 1);
    expect(first?.title).toBe('1 hostile track');
    expect(first?.detail).toBe('Tracks under observation · protect command and industry');
    hidden.targetCell = 12345; hidden.weaponId = 'secret'; hidden.speedCellsPerTickFp = 999999;
    expect(status(sim, 1)).toEqual(first);
    expect(JSON.stringify(first)).not.toMatch(/impact|engaging|\d+s/);
  });

  it('groups eight observed tracks without requiring knowledge of their targets', () => {
    const sim = fixture(), status = createAirPictureStatus();
    for (let slot = 0; slot < 8; slot++) contact(sim, slot);
    expect(status(sim, 1)?.title).toBe('Coordinated raid · 8 tracks');
    sim.munitions[7]!.active = false;
    expect(status(sim, 1)?.title).toBe('7 hostile tracks');
  });

  it('reports only recent actual engagements by own SAM sites', () => {
    const sim = fixture(), status = createAirPictureStatus();
    contact(sim); sim.tick = 100;
    const own = sim.installations.find(site => site.ownerId === 1 && site.type === 'SAM_SITE')!;
    const enemy = sim.installations.find(site => site.ownerId === 2 && site.type === 'SAM_SITE')!;
    const factory = sim.installations.find(site => site.ownerId === 1 && site.type === 'FACTORY')!;
    const event = (siteInstallationId: number, tick: number): EngagementEvent => ({ tick, siteInstallationId,
      munitionId: 0, hit: false, interceptorsLeft: 3, xFp: 0, yFp: 0 });
    sim.engagements.push(event(own.id, 100), event(own.id, 90), event(own.id, 60), event(own.id, 101), event(enemy.id, 100), event(factory.id, 100));
    expect(status(sim, 1)?.detail).toBe('2 defensive engagements · last 4s');
    sim.tick = 141;
    expect(status(sim, 1)?.detail).toBe('Tracks under observation · protect command and industry');
  });

  it('uses eight simulation seconds of recovery, including a frozen pause and reacquisition', () => {
    const sim = fixture(), status = createAirPictureStatus();
    const flight = contact(sim); status(sim, 1);
    sim.tick = 10; flight.active = false;
    const recovery = status(sim, 1);
    expect(recovery?.title).toBe('Air picture clear');
    for (let frame = 0; frame < 20; frame++) expect(status(sim, 1)).toEqual(recovery);
    sim.tick += 8 * TICK_HZ - 1;
    expect(status(sim, 1)).toEqual(recovery);
    sim.tick++;
    expect(status(sim, 1)).toBeNull();
    flight.active = true;
    expect(status(sim, 1)?.title).toBe('1 hostile track');
    flight.active = false; sim.tick++;
    expect(status(sim, 1)?.title).toBe('Air picture clear');
  });

  it('clears presentation memory on match change, menu, observer change and tick rewind', () => {
    const sim = fixture(), status = createAirPictureStatus();
    const raidThenClear = (): void => {
      const flight = contact(sim); sim.tick = 20; status(sim, 1);
      flight.active = false; sim.tick = 21;
      expect(status(sim, 1)?.title).toBe('Air picture clear');
    };
    raidThenClear(); expect(status(fixture(), 1)).toBeNull();
    raidThenClear(); expect(status(null, 1)).toBeNull(); expect(status(sim, 1)).toBeNull();
    raidThenClear(); expect(status(sim, 2)).toBeNull(); expect(status(sim, 1)).toBeNull();
    raidThenClear(); sim.tick = 0; expect(status(sim, 1)).toBeNull();
  });
});
