import { tickCampaignBots } from '@/sim/ai/campaignBot';
import { distanceSqCells } from '@/sim/detection';
import { FP_ONE } from '@/sim/fixed';
import { availableIndustryAfterPending } from '@/sim/production';
import { nextCommandSeq, pushCommand } from '@/sim/sim';
import { allocateLaunchers } from '@/sim/launchers';
import { RECON_COST, tacticalActionReason } from '@/sim/tactical';
import type { Installation, Player, SimState } from '@/sim/types';

interface Tempo {
  opening: number;
  main: number;
  interval: number;
  quantities: readonly [readonly [number, number], readonly [number, number], readonly [number, number]];
}

// Authored game seconds at 10 Hz, not operational predictions or real equipment performance.
function tempo(difficulty: number): Tempo {
  if (difficulty === 0) return { opening: 450, main: 1050, interval: 850, quantities: [[2, 3], [6, 8], [8, 12]] };
  if (difficulty === 4) return { opening: 220, main: 650, interval: 500, quantities: [[6, 8], [12, 18], [16, 24]] };
  return { opening: 300, main: 800, interval: 650, quantities: [[4, 6], [10, 16], [12, 20]] };
}

const formationOffset = (playerId: number): number => Math.max(0, playerId - 2) * 35;

export function initializeOperationTempo(s: SimState): void {
  if (s.tactical?.mode !== 'operation') return;
  for (const p of s.players) {
    if (p.id < 2 || p.isHuman) continue;
    s.tactical.nextBotStrike[p.id] = tempo(p.difficulty).opening + formationOffset(p.id);
  }
}

function targetFor(s: SimState, p: Player): Installation | undefined {
  // A remembered site is a legitimate target. Hidden live health does not improve the assessment.
  const priorities: Installation['type'][] = s.tick < 1700 ?
    ['RELOAD_DEPOT', 'FACTORY', 'SILO', 'SAM_SITE', 'COMMAND'] :
    ['COMMAND', 'RELOAD_DEPOT', 'SILO', 'FACTORY', 'SAM_SITE'];
  return (s.tactical?.known[p.id] ?? []).filter(i => i && i.hp > 0 && i.ownerId === 1).sort((a, b) => {
    const rank = (i: Installation): number => { const index = priorities.indexOf(i.type); return index < 0 ? 99 : index; };
    return rank(a) - rank(b) || a.id - b.id;
  })[0];
}

function queueSalvo(s: SimState, p: Player, weaponId: string, targetCell: number, requested: number): { count: number; from: number } {
  const row = s.arsenal.get(weaponId);
  if (!row || row.archetype !== 'PROJECTILE') return { count: 0, from: -1 };
  const occupied = s.pendingCommands.filter(c => c.kind === 'LAUNCH_MUNITION' || (c.kind === 'TACTICAL_ACTION' && c.action === 'air')).length;
  const allocations = allocateLaunchers(s, p.id, weaponId, targetCell, Math.min(requested, s.munitionFreeCount - occupied));
  let count = 0;
  for (const allocation of allocations) for (let n = 0; n < allocation.quantity; n++) {
    pushCommand(s, { kind: 'LAUNCH_MUNITION', playerId: p.id, seq: nextCommandSeq(s), weaponId,
      launcherInstallationId: allocation.launcherId, targetCell });
    count++;
  }
  return { count, from: allocations[0]?.launcherCell ?? -1 };
}

function queueRecon(s: SimState, p: Player): void {
  const cell = s.tactical?.homeCells[1] ?? -1;
  if (availableIndustryAfterPending(s, p.id) < RECON_COST || tacticalActionReason(s, p.id, 'recon', cell)) return;
  if (s.pendingCommands.some(c => c.playerId === p.id && c.kind === 'TACTICAL_ACTION' && c.action === 'recon')) return;
  pushCommand(s, { kind: 'TACTICAL_ACTION', action: 'recon', targetCell: cell, playerId: p.id, seq: nextCommandSeq(s) });
}

/** Existing bot maintenance remains intact; only Operation attack scheduling is replaced. */
export function tickCampaignWithOperationTempo(s: SimState): void {
  const t = s.tactical;
  if (!t || t.mode !== 'operation') { tickCampaignBots(s); return; }
  if (s.victory) return;

  // Suppress the legacy independent strike clocks during maintenance, then restore the real clocks.
  // Keeping state in existing tactical arrays preserves hashing/replay and disabled-bot fixtures.
  const strikes = t.nextBotStrike.slice();
  const followups = t.pendingBotFollowup.slice();
  t.nextBotStrike.fill(2147483647);
  t.pendingBotFollowup.fill(-1);
  try { tickCampaignBots(s); } finally {
    t.nextBotStrike.set(strikes);
    t.pendingBotFollowup.set(followups);
  }

  for (let id = 2; id < s.players.length; id++) {
    const p = s.players[id];
    const hq = s.installations[t.commandIds[id] ?? -1];
    if (!p?.alive || !hq || hq.hp <= 0 || hq.ownerId !== id) continue;
    const followup = t.pendingBotFollowup[id] ?? -1;
    if (followup >= 0 && s.tick >= followup) {
      queueSalvo(s, p, 'tomahawk_blk_v', t.botTargets[id] ?? -1, p.difficulty === 0 ? 1 : 2);
      t.pendingBotFollowup[id] = -1;
    }
    if (s.tick < (t.nextBotStrike[id] ?? 0)) continue;
    const profile = tempo(p.difficulty);
    const mainTick = profile.main + formationOffset(id);
    const phase = s.tick < mainTick ? 0 : s.tick < mainTick + profile.interval ? 1 : 2;
    queueRecon(s, p);
    const target = targetFor(s, p);
    if (!target) { t.nextBotStrike[id] = s.tick + 50; continue; }
    const requested = profile.quantities[phase][p.doctrine === 'SATURATION' ? 1 : 0];
    const salvo = queueSalvo(s, p, 'shahed_136', target.cell, requested);
    let launched = salvo.count;
    if (salvo.count > 0 && phase > 0) {
      const drone = s.arsenal.get('shahed_136');
      const cruise = s.arsenal.get('tomahawk_blk_v');
      const distance = Math.sqrt(distanceSqCells(salvo.from, target.cell));
      if (drone?.archetype === 'PROJECTILE' && cruise?.archetype === 'PROJECTILE') {
        const delay = Math.floor(distance / Math.max(0.001, drone.speedCellsPerTick / FP_ONE) - distance / Math.max(0.001, cruise.speedCellsPerTick / FP_ONE));
        t.pendingBotFollowup[id] = s.tick + Math.max(35, delay + 22);
        t.botTargets[id] = target.cell;
      }
    } else if (salvo.count === 0 && phase > 0) {
      launched = queueSalvo(s, p, 'tomahawk_blk_v', target.cell, 1).count;
    }
    if (launched === 0) { t.nextBotStrike[id] = s.tick + 50; continue; }
    // Absolute phase windows keep factions coordinated even when one has to delay or skip an attack.
    t.nextBotStrike[id] = phase === 0 ? mainTick : mainTick + (Math.floor((s.tick - mainTick) / profile.interval) + 1) * profile.interval;
  }
}
