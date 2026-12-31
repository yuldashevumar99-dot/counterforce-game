/**
 * Every fixed number the simulation is built on.
 *
 * Two kinds of value live here and they are not the same kind of thing:
 *
 *   - **Structural** — grid dimensions, bit layouts, tick rate, owner sentinels. Changing one of
 *     these invalidates the committed map binaries or the state hash. They are contract.
 *   - **Tunable** — every rate, weight, budget and threshold below the structural block. These are
 *     a starting point sized to be *plausible*, not a balance pass.
 *     Each carries a comment saying what it controls, so a balance pass has something to reason from.
 *
 * Nothing here is derived at load time and nothing here is a float: resource accounting is
 * integer only, and a float literal in this file would reach the state hash.
 */

// -------------------------------------------------------------------------------------------------
// Structural — the world grid
// -------------------------------------------------------------------------------------------------

export const GRID_W = 2048;
export const GRID_H = 1024;
export const GRID_CELLS = 2097152;

/** Equatorial circumference in km. One cell is 40075 / 2048 = 19.567 km wide. */
export const EARTH_EQUATOR_KM = 40075;

/** Air-superiority and detection supergrid. One region covers 32 x 32 cells. */
export const REGION_W = 64;
export const REGION_H = 32;
export const REGION_CELLS = 2048;
export const REGION_SIZE_CELLS = 32;

/** Naval navigation grid: an 8x downsample of the world, so 256 x 128. */
export const NAV_SCALE = 8;
export const NAV_W = 256;
export const NAV_H = 128;
export const NAV_CELLS = 32768;

// -------------------------------------------------------------------------------------------------
// Structural — time
// -------------------------------------------------------------------------------------------------

export const TICK_HZ = 10;
/** 100 ms of wall clock per tick. The renderer interpolates between ticks; the sim never sub-steps. */
export const TICK_MS = 100;
/** 24,000 ticks is 40 minutes at 1x. At the cap the highest score wins. */
export const MATCH_TICK_CAP = 24000;
export const VICTORY_CHECK_INTERVAL = 100;
/**
 * Ceiling on ticks stepped in one animation frame. Without it a frame that ran long asks for more
 * catch-up than the next frame can afford and the loop spirals. Five ticks is half a second of
 * simulated time — enough to absorb a GC pause, short enough that the user sees a stutter, not a
 * jump.
 */
export const MAX_CATCHUP_TICKS = 5;

// -------------------------------------------------------------------------------------------------
// Structural — terrain byte layout
// -------------------------------------------------------------------------------------------------

export const TERRAIN_LAND_BIT = 0x80;
export const TERRAIN_SHORELINE_BIT = 0x40;
export const TERRAIN_OCEAN_BIT = 0x20;
export const TERRAIN_MAGNITUDE_MASK = 0x1f;

/** Magnitude 31 is impassable: no expansion, installation or landing. Sovereignty may hold it as national land. */
export const TERRAIN_MAGNITUDE_IMPASSABLE = 31;
/** Upper bound of each terrain class, inclusive. 0-7 plains, 8-15 forest, 16-23 highland, 24-30 mountain. */
export const MAGNITUDE_PLAINS_MAX = 7;
export const MAGNITUDE_FOREST_MAX = 15;
export const MAGNITUDE_HIGHLAND_MAX = 23;
export const MAGNITUDE_MOUNTAIN_MAX = 30;

// -------------------------------------------------------------------------------------------------
// Structural — ownership word layout
// -------------------------------------------------------------------------------------------------

export const OWNER_MASK = 0xfff;
export const OWNER_NEUTRAL = 0;
export const OWNER_OCEAN = 0xfff;
export const MAX_PLAYERS = 7;

/** Bit 12: struck by a warhead that leaves the ground unusable. Set by damage, cleared on expiry. */
export const OWNERSHIP_DENIAL_BIT = 1 << 12;
/** Bit 13: a defence post covers this cell. Maintained by the detection rebuild, never by hand. */
export const OWNERSHIP_DEFENDED_BIT = 1 << 13;

