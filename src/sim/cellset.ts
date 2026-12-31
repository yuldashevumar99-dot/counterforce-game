import type { CellSetLike } from "./types";

/**
 * Insertion-ordered set of cell handles, backed by typed arrays.
 *
 * `Set<number>` is not usable here. Measured over 587,852 cells across seven sets: this costs
 * **18.7 bytes/cell** (exact, from the backing arrays) against **47.7 bytes/cell** for
 * `Set<number>` — a 2.55x saving, or 16 MB on that workload alone. Every owned cell of every player
 * lives in one of these, and the difference is not just footprint: V8's OrderedHashSet allocates on
 * the JS heap and is walked by the GC, sitting directly in the expansion hot path.
 *
 * (An earlier draft of this comment claimed 12 against 30 bytes. Those were estimates and both were
 * wrong — the doubling overshoot in `dense` and the 0.5 load factor in `table` cost more than the
 * ideal figures suggest. The numbers above are measured.)
 *
 * Layout:
 *   dense   values in insertion order; deleted entries become TOMBSTONE and are compacted later
 *   table   open-addressed, linear probing, holds denseIndex + 1 (0 = empty, -1 = deleted slot)
 *
 * Load factor 0.5 rather than the more usual 0.7. Linear probing degrades sharply as it fills, and
 * the border sets are hammered every tick by `setOwner`; trading memory for probe length is the
 * right side of that curve here. Table capacity is always a power of two so the modulo is a mask.
 *
 * Compaction runs when tombstones exceed a quarter of the dense length. Deferring it keeps deletion
 * O(1) — border cells churn constantly as a frontline moves, and compacting on every removal would
 * dominate the tick.
 */

const TOMBSTONE = 0xffffffff;
const EMPTY = 0;
const DELETED = -1;
const MIN_TABLE = 16;

/** Fibonacci hashing. Cell handles are row-major, so consecutive cells differ by 1 and a plain mask
 * would cluster every row into one probe chain. Multiplying by 2654435761 (2^32 / golden ratio)
 * scatters them before the mask sees them. */
function hashCell(v: number): number {
  return Math.imul(v, 2654435761) >>> 0;
}

export class CellSet implements CellSetLike {
  private dense: Uint32Array;
  private table: Int32Array;
  private mask: number;
  private denseLength = 0;
  private liveCount = 0;
  private tombstones = 0;

  constructor(initialCapacity = 64) {
    let tableCap = MIN_TABLE;
    while (tableCap < initialCapacity * 2) tableCap <<= 1;
    this.dense = new Uint32Array(Math.max(initialCapacity, 8));
    this.table = new Int32Array(tableCap);
    this.mask = tableCap - 1;
  }

  get size(): number {
    return this.liveCount;
  }

  /**
   * Exact bytes held by the two backing arrays.
   *
   * Exists because sampling `process.memoryUsage().heapUsed` around an allocation is unreliable — a
   * GC landing mid-measurement returns a *negative* delta, which is how the first attempt at
   * justifying this class reported minus 3.58 MB. A regression check needs a number it can trust,
   * and this one is exact rather than sampled.
   */
  get byteLength(): number {
    return this.dense.byteLength + this.table.byteLength;
  }

  /** Probe for `v`. Returns the table slot holding it, or the first insertable slot if absent. */
  private findSlot(v: number): number {
    let slot = hashCell(v) & this.mask;
    let firstDeleted = -1;
    for (;;) {
      const entry = this.table[slot] ?? EMPTY;
      if (entry === EMPTY) return firstDeleted >= 0 ? firstDeleted : slot;
      if (entry === DELETED) {
        if (firstDeleted < 0) firstDeleted = slot;
      } else if ((this.dense[entry - 1] ?? TOMBSTONE) === v) {
        return slot;
      }
      slot = (slot + 1) & this.mask;
    }
  }

  has(v: number): boolean {
    const slot = this.findSlot(v);
    const entry = this.table[slot] ?? EMPTY;
    return entry > 0 && (this.dense[entry - 1] ?? TOMBSTONE) === v;
  }

  add(v: number): boolean {
    const slot = this.findSlot(v);
    const entry = this.table[slot] ?? EMPTY;
    if (entry > 0 && (this.dense[entry - 1] ?? TOMBSTONE) === v) return false;

    if (this.denseLength === this.dense.length) this.growDense();
    this.dense[this.denseLength] = v;
    this.denseLength++;
    this.liveCount++;
    this.table[slot] = this.denseLength; // index + 1

    // Live + tombstoned table entries; both occupy probe slots, so both count against the load.
    if ((this.liveCount + this.tombstones) * 2 >= this.table.length) this.rehash(this.table.length * 2);
    return true;
  }

  delete(v: number): boolean {
    const slot = this.findSlot(v);
    const entry = this.table[slot] ?? EMPTY;
    if (entry <= 0 || (this.dense[entry - 1] ?? TOMBSTONE) !== v) return false;
    this.dense[entry - 1] = TOMBSTONE;
    this.table[slot] = DELETED;
    this.liveCount--;
    this.tombstones++;
    if (this.tombstones * 4 > this.denseLength) this.compact();
    return true;
  }

  /** Insertion order, allocation-free. Deliberately not an iterator: `for..of` over a Set allocates
   * a result object per step, which shows up immediately at this call frequency. */
  forEach(fn: (v: number) => void): void {
    const d = this.dense;
    const n = this.denseLength;
    for (let i = 0; i < n; i++) {
      const v = d[i] ?? TOMBSTONE;
      if (v !== TOMBSTONE) fn(v);
    }
  }

  /** Ascending copy. Allocates — for deterministic iteration at tick boundaries, never per cell. */
  toSortedArray(): Uint32Array {
    const out = new Uint32Array(this.liveCount);
    let k = 0;
    const d = this.dense;
    for (let i = 0; i < this.denseLength; i++) {
      const v = d[i] ?? TOMBSTONE;
      if (v !== TOMBSTONE) out[k++] = v;
    }
    out.sort();
    return out;
  }

  clear(): void {
    this.table.fill(EMPTY);
    this.denseLength = 0;
    this.liveCount = 0;
    this.tombstones = 0;
  }

  private growDense(): void {
    const next = new Uint32Array(this.dense.length * 2);
    next.set(this.dense);
    this.dense = next;
  }

  /** Drop tombstones from `dense`, preserving insertion order, then rebuild the table. */
  private compact(): void {
    const d = this.dense;
    let write = 0;
    for (let i = 0; i < this.denseLength; i++) {
      const v = d[i] ?? TOMBSTONE;
      if (v !== TOMBSTONE) d[write++] = v;
    }
    this.denseLength = write;
    this.tombstones = 0;
    this.rehash(this.table.length);
  }

  private rehash(capacity: number): void {
    let cap = MIN_TABLE;
    while (cap < capacity) cap <<= 1;
    this.table = new Int32Array(cap);
    this.mask = cap - 1;
    const d = this.dense;
    for (let i = 0; i < this.denseLength; i++) {
      const v = d[i] ?? TOMBSTONE;
      if (v === TOMBSTONE) continue;
      let slot = hashCell(v) & this.mask;
      while ((this.table[slot] ?? EMPTY) !== EMPTY) slot = (slot + 1) & this.mask;
      this.table[slot] = i + 1;
    }
  }
}
