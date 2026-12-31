import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createCampaign, wireCampaignHooks } from '@/game/campaign';
import { allocateLaunchers, availableReadyRounds, LAUNCHER_RELOAD_TICKS } from '@/sim/launchers';
import { nextCommandSeq, pushCommand, step } from '@/sim/sim';
import type { WorldMapData } from '@/sim/types';

const root = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${root}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${root}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${root}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${root}/ocean.bin.gz`))).buffer),
};

function run(sim: ReturnType<typeof createCampaign>['sim'], ticks: number): void {
  for (let index = 0; index < ticks; index++) step(sim);
}

describe('distributed launch batteries', () => {
  it('splits a compatible salvo over two ready batteries and preserves distinct origins', () => {
    wireCampaignHooks();
    const sim = createCampaign(map, 'FRA', 'standard', 121).sim;
    const target = sim.installations.find(inst => inst.ownerId === 2 && inst.type === 'COMMAND');
    if (!target) throw new Error('Missing opposing command center');

    const plan = allocateLaunchers(sim, 1, 'shahed_136', target.cell, 20);
    expect(plan).toHaveLength(2);
    expect(plan.map(allocation => allocation.quantity)).toEqual([10, 10]);
    expect(new Set(plan.map(allocation => allocation.launcherCell)).size).toBe(2);

    for (const allocation of plan) for (let round = 0; round < allocation.quantity; round++) pushCommand(sim, {
      kind: 'LAUNCH_MUNITION', playerId: 1, seq: nextCommandSeq(sim), weaponId: 'shahed_136',
      launcherInstallationId: allocation.launcherId, targetCell: target.cell,
    });
    step(sim);

    expect(sim.players[1]?.inventory.get('shahed_136')).toBe(40);
    expect(availableReadyRounds(sim, 1, 'shahed_136')).toBe(40);
    const origins = sim.munitions.filter(munition => munition.active && munition.ownerId === 1)
      .map(munition => `${Math.floor(munition.xFp / 65536)},${Math.floor(munition.yFp / 65536)}`);
    expect(new Set(origins).size).toBe(2);
  });

  it('loads new production into an empty ready cell without creating ammunition', () => {
    wireCampaignHooks();
    const sim = createCampaign(map, 'FRA', 'standard', 122).sim;
    const target = sim.installations.find(inst => inst.ownerId === 2 && inst.type === 'COMMAND');
    if (!target) throw new Error('Missing opposing command center');
    const plan = allocateLaunchers(sim, 1, 'shahed_136', target.cell, 60);
    for (const allocation of plan) for (let round = 0; round < allocation.quantity; round++) pushCommand(sim, {
      kind: 'LAUNCH_MUNITION', playerId: 1, seq: nextCommandSeq(sim), weaponId: 'shahed_136',
      launcherInstallationId: allocation.launcherId, targetCell: target.cell,
    });
    step(sim);
    expect(sim.players[1]?.inventory.get('shahed_136') ?? 0).toBe(0);
    expect(availableReadyRounds(sim, 1, 'shahed_136')).toBe(0);

    sim.players[1]?.inventory.set('shahed_136', 2);
    run(sim, LAUNCHER_RELOAD_TICKS + 1);
    expect(sim.players[1]?.inventory.get('shahed_136')).toBe(2);
    expect(availableReadyRounds(sim, 1, 'shahed_136')).toBe(2);
  });
});
