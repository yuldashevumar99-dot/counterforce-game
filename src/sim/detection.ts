import { GRID_W } from './constants';
import { FP_ONE, kmToCells } from './fixed';
import { wrappedDeltaX } from './strike';
import type { Installation, ReadonlySimState, SimState, TrackedEntity } from './types';

export function distanceSqCells(a: number, b: number): number {
  const dx = wrappedDeltaX(a % GRID_W, b % GRID_W);
  const dy = ((a / GRID_W) | 0) - ((b / GRID_W) | 0);
  return dx * dx + dy * dy;
}

/** Query only emitters, never map cells. Small scenario: at most a few dozen sensors. */
export function isTracked(s: ReadonlySimState, observer: number, target: TrackedEntity): boolean {
  if (target.ownerId === observer) return true;
  const cell = ((target.yFp / FP_ONE) | 0) * GRID_W + ((target.xFp / FP_ONE) | 0);
  const state = s.tactical;
  if (state && (state.reconUntil[observer] ?? 0) > s.tick &&
    distanceSqCells(cell, state.reconCells[observer] ?? 0) <= 45 * 45) return true;
  for (const inst of s.installations) {
    if (inst.ownerId !== observer || inst.hp <= 0) continue;
    const row = s.arsenal.get(inst.weaponId);
    if (!row || row.detectionKm <= 0 || !row.detectionDomains.includes(target.domain)) continue;
    const radius = kmToCells(row.detectionKm) * (FP_ONE - target.stealthFp) / FP_ONE;
    if (distanceSqCells(inst.cell, cell) <= radius * radius) return true;
  }
  return false;
}

export function installationTracked(s: ReadonlySimState, observer: number, inst: Installation): boolean {
  // Headquarters broadcasts are public objective locations. Tactical defenses still require recon.
  if (inst.type === 'COMMAND') return true;
  return isTracked(s, observer, {
    ownerId: inst.ownerId, xFp: (inst.cell % GRID_W) * FP_ONE,
    yFp: ((inst.cell / GRID_W) | 0) * FP_ONE,
    stealthFp: s.arsenal.get(inst.weaponId)?.stealth ?? 0, domain: 'SURFACE', altitudeBand: 'LOW',
  });
}

export function rebuildDetection(s: SimState): void {
  const state = s.tactical;
  if (!state || s.tick % 5 !== 0) return;
  for (let observer = 1; observer < s.players.length; observer++) {
    const known = state.known[observer];
    if (!known) continue;
    for (const inst of s.installations) {
      if (inst.ownerId === observer || installationTracked(s, observer, inst)) known[inst.id] = { ...inst };
    }
  }
  s.sourcesDirty = false;
}
