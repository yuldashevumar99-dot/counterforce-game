import { describe, expect, it } from "vitest";
import { CellSet } from "../src/sim/cellset";
import {
  GRID_CELLS,
  GRID_H,
  GRID_W,
  MAX_PLAYERS,
  OWNER_NEUTRAL,
  TERRAIN_LAND_BIT,
} from "../src/sim/constants";
import { FlatMinHeap } from "../src/sim/heap";
import { createRng } from "../src/sim/rng";
import type { Player, World, WorldMapData } from "../src/sim/types";
import { Doctrine } from "../src/sim/types";
import {
  createWorld,
  neighbours4,
  ownerOf,
  recomputeBordersBruteForce,
  setOwner,
} from "../src/sim/world";

/**
 * Indexed access with a real check. `noUncheckedIndexedAccess` is on, so tests need this rather than `!`. Throwing is the right behaviour: an
 * out-of-range read in a test is a broken test, not a tolerable `undefined`.
 */
function at<T>(arr: ArrayLike<T | undefined>, i: number): T {
  const v = arr[i];
  if (v === undefined) throw new Error(`test index ${i} out of range (length ${arr.length})`);
  return v;
}

function makePlayer(id: number): Player {
  return {
    id,
    nationId: `N${id}`,
    doctrine: Doctrine.BLITZ,
    isHuman: false,
    difficulty: 2,
    industry: 0,
    manpower: 1_000_000,
    manpowerCap: 1_000_000,
    industryPerTick: 0,
    manpowerPerTick: 0,
    forceRatioPermille: 500,
    countervalueScore: 0,
    cells: new CellSet(1024),
    borders: new CellSet(1024),
    weightedCellTotal: 0,
    installationsStanding: 0,
    inventory: new Map(),
    buildQueue: [],
    alive: true,
  };
}

/** An all-land world. Ownership, not terrain, is what these tests exercise. */
function makeAllLandWorld(): World {
  const terrain = new Uint8Array(GRID_CELLS);
  terrain.fill(TERRAIN_LAND_BIT);
  const navCells = GRID_CELLS / 64;
  const map: WorldMapData = {
    terrain,
    nations: new Uint16Array(GRID_CELLS),
    nav: new Uint8Array(navCells),
    oceanComponent: new Uint16Array(navCells),
  };
  return createWorld(map);
}

function makePlayers(): Player[] {
  const players: Player[] = [makePlayer(0)];
  for (let id = 1; id <= MAX_PLAYERS; id++) players.push(makePlayer(id));
  return players;
}

describe("CellSet", () => {
  it("matches Set semantics over 100k adds and random deletes", () => {
    const rng = createRng(0xc0ffee);
    const mine = new CellSet(64);
    const reference = new Set<number>();

    for (let i = 0; i < 100_000; i++) {
      const v = rng.nextInt(150_000);
      expect(mine.add(v)).toBe(!reference.has(v));
      reference.add(v);
    }
    expect(mine.size).toBe(reference.size);

    let deletes = 0;
    for (let i = 0; i < 60_000; i++) {
      const v = rng.nextInt(150_000);
      const had = reference.has(v);
      expect(mine.delete(v)).toBe(had);
      reference.delete(v);
      if (had) deletes++;
    }
    expect(deletes).toBeGreaterThan(1000);
    expect(mine.size).toBe(reference.size);

    // Insertion order must survive tombstoning and compaction.
    const mineOrder: number[] = [];
    mine.forEach((v) => mineOrder.push(v));
    expect(mineOrder).toEqual([...reference]);

    for (const v of reference) expect(mine.has(v)).toBe(true);
    expect(mine.has(999_999)).toBe(false);

    const sorted = mine.toSortedArray();
    expect(sorted.length).toBe(reference.size);
    for (let i = 1; i < sorted.length; i++) {
      expect(at(sorted, i - 1) <= at(sorted, i)).toBe(true);
    }
  });

  it("re-adding after delete appends at the end, as Set does", () => {
    const s = new CellSet(8);
    s.add(1);
    s.add(2);
    s.add(3);
    s.delete(1);
    s.add(1);
    const order: number[] = [];
    s.forEach((v) => order.push(v));
    expect(order).toEqual([2, 3, 1]);
  });
});

