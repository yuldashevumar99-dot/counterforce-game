import { CellSet } from "./cellset";
import {
  FORCE_RATIO_DEFAULT_PERMILLE,
  FORCE_RATIO_MAX_PERMILLE,
  FORCE_RATIO_MIN_PERMILLE,
  MAX_BUILD_QUEUE_LENGTH,
  MAX_MUNITIONS,
  MAX_NAVAL_UNITS,
  MAX_PLAYERS,
  MAX_SORTIES,
  MP_CAP_BASE,
  VICTORY_CHECK_INTERVAL,
} from "./constants";
import { resolveImpacts } from "./damage";
import { tickDefense } from "./defense";
import { absorbOwnershipChanges, resetDeltaCursor, tickEconomy } from "./economy";
import { tickGround } from "./ground";
import { applyCombatCommand, tickInstallations } from "./installations";
import { tickStrike } from "./strike";
import { createRng } from "./rng";
import { quoteProduction } from './production';
import { AltitudeBand, MunitionClass } from "./types";
import type { Command, Munition, Player, SimConfig, SimState, SortiePool, VictoryResult } from "./types";
import { createWorld, drainCellDeltas as drainWorldDeltas } from "./world";

/**
 * The simulation spine: the tick order, the command queue, and nothing else.
 *
 * There is no timer, no `requestAnimationFrame` and no wall clock anywhere in this file. The
 * accumulator, the catch-up clamp and the speed multiplier all live in the caller, because
 * a simulation that reads a clock is no longer reproducible from a seed.
 */

/**
 * The modules the spine calls each tick.
 *
 * The tick order is locked in this table, so a new feature supplies a body rather than choosing a
 * position. Entries nobody has filled yet are no-ops. A mutable table was chosen over `if (s.modules.x)` branching for two reasons: the call site
 * stays unconditional so the order is readable as a straight list, and there is no per-tick branch
 * on a field that will be non-null for the entire life of the product.
 *
 * Replacing an entry is how a feature plugs in. Reordering `step()` changes the rules of the game.
 */
export interface SimHooks {
  tickInstallations: (s: SimState) => void;
  rebuildDetection: (s: SimState) => void;
  tickAir: (s: SimState) => void;
  tickNaval: (s: SimState) => void;
  tickStrike: (s: SimState) => void;
  tickDefense: (s: SimState) => void;
  resolveImpacts: (s: SimState) => void;
  tickBots: (s: SimState) => void;
  checkVictory: (s: SimState) => VictoryResult | null;
  /** Commands this file does not handle natively. Returns true if it consumed the command. */
  applyCommand: (s: SimState, c: Command) => boolean;
}

const noop = (): void => {};

export const simHooks: SimHooks = {
  tickInstallations,
  rebuildDetection: noop, // coverage composition and stealth
  tickAir: noop, // sorties and regional air superiority
  tickNaval: noop, // flow-field movement and platforms
  tickStrike,
  tickDefense,
  resolveImpacts,
  tickBots: noop, // opponent doctrines
  checkVictory: () => null, // domination, elimination, timeout
  applyCommand: applyCombatCommand, // launch and place
};

/**
 * The standing army a nation starts with, before any territory produces anything.
 *
 * Not flavour — it breaks a cold-start deadlock. Manpower accrues as `cells * MP_RATE_NUM /
 * MP_RATE_DEN`, which is `cells / 20` under integer division and therefore **exactly zero below 20
 * cells**. A player seeded on a single capital cell with zero manpower can never take a second one:
 * they need cells to earn manpower and manpower to take cells. Found by the determinism test, which
 * ran 3,000 ticks and reported seven cells owned across seven players — every one of them still
 * sitting on its start cell.
 *
 * 20,000 is roughly 800 cells at `GROUND_TROOPS_PER_CELL`, which carries a player well past the
 * 20-cell threshold where accrual becomes non-zero and self-sustaining. It is a balance value.
 */
const STARTING_MANPOWER = 20_000;

