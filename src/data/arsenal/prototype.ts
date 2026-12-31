import type {
  InterceptorSiteSystem,
  ProjectileSystem,
  StructureSystem,
  WeaponSystem,
} from "@/sim/types";

/**
 * The base rows the campaign catalogue is built from (see `campaign.ts`).
 *
 * Enough of an arsenal to make the game playable and to prove the magazine rule. Every row uses the
 * final `WeaponSystem` schema, so new weapons are data additions rather than a migration.
 *
 * ## The two scales everything here is derived from
 *
 * **Distance.** One cell is 40,075 / 2,048 = 19.567 km at the equator. Ranges below are authored in
 * kilometres in the comments and committed as whole cells.
 *
 * **Speed.** `speedCellsPerTick` is Q16.16 and chosen so that a full-range subsonic cruise strike
 * takes roughly 410 ticks — inside a 100–600 window, and long enough that a
 * defender can see it coming and react. Everything else is scaled against that:
 *
 * | system     | cells/tick | range | flight |
 * |------------|-----------:|------:|-------:|
 * | Shahed-136 |       0.10 |  15 c | ~150 t |
 * | Tomahawk   |       0.20 |  82 c | ~410 t |
 * | Iskander-M |       0.60 |  26 c |  ~43 t |
 * | Kinzhal    |       1.50 | 102 c |  ~68 t |
 *
 * The 6x time advantage a hypersonic holds over a cruise missile is the whole reason it costs what
 * it costs. Preserve the ratios if you retune the absolute numbers.
 */

const fp = (n: number): number => Math.round(n * 65536);

function projectile(
  id: string,
  displayName: string,
  origin: string,
  o: {
    costInd: number;
    buildTicks: number;
    munitionClass: ProjectileSystem["munitionClass"];
    altitudeBand: ProjectileSystem["altitudeBand"];
    rangeKm: number;
    cellsPerTick: number;
    stealth: number;
    damageHp: number;
    accuracy: number;
    decoyCount?: number;
  },
): ProjectileSystem {
  return {
    id,
    displayName,
    archetype: "PROJECTILE",
    origin,
    costInd: o.costInd,
    buildTicks: o.buildTicks,
    hp: 0,
    stealth: fp(o.stealth),
    speedCellsPerTick: fp(o.cellsPerTick),
    detectionKm: 0,
    detectionDomains: [],
    minAltitude: o.altitudeBand,
    maxAltitude: o.altitudeBand,
    hostedSystems: [],
    munitionClass: o.munitionClass,
    altitudeBand: o.altitudeBand,
    rangeKm: o.rangeKm,
    accuracy: fp(o.accuracy),
    cepCells: fp(1),
    damageHp: o.damageHp,
    blastRadiusCells: 0,
    guidance: "gps_ins",
    salvoCount: 1,
    decoyCount: o.decoyCount ?? 0,
    isNuclear: false,
    escalationScore: 0,
    denialRadiusCells: 0,
    denialTicks: 0,
  };
}

/**
 * Pk values are Q16.16 and keep one shape: SHORAD is excellent against
 * drones and useless against ballistic; a long-range system reaches everything but engages few
 * targets at once; nothing reliably stops a hypersonic.
 */
function site(
  id: string,
  displayName: string,
  origin: string,
  o: {
    costInd: number;
    buildTicks: number;
    interceptors: number;
    engagementsPerTick: number;
    rangeCells: number;
    minAltitude: InterceptorSiteSystem["minAltitude"];
    maxAltitude: InterceptorSiteSystem["maxAltitude"];
    pk: { CRUISE: number; BALLISTIC: number; HYPERSONIC: number; AIRCRAFT: number; DRONE: number };
  },
): InterceptorSiteSystem {
  return {
    id,
    displayName,
    archetype: "INTERCEPTOR_SITE",
    origin,
    costInd: o.costInd,
    buildTicks: o.buildTicks,
    hp: 400,
    stealth: 0,
    speedCellsPerTick: 0,
    detectionKm: o.rangeCells * 20,
    detectionDomains: ["AIR", "EXO"],
    minAltitude: o.minAltitude,
    maxAltitude: o.maxAltitude,
    hostedSystems: [],
    interceptors: o.interceptors,
    engagementsPerTick: o.engagementsPerTick,
    rangeCells: o.rangeCells,
    pkTable: {
      CRUISE: fp(o.pk.CRUISE),
      BALLISTIC: fp(o.pk.BALLISTIC),
      HYPERSONIC: fp(o.pk.HYPERSONIC),
      AIRCRAFT: fp(o.pk.AIRCRAFT),
      DRONE: fp(o.pk.DRONE),
    },
  };
}

