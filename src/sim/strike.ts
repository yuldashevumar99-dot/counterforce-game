import { GRID_W } from "./constants";
import { FP_ONE, fpDiv, fpMul, toFp } from "./fixed";
import { bandForProgress, flightProgressFp, remainingFlightDistanceFp } from './flight-profile';
import type { Munition, SimState } from "./types";

/**
 * Munition flight — step 8. **Advance only.** Interception is step 9 and impact is step 10; keeping
 * them apart is what lets a defender engage a munition on the same tick it would have arrived.
 *
 * Ground movement is a straight line in grid space using a per-tick step baked once at launch. The
 * flight-profile module supplies tactical altitude bands and the atlas depicts vertical envelopes.
 * There is no
 * trig anywhere: the direction is a vector, normalised with a single `Math.sqrt` — which IEEE-754
 * requires to be exactly rounded, unlike `atan2` — and then simply added each tick. A great circle
 * would be more correct on a sphere and invisible to a player on an equirectangular map.
 */

/**
 * The set of munitions currently in the air, as a dense id list with an index for O(1) removal.
 *
 * Without it, every consumer walks all `MAX_MUNITIONS` (4,096) pool slots. That is invisible for
 * `tickStrike`, which walks it once, but `tickDefense` walks it *per site* — measured at 2.97 ms per
 * tick with 50 sites and 300 munitions, 37% of the entire 8 ms budget, of which roughly 99% was
 * spent skipping empty slots. Iterating the live set instead makes the cost proportional to what is
 * actually flying.
 *
 * Order is not stable — removal swaps the last entry into the hole — and that is safe because every
 * consumer either sorts or breaks ties on ascending munition id. Nothing may iterate this and let
 * the raw order affect a result.
 */
interface ActiveSet {
  ids: Int32Array;
  slotAt: Int32Array; // munition id -> index in `ids`, or -1
  count: number;
}
const activeSets = new WeakMap<SimState, ActiveSet>();

function activeSetFor(s: SimState): ActiveSet {
  let set = activeSets.get(s);
  if (set === undefined) {
    const slotAt = new Int32Array(s.munitions.length);
    slotAt.fill(-1);
    set = { ids: new Int32Array(s.munitions.length), slotAt, count: 0 };
    activeSets.set(s, set);
  }
  return set;
}

/** Live munition ids. Read `count`, then `ids[0..count)`. Do not retain across a tick. */
export function activeMunitions(s: SimState): ActiveSet {
  return activeSetFor(s);
}

/** Munitions that reached their target this tick, per simulation. Drained by `damage.ts` at step 10. */
const arrivals = new WeakMap<SimState, number[]>();

function arrivalsFor(s: SimState): number[] {
  let list = arrivals.get(s);
  if (list === undefined) {
    list = [];
    arrivals.set(s, list);
  }
  return list;
}

export function drainArrivals(s: SimState): number[] {
  return arrivalsFor(s);
}

export function clearArrivals(s: SimState): void {
  arrivalsFor(s).length = 0;
}

/**
 * Shortest signed x-distance between two columns on a horizontally wrapping grid.
 *
 * Without this a strike from Kamchatka to Alaska — 40 cells apart across the antimeridian — flies
 * 2,008 cells the long way around the world instead.
 */
export function wrappedDeltaX(fromX: number, toX: number): number {
  let dx = toX - fromX;
  if (dx > GRID_W / 2) dx -= GRID_W;
  else if (dx < -GRID_W / 2) dx += GRID_W;
  return dx;
}

/** Centre of `cell` in Q16.16 grid coordinates. */
function cellCentre(cell: number): { xFp: number; yFp: number } {
  const x = cell % GRID_W;
  const y = (cell / GRID_W) | 0;
  return { xFp: toFp(x) + 32768, yFp: toFp(y) + 32768 };
}

/**
 * Put a munition in the air. Returns its id, or -1 if the pool is exhausted or the row is not a
 * projectile. The pool never grows: a launch takes a free slot and nothing allocates mid-tick.
 */
