import {
  FRONTIER_JITTER_BASE,
  FRONTIER_JITTER_RANGE,
  GROUND_COST_PER_MAGNITUDE,
  GROUND_DEFENDER_ADVANTAGE_DEN,
  GROUND_DEFENDER_ADVANTAGE_NUM,
  GROUND_GARRISON_PER_CELL,
  GROUND_MAX_CELLS_PER_TICK,
  GROUND_TROOPS_PER_CELL,
  MAX_PLAYERS,
  OWNER_MASK,
  TERRAIN_LAND_BIT,
  TERRAIN_MAGNITUDE_IMPASSABLE,
  TERRAIN_MAGNITUDE_MASK,
} from "./constants";
import { FP_HALF, FP_ONE, toFp } from "./fixed";
import { FlatMinHeap } from "./heap";
import type { Player, SimState } from "./types";
import { neighbours4, setOwner } from "./world";
import { groundSupportPermille } from './tactical';
import { tickGroundOrders } from './offensive';

/**
 * Ground expansion — step 4 of the canonical tick order.
 *
 * Each player keeps a persistent frontier heap of candidate cells. Stale entries are never removed
 * from the heap; they are re-validated on dequeue and dropped. Rebuilding the queue when the front
 * moves would be O(border) per tick per player and would also destroy the cross-tick ordering that
 * `+ tick` in the priority buys.
 */

/**
 * Frontier heaps live here rather than on `SimState`, because nothing else needs them.
 * A `WeakMap` keyed by the state — not a module-level array — because the determinism test runs two
 * simulations in one process and a shared frontier would silently couple them. Never iterated, so it
 * introduces no ordering dependency.
 */
const frontiers = new WeakMap<SimState, FlatMinHeap[]>();

const neighbourBuf = new Int32Array(4);
const innerBuf = new Int32Array(4);

function frontierFor(s: SimState, playerId: number): FlatMinHeap {
  let heaps = frontiers.get(s);
  if (heaps === undefined) {
    heaps = [];
    frontiers.set(s, heaps);
  }
  let heap = heaps[playerId];
  if (heap === undefined) {
    heap = new FlatMinHeap(4096);
    heaps[playerId] = heap;
  }
  return heap;
}

/** A cell is takeable if it is land, passable, and not already ours. */
function isTakeable(s: SimState, cell: number, attacker: number): boolean {
  const t = s.world.terrain[cell] ?? 0;
  if ((t & TERRAIN_LAND_BIT) === 0) return false;
  if ((t & TERRAIN_MAGNITUDE_MASK) >= TERRAIN_MAGNITUDE_IMPASSABLE) return false;
  return ((s.world.ownership[cell] ?? OWNER_MASK) & OWNER_MASK) !== attacker;
}

/**
 * Priority decides what the frontline *looks like*, which is why the formula is spelled out rather
 * than tuned by feel:
 *
 *   - `ownedNeighbours * FP_HALF` is subtracted, so a cell we already surround on three sides sorts
 *     ahead of one we touch on one side. That is what makes pockets close instead of leaving holes.
 *   - `magnitude * FP_HALF` is added, so mountains resist and the front bends around them.
 *   - the jitter multiplier keeps the edge ragged; without it expansion is a clean diamond.
 *   - `+ tick` dominates all of it, so the heap stays time-ordered across ticks and a cell exposed
 *     twenty ticks ago is taken before one exposed now. Peak value at tick 24,000 is ~1.59e9, inside
 *     int32 with room to spare.
 */
function priorityFor(s: SimState, cell: number, attacker: number): number {
  const count = neighbours4(cell, innerBuf);
  let owned = 0;
  for (let i = 0; i < count; i++) {
    if (((s.world.ownership[innerBuf[i] ?? 0] ?? OWNER_MASK) & OWNER_MASK) === attacker) owned++;
  }
  const magnitude = (s.world.terrain[cell] ?? 0) & TERRAIN_MAGNITUDE_MASK;
  const factorFp = FP_ONE - owned * FP_HALF + magnitude * FP_HALF;
  const jitter = s.rng.nextInt(FRONTIER_JITTER_RANGE) + FRONTIER_JITTER_BASE;
  return jitter * factorFp + toFp(s.tick);
}

/** Enqueue every takeable neighbour of `cell`. Called on seeding and after each conquest. */
function pushNeighbours(s: SimState, heap: FlatMinHeap, cell: number, attacker: number): void {
  const count = neighbours4(cell, neighbourBuf);
  for (let i = 0; i < count; i++) {
    const n = neighbourBuf[i] ?? 0;
    if (isTakeable(s, n, attacker)) heap.enqueue(n, priorityFor(s, n, attacker));
  }
}

/** Context for `seedVisitor`. See the comment in `seedFrontier` for why this is not a closure. */
let seedState: SimState | null = null;
let seedHeap: FlatMinHeap | null = null;
let seedOwner = 0;

function seedVisitor(cell: number): void {
  const s = seedState;
  const heap = seedHeap;
  if (s === null || heap === null) return;
  pushNeighbours(s, heap, cell, seedOwner);
}

/**
 * Seed the frontier from the player's own border cells, or from a single cell.
 *
 * `fromCell` is the seam an amphibious landing would need: it seeds the frontier at the shore cell it
 * lands on rather than from the contiguous border, and nothing else about expansion changes.
 */
