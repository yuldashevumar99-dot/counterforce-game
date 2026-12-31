import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { initializeOperationTempo, tickCampaignWithOperationTempo } from '../src/game/operation-tempo';
import { tickCampaignBots } from '../src/sim/ai/campaignBot';
import { hashState } from '../src/sim/hash';
import { drainCellDeltas, nextCommandSeq, pushCommand, step } from '../src/sim/sim';
import type { Command, SimState, WorldMapData } from '../src/sim/types';

const mapRoot = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${mapRoot}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${mapRoot}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${mapRoot}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${mapRoot}/ocean.bin.gz`))).buffer),
};
type Launch = Extract<Command, { kind: 'LAUNCH_MUNITION' }> & { queuedTick: number };

function advance(s: SimState, until: number): Launch[] {
  const launches: Launch[] = [];
  while (s.tick < until && !s.victory) {
    const tick = s.tick;
    step(s);
    for (const command of s.pendingCommands) {
      if (command.kind === 'LAUNCH_MUNITION' && command.playerId !== 1) launches.push({ ...command, queuedTick: tick });
    }
    if (s.tick % 20 === 0) drainCellDeltas(s);
  }
  return launches;
}

describe('Operation pressure cycle', () => {
  it('gives a preparation period, then a finite opening wave from both opponents before one minute', () => {
    wireCampaignHooks();
    const s = createCampaign(map, 'FRA', 'standard', 814).sim;
    expect(advance(s, 300)).toHaveLength(0);
    const opening = advance(s, 400);
    expect(opening.filter(c => c.playerId === 2)).toHaveLength(4);
    expect(opening.filter(c => c.playerId === 3)).toHaveLength(6);
    expect(new Set(opening.map(c => c.queuedTick))).toEqual(new Set([300, 335]));
    expect(opening.every(c => c.weaponId === 'shahed_136')).toBe(true);
    expect(s.players[2]!.inventory.get('shahed_136')).toBe(56);
    expect(s.players[3]!.inventory.get('shahed_136')).toBe(54);
    expect(s.tactical!.pendingBotFollowup[2]).toBe(-1);
  });

  it('creates a recovery gap and a coordinated main wave with real defense expenditure', () => {
    wireCampaignHooks();
    const s = createCampaign(map, 'FRA', 'standard', 814).sim;
    advance(s, 400);
    expect(advance(s, 800)).toHaveLength(0);
    const main = advance(s, 1200);
    const drones = main.filter(c => c.weaponId === 'shahed_136');
    expect(drones.filter(c => c.playerId === 2)).toHaveLength(10);
    expect(drones.filter(c => c.playerId === 3)).toHaveLength(16);
    expect(new Set(drones.map(c => c.queuedTick))).toEqual(new Set([800, 835]));
    expect(main.filter(c => c.weaponId === 'tomahawk_blk_v')).toHaveLength(4);
    expect(s.engagements.filter(e => s.installations[e.siteInstallationId]?.ownerId === 1).length).toBeGreaterThan(10);
    expect(s.players[1]!.inventory.get('sam_interceptor') ?? 0).toBeLessThan(40);
    expect(s.players[2]!.inventory.get('shahed_136')).toBe(46);
    expect(s.players[3]!.inventory.get('shahed_136')).toBe(38);
    expect(s.tactical!.nextBotStrike[2]).toBe(1450);
    expect(s.tactical!.nextBotStrike[3]).toBe(1485);
  });

  it('reserves already queued rounds and never grants ammunition', () => {
    wireCampaignHooks();
    const s = createCampaign(map, 'FRA', 'standard').sim;
    s.tick = 300;
    s.tactical!.nextBotStrike[3] = 999999;
    const p = s.players[2]!;
    p.inventory.set('shahed_136', 3);
    const launcher = s.installations.find(i => i.ownerId === 2 && i.type === 'SILO')!;
    const target = s.installations.find(i => i.ownerId === 1 && i.type === 'RELOAD_DEPOT')!;
    for (let n = 0; n < 2; n++) pushCommand(s, { kind: 'LAUNCH_MUNITION', playerId: 2,
      seq: nextCommandSeq(s), weaponId: 'shahed_136', launcherInstallationId: launcher.id, targetCell: target.cell });
    tickCampaignWithOperationTempo(s);
    expect(s.pendingCommands.filter(c => c.kind === 'LAUNCH_MUNITION' && c.playerId === 2)).toHaveLength(3);
    expect(p.inventory.get('shahed_136')).toBe(3);
    step(s);
    expect(p.inventory.get('shahed_136') ?? 0).toBe(0);
    expect(s.munitions.filter(m => m.active && m.ownerId === 2 && m.weaponId === 'shahed_136')).toHaveLength(3);
  });

  it('cannot launch without surviving command and launch infrastructure', () => {
    wireCampaignHooks();
    const s = createCampaign(map, 'FRA', 'standard').sim;
    s.tick = 400;
    for (const site of s.installations) {
      if ((site.ownerId === 2 && site.type === 'COMMAND') || (site.ownerId === 3 && site.type === 'SILO')) site.hp = 0;
    }
    tickCampaignWithOperationTempo(s);
    expect(s.pendingCommands.some(c => c.kind === 'LAUNCH_MUNITION')).toBe(false);
    expect(s.players[2]!.inventory.get('shahed_136')).toBe(60);
    expect(s.players[3]!.inventory.get('shahed_136')).toBe(60);
  });

  it('changes difficulty through preparation and pressure while remaining deterministic', () => {
    wireCampaignHooks();
    const easy = createCampaign(map, 'FRA', 'relaxed', 914).sim;
    const hard = createCampaign(map, 'FRA', 'hard', 914).sim;
    expect(easy.tactical!.nextBotStrike[2]).toBe(450);
    expect(hard.tactical!.nextBotStrike[2]).toBe(220);
    const a = createCampaign(map, 'FRA', 'standard', 914).sim;
    const b = createCampaign(map, 'FRA', 'standard', 914).sim;
    advance(a, 1700);
    advance(b, 850); advance(b, 1700);
    expect(hashState(a)).toBe(hashState(b));
  });

  it('passes Sovereignty through to the original bot without changing its timing or commands', () => {
    const a = createCampaign(map, 'FRA', 'standard', 71).sim;
    const b = createCampaign(map, 'FRA', 'standard', 71).sim;
    for (const s of [a, b]) {
      s.tactical = { ...s.tactical!, mode: 'sovereignty' };
      s.tick = 818;
      s.tactical.nextBotStrike[2] = 0;
      s.tactical.nextBotStrike[3] = 0;
    }
    const timing = Array.from(a.tactical!.nextBotStrike);
    initializeOperationTempo(a);
    expect(Array.from(a.tactical!.nextBotStrike)).toEqual(timing);
    tickCampaignWithOperationTempo(a);
    tickCampaignBots(b);
    expect(hashState(a)).toBe(hashState(b));
    expect(a.pendingCommands).toEqual(b.pendingCommands);
  });
});
