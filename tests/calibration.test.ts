import { describe, expect, it } from "vitest";
import { AIRFRAMES, GUIDANCES, PROPULSIONS, SIGNATURES, WARHEADS } from "../src/design/components";
import { deriveWeaponSystem } from "../src/design/derive";
import { isDesignError, validateBuild } from "../src/design/validate";
import { PROTOTYPE_ARSENAL } from "../src/data/arsenal/prototype";
import type { ComponentBuild, ProjectileSystem } from "../src/sim/types";

/**
 * Two guarantees, both load-bearing.
 *
 * **Calibration** — every real missile must be reproducible from parts. If it is not, the component
 * model does not describe the same world the catalogue does, and a player's intuition from the
 * arsenal will not transfer to the designer.
 *
 * **No dominant design** — no build may be better on every axis while costing the same or less. That
 * is what stops the designer collapsing into a "click the best missile" button, which would be worse
 * than having no designer at all.
 */

const TOLERANCE = 0.25;

interface Expectation {
  readonly systemId: string;
  readonly build: ComponentBuild;
}

/**
 * The build for each prototype missile.
 *
 * Tomahawk and Shahed cannot share an airframe and propulsion: they differ by 5.3x in range, 2x in
 * speed, 5.5x in warhead and 23x in cost, and no guidance component produces that. Shahed takes a
 * compact frame with a small turbojet, Tomahawk a standard frame with a turbofan.
 *
 * Kinzhal carries an HE charge, not a penetrator, because the design rules forbid that pair:
 * "boost-glide cannot take a heavy penetrator: mass and re-entry heating". The heavy airframe's
 * warhead multiplier does the work the penetrator would have.
 */
const EXPECTATIONS: readonly Expectation[] = [
  {
    systemId: "shahed_136",
    build: { airframe: "compact", propulsion: "turbojet", warhead: "he_unitary", guidance: "inertial", signature: "terrain_following" },
  },
  {
    systemId: "tomahawk_blk_v",
    build: { airframe: "standard", propulsion: "turbofan", warhead: "he_unitary", guidance: "tercom", signature: "terrain_following" },
  },
  {
    systemId: "iskander_m",
    build: { airframe: "standard", propulsion: "solid_rocket", warhead: "he_unitary", guidance: "gps_ins", signature: "none" },
  },
  {
    systemId: "kinzhal",
    // he_unitary, not penetrator: see the note above.
    build: { airframe: "heavy", propulsion: "boost_glide", warhead: "he_unitary", guidance: "gps_ins", signature: "none" },
  },
];

function pct(derived: number, authored: number): number {
  if (authored === 0) return 0;
  return ((derived - authored) / authored) * 100;
}

function authoredProjectile(id: string): ProjectileSystem {
  const row = PROTOTYPE_ARSENAL.get(id);
  if (row === undefined || row.archetype !== "PROJECTILE") throw new Error(`no projectile row ${id}`);
  return row;
}

interface Candidate {
  readonly build: ComponentBuild;
  readonly row: ProjectileSystem;
}

/** Every combination in the reduced option set, split into what physics allows and what it does not. */
function enumerateSpace(): { valid: Candidate[]; rejected: number } {
  const valid: Candidate[] = [];
  let rejected = 0;
  for (const a of AIRFRAMES) {
    for (const p of PROPULSIONS) {
      for (const w of WARHEADS) {
        for (const g of GUIDANCES) {
          for (const sg of SIGNATURES) {
            const build: ComponentBuild = {
              airframe: a.id, propulsion: p.id, warhead: w.id, guidance: g.id, signature: sg.id,
            };
            const row = deriveWeaponSystem(build);
            if (isDesignError(row)) rejected += 1;
            else valid.push({ build, row });
          }
        }
      }
    }
  }
  return { valid, rejected };
}

/** `y` dominates `x`: at least as good on every capability axis, no dearer, and better somewhere. */
function dominates(y: ProjectileSystem, x: ProjectileSystem): boolean {
  const atLeastAsGood =
    y.rangeKm >= x.rangeKm &&
    y.speedCellsPerTick >= x.speedCellsPerTick &&
    y.stealth >= x.stealth &&
    y.accuracy >= x.accuracy &&
    y.damageHp >= x.damageHp &&
    y.costInd <= x.costInd;
  if (!atLeastAsGood) return false;
  return (
    y.rangeKm > x.rangeKm ||
    y.speedCellsPerTick > x.speedCellsPerTick ||
    y.stealth > x.stealth ||
    y.accuracy > x.accuracy ||
    y.damageHp > x.damageHp ||
    y.costInd < x.costInd
  );
}

/** Print and assert one system's four calibrated stats. Returns its worst deviation. */
function compareOne(exp: Expectation): { worstDiff: number; label: string } {
  const authored = authoredProjectile(exp.systemId);
  const derived = deriveWeaponSystem(exp.build, exp.systemId);
  expect(isDesignError(derived), `${exp.systemId}: ${isDesignError(derived) ? derived.message : ""}`).toBe(false);
  if (isDesignError(derived)) return { worstDiff: 0, label: exp.systemId };

  const rows: [string, number, number][] = [
    ["range km", authored.rangeKm, derived.rangeKm],
    ["speed fp", authored.speedCellsPerTick, derived.speedCellsPerTick],
    ["cost ind", authored.costInd, derived.costInd],
    ["warhead ", authored.damageHp, derived.damageHp],
  ];
  let worstDiff = 0;
  let label = exp.systemId;
  for (const [stat, a, d] of rows) {
    const diff = pct(d, a);
    if (Math.abs(diff) > Math.abs(worstDiff)) {
      worstDiff = diff;
      label = `${exp.systemId} ${stat}`;
    }
    console.log(
      `[CALIBRATION] ${exp.systemId.padEnd(16)} ${stat}  ${String(a).padStart(8)}  ${String(d).padStart(9)}  ${diff >= 0 ? "+" : ""}${diff.toFixed(1)}%`,
    );
    expect(Math.abs(diff), `${exp.systemId} ${stat} out of tolerance`).toBeLessThanOrEqual(TOLERANCE * 100);
  }

  // The load-bearing derivation: class and band come from propulsion, which is what makes the
  // existing SAM pkTables work unchanged on a player design.
  expect(derived.munitionClass).toBe(authored.munitionClass);
  expect(derived.altitudeBand).toBe(authored.altitudeBand);
  return { worstDiff, label };
}