function makePlayer(id: number, seat: SimConfig["seats"][number]): Player {
  return {
    id,
    nationId: seat.nationId,
    doctrine: seat.doctrine,
    isHuman: seat.isHuman,
    difficulty: seat.difficulty,
    industry: 0,
    manpower: id === 0 ? 0 : STARTING_MANPOWER, // index 0 is the placeholder, never played
    manpowerCap: MP_CAP_BASE,
    industryPerTick: 0,
    manpowerPerTick: 0,
    forceRatioPermille: FORCE_RATIO_DEFAULT_PERMILLE,
    countervalueScore: 0,
    cells: new CellSet(4096),
    borders: new CellSet(4096),
    weightedCellTotal: 0,
    installationsStanding: 0,
    inventory: new Map(),
    buildQueue: [],
    alive: true,
  };
}

/** Pooled and pre-allocated. A launch takes a free slot; nothing allocates mid-tick (STANDARDS.md §3). */
function makeMunitionPool(): { munitions: Munition[]; free: Int32Array; freeCount: number } {
  const munitions: Munition[] = [];
  const free = new Int32Array(MAX_MUNITIONS);
  for (let i = 0; i < MAX_MUNITIONS; i++) {
    munitions.push({
      id: i,
      weaponId: "",
      ownerId: 0,
      active: false,
      xFp: 0,
      yFp: 0,
      stepXFp: 0,
      stepYFp: 0,
      targetCell: 0,
      launchTick: 0,
      altitudeBand: AltitudeBand.LOW,
      munitionClass: MunitionClass.CRUISE,
      stealthFp: 0,
      speedCellsPerTickFp: 0,
      decoysLeft: 0,
      engagedCount: 0,
    });
    free[i] = MAX_MUNITIONS - 1 - i; // pop from the end, so slots issue in ascending id order
  }
  return { munitions, free, freeCount: MAX_MUNITIONS };
}

function makeSortiePool(): SortiePool {
  const n = MAX_SORTIES;
  const free = new Int32Array(n);
  for (let i = 0; i < n; i++) free[i] = n - 1 - i;
  return {
    state: new Uint8Array(n),
    missionType: new Uint8Array(n),
    ownerId: new Uint8Array(n),
    weaponIndex: new Uint16Array(n),
    baseSlot: new Uint16Array(n),
    targetCell: new Int32Array(n),
    posXFp: new Int32Array(n),
    posYFp: new Int32Array(n),
    wayXFp: new Int32Array(n),
    wayYFp: new Int32Array(n),
    homeXFp: new Int32Array(n),
    homeYFp: new Int32Array(n),
    speedCellsPerTickFp: new Int32Array(n),
    fuelCellsFp: new Int32Array(n),
    fuelCapacityCellsFp: new Int32Array(n),
    hpFp: new Int32Array(n),
    airToAirFp: new Int32Array(n),
    stealthFp: new Int32Array(n),
    detectionRadiusCells: new Int32Array(n),
    hardpointsLeft: new Uint8Array(n),
    onStationTicksLeft: new Uint16Array(n),
    turnaroundTicksLeft: new Uint16Array(n),
    regionIndex: new Int16Array(n),
    rngSalt: new Uint32Array(n),
    freeSlots: free,
    sortiesPerBase: new Uint16Array(MAX_NAVAL_UNITS),
    freeCount: n,
    emitterVersion: 0,
  };
}

export function createSim(cfg: SimConfig): SimState {
  const world = createWorld(cfg.map);
  const players: Player[] = [makePlayer(0, { nationId: "", doctrine: "BLITZ", isHuman: false, difficulty: 0 })];
  const seatCount = Math.min(cfg.seats.length, MAX_PLAYERS);
  for (let i = 0; i < seatCount; i++) {
    const seat = cfg.seats[i];
    if (seat !== undefined) players.push(makePlayer(i + 1, seat));
  }
  const pool = makeMunitionPool();

  return {
    config: cfg,
    world,
    rng: createRng(cfg.seed),
    tick: 0,
    commandSeq: 0,
    pendingCommands: [],
    players,
    installations: [],
    installationIdByCell: new Map(),
    munitions: pool.munitions,
    munitionFreeSlots: pool.free,
    munitionFreeCount: pool.freeCount,
    sorties: makeSortiePool(),
    navalUnits: [],
    engagements: [],
    impacts: [],
    impactSeq: 0,
    arsenal: cfg.arsenal,
    designs: new Map(),
    stats: { cellFlipsThisTick: 0, cellFlipsTotal: 0 },
    victory: null,
    sourcesDirty: true,
  };
}

