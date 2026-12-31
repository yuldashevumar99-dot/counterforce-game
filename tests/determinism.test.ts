import { readFileSync } from "node:fs";
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from "vitest";
import { MAX_PLAYERS } from "../src/sim/constants";
import { hashState } from "../src/sim/hash";
import { createRng } from "../src/sim/rng";
import { createSim, nextCommandSeq, pushCommand, step } from "../src/sim/sim";
import type {
  Command,
  ProjectileSystem,
  SimConfig,
  SimState,
  WeaponSystem,
  WorldMapData,
} from "../src/sim/types";
import { setOwner } from "../src/sim/world";

const MAP_DIR = `${process.cwd()}/public/maps/world`;

function at<T>(arr: ArrayLike<T | undefined>, i: number): T {
  const v = arr[i];
  if (v === undefined) throw new Error(`test index ${i} out of range (length ${arr.length})`);
  return v;
}

function loadMap(): WorldMapData {
  return {
    terrain: new Uint8Array(gunzipSync(readFileSync(`${MAP_DIR}/map.bin.gz`))),
    nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${MAP_DIR}/nations.bin.gz`))).buffer),
    nav: new Uint8Array(gunzipSync(readFileSync(`${MAP_DIR}/map8x.bin.gz`))),
    oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${MAP_DIR}/ocean.bin.gz`))).buffer),
  };
}

/**
 * A test-local arsenal, not the shipped catalogue.
 *
 * Same reasoning as `saturation.test.ts` (STANDARDS.md §4): balance work churns every stat in
 * `src/data/arsenal/**`, and a determinism test that read those values would produce a different
 * hash on every balance pass — training everyone to ignore it. Two rows are enough to exercise the
 * build queue and inventory, which is what this test needs from an arsenal.
 */
function makeArsenal(): ReadonlyMap<string, WeaponSystem> {
  const row = (id: string, costInd: number, buildTicks: number): ProjectileSystem => ({
    id,
    displayName: id,
    archetype: "PROJECTILE",
    origin: "TST",
    costInd,
    buildTicks,
    hp: 0,
    stealth: 0,
    speedCellsPerTick: 65536,
    detectionKm: 0,
    detectionDomains: [],
    minAltitude: "LOW",
    maxAltitude: "LOW",
    hostedSystems: [],
    munitionClass: "CRUISE",
    altitudeBand: "LOW",
    rangeKm: 1000,
    accuracy: 60000,
    cepCells: 65536,
    damageHp: 100,
    blastRadiusCells: 0,
    guidance: "gps_ins",
    salvoCount: 1,
    decoyCount: 0,
    isNuclear: false,
    escalationScore: 0,
    denialRadiusCells: 0,
    denialTicks: 0,
  });
  return new Map<string, WeaponSystem>([
    ["test_cheap", row("test_cheap", 5, 3)],
    ["test_dear", row("test_dear", 40, 12)],
  ]);
}

function makeConfig(seed: number, map: WorldMapData): SimConfig {
  const seats = [];
  for (let i = 0; i < MAX_PLAYERS; i++) {
    seats.push({ nationId: `N${i}`, doctrine: "BLITZ" as const, isHuman: i === 0, difficulty: 2 });
  }
  return { seed, map, seats, arsenal: makeArsenal(), matchTickCap: 24000 };
}

/** Seed each player onto a real land cell so economy and expansion actually have something to do. */
function seedTerritory(s: SimState): void {
  const manifest = JSON.parse(readFileSync(`${MAP_DIR}/manifest.json`, "utf8")) as {
    nations: { name: string; cells: number; spawnCell: number }[];
  };
  const big = manifest.nations.filter((n) => n.cells > 3000).sort((a, b) => b.cells - a.cells);
  for (let id = 1; id <= MAX_PLAYERS; id++) {
    const nation = big[id - 1];
    if (nation !== undefined) setOwner(s.world, s.players, nation.spawnCell, id);
  }
}

interface Scheduled {
  readonly tick: number;
  readonly playerId: number;
  readonly build: (seq: number) => Command;
}

/**
 * 240 commands across all seven players, generated from a fixed seed so the script itself is
 * reproducible. Without a script the test only proves that two idle sims agree, which is a much
 * weaker claim than the one being made.
 */
