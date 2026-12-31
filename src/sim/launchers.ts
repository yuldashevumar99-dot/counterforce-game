import { kmToCells } from './fixed';
import { wrappedDeltaX } from './strike';
import type { Installation, ProjectileSystem, ReadonlySimState, SimState } from './types';

/** Authored game time at 10 Hz. A battery needs a visible preparation window between ready rounds. */
export const LAUNCHER_RELOAD_TICKS = 30;

export interface LauncherAllocation {
  launcherId: number;
  launcherCell: number;
  quantity: number;
  ready: number;
  distanceCells: number;
}

function projectile(s: ReadonlySimState, weaponId: string): ProjectileSystem | undefined {
  const row = s.arsenal.get(weaponId) ?? s.designs.get(weaponId);
  return row?.archetype === 'PROJECTILE' && row.munitionClass !== 'AIRCRAFT' ? row : undefined;
}

export function launcherCapacity(s: ReadonlySimState, installation: Installation): number {
  if (installation.type !== 'SILO') return 0;
  const row = s.arsenal.get(installation.weaponId) ?? s.designs.get(installation.weaponId);
  return row?.archetype === 'STRUCTURE' ? Math.max(0, row.magazine) : 0;
}

export function readyRounds(installation: Installation, weaponId: string): number {
  return installation.readyRounds?.get(weaponId) ?? 0;
}

export function totalReadyRounds(installation: Installation): number {
  if (!installation.readyRounds) return installation.magazine;
  let total = 0;
  for (const count of installation.readyRounds.values()) total += count;
  return total;
}

function distanceCells(from: number, to: number): number {
  const dx = wrappedDeltaX(from % 2048, to % 2048);
  const dy = ((to / 2048) | 0) - ((from / 2048) | 0);
  return Math.sqrt(dx * dx + dy * dy);
}

export function compatibleLaunchers(s: ReadonlySimState, playerId: number, weaponId: string, targetCell: number): LauncherAllocation[] {
  const row = projectile(s, weaponId);
  if (!row) return [];
  const reach = kmToCells(row.rangeKm);
  return s.installations
    .filter(inst => inst.ownerId === playerId && inst.hp > 0 && inst.type === 'SILO')
    .map(inst => ({ launcherId: inst.id, launcherCell: inst.cell, quantity: 0, ready: readyRounds(inst, weaponId), distanceCells: distanceCells(inst.cell, targetCell) }))
    .filter(candidate => candidate.distanceCells <= reach)
    .sort((a, b) => a.distanceCells - b.distanceCells || a.launcherId - b.launcherId);
}

function reservations(s: ReadonlySimState, playerId: number, weaponId: string): Map<number, number> {
  const result = new Map<number, number>();
  for (const command of s.pendingCommands) {
    if (command.kind !== 'LAUNCH_MUNITION' || command.playerId !== playerId || command.weaponId !== weaponId) continue;
    result.set(command.launcherInstallationId, (result.get(command.launcherInstallationId) ?? 0) + 1);
  }
  return result;
}

/**
 * Allocates a requested salvo over all compatible, in-range batteries. The ordering is stable so a
 * replay, an AI decision, and the player preview always agree on where the same salvo originates.
 */
export function allocateLaunchers(s: ReadonlySimState, playerId: number, weaponId: string, targetCell: number,
  requested: number): LauncherAllocation[] {
  if (requested <= 0 || !projectile(s, weaponId)) return [];
  const pending = reservations(s, playerId, weaponId);
  const reservedTotal = [...pending.values()].reduce((total, count) => total + count, 0);
  const stock = Math.max(0, (s.players[playerId]?.inventory.get(weaponId) ?? 0) - reservedTotal);
  const allocations: LauncherAllocation[] = [];
  let remaining = Math.min(requested, stock);
  const candidates = compatibleLaunchers(s, playerId, weaponId, targetCell).map(candidate => {
    const installation = s.installations[candidate.launcherId];
    const available = installation?.readyRounds
      ? Math.max(0, candidate.ready - (pending.get(candidate.launcherId) ?? 0))
      : Math.max(0, (s.players[playerId]?.inventory.get(weaponId) ?? 0) - (pending.get(candidate.launcherId) ?? 0));
    return { ...candidate, ready: available, available };
  });
  const assigned = new Int32Array(candidates.length);
  // Fill a wave in stable round-robin order. Equal battery readiness produces visibly split origins;
  // a partially loaded forward battery still contributes every round it can support.
  while (remaining > 0) {
    let assignedThisPass = false;
    for (let index = 0; index < candidates.length && remaining > 0; index++) {
      const candidate = candidates[index];
      const assignedCount = assigned[index] ?? 0;
      if (!candidate || assignedCount >= candidate.available) continue;
      assigned[index] = assignedCount + 1;
      remaining -= 1;
      assignedThisPass = true;
    }
    if (!assignedThisPass) break;
  }
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index];
    const quantity = assigned[index] ?? 0;
    if (candidate && quantity > 0) allocations.push({ launcherId: candidate.launcherId, launcherCell: candidate.launcherCell,
      quantity, ready: candidate.ready, distanceCells: candidate.distanceCells });
  }
  return allocations;
}

