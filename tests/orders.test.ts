import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { availableIndustry, availableStock, previewOrder, queueHasRoom } from '../src/product/orders';
import { nextCommandSeq, pushCommand } from '../src/sim/sim';
import { MAX_BUILD_QUEUE_LENGTH } from '../src/sim/constants';
import type { WorldMapData } from '../src/sim/types';

const dir = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${dir}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${dir}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/ocean.bin.gz`))).buffer),
};

describe('honest order previews', () => {
  it('reserves pending industry without mutating actual resources before the tick', () => {
    wireCampaignHooks();
    const { sim } = createCampaign(map, 'FRA', 'standard');
    const before = sim.players[1]?.industry ?? 0;
    const cost = sim.arsenal.get('tomahawk_blk_v')?.costInd ?? 0;
    pushCommand(sim, { kind: 'BUILD', weaponId: 'tomahawk_blk_v', quantity: 5, playerId: 1, seq: nextCommandSeq(sim) });
    pushCommand(sim, { kind: 'TACTICAL_ACTION', action: 'recon', targetCell: 500000, playerId: 1, seq: nextCommandSeq(sim) });
    expect(availableIndustry(sim)).toBe(before - cost * 5 - 90);
    expect(sim.players[1]?.industry).toBe(before);
  });

  it('reserves salvos and rejects a preview that would overpromise inventory', () => {
    wireCampaignHooks();
    const { sim } = createCampaign(map, 'FRA', 'standard');
    const silo = sim.installations.find(i => i.type === 'SILO' && i.ownerId === 1);
    const hq = sim.installations.find(i => i.type === 'COMMAND' && i.ownerId === 2);
    const weapon = sim.arsenal.get('shahed_136');
    if (!silo || !hq || weapon?.archetype !== 'PROJECTILE') throw new Error('Missing starting forces');
    for (let i = 0; i < 40; i++) pushCommand(sim, { kind: 'LAUNCH_MUNITION', weaponId: weapon.id,
      launcherInstallationId: silo.id, targetCell: hq.cell, playerId: 1, seq: nextCommandSeq(sim) });
    expect(availableStock(sim, weapon.id)).toBe(20);
    expect(previewOrder(sim, weapon, hq, 40, sim.installations).valid).toBe(false);
    expect(previewOrder(sim, weapon, hq, 20, sim.installations).valid).toBe(true);
    expect(sim.players[1]?.inventory.get(weapon.id)).toBe(60);
  });

  it('counts pending production toward the queue limit', () => {
    wireCampaignHooks();
    const { sim } = createCampaign(map, 'FRA', 'standard');
    for (let i = 0; i < MAX_BUILD_QUEUE_LENGTH; i++) pushCommand(sim, { kind: 'BUILD', weaponId: 'shahed_136',
      quantity: 1, playerId: 1, seq: nextCommandSeq(sim) });
    expect(queueHasRoom(sim)).toBe(false);
  });
});
