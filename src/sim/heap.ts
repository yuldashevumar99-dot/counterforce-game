/**
 * Flat binary min-heap for the expansion frontier.
 *
 * Two parallel typed arrays rather than an array of `{value, priority}` objects: the frontier turns
 * over thousands of entries per tick and object churn there is the difference between a 3 ms tick
 * and a GC pause. There is deliberately no comparator callback — the comparison is a single `<` on
 * an `Int32Array` read, and a megamorphic call in the sift loop costs more than the whole heap.
 *
 * Priorities are Q16.16 and monotonically increasing over a match (see `ground.ts`: the current tick
 * is added to every priority, so the heap behaves as a time-ordered queue). A 24,000-tick match
 * reaches ~1.6e9, inside int32.
 *
 * Stale entries are expected and are the design: `ground.ts` re-validates on dequeue and drops
 * anything that no longer qualifies, rather than searching the heap to remove it. Removal by value
 * would be O(n) per change; dropping on dequeue is O(1).
 */
export class FlatMinHeap {
  private values: Uint32Array;
  private priorities: Int32Array;
  private count = 0;

  constructor(initialCapacity = 256) {
    const cap = Math.max(16, initialCapacity);
    this.values = new Uint32Array(cap);
    this.priorities = new Int32Array(cap);
  }

  size(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  /**
   * `value` is a cell handle and is stored unsigned — passing a negative number silently reads back
   * as a large positive one. `priority` is Int32 and may be negative; it routinely is, because a
   * cell the attacker already surrounds scores below zero early in a match.
   */
  enqueue(value: number, priority: number): void {
    if (this.count === this.values.length) this.grow();
    let i = this.count;
    this.values[i] = value;
    this.priorities[i] = priority;
    this.count++;

    // Sift up.
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((this.priorities[parent] ?? 0) <= (this.priorities[i] ?? 0)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  /** Removes and returns the lowest-priority value. Caller must check `size()` first; an empty heap
   * returns 0, which is a valid cell handle, so there is no in-band error value to test for. */
  dequeue(): number {
    if (this.count === 0) return 0;
    const top = this.values[0] ?? 0;
    this.count--;
    if (this.count > 0) {
      this.values[0] = this.values[this.count] ?? 0;
      this.priorities[0] = this.priorities[this.count] ?? 0;
      this.siftDown(0);
    }
    return top;
  }

  private siftDown(start: number): void {
    let i = start;
    const n = this.count;
    for (;;) {
      const left = i * 2 + 1;
      if (left >= n) break;
      const right = left + 1;
      let smallest = left;
      if (right < n && (this.priorities[right] ?? 0) < (this.priorities[left] ?? 0)) smallest = right;
      if ((this.priorities[i] ?? 0) <= (this.priorities[smallest] ?? 0)) break;
      this.swap(i, smallest);
      i = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const v = this.values[a] ?? 0;
    const p = this.priorities[a] ?? 0;
    this.values[a] = this.values[b] ?? 0;
    this.priorities[a] = this.priorities[b] ?? 0;
    this.values[b] = v;
    this.priorities[b] = p;
  }

  private grow(): void {
    const nextValues = new Uint32Array(this.values.length * 2);
    nextValues.set(this.values);
    this.values = nextValues;
    const nextPriorities = new Int32Array(this.priorities.length * 2);
    nextPriorities.set(this.priorities);
    this.priorities = nextPriorities;
  }
}