describe("FlatMinHeap", () => {
  it("dequeues 100k random entries in non-decreasing priority order", () => {
    const rng = createRng(7);
    const heap = new FlatMinHeap(16);
    // Values are cell handles and live in a Uint32Array, so they must be non-negative. Priorities
    // are Int32 and genuinely go negative — a fully-surrounded cell scores below zero early in a
    // match — so the priority stream is what this exercises, looked up by value.
    const priorityOf = new Int32Array(100_000);
    for (let i = 0; i < 100_000; i++) {
      const p = rng.nextInt(1 << 30) - (1 << 29);
      priorityOf[i] = p;
      heap.enqueue(i, p);
    }
    expect(heap.size()).toBe(100_000);

    let previous = -(1 << 30);
    let negatives = 0;
    for (let i = 0; i < 100_000; i++) {
      const p = at(priorityOf, heap.dequeue());
      expect(p >= previous).toBe(true);
      if (p < 0) negatives++;
      previous = p;
    }
    expect(heap.size()).toBe(0);
    expect(negatives).toBeGreaterThan(1000); // negative priorities really were exercised
  });
});

describe("neighbours4", () => {
  const out = new Int32Array(4);

  it("returns N, S, W, E in that order away from the edges", () => {
    const cell = 100 * GRID_W + 100;
    expect(neighbours4(cell, out)).toBe(4);
    expect(at(out, 0)).toBe(cell - GRID_W);
    expect(at(out, 1)).toBe(cell + GRID_W);
    expect(at(out, 2)).toBe(cell - 1);
    expect(at(out, 3)).toBe(cell + 1);
  });

  it("wraps horizontally so the antimeridian is continuous", () => {
    const y = 500;
    const west = y * GRID_W;
    expect(neighbours4(west, out)).toBe(4);
    expect(at(out, 2)).toBe(y * GRID_W + GRID_W - 1);

    const east = y * GRID_W + GRID_W - 1;
    neighbours4(east, out);
    expect(at(out, 3)).toBe(y * GRID_W);
  });

  it("does not wrap vertically; polar rows have three neighbours", () => {
    const top = 42;
    expect(neighbours4(top, out)).toBe(3);
    expect(at(out, 0)).toBe(top + GRID_W); // S is first, because N does not exist

    const bottom = (GRID_H - 1) * GRID_W + 42;
    expect(neighbours4(bottom, out)).toBe(3);
    expect(at(out, 0)).toBe(bottom - GRID_W);
  });
});

describe("border maintenance", () => {
  it("matches a brute-force rescan after 100,000 random conquests", () => {
    const world = makeAllLandWorld();
    const players = makePlayers();

    const rng = createRng(0x5eed);
    for (let i = 0; i < 100_000; i++) {
      setOwner(world, players, rng.nextInt(GRID_CELLS), 1 + rng.nextInt(MAX_PLAYERS));
    }

    let owned = 0;
    for (let id = 1; id <= MAX_PLAYERS; id++) owned += at(players, id).cells.size;
    expect(owned).toBeGreaterThan(90_000);

    for (let id = 1; id <= MAX_PLAYERS; id++) {
      const player = at(players, id);
      const brute = recomputeBordersBruteForce(world, id);
      expect(brute.size).toBe(player.borders.size);
      const incremental = player.borders.toSortedArray();
      const expected = brute.toSortedArray();
      expect(incremental.length).toBe(expected.length);
      for (let k = 0; k < expected.length; k++) {
        expect(at(incremental, k)).toBe(at(expected, k));
      }
    }
  });

  it("keeps cells and borders consistent when ownership reverts to neutral", () => {
    const world = makeAllLandWorld();
    const players = makePlayers();
    const one = at(players, 1);

    const centre = 500 * GRID_W + 500;
    setOwner(world, players, centre, 1);
    expect(one.cells.size).toBe(1);
    expect(one.borders.size).toBe(1); // alone, so every neighbour differs

    const buf = new Int32Array(4);
    const n = neighbours4(centre, buf);
    for (let i = 0; i < n; i++) setOwner(world, players, at(buf, i), 1);
    expect(one.cells.size).toBe(5);
    expect(one.borders.has(centre)).toBe(false); // fully enclosed by its own cells

    setOwner(world, players, centre, OWNER_NEUTRAL);
    expect(one.cells.has(centre)).toBe(false);
    expect(one.borders.has(centre)).toBe(false);
    expect(ownerOf(world, centre)).toBe(OWNER_NEUTRAL);
    for (let i = 0; i < n; i++) expect(one.borders.has(at(buf, i))).toBe(true);
  });
});
