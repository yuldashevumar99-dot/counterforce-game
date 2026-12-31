import { CellSet } from "./cellset";
import {
  GRID_CELLS,
  GRID_H,
  GRID_W,
  MAX_PLAYERS,
  OWNER_MASK,
  OWNER_NEUTRAL,
  OWNER_OCEAN,
  TERRAIN_LAND_BIT,
  TERRAIN_MAGNITUDE_MASK,
} from "./constants";
import type { Player, World, WorldMapData } from "./types";

/**
 * The territory model. Ownership is a `Uint16Array` over the whole grid and is the single source of
 * truth; every derived structure (per-player cell sets, border sets, the renderer's delta list) is
 * maintained incrementally from `setOwner` and never recomputed by scanning.
 *
 * That rule is the reason this file exists. A full-grid rescan is 2.1M reads; at 10 Hz with seven
 * players it is the entire tick budget. Nothing here may scan the grid.
 */

/** Reusable scratch for internal neighbour walks. Module-level and single-threaded by construction:
 * the simulation is one synchronous call stack, and `setOwner` never re-enters itself. */
const scratch = new Int32Array(4);
const scratchInner = new Int32Array(4);

/** GRID_W is 2048 = 2^11. Asserted at module load rather than assumed: if the grid width ever stops
 * being a power of two, the mask/shift in `neighbours4` silently computes the wrong row and the
 * whole map tears along an invisible seam. Failing loudly at import is much cheaper than that. */
const GRID_W_SHIFT = 11;
const GRID_W_MASK = GRID_W - 1;
if (1 << GRID_W_SHIFT !== GRID_W) {
  throw new Error(`counterforce: GRID_W ${GRID_W} is not 2^${GRID_W_SHIFT}; neighbours4 would tear the map.`);
}

export function createWorld(map: WorldMapData): World {
  const ownership = new Uint16Array(GRID_CELLS);
  const terrain = map.terrain;
  for (let cell = 0; cell < GRID_CELLS; cell++) {
    ownership[cell] = ((terrain[cell] ?? 0) & TERRAIN_LAND_BIT) !== 0 ? OWNER_NEUTRAL : OWNER_OCEAN;
  }

  // `rowStart[y] + x` is the cell handle. The table trades 4 KB for one multiply per lookup in the
  // hottest loops in the game. There is deliberately no reverse table: two Uint16 arrays of x and y
  // would cost 8 MB and miss cache worse than the division they save.
  const rowStart = new Int32Array(GRID_H);
  for (let y = 0; y < GRID_H; y++) rowStart[y] = y * GRID_W;

  return {
    terrain,
    ownership,
    troopDensity: new Uint16Array(GRID_CELLS),
    nations: map.nations,
    rowStart,
    navLand: map.nav,
    oceanComponent: map.oceanComponent,
    cellDeltas: [],
  };
}

/**
 * Write the 4-connected neighbours of `cell` into `out` and return the count.
 *
 * **Order is always N, S, W, E.** Simulation code depends on this: the frontier priority counts
 * owned neighbours, and a silent reordering changes which cell falls first and therefore the whole
 * match from a given seed. Any other neighbour helper added later must enumerate in this same order
 * or it is not interchangeable with this one.
 *
 * The grid wraps horizontally — x=0 and x=2047 are neighbours, which is what lets territory cross
 * the antimeridian at the Bering Strait — and does not wrap vertically, so polar rows return 3.
 */
export function neighbours4(cell: number, out: Int32Array): number {
  // GRID_W is 2048, so the row split is a mask and a shift rather than a modulo and a divide. V8
  // cannot make that reduction itself here: `%` on a value it has not proven non-negative must
  // preserve sign, and cell handles are only non-negative by convention. Worth stating explicitly
  // because this is the most-called function in the simulation.
  const x = cell & GRID_W_MASK;
  const y = cell >>> GRID_W_SHIFT;
  let n = 0;
  if (y > 0) out[n++] = cell - GRID_W; // N
  if (y < GRID_H - 1) out[n++] = cell + GRID_W; // S
  out[n++] = x === 0 ? cell + (GRID_W - 1) : cell - 1; // W, wrapping
  out[n++] = x === GRID_W - 1 ? cell - (GRID_W - 1) : cell + 1; // E, wrapping
  return n;
}

function isRealPlayer(owner: number): boolean {
  return owner >= 1 && owner <= MAX_PLAYERS;
}

/**
 * Recompute whether `cell` is a border cell of its current owner, and add or remove it from that
 * player's border set. O(1): four neighbour reads, no scan.
 */