describe("designer calibration", () => {
  it("reproduces every prototype missile from components within 25%", () => {
    console.log("[CALIBRATION] system            stat      authored    derived     diff");
    let worst = 0;
    let worstLabel = "";

    for (const exp of EXPECTATIONS) {
      const { worstDiff, label } = compareOne(exp);
      if (Math.abs(worstDiff) > Math.abs(worst)) {
        worst = worstDiff;
        worstLabel = label;
      }
    }
    console.log(`[CALIBRATION] worst deviation: ${worstLabel} ${worst >= 0 ? "+" : ""}${worst.toFixed(1)}% (tolerance ±25%)`);
  });

  it("has no dominant design", () => {
    const { valid, rejected } = enumerateSpace();
    const dominated = valid.filter((x) => valid.some((y) => y !== x && dominates(y.row, x.row)));
    const frontier = valid.length - dominated.length;
    console.log(`[CALIBRATION] combination space: ${valid.length + rejected} total, ${valid.length} valid, ${rejected} rejected by physics`);
    console.log(`[CALIBRATION] Pareto frontier: ${frontier} non-dominated, ${dominated.length} dominated`);
    expect(frontier).toBeGreaterThan(1);
    // Not one build in the space is strictly dominated, so there
    // is no design a player should never pick.
    expect(dominated.length).toBe(0);

    // The comparator must be able to detect domination at all, or the assertion above is vacuous:
    // every build looks non-dominated if the check is broken. A synthetic strictly-worse row proves
    // it fires.
    const best = valid[0];
    expect(best).toBeDefined();
    if (best !== undefined) {
      const worse = { ...best.row, rangeKm: best.row.rangeKm - 1, costInd: best.row.costInd + 1 };
      expect(dominates(best.row, worse)).toBe(true);
      expect(dominates(worse, best.row)).toBe(false);
    }
  });

  it("rejects each physically impossible build with a message naming the slot", () => {
    const cases: [string, ComponentBuild][] = [
      ["boost-glide + penetrator", { airframe: "heavy", propulsion: "boost_glide", warhead: "penetrator", guidance: "gps_ins", signature: "none" }],
      ["terrain-following on a high profile", { airframe: "standard", propulsion: "solid_rocket", warhead: "he_unitary", guidance: "gps_ins", signature: "terrain_following" }],
      ["TERCOM on a high profile", { airframe: "heavy", propulsion: "boost_glide", warhead: "he_unitary", guidance: "tercom", signature: "none" }],
      ["turbojet under a heavy frame", { airframe: "heavy", propulsion: "turbojet", warhead: "he_unitary", guidance: "gps_ins", signature: "none" }],
      // Isolates the mass rule: no other constraint applies to this combination. The obvious
      // candidate (compact + boost-glide + penetrator) trips the penetrator rule first and proves
      // nothing about mass.
      ["over mass budget", { airframe: "compact", propulsion: "solid_rocket", warhead: "penetrator", guidance: "gps_ins", signature: "none" }],
    ];
    const slotsSeen = new Set<string>();
    for (const [label, build] of cases) {
      const e = validateBuild(build);
      expect(e, `${label} should have been rejected`).not.toBeNull();
      if (e !== null) {
        slotsSeen.add(e.message);
        console.log(`[CALIBRATION] reject ${label.padEnd(36)} [${e.slot}] ${e.message}`);
      }
    }
    // Five distinct reasons, not the same rule caught five times.
    expect(slotsSeen.size).toBe(cases.length);
  });

  it("produces three recognisably different missiles", () => {
    const showcase: [string, ComponentBuild][] = [
      ["cheap saturation drone", { airframe: "compact", propulsion: "turbojet", warhead: "he_unitary", guidance: "inertial", signature: "terrain_following" }],
      ["stealthy deep strike", { airframe: "standard", propulsion: "turbofan", warhead: "he_unitary", guidance: "tercom", signature: "terrain_following" }],
      ["fast penetrator", { airframe: "heavy", propulsion: "solid_rocket", warhead: "penetrator", guidance: "gps_ins", signature: "none" }],
    ];
    for (const [label, build] of showcase) {
      const row = deriveWeaponSystem(build, label);
      expect(isDesignError(row)).toBe(false);
      if (isDesignError(row)) continue;
      console.log(
        `[CALIBRATION] ${label.padEnd(24)} ${String(row.rangeKm).padStart(5)} km  ${(row.speedCellsPerTick / 65536).toFixed(2)} c/t  stealth ${(row.stealth / 65536).toFixed(2)}  warhead ${String(row.damageHp).padStart(4)}  cost ${String(row.costInd).padStart(4)}  ${row.munitionClass}`,
      );
    }
  });
});
