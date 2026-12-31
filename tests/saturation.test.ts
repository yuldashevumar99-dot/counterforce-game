import { describe, expect, it } from "vitest";
import { GRID_CELLS, GRID_W, MAX_PLAYERS, NAV_CELLS, TERRAIN_LAND_BIT } from "../src/sim/constants";
import { createSim, step } from "../src/sim/sim";
import { launchMunition } from "../src/sim/strike";
import type {
  Installation,
  InterceptorSiteSystem,
  ProjectileSystem,
  SimConfig,
  SimState,
  StructureSystem,
  WeaponSystem,
  WorldMapData,
} from "../src/sim/types";
import { setOwner } from "../src/sim/world";

/**
 * THE DESIGN TEST.
 *
 * This is not a code test. It asserts that COUNTERFORCE is still the game it is meant to be: that a
 * finite magazine, a hard cap on simultaneous engagements, and nothing else, are enough to make
 * saturation work. If case 1 ever fails, the product stopped existing — that is a design
 * conversation, not a bug to patch until the assertion goes green again.
 *
 * Every fixture is built inline and nothing reads `src/data/arsenal/**`. Balance work churns
 * every stat in the catalogue, and a design-invariant test that read those values would break on
 * every balance pass and quickly stop being trusted (STANDARDS.md §4). The invariant under test is
 * *finite magazines produce leakers*, not *the S-400 has twenty interceptors*.
 */

const fp = (n: number): number => Math.round(n * 65536);

function at<T>(arr: ArrayLike<T | undefined>, i: number): T {
  const v = arr[i];
  if (v === undefined) throw new Error(`test index ${i} out of range`);
  return v;
}

const DRONE: ProjectileSystem = {
  id: "fx_drone", displayName: "fixture drone", archetype: "PROJECTILE", origin: "TST",
  costInd: 6, buildTicks: 3, hp: 0, stealth: 0, speedCellsPerTick: fp(0.1),
  detectionKm: 0, detectionDomains: [], minAltitude: "LOW", maxAltitude: "LOW", hostedSystems: [],
  munitionClass: "DRONE", altitudeBand: "LOW", rangeKm: 2000, accuracy: fp(0.9), cepCells: fp(1),
  damageHp: 40, blastRadiusCells: 0, guidance: "gps_ins", salvoCount: 1, decoyCount: 0,
  isNuclear: false, escalationScore: 0, denialRadiusCells: 0, denialTicks: 0,
};

const HYPERSONIC: ProjectileSystem = {
  ...DRONE, id: "fx_hyper", displayName: "fixture hypersonic",
  speedCellsPerTick: fp(1.5), munitionClass: "HYPERSONIC", altitudeBand: "HIGH",
  minAltitude: "HIGH", maxAltitude: "HIGH", stealth: fp(0.2), damageHp: 500,
};

const EXO_BALLISTIC: ProjectileSystem = {
  ...HYPERSONIC, id: 'fx_exo_ballistic', munitionClass: 'BALLISTIC', altitudeBand: 'EXO', maxAltitude: 'EXO',
};

/** Twenty interceptors, four engagements per tick. The numbers the invariant is stated in. */
const SITE: InterceptorSiteSystem = {
  id: "fx_site", displayName: "fixture SAM", archetype: "INTERCEPTOR_SITE", origin: "TST",
  costInd: 700, buildTicks: 55, hp: 400, stealth: 0, speedCellsPerTick: 0,
  detectionKm: 400, detectionDomains: ["AIR", "EXO"],
  minAltitude: "LOW", maxAltitude: "HIGH", hostedSystems: [],
  interceptors: 20, engagementsPerTick: 4, rangeCells: 10,
  pkTable: { CRUISE: fp(0.7), BALLISTIC: fp(0.55), HYPERSONIC: fp(0.18), AIRCRAFT: fp(0.75), DRONE: fp(0.85) },
};

const DEPOT: StructureSystem = {
  id: "fx_depot", displayName: "fixture depot", archetype: "STRUCTURE", origin: "TST",
  costInd: 220, buildTicks: 30, hp: 300, stealth: 0, speedCellsPerTick: 0,
  detectionKm: 0, detectionDomains: [], minAltitude: "LOW", maxAltitude: "LOW", hostedSystems: [],
  installationType: "RELOAD_DEPOT", requiresShoreline: false, isCountervalue: false,
  rangeKm: 0, magazine: 0, reloadRadiusKm: 160, reloadIntervalTicks: 20,
  maxConcurrentSites: 8, sortieSlots: 0, buildThroughputPermille: 0,
};

