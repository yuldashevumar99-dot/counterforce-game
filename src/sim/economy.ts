import {
  FACTORY_IND_BONUS_CAP_PERMILLE,
  FACTORY_IND_BONUS_PERMILLE,
  GRID_CELLS,
  IND_BASE_PER_TICK,
  IND_RATE_DEN,
  IND_RATE_NUM,
  MAGNITUDE_FOREST_MAX,
  MAGNITUDE_HIGHLAND_MAX,
  MAGNITUDE_PLAINS_MAX,
  MAX_PLAYERS,
  MP_CAP_BASE,
  MP_CAP_PER_CELL,
  MP_CAP_PER_CITY,
  MP_RATE_DEN,
  MP_RATE_NUM,
  OWNER_MASK,
  TERRAIN_LAND_BIT,
  TERRAIN_MAGNITUDE_IMPASSABLE,
  TERRAIN_MAGNITUDE_MASK,
  TERRAIN_WEIGHT_FOREST,
  TERRAIN_WEIGHT_HIGHLAND,
  TERRAIN_WEIGHT_MOUNTAIN,
  TERRAIN_WEIGHT_PLAINS,
} from "./constants";
import { InstallationType } from "./types";
import type { SimState } from "./types";

/**
 * Economy — step 2 of the tick order. Integer arithmetic throughout; no float ever touches a
 * resource, because a resource total feeds the state hash.
 */

/**
 * Magnitude → economic weight, precomputed. Index is the 5-bit terrain magnitude; land is checked
 * separately. A table rather than a branch chain because this is consulted once per ownership
 * change and the bands are fixed at build time.
 *
 * `TERRAIN_WEIGHT_URBAN` is deliberately absent: the map generator emits no urban terrain, because
 * population is modelled as CITY installations rather than as ground. The constant stays defined for
 * an installation bonus.
 */
const WEIGHT_BY_MAGNITUDE = new Uint8Array(32);
for (let m = 0; m < 32; m++) {
  WEIGHT_BY_MAGNITUDE[m] =
    m >= TERRAIN_MAGNITUDE_IMPASSABLE
      ? 0
      : m <= MAGNITUDE_PLAINS_MAX
        ? TERRAIN_WEIGHT_PLAINS
        : m <= MAGNITUDE_FOREST_MAX
          ? TERRAIN_WEIGHT_FOREST
          : m <= MAGNITUDE_HIGHLAND_MAX
            ? TERRAIN_WEIGHT_HIGHLAND
            : TERRAIN_WEIGHT_MOUNTAIN;
}

interface EconomyState {
  /** Owner of each cell as economy last saw it. The delta list records the *new* state only, so the
   * previous owner — whose total must be decremented — has to come from somewhere. */
  readonly shadow: Uint16Array;
  /** How far into `world.cellDeltas` this has already absorbed. */
  cursor: number;
  initialised: boolean;
}

/**
 * Per-simulation, not module-global: the determinism test runs two sims in one process and a shared
 * shadow would couple them. Same reasoning as the frontier heaps in `ground.ts`.
 */
const economyStates = new WeakMap<SimState, EconomyState>();

function economyStateFor(s: SimState): EconomyState {
  let es = economyStates.get(s);
  if (es === undefined) {
    es = { shadow: new Uint16Array(GRID_CELLS), cursor: 0, initialised: false };
    economyStates.set(s, es);
  }
  return es;
}

function weightOf(s: SimState, cell: number): number {
  const t = s.world.terrain[cell] ?? 0;
  if ((t & TERRAIN_LAND_BIT) === 0) return 0;
  return WEIGHT_BY_MAGNITUDE[t & TERRAIN_MAGNITUDE_MASK] ?? 0;
}

/** One full scan, once, to establish the baseline. Everything after this is incremental. */
function initialise(s: SimState, es: EconomyState): void {
  for (let id = 1; id <= MAX_PLAYERS; id++) {
    const p = s.players[id];
    if (p !== undefined) p.weightedCellTotal = 0;
  }
  for (let cell = 0; cell < GRID_CELLS; cell++) {
    const owner = (s.world.ownership[cell] ?? OWNER_MASK) & OWNER_MASK;
    es.shadow[cell] = owner;
    if (owner < 1 || owner > MAX_PLAYERS) continue;
    const p = s.players[owner];
    if (p !== undefined) p.weightedCellTotal += weightOf(s, cell);
  }
  es.cursor = s.world.cellDeltas.length;
  es.initialised = true;
}

/**
 * Fold every ownership change since the last call into the per-player weighted totals.
 *
 * Idempotent and cursor-driven, and called from **two** places: the start of `tickEconomy`, and
 * `drainCellDeltas` before it clears the list. That second call site is the important one — the
 * renderer drains on its own schedule, and if it cleared the list between `tickGround` writing to it
 * and the next `tickEconomy` reading it, every one of those cells would silently never be counted.
 */
export function absorbOwnershipChanges(s: SimState): void {
  const es = economyStateFor(s);
  if (!es.initialised) {
    initialise(s, es);
    return;
  }
  const deltas = s.world.cellDeltas;
  // Interleaved (cell, state) pairs — see `world.recordCellDelta` for why they are not packed.
  for (let i = es.cursor; i + 1 < deltas.length; i += 2) {
    const cell = deltas[i] ?? 0;
    const newOwner = (deltas[i + 1] ?? OWNER_MASK) & OWNER_MASK;
    const oldOwner = es.shadow[cell] ?? OWNER_MASK;
    if (oldOwner === newOwner) continue;
    const weight = weightOf(s, cell);
    if (oldOwner >= 1 && oldOwner <= MAX_PLAYERS) {
      const p = s.players[oldOwner];
      if (p !== undefined) p.weightedCellTotal -= weight;
    }
    if (newOwner >= 1 && newOwner <= MAX_PLAYERS) {
      const p = s.players[newOwner];
      if (p !== undefined) p.weightedCellTotal += weight;
    }
    es.shadow[cell] = newOwner;
  }
  es.cursor = deltas.length;
}