export function launchMunition(
  s: SimState,
  ownerId: number,
  weaponId: string,
  fromCell: number,
  targetCell: number,
): number {
  const row = s.arsenal.get(weaponId) ?? s.designs.get(weaponId);
  if (row === undefined || row.archetype !== "PROJECTILE") return -1;
  if (s.munitionFreeCount <= 0) return -1;

  s.munitionFreeCount -= 1;
  const slot = s.munitionFreeSlots[s.munitionFreeCount] ?? 0;
  const m = s.munitions[slot];
  if (m === undefined) return -1;

  const from = cellCentre(fromCell);
  const to = cellCentre(targetCell);
  const dxFp = toFp(wrappedDeltaX(fromCell % GRID_W, targetCell % GRID_W));
  const dyFp = to.yFp - from.yFp;

  // One sqrt, at launch, to normalise. Everything after this is integer addition.
  const lengthFp = Math.round(Math.sqrt(dxFp * dxFp + dyFp * dyFp));
  const speed = row.speedCellsPerTick;

  m.weaponId = weaponId;
  m.ownerId = ownerId;
  m.active = true;
  m.xFp = from.xFp;
  m.yFp = from.yFp;
  m.targetCell = targetCell;
  m.launchTick = s.tick;
  m.altitudeBand = row.altitudeBand;
  m.munitionClass = row.munitionClass;
  m.stealthFp = row.stealth;
  m.speedCellsPerTickFp = speed;
  m.decoysLeft = row.decoyCount;
  m.engagedCount = 0;
  if (lengthFp <= 0) {
    m.stepXFp = 0;
    m.stepYFp = 0;
  } else {
    m.stepXFp = fpMul(fpDiv(dxFp, lengthFp), speed);
    m.stepYFp = fpMul(fpDiv(dyFp, lengthFp), speed);
  }

  const set = activeSetFor(s);
  set.ids[set.count] = slot;
  set.slotAt[slot] = set.count;
  set.count += 1;
  return slot;
}

/** Free a slot back to the pool. Used by interception and by impact. */
export function despawnMunition(s: SimState, id: number): void {
  const m = s.munitions[id];
  if (m === undefined || !m.active) return;
  m.active = false;
  s.munitionFreeSlots[s.munitionFreeCount] = id;
  s.munitionFreeCount += 1;

  // Swap-remove from the live set: move the last entry into this hole and shorten by one.
  const set = activeSetFor(s);
  const index = set.slotAt[id] ?? -1;
  if (index < 0) return;
  const last = set.ids[set.count - 1] ?? id;
  set.ids[index] = last;
  set.slotAt[last] = index;
  set.slotAt[id] = -1;
  set.count -= 1;
}

/** Remaining distance to target, Q16.16 cells. Used here and by `defense.ts` for time-to-impact. */
export function distanceToTargetFp(m: Munition): number {
  return remainingFlightDistanceFp(m);
}

export function tickStrike(s: SimState): void {
  const list = arrivalsFor(s);
  const set = activeSetFor(s);
  // Iterating the live set, not the pool. Order here is unstable by design; `resolveImpacts` sorts
  // arrivals by ascending id so two runs still resolve simultaneous impacts identically.
  for (let i = 0; i < set.count; i++) {
    const id = set.ids[i] ?? 0;
    const m = s.munitions[id];
    if (m === undefined || !m.active) continue;

    const remainingFp = distanceToTargetFp(m);
    const row = s.arsenal.get(m.weaponId) ?? s.designs.get(m.weaponId);
    if (remainingFp <= m.speedCellsPerTickFp) {
      // Arrived. It stays active and in place for this tick so `tickDefense` still gets its shot —
      // a terminal intercept is the whole point of a point-defence system.
      const to = cellCentre(m.targetCell);
      m.xFp = to.xFp;
      m.yFp = to.yFp;
      m.altitudeBand = bandForProgress(row?.archetype === 'PROJECTILE' ? row.altitudeBand : m.altitudeBand, m.munitionClass, FP_ONE);
      list.push(id);
      continue;
    }

    m.xFp += m.stepXFp;
    m.yFp += m.stepYFp;

    // Wrap across the antimeridian rather than sailing off the edge of the array.
    const widthFp = toFp(GRID_W);
    if (m.xFp < 0) m.xFp += widthFp;
    else if (m.xFp >= widthFp) m.xFp -= widthFp;

    if (row !== undefined && row.archetype === "PROJECTILE") {
      const progressFp = flightProgressFp(m, s.tick + 1);
      m.altitudeBand = bandForProgress(row.altitudeBand, m.munitionClass, progressFp);
    }
  }
}