const ARSENAL: ReadonlyMap<string, WeaponSystem> = new Map<string, WeaponSystem>([
  [DRONE.id, DRONE], [HYPERSONIC.id, HYPERSONIC], [EXO_BALLISTIC.id, EXO_BALLISTIC], [SITE.id, SITE], [DEPOT.id, DEPOT],
]);

function makeSim(seed: number): SimState {
  const terrain = new Uint8Array(GRID_CELLS);
  terrain.fill(TERRAIN_LAND_BIT);
  const map: WorldMapData = {
    terrain,
    nations: new Uint16Array(GRID_CELLS),
    nav: new Uint8Array(NAV_CELLS),
    oceanComponent: new Uint16Array(NAV_CELLS),
  };
  const seats = [];
  for (let i = 0; i < MAX_PLAYERS; i++) {
    seats.push({ nationId: `N${i}`, doctrine: "TURTLE" as const, isHuman: false, difficulty: 2 });
  }
  const cfg: SimConfig = { seed, map, seats, arsenal: ARSENAL, matchTickCap: 24000 };
  return createSim(cfg);
}

const SITE_CELL = 500 * GRID_W + 1000;
const TARGET_CELL = 500 * GRID_W + 1006; // six cells past the site, so attackers fly through its ring

function placeFixture(s: SimState, weaponId: string, cell: number, ownerId: number): Installation {
  const row = ARSENAL.get(weaponId);
  const isSite = row?.archetype === "INTERCEPTOR_SITE";
  setOwner(s.world, s.players, cell, ownerId);
  const inst: Installation = {
    id: s.installations.length,
    type: isSite ? "SAM_SITE" : "RELOAD_DEPOT",
    weaponId,
    ownerId,
    cell,
    hp: row?.hp ?? 100,
    maxHp: row?.hp ?? 100,
    interceptors: isSite && row?.archetype === "INTERCEPTOR_SITE" ? row.interceptors : 0,
    magazine: 0,
    lastDamagedTick: -1_000_000,
    hostPlatformUnitId: -1,
  };
  s.installations.push(inst);
  s.installationIdByCell.set(cell, inst.id);
  return inst;
}

/** Attacker is player 2; the site belongs to player 1. */
function launchSwarm(s: SimState, count: number, weaponId: string): number[] {
  const ids: number[] = [];
  for (let i = 0; i < count; i++) {
    // Fanned across a few rows so they are distinct tracks, but all closing together.
    const fromCell = (498 + (i % 5)) * GRID_W + (1000 - 20);
    const id = launchMunition(s, 2, weaponId, fromCell, TARGET_CELL);
    if (id >= 0) ids.push(id);
  }
  return ids;
}

/** Fire `count` drones at one fixture site and run until they have all resolved. */
function runSwarm(seed: number, count: number): { s: SimState; site: Installation; firstEmptyTick: number } {
  const s = makeSim(seed);
  const site = placeFixture(s, SITE.id, SITE_CELL, 1);
  const launched = launchSwarm(s, count, DRONE.id);
  expect(launched.length).toBe(count);

  let firstEmptyTick = -1;
  for (let t = 0; t < 400; t++) {
    step(s);
    if (site.interceptors === 0 && firstEmptyTick < 0) firstEmptyTick = s.tick;
  }
  return { s, site, firstEmptyTick };
}

/** The transcript that proves the product works: a magazine counting down to zero, in public. */
function printEngagementLog(s: SimState, distinct: number, unengaged: number, emptyTick: number): void {
  console.log("[SATURATION] ---- engagement log ----");
  for (const e of s.engagements) {
    console.log(
      `[SATURATION] tick ${String(e.tick).padStart(3)}  site ${e.siteInstallationId}  munition ${String(e.munitionId).padStart(2)}  ${e.hit ? "HIT " : "MISS"}  interceptors left ${String(e.interceptorsLeft).padStart(2)}`,
    );
  }
  console.log(
    `[SATURATION] engagements=${s.engagements.length} distinctEngaged=${distinct} unengaged=${unengaged} magazineEmptyAtTick=${emptyTick}`,
  );
}