/** Called by `drainCellDeltas` when the list is emptied, so the cursor does not point past the end. */
export function resetDeltaCursor(s: SimState): void {
  economyStateFor(s).cursor = 0;
}

/** Factories and cities per player, counted once per tick rather than once per player. */
function countStructures(s: SimState, factories: Int32Array, cities: Int32Array): void {
  factories.fill(0);
  cities.fill(0);
  for (const inst of s.installations) {
    if (inst.hp <= 0) continue;
    if (inst.ownerId < 1 || inst.ownerId > MAX_PLAYERS) continue;
    if (inst.type === InstallationType.FACTORY) factories[inst.ownerId] = (factories[inst.ownerId] ?? 0) + 1;
    else if (inst.type === InstallationType.CITY) cities[inst.ownerId] = (cities[inst.ownerId] ?? 0) + 1;
  }
}

const factoryCount = new Int32Array(MAX_PLAYERS + 1);
const cityCount = new Int32Array(MAX_PLAYERS + 1);

/**
 * Advance each player's build queue and deliver finished orders into inventory.
 *
 * Delivery lands in `inventory`, not on the map. Turning an inventory item into a standing
 * installation is `PLACE_INSTALLATION`, handled in `installations.ts`, so this file never touches the world.
 */
function advanceBuildQueue(s: SimState, playerId: number, throughput: number): void {
  const p = s.players[playerId];
  if (p === undefined) return;
  let remaining = throughput;
  while (remaining > 0 && p.buildQueue.length > 0) {
    const order = p.buildQueue[0];
    if (order === undefined) break;
    order.ticksRemaining -= remaining;
    if (order.ticksRemaining > 0) break; // FIFO: nothing behind it starts until this finishes
    p.inventory.set(order.weaponId, (p.inventory.get(order.weaponId) ?? 0) + 1);
    order.quantity -= 1;
    if (order.quantity <= 0) p.buildQueue.shift();
    // Same designs fallback as the BUILD handler: without it, the second and subsequent units of a
    // player-designed salvo would each take one tick instead of the design's real build time.
    else {
      order.unitIndex = (order.unitIndex ?? 0) + 1;
      order.ticksRemaining = order.unitTicks?.[order.unitIndex] ??
        (s.arsenal.get(order.weaponId) ?? s.designs.get(order.weaponId))?.buildTicks ?? 1;
    }
    remaining -= 1;
  }
}

export function tickEconomy(s: SimState): void {
  absorbOwnershipChanges(s);
  countStructures(s, factoryCount, cityCount);

  for (let id = 1; id <= MAX_PLAYERS; id++) {
    const p = s.players[id];
    if (p === undefined || !p.alive) continue;

    // Industry. The factory bonus is per-mille and capped, so a player who stacks factories on one
    // cell does not run away with the match.
    const base = IND_BASE_PER_TICK + ((p.weightedCellTotal * IND_RATE_NUM) / IND_RATE_DEN | 0);
    const factories = factoryCount[id] ?? 0;
    let bonusPermille = factories * FACTORY_IND_BONUS_PERMILLE;
    if (bonusPermille > FACTORY_IND_BONUS_CAP_PERMILLE) bonusPermille = FACTORY_IND_BONUS_CAP_PERMILLE;
    p.industryPerTick = base + ((base * bonusPermille) / 1000 | 0);
    if (s.tactical) {
      let production = 1;
      for (const inst of s.installations) {
        if (inst.ownerId === id && inst.hp > 0 && inst.type === 'FACTORY') production += Math.ceil(2 * inst.hp / inst.maxHp);
      }
      p.industryPerTick = production + (s.tactical.mode === 'sovereignty'
        ? Math.min(3, Math.floor(Math.sqrt(p.cells.size) / 70)) : Math.floor(p.cells.size / 2000));
    }
    p.industry += p.industryPerTick;

    // Manpower, clamped so accrual never carries the pool past its cap.
    const cells = p.cells.size;
    p.manpowerCap = MP_CAP_BASE + cells * MP_CAP_PER_CELL + (cityCount[id] ?? 0) * MP_CAP_PER_CITY;
    if (s.tactical?.mode === 'sovereignty') p.manpowerCap = 60000 + Math.min(60000, cells * 5) + (cityCount[id] ?? 0) * 12000;
    const headroom = p.manpowerCap - p.manpower;
    let gain = (cells * MP_RATE_NUM) / MP_RATE_DEN | 0;
    if (s.tactical?.mode === 'sovereignty') gain = 20 + Math.min(40, Math.floor(Math.sqrt(cells) / 3));
    if (gain > headroom) gain = headroom > 0 ? headroom : 0;
    p.manpowerPerTick = gain;
    p.manpower += gain;

    const commandStanding = s.tactical && s.installations.some(i => i.ownerId === id && i.type === 'COMMAND' && i.hp > 0);
    advanceBuildQueue(s, id, commandStanding ? 2 : 1);
  }
}