export const PROTOTYPE_SYSTEMS: readonly WeaponSystem[] = [
  projectile("shahed_136", "Shahed-136", "IRN", {
    costInd: 6, buildTicks: 3, munitionClass: "DRONE", altitudeBand: "LOW",
    rangeKm: 300, cellsPerTick: 0.1, stealth: 0.05, damageHp: 40, accuracy: 0.7,
  }),
  projectile("tomahawk_blk_v", "BGM-109 Tomahawk Block V", "USA", {
    costInd: 140, buildTicks: 18, munitionClass: "CRUISE", altitudeBand: "LOW",
    rangeKm: 1600, cellsPerTick: 0.2, stealth: 0.25, damageHp: 220, accuracy: 0.92,
  }),
  projectile("iskander_m", "9K720 Iskander-M", "RUS", {
    costInd: 260, buildTicks: 26, munitionClass: "BALLISTIC", altitudeBand: "HIGH",
    rangeKm: 500, cellsPerTick: 0.6, stealth: 0.15, damageHp: 320, accuracy: 0.88,
    decoyCount: 1,
  }),
  projectile("kinzhal", "Kh-47M2 Kinzhal", "RUS", {
    costInd: 900, buildTicks: 60, munitionClass: "HYPERSONIC", altitudeBand: "HIGH",
    rangeKm: 2000, cellsPerTick: 1.5, stealth: 0.2, damageHp: 500, accuracy: 0.85,
  }),

  site("s400_triumf", "S-400 Triumf", "RUS", {
    costInd: 700, buildTicks: 55, interceptors: 32, engagementsPerTick: 4,
    rangeCells: 20, // 400 km
    minAltitude: "LOW", maxAltitude: "HIGH",
    pk: { CRUISE: 0.7, BALLISTIC: 0.55, HYPERSONIC: 0.18, AIRCRAFT: 0.75, DRONE: 0.6 },
  }),
  site("pantsir_s1", "Pantsir-S1", "RUS", {
    costInd: 180, buildTicks: 16, interceptors: 72, engagementsPerTick: 8,
    // Pantsir's real 20 km reach is 1.02 cells on this grid — literally correct and completely
    // unplayable, since it could only engage a munition already on top of it. Floored at 3 cells so
    // point defence covers its installation and the ring around it. This is a grid-resolution
    // concession, not a balance choice, so do not "fix" it back down to 1.
    rangeCells: 3,
    minAltitude: "LOW", maxAltitude: "MEDIUM",
    pk: { CRUISE: 0.7, BALLISTIC: 0.05, HYPERSONIC: 0.02, AIRCRAFT: 0.55, DRONE: 0.85 },
  }),
];

/**
 * The structures.
 *
 * `RELOAD_DEPOT` is what closes a gap again, and saturation case 3 tests it. `FACTORY` exists to give a strike something worth
 * hitting — `resolveImpacts` needs a target with hp to be testable at all.
 */
export const PROTOTYPE_STRUCTURES: readonly StructureSystem[] = [
  {
    id: "reload_depot", displayName: "Missile Reload Depot", archetype: "STRUCTURE", origin: "",
    costInd: 220, buildTicks: 30, hp: 300, stealth: 0, speedCellsPerTick: 0,
    detectionKm: 0, detectionDomains: [], minAltitude: "LOW", maxAltitude: "LOW", hostedSystems: [],
    installationType: "RELOAD_DEPOT", requiresShoreline: false, isCountervalue: false,
    rangeKm: 0, magazine: 0,
    reloadRadiusKm: 160, // 8 cells — a depot covers a belt, not a single site
    reloadIntervalTicks: 20, // one interceptor per site per 20 ticks: a supply war, not a refund
    maxConcurrentSites: 8, sortieSlots: 0, buildThroughputPermille: 0,
  },
  {
    // The Kaliningrad structure. Cheap enough to be an early-game action, static and visible enough
    // that pushing one forward to gain reach is a real risk: a silo inside the enemy's SAM envelope
    // is also inside their counter-battery. Where you put it is the decision this whole structure
    // exists to create.
    id: "silo", displayName: "Missile Silo", archetype: "STRUCTURE", origin: "",
    costInd: 90, buildTicks: 18, hp: 220, stealth: 0, speedCellsPerTick: 0,
    detectionKm: 0, detectionDomains: [], minAltitude: "LOW", maxAltitude: "EXO", hostedSystems: [],
    installationType: "SILO", requiresShoreline: false, isCountervalue: false,
    rangeKm: 0, magazine: 0, reloadRadiusKm: 0, reloadIntervalTicks: 0,
    maxConcurrentSites: 24, sortieSlots: 0, buildThroughputPermille: 0,
  },
  {
    // Dearer, and the survivable answer to counter-battery. It cannot move yet, so for
    // now it is a silo you pay more for.
    id: "mobile_tel", displayName: "Mobile TEL", archetype: "STRUCTURE", origin: "",
    costInd: 210, buildTicks: 26, hp: 140, stealth: 26214, speedCellsPerTick: 0, // 0.4 stealth
    detectionKm: 0, detectionDomains: [], minAltitude: "LOW", maxAltitude: "EXO", hostedSystems: [],
    installationType: "SILO", requiresShoreline: false, isCountervalue: false,
    rangeKm: 0, magazine: 0, reloadRadiusKm: 0, reloadIntervalTicks: 0,
    maxConcurrentSites: 12, sortieSlots: 0, buildThroughputPermille: 0,
  },
  {
    id: "factory", displayName: "Factory", archetype: "STRUCTURE", origin: "",
    costInd: 150, buildTicks: 24, hp: 260, stealth: 0, speedCellsPerTick: 0,
    detectionKm: 0, detectionDomains: [], minAltitude: "LOW", maxAltitude: "LOW", hostedSystems: [],
    installationType: "FACTORY", requiresShoreline: false, isCountervalue: true,
    rangeKm: 0, magazine: 0, reloadRadiusKm: 0, reloadIntervalTicks: 0,
    maxConcurrentSites: 32, sortieSlots: 0, buildThroughputPermille: 0,
  },
];

/** The whole prototype catalogue, keyed by id. */
export const PROTOTYPE_ARSENAL: ReadonlyMap<string, WeaponSystem> = new Map(
  [...PROTOTYPE_SYSTEMS, ...PROTOTYPE_STRUCTURES].map((row) => [row.id, row]),
);