function makeScript(): Scheduled[] {
  const rng = createRng(0xa11ce);
  const out: Scheduled[] = [];
  for (let i = 0; i < 240; i++) {
    const tick = rng.nextInt(2900);
    const playerId = 1 + rng.nextInt(MAX_PLAYERS);
    const roll = rng.nextInt(3);
    if (roll === 0) {
      const permille = 100 + rng.nextInt(900);
      out.push({ tick, playerId, build: (seq) => ({ kind: "SET_FORCE_RATIO", playerId, seq, forceRatioPermille: permille }) });
    } else {
      const weaponId = roll === 1 ? "test_cheap" : "test_dear";
      const quantity = 1 + rng.nextInt(3);
      out.push({ tick, playerId, build: (seq) => ({ kind: "BUILD", playerId, seq, weaponId, quantity }) });
    }
  }
  // Ascending tick so the driver can walk it with a cursor. Ties broken by index, which the sort
  // preserves — and either way `drainCommands` re-sorts by (playerId, seq) before applying.
  return out.sort((a, b) => a.tick - b.tick);
}

function runTo(s: SimState, script: Scheduled[], cursor: { i: number }, targetTick: number): void {
  while (s.tick < targetTick) {
    while (cursor.i < script.length && at(script, cursor.i).tick === s.tick) {
      const entry = at(script, cursor.i);
      pushCommand(s, entry.build(nextCommandSeq(s)));
      cursor.i += 1;
    }
    step(s);
  }
}

describe("determinism", () => {
  it("two sims with the same seed agree at every checkpoint over 3,000 ticks", () => {
    const map = loadMap();
    const a = createSim(makeConfig(20260820, map));
    const b = createSim(makeConfig(20260820, loadMap()));
    seedTerritory(a);
    seedTerritory(b);

    const script = makeScript();
    const ca = { i: 0 };
    const cb = { i: 0 };
    const checkpoints = [100, 500, 1000, 2000, 3000];

    for (const t of checkpoints) {
      runTo(a, script, ca, t);
      runTo(b, script, cb, t);
      const ha = hashState(a);
      const hb = hashState(b);
      // Reported per checkpoint so a divergence is localised in time rather than only discovered at
      // the end, when thousands of ticks of drift make the cause unrecoverable.
      console.log(`[DETERMINISM] tick ${String(t).padStart(4)}  A=${ha.toString(16).padStart(8, "0")}  B=${hb.toString(16).padStart(8, "0")}  ${ha === hb ? "match" : "DIVERGED"}`);
      expect(ha).toBe(hb);
    }

    // The simulation must actually have done something; identical empty states also hash equal.
    // The ground war is off (see ground.ts), so production is what moves here, not territory.
    let built = 0;
    for (let id = 1; id <= MAX_PLAYERS; id++) for (const n of at(a.players, id).inventory.values()) built += n;
    console.log(`[DETERMINISM] weapons built at tick 3000: ${built}`);
    expect(built).toBeGreaterThan(20);
    expect(a.tick).toBe(3000);
  });

  it("a different seed produces a different hash", () => {
    // Guards against the failure mode that makes every equality assertion above pass vacuously: a
    // hash that folds nothing, or returns a constant, agrees with itself perfectly.
    const map = loadMap();
    const a = createSim(makeConfig(1, map));
    const b = createSim(makeConfig(2, loadMap()));
    seedTerritory(a);
    seedTerritory(b);

    const script = makeScript();
    runTo(a, script, { i: 0 }, 400);
    runTo(b, script, { i: 0 }, 400);

    const ha = hashState(a);
    const hb = hashState(b);
    console.log(`[DETERMINISM] different seeds at tick 400: ${ha.toString(16)} vs ${hb.toString(16)}`);
    expect(ha).not.toBe(hb);
  });

  it("hashState reacts to a single changed cell", () => {
    // A finer version of the same guard: the ownership grid is the bulk of the state, and a hash
    // that skipped it would still pass the seed test through the RNG alone.
    const map = loadMap();
    const s = createSim(makeConfig(5, map));
    seedTerritory(s);
    const before = hashState(s);
    setOwner(s.world, s.players, 700 * 2048 + 700, 3);
    expect(hashState(s)).not.toBe(before);
  });
});
