import { RNG_STATE_WORDS } from "./rng";
import type { SimState } from "./types";

/**
 * FNV-1a over everything that defines the simulation, and nothing that does not.
 *
 * This is the determinism oracle: two sims fed the same seed and the same commands must agree here
 * at every checkpoint. Its value comes entirely from what it covers — a hash that misses a field is
 * worse than no hash, because it reports agreement while the two states have already diverged.
 *
 * Deliberately excluded: anything display-only, anything recomputed from scratch each tick, and
 * `weightedCellTotal` — that last one is a *cache* of a sum over owned cells, so hashing it would
 * conflate "the caches disagree" with "the worlds disagree". The ownership grid it summarises is
 * hashed in full, so a real divergence is caught regardless.
 */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 16777619;

function fold(h: number, value: number): number {
  return Math.imul(h ^ (value | 0), FNV_PRIME);
}

/** Fold a string by char code. Weapon ids are ASCII and short; this is not a general string hash. */
function foldString(h: number, s: string): number {
  let acc = fold(h, s.length);
  for (let i = 0; i < s.length; i++) acc = fold(acc, s.charCodeAt(i));
  return acc;
}

const rngScratch = new Int32Array(RNG_STATE_WORDS);

/**
 * The ownership grid is the bulk of the cost. It is read through a `Uint32Array` view — two `Uint16`
 * cells per word — which halves the loop count for an identical result, because the pairing is
 * fixed and the whole array is covered either way. `GRID_CELLS` is even, so the view is exact with
 * no tail to handle.
 */
function foldOwnership(h: number, ownership: Uint16Array): number {
  const words = new Uint32Array(ownership.buffer, ownership.byteOffset, ownership.length >>> 1);
  let acc = h;
  for (let i = 0; i < words.length; i++) acc = Math.imul(acc ^ (words[i] ?? 0), FNV_PRIME);
  return acc;
}

function foldPlayers(h: number, s: SimState): number {
  let acc = h;
  // Ascending player id. `s.players` is dense and ordered, so this needs no sort — but it must
  // never become a Map, and that is why the contract types it as an array.
  for (let id = 1; id < s.players.length; id++) {
    const p = s.players[id];
    if (p === undefined) continue;
    acc = fold(acc, id);
    acc = fold(acc, p.industry);
    acc = fold(acc, p.manpower);
    acc = fold(acc, p.manpowerCap);
    acc = fold(acc, p.cells.size);
    acc = fold(acc, p.borders.size);
    acc = fold(acc, p.forceRatioPermille);
    acc = fold(acc, p.countervalueScore);
    acc = fold(acc, p.installationsStanding);
    acc = fold(acc, p.alive ? 1 : 0);
    acc = fold(acc, p.buildQueue.length);
    for (const order of p.buildQueue) {
      acc = foldString(acc, order.weaponId);
      acc = fold(acc, order.quantity);
      acc = fold(acc, order.ticksRemaining);
      acc = fold(acc, order.unitIndex ?? 0);
      acc = fold(acc, order.unitTicks?.length ?? 0);
      for (const ticks of order.unitTicks ?? []) acc = fold(acc, ticks);
    }
    // Inventory is a Map, so it is folded in sorted key order — Map insertion order depends on the
    // sequence of builds and would differ between two runs that reached the same state by different
    // routes (STANDARDS.md §1.2).
    const keys = [...p.inventory.keys()].sort();
    acc = fold(acc, keys.length);
    for (const k of keys) {
      acc = foldString(acc, k);
      acc = fold(acc, p.inventory.get(k) ?? 0);
    }
  }
  return acc;
}