/** `nations.bin` sentinel for ocean and unassigned land. */
export const NATION_NONE = 0xffff;
/** `ocean.bin` sentinel for a coarse cell that is land. Reachability is a comparison against this. */
export const OCEAN_COMPONENT_NONE = 0xffff;

// -------------------------------------------------------------------------------------------------
// Structural — pool ceilings
//
// Every pool is allocated once at `createSim` and never grows, so these are the memory contract as
// much as they are limits. A pool that runs out drops the request rather than reallocating in a hot
// path (STANDARDS.md §3).
// -------------------------------------------------------------------------------------------------

/** Indexed by installation slot, so a per-base sortie counter can be sized to match. */
export const MAX_INSTALLATIONS = 2048;
export const MAX_MUNITIONS = 4096;
export const MAX_NAVAL_UNITS = 256;
/** 512 slots across all seven players for the whole match. */
export const MAX_SORTIES = 512;

// -------------------------------------------------------------------------------------------------
// Structural — detection and stealth ceilings
// -------------------------------------------------------------------------------------------------

/**
 * 0.90 in Q16.16. Stealth reduces an observer's effective radius by this fraction, so the cap is
 * what stops a stealth value of 1.0 making an entity permanently unengageable — at 0.9 a good
 * radar still sees a B-2 from a tenth of its normal reach, which is what makes flying close a
 * decision rather than a formality.
 */
export const STEALTH_MAX_FP = 58982;
/** 1.0 in Q16.16 — accuracy is a probability and cannot exceed certainty. */
export const ACCURACY_MAX_FP = 65536;

// -------------------------------------------------------------------------------------------------
// Tunable — economy
// -------------------------------------------------------------------------------------------------

/**
 * Industry per tick is `IND_BASE_PER_TICK + (weightedCells * IND_RATE_NUM) / IND_RATE_DEN`, integer
 * division, then scaled by surviving factories. The base term exists because integer division
 * hands a player who has just spawned exactly zero, and a player who cannot build in the first
 * minute has no opening.
 *
 * Sized against the authored arsenal: a 3,000-cell start yields 2/tick, a 50,000-cell mid-game
 * player around 8/tick, which buys a 6-IND drone every tick or a 150-IND cruise missile every
 * twenty seconds.
 */
export const IND_BASE_PER_TICK = 2;
export const IND_RATE_NUM = 1;
export const IND_RATE_DEN = 12000;

/** Each surviving FACTORY adds 20% to industry accrual, to a ceiling of +200% from ten of them. */
export const FACTORY_IND_BONUS_PERMILLE = 200;
export const FACTORY_IND_BONUS_CAP_PERMILLE = 2000;

/**
 * Manpower per tick is `(ownedCells * MP_RATE_NUM) / MP_RATE_DEN`, clamped so it never carries the
 * pool past `mpCap`. Manpower only buys ground troops, so its scale is set by what a conquest
 * costs: at 25 troops per cell (below) a 5,000-cell push costs 125,000 manpower.
 */
export const MP_RATE_NUM = 1;
export const MP_RATE_DEN = 20;

/** Population ceiling: a floor, plus territory, plus whatever the player's surviving cities add. */
export const MP_CAP_BASE = 100000;
export const MP_CAP_PER_CELL = 40;
export const MP_CAP_PER_CITY = 250000;

/** A damaged FACTORY or CITY contributes in proportion to surviving hp; below this it contributes 0. */
export const INSTALLATION_EFFECTIVE_HP_PERMILLE_MIN = 100;

/** One FIFO build queue per player, processed at tick boundaries. Orders past this are refused. */
export const MAX_BUILD_QUEUE_LENGTH = 64;
/** Each surviving COMMAND raises how many queue entries advance per tick. */
export const BUILD_THROUGHPUT_BASE = 1;
export const COMMAND_BUILD_THROUGHPUT_BONUS = 1;

// -------------------------------------------------------------------------------------------------
// Tunable — terrain weights for industry accrual
//
// URBAN is not a terrain class: it is the weight a cell takes on once a CITY stands on it, which is
// what makes cities worth striking on the countervalue path.
// -------------------------------------------------------------------------------------------------

