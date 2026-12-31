import { describe, expect, it } from 'vitest';
import { bandForProgress, flightProfile, flightProgressFp, remainingFlightDistanceFp, sampleFlightEnvelope } from '../src/sim/flight-profile';
import { flightGeometry } from '../src/render/flight-geometry';
import { createSim } from '../src/sim/sim';
import { GRID_CELLS, GRID_W, NAV_CELLS } from '../src/sim/constants';
import { launchMunition, tickStrike, drainArrivals, clearArrivals } from '../src/sim/strike';
import { CAMPAIGN_ARSENAL } from '../src/data/arsenal/campaign';
import { tickDefense } from '../src/sim/defense';

function simulation(arsenal = CAMPAIGN_ARSENAL) {
  return createSim({ seed: 18, map: { terrain: new Uint8Array(GRID_CELLS), nations: new Uint16Array(GRID_CELLS),
    nav: new Uint8Array(NAV_CELLS), oceanComponent: new Uint16Array(NAV_CELLS) },
    seats: [{ nationId: 'test', doctrine: 'STRIKE', isHuman: true, difficulty: 2 }], arsenal, matchTickCap: 10000 });
}

describe('class-specific flight envelopes and ground registration', () => {
  it('ballistic climbs, coasts without a motor plume, then descends to zero height', () => {
    const boost = sampleFlightEnvelope('BALLISTIC', .1), coast = sampleFlightEnvelope('BALLISTIC', .5), terminal = sampleFlightEnvelope('BALLISTIC', .95);
    expect(boost.slope).toBeGreaterThan(0); expect(boost.powered).toBe(true);
    expect(coast.height).toBe(1); expect(coast.slope).toBe(0); expect(coast.powered).toBe(false);
    expect(terminal.slope).toBeLessThan(0); expect(terminal.phase).toBe('DESCENT');
    expect(sampleFlightEnvelope('BALLISTIC', 1).height).toBe(0);
    expect(sampleFlightEnvelope('BALLISTIC', 0).height).toBe(0);
  });

  it('high-speed has a depressed envelope; cruise and drones are low and level', () => {
    const atMid = ['BALLISTIC', 'HYPERSONIC', 'CRUISE', 'DRONE'] as const;
    const heights = atMid.map(kind => sampleFlightEnvelope(kind, .5).height);
    expect(heights).toEqual([1, .38, .045, .025]);
    for (const kind of ['HYPERSONIC', 'CRUISE', 'DRONE'] as const) {
      expect(sampleFlightEnvelope(kind, .4).slope).toBe(0);
      expect(sampleFlightEnvelope(kind, 1).height).toBe(0);
    }
    expect(flightProfile('CRUISE').description).toContain('No terrain-routing');
  });

  it('respects the declared altitude ceiling instead of sending every ballistic or hypersonic into space', () => {
    for (const kind of ['BALLISTIC', 'HYPERSONIC'] as const) {
      expect(bandForProgress('HIGH', kind, 0)).toBe('MEDIUM');
      expect(bandForProgress('HIGH', kind, 32768)).toBe('HIGH');
      expect(bandForProgress('EXO', kind, 32768)).toBe('EXO');
      expect(bandForProgress('EXO', kind, 65536)).toBe('HIGH');
      expect(bandForProgress('LOW', kind, 32768)).toBe('LOW');
    }
    expect(bandForProgress('LOW', 'CRUISE', 32768)).toBe('LOW');
  });

  it('calculates sub-cell distance through the short map seam', () => {
    expect(remainingFlightDistanceFp({ xFp: 2047.75 * 65536, yFp: 100.5 * 65536, targetCell: 100 * GRID_W })).toBe(.75 * 65536);
    expect(remainingFlightDistanceFp({ xFp: 100.25 * 65536, yFp: 100.5 * 65536, targetCell: 100 * GRID_W + 100 })).toBe(.25 * 65536);
  });

  it('keeps each projectile on its authoritative track and registers terminal body exactly at the ground target', () => {
    const sim = simulation();
    for (const weapon of ['shahed_136', 'tomahawk_blk_v', 'iskander_m', 'kinzhal']) {
      const id = launchMunition(sim, 1, weapon, 100 * GRID_W + 2045, 100 * GRID_W + 12);
      const m = sim.munitions[id]!;
      let previous = 0, reached = false;
      for (let tick = 0; tick < 200; tick++) {
        tickStrike(sim); sim.tick++;
        const progress = flightProgressFp(m, sim.tick);
        expect(progress).toBeGreaterThanOrEqual(previous); previous = progress;
        expect(m.yFp).toBe(100.5 * 65536);
        expect(m.xFp).toBeGreaterThanOrEqual(0); expect(m.xFp).toBeLessThan(GRID_W * 65536);
        const before = JSON.stringify(m);
        for (const zoom of [.35, 3, 12]) {
          const geometry = flightGeometry(m, sim.tick, .9, zoom);
          expect(Number.isFinite(geometry.angle)).toBe(true);
          expect(geometry.height).toBeGreaterThanOrEqual(0); expect(geometry.height).toBeLessThanOrEqual(108);
        }
        expect(JSON.stringify(m)).toBe(before);
        if (drainArrivals(sim).includes(id)) {
          expect(m.xFp).toBe(12.5 * 65536);
          const terminal = flightGeometry(m, sim.tick, .9, 7);
          expect(terminal.height).toBe(0); expect(terminal.x).toBe(12.5); expect(terminal.y).toBe(100.5);
          m.active = false; clearArrivals(sim); reached = true; break;
        }
      }
      expect(reached).toBe(true);
    }
  });

  it('snapshots interceptor target identity before the munition pool slot can be reused', () => {
    const arsenal = new Map(CAMPAIGN_ARSENAL), row = arsenal.get('s400_triumf'), ballistic = arsenal.get('iskander_m');
    if (row?.archetype !== 'INTERCEPTOR_SITE' || ballistic?.archetype !== 'PROJECTILE') throw new Error('missing fixture rows');
    arsenal.set(row.id, { ...row, engagementsPerTick: 1, pkTable: { ...row.pkTable, BALLISTIC: 65536 } });
    arsenal.set(ballistic.id, { ...ballistic, speedCellsPerTick: 8192, stealth: 0 });
    const sim = simulation(arsenal), targetCell = 200 * GRID_W + 1050;
    sim.installations.push({ id: 0, type: 'SAM_SITE', weaponId: row.id, ownerId: 1, cell: 200 * GRID_W + 1004,
      hp: 100, maxHp: 100, interceptors: 24, magazine: 0, lastDamagedTick: -100, hostPlatformUnitId: -1 });
    const id = launchMunition(sim, 2, ballistic.id, 200 * GRID_W + 1000, targetCell);
    tickDefense(sim);
    expect(sim.engagements[0]?.hit).toBe(true);
    const snapshot = sim.engagements[0]?.trajectory;
    expect(snapshot?.munitionClass).toBe('BALLISTIC');
    expect(launchMunition(sim, 1, 'shahed_136', 210 * GRID_W + 1100, 210 * GRID_W + 1140)).toBe(id);
    expect(sim.munitions[id]?.munitionClass).toBe('DRONE');
    expect(snapshot?.munitionClass).toBe('BALLISTIC'); expect(snapshot?.targetCell).toBe(targetCell);
    expect(snapshot?.ownerId).toBe(2); expect(sim.installations[0]?.interceptors).toBe(23);
  });
});
