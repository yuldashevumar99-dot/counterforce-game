import { distanceSqCells } from '../detection';
import { allocateLaunchers } from '../launchers';
import { nextCommandSeq, pushCommand } from '../sim';
import type { Command, Installation, Player, SimState } from '../types';
import { groundOrderReason, offensivePath } from '../offensive';

function issue(s: SimState, id: number, command: Omit<Command, 'playerId' | 'seq'>): void {
  pushCommand(s, { ...command, playerId: id, seq: nextCommandSeq(s) } as Command);
}

function liveOwn(s: SimState, id: number, type: Installation['type']): Installation[] {
  return s.installations.filter(i => i.ownerId === id && i.hp > 0 && i.type === type);
}

function produce(s: SimState, p: Player, id: string, quantity: number): void {
  const row = s.arsenal.get(id);
  if (!row || p.buildQueue.length >= 3 || p.buildQueue.some(o => o.weaponId === id)) return;
  if (p.industry < row.costInd * quantity) return;
  issue(s, p.id, { kind: 'BUILD', weaponId: id, quantity } as Omit<Command, 'playerId' | 'seq'>);
}

function ensureBuilding(s: SimState, p: Player, weaponId: string, targetCount: number): void {
  if (s.installations.filter(i => i.ownerId === p.id && i.hp > 0 && i.weaponId === weaponId).length >= targetCount) return;
  if ((p.inventory.get(weaponId) ?? 0) <= 0) { produce(s, p, weaponId, 1); return; }
  const home = s.tactical?.homeCells[p.id] ?? 0;
  const cells = p.cells.toSortedArray();
  let best = -1;
  let bestScore = Infinity;
  for (let index = 0; index < cells.length; index += Math.max(1, Math.floor(cells.length / 80))) {
    const cell = cells[index] ?? home;
    if (s.installationIdByCell.has(cell)) continue;
    if (s.installations.some(i => i.hp > 0 && i.ownerId === p.id && distanceSqCells(i.cell, cell) < 9)) continue;
    const score = distanceSqCells(cell, home);
    if (score < bestScore) { best = cell; bestScore = score; }
  }
  if (best >= 0) issue(s, p.id, { kind: 'PLACE_INSTALLATION', weaponId, cell: best } as Omit<Command, 'playerId' | 'seq'>);
}

function salvo(s: SimState, p: Player, weaponId: string, targetCell: number, quantity: number): boolean {
  const row = s.arsenal.get(weaponId);
  if (!row || row.archetype !== 'PROJECTILE') return false;
  const allocations = allocateLaunchers(s, p.id, weaponId, targetCell, quantity);
  for (const allocation of allocations) for (let i = 0; i < allocation.quantity; i++) issue(s, p.id, {
    kind: 'LAUNCH_MUNITION', weaponId, targetCell, launcherInstallationId: allocation.launcherId,
  } as Omit<Command, 'playerId' | 'seq'>);
  return allocations.length > 0;
}

function targetFor(s: SimState, p: Player): Installation | undefined {
  const known = (s.tactical?.known[p.id] ?? []).filter(i => i !== undefined && i.hp > 0 && i.ownerId === 1);
  const priority: Installation['type'][] = s.tick < 1700 ? ['RELOAD_DEPOT', 'FACTORY', 'SILO', 'SAM_SITE', 'COMMAND'] :
    ['COMMAND', 'RELOAD_DEPOT', 'SILO', 'FACTORY', 'SAM_SITE'];
  known.sort((a, b) => {
    const ai = priority.indexOf(a.type);
    const bi = priority.indexOf(b.type);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.id - b.id;
  });
  return known[0];
}

export function tickCampaignBots(s: SimState): void {
  const t = s.tactical;
  if (!t || s.victory) return;
  // Objective feedback records observable depletion; it never alters interception outcomes.
  for (const event of s.engagements) {
    const site = s.installations[event.siteInstallationId];
    if (site && site.ownerId !== 1 && event.interceptorsLeft === 0) t.magazineDrained = true;
  }
  for (let id = 2; id < s.players.length; id++) {
    const p = s.players[id];
    const headquarters = s.installations[t.commandIds[id] ?? -1];
    if (!p?.alive || !headquarters || headquarters.hp <= 0 || headquarters.ownerId !== id) continue;
    if ((t.pendingBotFollowup[id] ?? -1) >= 0 && s.tick >= (t.pendingBotFollowup[id] ?? 0)) {
      salvo(s, p, 'tomahawk_blk_v', t.botTargets[id] ?? 0, p.difficulty === 0 ? 1 : 2);
      t.pendingBotFollowup[id] = -1;
    }
    const interval = p.difficulty === 0 ? 100 : p.difficulty === 4 ? 35 : 60;
    if ((s.tick + id * 11) % interval !== 0) continue;
    if (t.mode === 'sovereignty' && s.tick >= (t.nextBotGround[id] ?? 0) && !t.groundOrders[id]?.active) {
      const target = t.homeCells[1] ?? -1;
      if (!groundOrderReason(s, id, target) && offensivePath(s, id, target)) {
        issue(s, id, { kind: 'GROUND_OFFENSIVE', targetCell: target } as Omit<Command, 'playerId' | 'seq'>);
      }
      t.nextBotGround[id] = s.tick + (p.difficulty === 0 ? 1100 : 750);
    }
    ensureBuilding(s, p, 'silo', 1);
    ensureBuilding(s, p, 'radar', 1);
    ensureBuilding(s, p, 'reload_depot', 1);
    ensureBuilding(s, p, 's400_triumf', 1);
    if (s.tick > 1600 && p.doctrine === 'TURTLE') ensureBuilding(s, p, 'pantsir_s1', 1);
    if ((p.inventory.get('shahed_136') ?? 0) < 24) produce(s, p, 'shahed_136', 24);
    if ((p.inventory.get('tomahawk_blk_v') ?? 0) < 3) produce(s, p, 'tomahawk_blk_v', 3);
    if ((p.inventory.get('sam_interceptor') ?? 0) < 20) produce(s, p, 'sam_interceptor', 24);
    if (s.tick < (t.nextBotStrike[id] ?? 0)) continue;
    // Recon is an ordinary paid order from a surviving radar, under the same cooldown as the human.
    issue(s, id, { kind: 'TACTICAL_ACTION', action: 'recon', targetCell: t.homeCells[1] ?? 0 } as Omit<Command, 'playerId' | 'seq'>);
    const target = targetFor(s, p);
    if (!target) continue;
    const wave = p.doctrine === 'SATURATION' ? (p.difficulty === 0 ? 12 : 26) : (p.difficulty === 0 ? 6 : 12);
    if (salvo(s, p, 'shahed_136', target.cell, wave)) {
      const launcher = liveOwn(s, id, 'SILO')[0];
      const distance = launcher ? Math.sqrt(distanceSqCells(launcher.cell, target.cell)) : 40;
      // Slow decoys arrive before the faster payload; launch delay is based on both flight times.
      t.pendingBotFollowup[id] = s.tick + Math.max(35, Math.floor(distance / 0.15 - distance / 0.25) + 22);
      t.botTargets[id] = target.cell;
    } else salvo(s, p, 'tomahawk_blk_v', target.cell, 1);
    t.nextBotStrike[id] = s.tick + (p.difficulty === 0 ? 1100 : p.difficulty === 4 ? 500 : 800);
  }
}