describe("saturation — the design invariant", () => {
  it("40 cheap drones drain a 20-interceptor magazine and the rest get through", () => {
    const { s, site, firstEmptyTick } = runSwarm(1234, 40);
    const engagements = s.engagements;
    const engagedIds = new Set(engagements.map((e) => e.munitionId));
    const unengaged = 40 - engagedIds.size;

    printEngagementLog(s, engagedIds.size, unengaged, firstEmptyTick);

    // The invariant, stated four ways.
    expect(site.interceptors).toBe(0); // the magazine really does run out
    expect(engagements.length).toBe(20); // exactly one interceptor per engagement, no more
    expect(unengaged).toBeGreaterThanOrEqual(15); // and the surplus flies through untouched
    const afterEmpty = engagements.filter((e) => e.tick > firstEmptyTick);
    expect(afterEmpty.length).toBe(0); // nothing is engaged once the magazine is dry
  });

  it("a hypersonic survives a full magazine most of the time", () => {
    // One simulation, re-armed between trials, rather than 200 fresh ones. Building a sim allocates
    // four arrays of 2.1M elements, and 200 of those is ~2.8 GB of churn that blew the 5 s timeout.
    // Reusing it is also the better experiment: the RNG advances continuously, so these are 200
    // independent draws rather than 200 separate seedings that could correlate.
    const s = makeSim(9000);
    const site = placeFixture(s, SITE.id, SITE_CELL, 1);
    const trials = 200;
    let survived = 0;
    let engagementsTotal = 0;

    for (let trial = 0; trial < trials; trial++) {
      site.interceptors = SITE.interceptors;
      s.engagements.length = 0;
      const id = launchMunition(s, 2, HYPERSONIC.id, 500 * GRID_W + (1000 - 30), TARGET_CELL);
      expect(id).toBeGreaterThanOrEqual(0);
      for (let t = 0; t < 120; t++) step(s);
      engagementsTotal += s.engagements.length;
      if (!s.engagements.some((e) => e.munitionId === id && e.hit)) survived += 1;
    }

    const rate = survived / trials;
    console.log(`[SATURATION] hypersonic survival over ${trials} trials: ${(rate * 100).toFixed(1)}%`);
    console.log(`[SATURATION] mean engagements per hypersonic run: ${(engagementsTotal / trials).toFixed(1)}`);
    expect(rate).toBeGreaterThan(0.75);
    // It must actually be shot at. A hypersonic that survives because nothing ever engaged it would
    // pass the rate check while proving nothing about Pk.
    expect(engagementsTotal).toBeGreaterThan(trials);
    // 200 trials x 120 ticks is 24,000 steps; the 5 s default is not enough headroom on a busy
    // machine and a flaky timeout on the design test would be worse than a slow one.
  }, 30_000);

  it("a reload depot refills a drained site and it engages again", () => {
    const s = makeSim(77);
    const site = placeFixture(s, SITE.id, SITE_CELL, 1);
    site.interceptors = 0; // start drained, as if a swarm had just been through
    placeFixture(s, DEPOT.id, 500 * GRID_W + 1004, 1);

    for (let t = 0; t < 500; t++) step(s);
    console.log(`[SATURATION] interceptors after 500 ticks of reload: ${site.interceptors}`);
    expect(site.interceptors).toBeGreaterThan(0);

    const before = s.engagements.length;
    launchSwarm(s, 4, DRONE.id);
    for (let t = 0; t < 400; t++) step(s);
    console.log(`[SATURATION] engagements after refill: ${s.engagements.length - before}`);
    expect(s.engagements.length).toBeGreaterThan(before);
  });

  it("altitude bands gate what a site can even reach", () => {
    // A mid-course ballistic sits at EXO, above this site's HIGH ceiling. Not a special case —
    // it falls straight out of the band comparison in tickDefense.
    const s = makeSim(5);
    placeFixture(s, SITE.id, SITE_CELL, 1);
    const id = launchMunition(s, 2, EXO_BALLISTIC.id, 500 * GRID_W + (1000 - 200), TARGET_CELL);
    expect(id).toBeGreaterThanOrEqual(0);
    for (let t = 0; t < 40; t++) step(s);
    const m = at(s.munitions, id);
    console.log(`[SATURATION] EXO-capable ballistic band 40 ticks after launch: ${m.altitudeBand}, engagements so far: ${s.engagements.length}`);
    expect(m.altitudeBand).toBe("EXO");
    expect(s.engagements.length).toBe(0);
  });
});