/**
 * Take the next sequence number. Callers stamp it onto the command they are about to push.
 *
 * `Command.seq` is readonly and supplied by the caller rather than assigned inside `pushCommand`,
 * which looks like a footgun and is deliberate: under multiplayer the number arrives off the wire
 * with the command, and the ordering must be a property of the command itself rather than of when
 * this client happened to receive it. Re-stamping on arrival would make two clients disagree.
 */
export function nextCommandSeq(s: SimState): number {
  const seq = s.commandSeq;
  s.commandSeq = seq + 1;
  return seq;
}

/**
 * Queue a command for the next drain.
 *
 * The pair (playerId, seq) is what `drainCommands` sorts by, and it is the entire reason a replay
 * reproduces: two clients receiving the same commands in any arrival order apply them in the same
 * order.
 */
export function pushCommand(s: SimState, c: Command): void {
  s.pendingCommands.push(c);
}

function applyNatively(s: SimState, c: Command): boolean {
  const player = s.players[c.playerId];
  if (player === undefined || !player.alive) return true; // consumed and discarded

  if (c.kind === "SET_FORCE_RATIO") {
    let permille = c.forceRatioPermille | 0;
    if (permille < FORCE_RATIO_MIN_PERMILLE) permille = FORCE_RATIO_MIN_PERMILLE;
    if (permille > FORCE_RATIO_MAX_PERMILLE) permille = FORCE_RATIO_MAX_PERMILLE;
    player.forceRatioPermille = permille;
    return true;
  }

  if (c.kind === "BUILD") {
    // Designs as well as catalogue rows. Without the fallback a player can *launch* a missile they
    // designed, because LAUNCH_MUNITION already resolves against `designs`, but can never
    // produce one, which makes the designer decorative.
    const row = s.arsenal.get(c.weaponId) ?? s.designs.get(c.weaponId);
    if (row === undefined) return true;
    if (player.buildQueue.length >= MAX_BUILD_QUEUE_LENGTH) return true;
    // Pending commands are already being drained in order; count only accepted queue entries.
    const quote = quoteProduction(s, c.playerId, row, c.quantity, false);
    if (!quote.valid || player.industry < quote.totalCost) return true;
    player.industry -= quote.totalCost; // The displayed batch price is locked and paid at acceptance.
    player.buildQueue.push({ weaponId: c.weaponId, quantity: quote.quantity,
      ticksRemaining: quote.unitTicks[0] ?? row.buildTicks, unitTicks: quote.unitTicks, unitIndex: 0 });
    return true;
  }

  return false;
}

/**
 * Apply every queued command in (player id, sequence) order, then clear.
 *
 * Sorting rather than applying in arrival order is the whole reproducibility contract. Arrival order
 * is a property of the network; this order is a property of the commands themselves.
 */
function drainCommands(s: SimState): void {
  const queue = s.pendingCommands;
  if (queue.length === 0) return;
  queue.sort((a, b) => (a.playerId !== b.playerId ? a.playerId - b.playerId : a.seq - b.seq));
  for (const c of queue) {
    if (!applyNatively(s, c)) simHooks.applyCommand(s, c);
  }
  queue.length = 0;
}

/**
 * One simulation tick — exactly 13 steps, in this order, no more and no less. Features fill in a
 * hook; nothing reorders this list.
 */
export function step(s: SimState): void {
  if (s.victory !== null) return;
  drainCommands(s); // 1
  tickEconomy(s); // 2
  simHooks.tickInstallations(s); // 3
  tickGround(s); // 4
  simHooks.rebuildDetection(s); // 5
  simHooks.tickAir(s); // 6
  simHooks.tickNaval(s); // 7
  simHooks.tickStrike(s); // 8
  simHooks.tickDefense(s); // 9
  simHooks.resolveImpacts(s); // 10
  simHooks.tickBots(s); // 11
  if (s.tick % VICTORY_CHECK_INTERVAL === 0) s.victory = simHooks.checkVictory(s); // 12
  s.tick += 1; // 13
}

/**
 * Hand the renderer everything that changed and clear the list.
 *
 * Economy absorbs first. The renderer drains on its own schedule, and if it emptied the list between
 * `tickGround` writing to it and the next `tickEconomy` reading it, those cells would never be
 * counted into any player's weighted total — a slow economic drift with no visible cause.
 */
export function drainCellDeltas(s: SimState): Uint32Array {
  absorbOwnershipChanges(s);
  const out = drainWorldDeltas(s.world);
  resetDeltaCursor(s);
  return out;
}
