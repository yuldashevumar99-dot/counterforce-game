import { EARTH_EQUATOR_KM, GRID_W, MAX_BUILD_QUEUE_LENGTH } from '@/sim/constants';
import { availableIndustryAfterPending } from '@/sim/production';
import { installationTracked } from '@/sim/detection';
import { allocateLaunchers, availableReadyRounds, compatibleLaunchers } from '@/sim/launchers';
import type { Installation, ProjectileSystem, ReadonlySimState } from '@/sim/types';
import type { OrderPreview } from './types';

function deltaX(a: number, b: number): number {
  let d = b - a;
  if (d > GRID_W / 2) d -= GRID_W;
  if (d < -GRID_W / 2) d += GRID_W;
  return d;
}

/** Reserve commands awaiting the next fixed tick, including orders entered while paused. */
export function availableIndustry(s: ReadonlySimState): number {
  return availableIndustryAfterPending(s, 1);
}

export function availableStock(s: ReadonlySimState, weaponId: string): number {
  let held = s.players[1]?.inventory.get(weaponId) ?? 0;
  for (const c of s.pendingCommands) if (c.playerId === 1 &&
    (c.kind === 'LAUNCH_MUNITION' || c.kind === 'PLACE_INSTALLATION') && c.weaponId === weaponId) held--;
  return Math.max(0, held);
}

export function queueHasRoom(s: ReadonlySimState): boolean {
  const pending = s.pendingCommands.filter(c => c.playerId === 1 &&
    (c.kind === 'BUILD' || (c.kind === 'COMMIT_DESIGN' && c.quantity > 0))).length;
  return (s.players[1]?.buildQueue.length ?? 0) + pending < MAX_BUILD_QUEUE_LENGTH;
}

export function previewOrder(s: ReadonlySimState, weapon: ProjectileSystem | null, target: Installation | null,
  quantity: number, known: readonly Installation[]): OrderPreview {
  const result: OrderPreview = { valid: false, reason: 'Select an enemy installation on the map.', launcherId: -1,
    launcherCell: -1, distanceKm: 0, flightSeconds: 0, launchers: [], defenses: [] };
  if (!target) return result;
  if (target.ownerId === 1) { result.reason = 'Select a hostile installation to plan a strike.'; return result; }
  if (target.hp <= 0) { result.reason = 'This installation has already been neutralized.'; return result; }
  if (!weapon) { result.reason = 'Choose a weapon from the arsenal.'; return result; }
  const compatible = compatibleLaunchers(s, 1, weapon.id, target.cell);
  if (!s.installations.some(inst => inst.ownerId === 1 && inst.hp > 0 && inst.type === 'SILO')) {
    result.reason = 'Build and place a launch battery on your territory.'; return result;
  }
  if (!compatible.length) { result.reason = `No ready launch battery can reach this target with ${weapon.displayName}.`; return result; }
  const allocations = allocateLaunchers(s, 1, weapon.id, target.cell, quantity);
  const allocated = allocations.reduce((total, allocation) => total + allocation.quantity, 0);
  const nearest = compatible[0]?.distanceCells ?? Infinity;
  const primary = allocations[0] ?? compatible[0];
  result.launcherId = primary?.launcherId ?? -1;
  result.launcherCell = primary?.launcherCell ?? -1;
  result.launchers = allocations.map(allocation => ({ id: allocation.launcherId, cell: allocation.launcherCell,
    quantity: allocation.quantity, ready: allocation.ready, distanceKm: Math.round(allocation.distanceCells * EARTH_EQUATOR_KM / GRID_W) }));
  result.distanceKm = Math.round(nearest * EARTH_EQUATOR_KM / GRID_W);
  result.flightSeconds = Math.max(0.1, nearest / (weapon.speedCellsPerTick / 65536) / 10);
  const ax = result.launcherCell % GRID_W, ay = Math.floor(result.launcherCell / GRID_W);
  const dx = deltaX(ax, target.cell % GRID_W), dy = Math.floor(target.cell / GRID_W) - ay;
  const length2 = dx * dx + dy * dy;
  const rank = { LOW: 0, MEDIUM: 1, HIGH: 2, EXO: 3 };
  for (const inst of known) {
    if (inst.ownerId === 1 || inst.hp <= 0 || inst.type !== 'SAM_SITE') continue;
    const row = s.arsenal.get(inst.weaponId);
    if (!row || row.archetype !== 'INTERCEPTOR_SITE') continue;
    // Ballistic projectiles descend into the high band near their target.
    const band = weapon.munitionClass === 'BALLISTIC' ? 2 : rank[weapon.altitudeBand];
    if (band < rank[row.minAltitude] || band > rank[row.maxAltitude]) continue;
    const px = deltaX(ax, inst.cell % GRID_W), py = Math.floor(inst.cell / GRID_W) - ay;
    const t = length2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2)) : 0;
    if (Math.hypot(px - t * dx, py - t * dy) <= row.rangeCells) {
      result.defenses.push({ name: row.displayName, rounds: inst.interceptors, capacity: row.interceptors });
    }
  }
  const ready = availableReadyRounds(s, 1, weapon.id);
  if (allocated < quantity) { result.reason = `${ready} ready across compatible batteries. Loading replacements from reserve takes time.`; return result; }
  const pendingFlights = s.pendingCommands.filter(c => c.kind === 'LAUNCH_MUNITION' || (c.kind === 'TACTICAL_ACTION' && c.action === 'air')).length;
  if (quantity > s.munitionFreeCount - pendingFlights) { result.reason = 'Airspace is at capacity. Wait for the current wave to resolve.'; return result; }
  result.valid = true;
  const origins = result.launchers.length > 1 ? `${result.launchers.length} launch batteries assigned. ` : 'One launch battery assigned. ';
  result.reason = origins + (!installationTracked(s, 1, target) ? 'Last-known intelligence. Recon again to refresh defense readings.' :
    result.defenses.some(d => d.rounds > 0) ? 'Defense coverage detected. Consider a saturation wave.' : 'No known active defense along the flight path.');
  return result;
}