function updateBorderStatus(w: World, players: readonly Player[], cell: number): void {
  const owner = (w.ownership[cell] ?? OWNER_OCEAN) & OWNER_MASK;
  if (!isRealPlayer(owner)) return;
  const player = players[owner];
  if (player === undefined) return;

  const count = neighbours4(cell, scratchInner);
  let isBorder = false;
  for (let i = 0; i < count; i++) {
    const other = (w.ownership[scratchInner[i] ?? 0] ?? OWNER_OCEAN) & OWNER_MASK;
    if (other !== owner) {
      isBorder = true;
      break;
    }
  }
  if (isBorder) player.borders.add(cell);
  else player.borders.delete(cell);
}

/**
 * Interleaved `(cell, state)` pairs, drained by the renderer each tick.
 *
 * Two entries per change rather than one packed word: a cell handle needs 21 bits (2,097,152 cells)
 * and the ownership word needs 14, so the obvious `cell | (state << 16)` would overlap them and
 * corrupt both.
 */
export function recordCellDelta(w: World, cell: number): void {
  w.cellDeltas.push(cell, w.ownership[cell] ?? OWNER_OCEAN);
}

export function drainCellDeltas(w: World): Uint32Array {
  const out = Uint32Array.from(w.cellDeltas);
  w.cellDeltas.length = 0;
  return out;
}

/**
 * Transfer `cell` to `owner`, maintaining every derived structure.
 *
 * Takes the player array rather than the whole `SimState`: this file has no business reaching into
 * munitions or the arsenal, and keeping the dependency narrow is what lets `world.test.ts` exercise
 * ownership without constructing a simulation. (`setOwner(w, cell, owner)`
 * alone cannot work: the per-player cell and border sets live on `Player`.)
 *
 * The ownership word's high bits (denial, defended) are preserved: they describe the ground, not the
 * owner, and a nuclear denial zone does not lift because the front moved over it.
 */
export function setOwner(w: World, players: readonly Player[], cell: number, owner: number): void {
  const word = w.ownership[cell] ?? OWNER_OCEAN;
  const previous = word & OWNER_MASK;
  if (previous === owner) return;

  if (isRealPlayer(previous)) {
    const prevPlayer = players[previous];
    if (prevPlayer !== undefined) {
      prevPlayer.cells.delete(cell);
      prevPlayer.borders.delete(cell);
    }
  }

  w.ownership[cell] = (word & ~OWNER_MASK) | (owner & OWNER_MASK);

  if (isRealPlayer(owner)) {
    const nextPlayer = players[owner];
    if (nextPlayer !== undefined) nextPlayer.cells.add(cell);
  }

  // The changed cell and its four neighbours are the only cells whose border status can have
  // changed. This is the O(1) that makes the whole model viable.
  updateBorderStatus(w, players, cell);
  const count = neighbours4(cell, scratch);
  for (let i = 0; i < count; i++) updateBorderStatus(w, players, scratch[i] ?? 0);

  recordCellDelta(w, cell);
}

/** Owner id of `cell`, with the flag bits masked off. */
export function ownerOf(w: World, cell: number): number {
  return (w.ownership[cell] ?? OWNER_OCEAN) & OWNER_MASK;
}

export function isLandCell(w: World, cell: number): boolean {
  return ((w.terrain[cell] ?? 0) & TERRAIN_LAND_BIT) !== 0;
}

export function magnitudeOf(w: World, cell: number): number {
  return (w.terrain[cell] ?? 0) & TERRAIN_MAGNITUDE_MASK;
}

/**
 * Brute-force recomputation of one player's border set by scanning the whole grid.
 *
 * **Never call this from the simulation.** It exists so `world.test.ts` can assert that the
 * incrementally maintained set is exactly right after a hundred thousand random conquests — the bug
 * class this whole design is exposed to, and one that would otherwise surface as an unreproducible
 * desync twenty minutes into a match.
 */
export function recomputeBordersBruteForce(w: World, owner: number): CellSet {
  const out = new CellSet(1024);
  for (let cell = 0; cell < GRID_CELLS; cell++) {
    if (((w.ownership[cell] ?? OWNER_OCEAN) & OWNER_MASK) !== owner) continue;
    const count = neighbours4(cell, scratchInner);
    for (let i = 0; i < count; i++) {
      if (((w.ownership[scratchInner[i] ?? 0] ?? OWNER_OCEAN) & OWNER_MASK) !== owner) {
        out.add(cell);
        break;
      }
    }
  }
  return out;
}