export function availableReadyRounds(s: ReadonlySimState, playerId: number, weaponId: string): number {
  const pending = reservations(s, playerId, weaponId);
  let total = 0;
  for (const installation of s.installations) {
    if (installation.ownerId !== playerId || installation.hp <= 0 || installation.type !== 'SILO') continue;
    if (!installation.readyRounds) continue;
    total += Math.max(0, readyRounds(installation, weaponId) - (pending.get(installation.id) ?? 0));
  }
  const reservedTotal = [...pending.values()].reduce((count, value) => count + value, 0);
  return Math.min(total, Math.max(0, (s.players[playerId]?.inventory.get(weaponId) ?? 0) - reservedTotal));
}

export function loadReadyRound(installation: Installation, weaponId: string): void {
  installation.readyRounds ??= new Map<string, number>();
  installation.readyRounds.set(weaponId, readyRounds(installation, weaponId) + 1);
  installation.magazine = totalReadyRounds(installation);
}

export function takeReadyRound(installation: Installation, weaponId: string): boolean {
  if (!installation.readyRounds) return false;
  const ready = readyRounds(installation, weaponId);
  if (ready <= 0) return false;
  if (ready === 1) installation.readyRounds.delete(weaponId);
  else installation.readyRounds.set(weaponId, ready - 1);
  installation.magazine = totalReadyRounds(installation);
  return true;
}

export function queueLauncherReload(installation: Installation, weaponId: string): void {
  installation.reloadQueue ??= [];
  installation.reloadQueue.push(weaponId);
  if ((installation.reloadTicksRemaining ?? 0) <= 0) installation.reloadTicksRemaining = LAUNCHER_RELOAD_TICKS;
}

function consumeReserve(s: SimState, playerId: number, weaponId: string): boolean {
  const player = s.players[playerId];
  if (!player) return false;
  const held = player.inventory.get(weaponId) ?? 0;
  let loaded = 0;
  for (const installation of s.installations) {
    if (installation.ownerId === playerId && installation.type === 'SILO') loaded += readyRounds(installation, weaponId);
  }
  return held > loaded;
}

function nextReserveWeapon(s: SimState, installation: Installation): string | undefined {
  const player = s.players[installation.ownerId];
  if (!player) return undefined;
  return [...player.inventory.keys()].sort().find(id => {
    if (!projectile(s, id)) return false;
    let loaded = 0;
    for (const other of s.installations) if (other.ownerId === installation.ownerId && other.type === 'SILO') loaded += readyRounds(other, id);
    return (player.inventory.get(id) ?? 0) > loaded;
  });
}

/** Load one physical reserve round per battery cycle; the inventory ledger records total unexpended stock. */
export function tickLauncherReloads(s: SimState): void {
  for (const installation of s.installations) {
    if (installation.hp <= 0 || installation.type !== 'SILO' || !installation.readyRounds) continue;
    if (totalReadyRounds(installation) >= launcherCapacity(s, installation)) continue;
    const queued = installation.reloadQueue?.[0] ?? nextReserveWeapon(s, installation);
    if (!queued) continue;
    if ((installation.reloadTicksRemaining ?? 0) > 0) {
      installation.reloadTicksRemaining = Math.max(0, (installation.reloadTicksRemaining ?? 0) - 1);
      continue;
    }
    if (!consumeReserve(s, installation.ownerId, queued)) {
      if (installation.reloadQueue?.[0] === queued) installation.reloadQueue.shift();
      continue;
    }
    if (installation.reloadQueue?.[0] === queued) installation.reloadQueue.shift();
    loadReadyRound(installation, queued);
    installation.reloadTicksRemaining = LAUNCHER_RELOAD_TICKS;
  }
}

export function launcherCanFire(s: ReadonlySimState, installation: Installation, weaponId: string): boolean {
  if (installation.type !== 'SILO' || installation.hp <= 0 || !projectile(s, weaponId)) return false;
  return installation.readyRounds
    ? readyRounds(installation, weaponId) > 0 && (s.players[installation.ownerId]?.inventory.get(weaponId) ?? 0) > 0
    : (s.players[installation.ownerId]?.inventory.get(weaponId) ?? 0) > 0;
}