function foldEntities(h: number, s: SimState): number {
  let acc = fold(h, s.installations.length);
  for (const inst of s.installations) {
    acc = fold(acc, inst.id);
    acc = fold(acc, inst.ownerId);
    acc = fold(acc, inst.cell);
    acc = fold(acc, inst.hp);
    acc = fold(acc, inst.interceptors);
    acc = fold(acc, inst.magazine);
    const ready = inst.readyRounds ? [...inst.readyRounds.entries()].sort(([a], [b]) => a.localeCompare(b)) : [];
    acc = fold(acc, ready.length);
    for (const [weaponId, count] of ready) { acc = foldString(acc, weaponId); acc = fold(acc, count); }
    acc = fold(acc, inst.reloadTicksRemaining ?? -1);
    const reloadQueue = inst.reloadQueue ?? [];
    acc = fold(acc, reloadQueue.length);
    for (const weaponId of reloadQueue) acc = foldString(acc, weaponId);
    acc = fold(acc, inst.hostPlatformUnitId);
  }
  acc = fold(acc, s.munitions.length);
  for (const m of s.munitions) {
    if (!m.active) {
      // A pooled slot that is free has undefined contents; hashing them would make the hash depend
      // on the history of the pool rather than on the state. Only the flag matters.
      acc = fold(acc, 0);
      continue;
    }
    acc = fold(acc, 1);
    acc = fold(acc, m.id);
    acc = fold(acc, m.ownerId);
    acc = fold(acc, m.xFp);
    acc = fold(acc, m.yFp);
    acc = fold(acc, m.targetCell);
    acc = fold(acc, m.engagedCount);
    acc = fold(acc, m.decoysLeft);
  }
  acc = fold(acc, s.navalUnits.length);
  return acc;
}

function foldTactical(h: number, s: SimState): number {
  const t = s.tactical;
  let acc = h;
  if (!t) return fold(acc, 0);
  acc = fold(acc, 1);
  acc = foldString(acc, t.mode);
  for (const values of [t.reconCells, t.reconUntil, t.reconReadyAt, t.airReadyAt, t.nextBotStrike,
    t.pendingBotFollowup, t.botTargets, t.commandIds, t.homeCells, t.initialCells, t.nextBotGround, t.countryIds]) {
    for (const value of values) acc = fold(acc, value);
  }
  for (const zone of t.airZones) {
    acc = fold(acc, zone.ownerId); acc = fold(acc, zone.cell);
    acc = fold(acc, zone.untilTick); acc = fold(acc, zone.radius);
  }
  for (const order of t.groundOrders) {
    if (!order) { acc = fold(acc, 0); continue; }
    acc = fold(acc, order.active ? 1 : 2); acc = fold(acc, order.originCell);
    acc = fold(acc, order.frontCell); acc = fold(acc, order.targetCell); acc = fold(acc, order.targetNationId);
    acc = fold(acc, order.startedTick); acc = fold(acc, order.endsTick); acc = fold(acc, order.captured);
    acc = fold(acc, order.manpowerSpent); acc = fold(acc, order.industrySpent); acc = fold(acc, order.cursor);
    for (const cell of order.path) acc = fold(acc, cell);
  }
  for (const known of t.known) for (const inst of known) {
    if (!inst) continue;
    acc = fold(acc, inst.id); acc = fold(acc, inst.hp); acc = fold(acc, inst.ownerId);
    acc = fold(acc, inst.cell); acc = fold(acc, inst.interceptors);
  }
  acc = fold(acc, t.reconUsed ? 1 : 0);
  acc = fold(acc, t.magazineDrained ? 1 : 0);
  acc = fold(acc, t.supportUsed ? 1 : 0);
  acc = fold(acc, t.blueprintsSaved);
  return fold(acc, t.playerLaunches);
}

export function hashState(s: SimState): number {
  let h = fold(FNV_OFFSET, s.tick);
  h = fold(h, s.commandSeq);
  h = fold(h, s.pendingCommands.length);
  h = foldOwnership(h, s.world.ownership);
  h = foldOwnership(h, s.world.troopDensity);
  h = foldPlayers(h, s);
  h = foldEntities(h, s);
  h = foldTactical(h, s);
  for (const id of [...s.designs.keys()].sort()) {
    h = foldString(h, id);
    const row = s.designs.get(id);
    if (row?.archetype === 'PROJECTILE') {
      h = fold(h, row.costInd); h = fold(h, row.rangeKm); h = fold(h, row.damageHp);
      h = fold(h, row.speedCellsPerTick); h = fold(h, row.stealth); h = fold(h, row.accuracy);
    }
  }

  // The generator's own state. Two sims can hold identical worlds and still be divergent if their
  // RNGs have advanced a different number of draws — the difference only becomes visible on the
  // next roll, by which point the cause is far behind.
  s.rng.snapshot(rngScratch);
  for (let i = 0; i < RNG_STATE_WORDS; i++) h = fold(h, rngScratch[i] ?? 0);

  h = fold(h, s.victory === null ? 0 : 1);
  if (s.victory !== null) {
    h = fold(h, s.victory.winnerPlayerId);
    h = fold(h, s.victory.tick);
    h = foldString(h, s.victory.kind);
  }
  return h >>> 0;
}