export function seedFrontier(s: SimState, player: Player, fromCell = -1): void {
  const heap = frontierFor(s, player.id);
  if (fromCell >= 0) {
    pushNeighbours(s, heap, fromCell, player.id);
    return;
  }
  // The visitor is hoisted to module scope with its context in three variables rather than written
  // as the obvious `forEach((cell) => ...)` closure. A closure here allocates once per seeding call,
  // and a player whose frontier drains re-seeds every tick — STANDARDS.md §3 bans per-entity-per-tick
  // allocation. Safe because the simulation is a single synchronous call stack and `forEach` cannot
  // re-enter this function.
  seedState = s;
  seedHeap = heap;
  seedOwner = player.id;
  player.borders.forEach(seedVisitor);
  seedState = null;
  seedHeap = null;
}

/** Troops one cell costs: a flat base, terrain, and the defender's dug-in density. */
function cellCost(s: SimState, cell: number): number {
  const magnitude = (s.world.terrain[cell] ?? 0) & TERRAIN_MAGNITUDE_MASK;
  const defence = s.world.troopDensity[cell] ?? 0;
  return (
    GROUND_TROOPS_PER_CELL +
    magnitude * GROUND_COST_PER_MAGNITUDE +
    ((defence * GROUND_DEFENDER_ADVANTAGE_NUM) / GROUND_DEFENDER_ADVANTAGE_DEN) | 0
  );
}

/** Does `cell` touch any cell owned by `owner`? Expansion is land-contiguous, so this is what stops
 * a stale heap entry from letting a player teleport across a gap that closed behind them. */
function isAdjacentTo(s: SimState, cell: number, owner: number): boolean {
  const count = neighbours4(cell, neighbourBuf);
  for (let i = 0; i < count; i++) {
    if (((s.world.ownership[neighbourBuf[i] ?? 0] ?? OWNER_MASK) & OWNER_MASK) === owner) return true;
  }
  return false;
}

/** Take `cell`: bill the defender, transfer ownership, garrison it. */
function applyConquest(s: SimState, player: Player, cell: number, cost: number): void {
  const defenderId = (s.world.ownership[cell] ?? OWNER_MASK) & OWNER_MASK;
  if (defenderId >= 1 && defenderId <= MAX_PLAYERS) {
    const defender = s.players[defenderId];
    if (defender !== undefined) {
      defender.manpower -= cost < defender.manpower ? cost : defender.manpower;
    }
  }
  player.manpower -= cost;
  setOwner(s.world, s.players, cell, player.id);
  s.world.troopDensity[cell] = GROUND_GARRISON_PER_CELL;
  const installationId = s.installationIdByCell.get(cell);
  const installation = installationId === undefined ? undefined : s.installations[installationId];
  if (installation && installation.hp > 0 && installation.ownerId !== player.id) {
    const previous = s.players[installation.ownerId];
    if (previous) previous.installationsStanding = Math.max(0, previous.installationsStanding - 1);
    installation.ownerId = player.id;
    player.installationsStanding++;
    s.sourcesDirty = true;
  }
}

function expandPlayer(s: SimState, player: Player): void {
  const heap = frontierFor(s, player.id);
  if (heap.size() === 0) seedFrontier(s, player);
  if (heap.size() === 0) return;

  const committed = ((player.manpower * player.forceRatioPermille) / 1000) | 0;
  let budget = (committed / GROUND_TROOPS_PER_CELL) | 0;
  if (budget > GROUND_MAX_CELLS_PER_TICK) budget = GROUND_MAX_CELLS_PER_TICK;
  if (s.tactical) budget = Math.min(budget, Math.max(1, Math.floor(player.forceRatioPermille / 200)));

  while (budget > 0 && heap.size() > 0) {
    const cell = heap.dequeue();

    // Re-validate. The heap is full of entries that were true when enqueued and may not be now:
    // someone else took the cell, or we took its last unowned neighbour. Dropping them here is why
    // the queue never needs rebuilding.
    if (!isTakeable(s, cell, player.id)) continue;
    if (!isAdjacentTo(s, cell, player.id)) continue;

    let cost = cellCost(s, cell);
    if (s.tactical) {
      const id = s.installationIdByCell.get(cell);
      const installation = id === undefined ? undefined : s.installations[id];
      if (installation && installation.hp > 0 && installation.ownerId !== player.id) cost += installation.hp * 5;
      const defender = s.players[(s.world.ownership[cell] ?? 0) & OWNER_MASK];
      if (defender && defender.id > 0 && defender.id !== player.id) {
        cost = Math.floor(cost * (2000 - defender.forceRatioPermille) / 1000);
      }
      cost = Math.max(1, Math.floor(cost * 1000 / groundSupportPermille(s, player.id, cell)));
    }
    if (player.manpower < cost) break;

    applyConquest(s, player, cell, cost);
    pushNeighbours(s, heap, cell, player.id);
    budget--;
  }
}

/**
 * The ground war (passive frontier expansion and the Sovereignty mode) is not good enough yet, so it
 * is switched off. `tickGround` stays in the canonical tick order and only its body is skipped, so
 * switching it back on is a one-line flip, not a re-integration.
 */
const GROUND_MECHANICS_ENABLED = false;

export function tickGround(s: SimState): void {
  if (!GROUND_MECHANICS_ENABLED) return;
  if (s.tactical?.mode === 'sovereignty') { tickGroundOrders(s, cellCost, applyConquest); return; }
  if (s.tactical && s.tick % 10 !== 0) return;
  // Ascending player id. Two players contesting the same cell on the same tick must resolve the same
  // way every run, and array order is the only ordering guaranteed to be stable.
  for (let id = 1; id <= MAX_PLAYERS; id++) {
    const player = s.players[id];
    if (player === undefined || !player.alive) continue;
    if (player.cells.size === 0) continue;
    expandPlayer(s, player);
  }
}