export const TERRAIN_WEIGHT_URBAN = 4;
export const TERRAIN_WEIGHT_PLAINS = 2;
export const TERRAIN_WEIGHT_FOREST = 2;
export const TERRAIN_WEIGHT_HIGHLAND = 1;
export const TERRAIN_WEIGHT_MOUNTAIN = 1;
export const TERRAIN_WEIGHT_IMPASSABLE = 0;

// -------------------------------------------------------------------------------------------------
// Tunable — ground war
// -------------------------------------------------------------------------------------------------

/** The force-ratio slider, in permille of available troops committed to expansion. */
export const FORCE_RATIO_MIN_PERMILLE = 100;
export const FORCE_RATIO_MAX_PERMILLE = 1000;
export const FORCE_RATIO_DEFAULT_PERMILLE = 500;

/**
 * Committed troops divided by this gives the per-tick cell budget, before terrain and defenders.
 * The per-player clamp keeps seven expanding players inside the 10,000-cell-flips-per-tick budget
 * in STANDARDS.md §3 with headroom for amphibious seeding.
 */
export const GROUND_TROOPS_PER_CELL = 25;
export const GROUND_MAX_CELLS_PER_TICK = 1400;

/** Extra troop cost per point of terrain magnitude. A magnitude-28 mountain costs four times a plain. */
export const GROUND_COST_PER_MAGNITUDE = 4;
/**
 * The defender's edge, as a fraction: a cell costs `defenderTroops * 3 / 2` to take. The same 1.5x
 * governs an amphibious landing, deliberately — a beach should not be cheaper than a border.
 */
export const GROUND_DEFENDER_ADVANTAGE_NUM = 3;
export const GROUND_DEFENDER_ADVANTAGE_DEN = 2;

/** Troop density is a Uint16 per cell, so this is the representable ceiling, not a design choice. */
export const TROOP_DENSITY_MAX = 65535;
/** Troops the attacker leaves standing on a cell it just took. */
export const GROUND_GARRISON_PER_CELL = 20;

/**
 * Frontier priority. The jitter is what makes a frontline look ragged instead of
 * like a flood fill: `(rng.nextInt(FRONTIER_JITTER_RANGE) + FRONTIER_JITTER_BASE)` scales the
 * terrain-and-encirclement term, so two equally attractive cells rarely fall on the same tick.
 */
export const FRONTIER_JITTER_RANGE = 8;
export const FRONTIER_JITTER_BASE = 10;

/**
 * Air superiority multiplies ground attack strength from 1.0 at neutral to 1.5 at total control
 *. This is the main coupling between the two layers — a dug-in front cannot be
 * broken without owning the sky above it — so the span is a design value, not a knob.
 */
export const GROUND_AIR_BONUS_MAX_PERMILLE = 500;
/** Regional superiority is reported in thousandths and clamps to this either side. */
export const SUPERIORITY_SCALE = 1000;

// -------------------------------------------------------------------------------------------------
// Tunable — installations, magazines and repair
// -------------------------------------------------------------------------------------------------

/** Hp restored per tick to a damaged installation that is not currently under fire. */
export const INSTALLATION_REPAIR_HP_PER_TICK = 1;
/** Ticks a struck installation must go unhit before repair resumes. */
export const INSTALLATION_REPAIR_DELAY_TICKS = 300;
/**
 * How far apart two installations of the same type must sit, in cells. Without it a player stacks a
 * SAM belt onto one tile and the whole magazine story collapses into a single stack of interceptors.
 */
export const INSTALLATION_MIN_SPACING_CELLS = 2;

/** Ticks the denial bit stays set on a conventionally struck cell. Nuclear denial is far longer. */
export const DENIAL_TICKS_CONVENTIONAL = 300;

// -------------------------------------------------------------------------------------------------
// Tunable — AI
// -------------------------------------------------------------------------------------------------

/**
 * Baseline replan interval. Difficulty is expressed as reaction latency and nothing else, never as
 * a resource or accuracy bonus.
 */
export const AI_REPLAN_TICKS = 50;
