import { FP_ONE, fpDiv, fpMul, lutSample } from "@/sim/fixed";
import type { ComponentBuild, ProjectileSystem } from "@/sim/types";
import { airframe, guidance, propulsion, signature, warhead } from "./components";
import { isDesignError, validateBuild } from "./validate";
import type { DesignError } from "./validate";

/**
 * Turn a component build into a `WeaponSystem` row.
 *
 * The architectural trick the whole feature rests on: this returns an ordinary `ProjectileSystem`,
 * so a player design flies through the same `tickStrike`, is gathered by the same `tickDefense`, and
 * is looked up in the same SAM `pkTable` as a Tomahawk. Nothing downstream knows or cares that a
 * player made it. The designer is a derivation function and a UI, not a second simulation.
 *
 * Pure, deterministic, integer and Q16.16 only.
 */

/** Mass eats into range and speed. Q16.16 fractions of the loadout ratio. */
const RANGE_MASS_PENALTY_FP = 32768; // 0.50 — a full frame loses half its legs
const SPEED_MASS_PENALTY_FP = 13107; // 0.20 — mass costs less speed than it costs range

/** Normalisation ceilings for the capability score. Values above these clamp. */
const RANGE_CEILING_KM = 2500;
const SPEED_CEILING_FP = 111411; // 1.70 cells/tick
const STEALTH_CEILING_FP = 58982; // 0.90 — the hard cap

/** Capability weights, per-mille, summing to 1000. Speed dominates because it is what defeats an
 * interceptor: the kill chance falls with the square of target speed, so a fast missile is worth
 * far more than a long-legged one and must cost accordingly. */
const W_RANGE = 250;
const W_SPEED = 650;
const W_STEALTH = 100;

/**
 * Superlinear cost multiplier, sampled by normalised capability.
 *
 * Approximates `0.5 + 8 * x^1.3` over `[0, 1]` in 33 samples — a resolution fine enough that linear
 * interpolation between neighbours is under a percent, and small enough to read.
 *
 * **The exponent is 1.3, not 1.6.** At 1.6 the multiplier spread across the
 * four calibration systems was so wide that fitting them forced boost-glide propulsion to cost less
 * in raw component units than a solid rocket — the curve was doing so much of the work that the
 * component prices had to invert to compensate. 1.3 leaves enough of the difference in the component
 * table for those prices to stay sensible, and is still comfortably superlinear, which is all the
 * no-dominant-design guarantee actually needs.
 *
 * Computed offline and committed as literals. `Math.pow` is banned in `src/design/**` and a cost
 * curve is precisely where someone reaches for it.
 */
const SUPERLINEAR_LUT = new Int32Array([
  32768, 38565, 47040, 56930, 67889, 79712, 92264, 105468, 119239, 133550, 148333, 163603, 179268,
  195331, 211764, 228545, 245690, 263143, 280921, 298975, 317350, 335984, 354900, 374076, 393477,
  413083, 433028, 453140, 473504, 494118, 514864, 535840, 557056,
]);

function clampFp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  return v > hi ? hi : v;
}

/** Q16.16 share of one value against a ceiling, clamped to [0, 1]. */
function normalise(value: number, ceiling: number): number {
  if (ceiling <= 0) return 0;
  return clampFp(fpDiv(value, ceiling), 0, FP_ONE);
}

export function deriveWeaponSystem(build: ComponentBuild, id = "design_custom"): ProjectileSystem | DesignError {
  const invalid = validateBuild(build);
  if (invalid !== null) return invalid;

  const frame = airframe(build.airframe);
  const drive = propulsion(build.propulsion);
  const head = warhead(build.warhead);
  const guide = guidance(build.guidance);
  const sig = signature(build.signature);
  if (frame === undefined || drive === undefined || head === undefined || guide === undefined || sig === undefined) {
    return { ok: false, slot: "AIRFRAME", message: "Unknown component in this build." };
  }

  // 1. Mass. `validateBuild` already rejected an over-budget loadout, so this ratio is in [0, 1].
  const massUsed = drive.massUnits + head.massUnits + guide.massUnits + sig.massUnits;
  const massRatioFp = frame.massBudget > 0 ? fpDiv(massUsed, frame.massBudget) : 0;

  // 2. Range: the airframe's legs, scaled by the motor, then penalised by what it is carrying.
  const baseRange = (frame.baseRangeKm * drive.rangePermille) / 1000;
  const rangeKeepFp = FP_ONE - fpMul(RANGE_MASS_PENALTY_FP, massRatioFp);
  const rangeKm = Math.round((baseRange * rangeKeepFp) / FP_ONE);

  // 3. Speed: from the motor, penalised less harshly by mass than range is.
  const speedKeepFp = FP_ONE - fpMul(SPEED_MASS_PENALTY_FP, massRatioFp);
  const speedCellsPerTick = fpMul(drive.speedCellsPerTickFp, speedKeepFp);

  // 4. Stealth, hard-capped at the ceiling.
  const stealth = clampFp(frame.baseStealthFp + sig.stealthDeltaFp, 0, STEALTH_CEILING_FP);

  // 5. Warhead: the charge, scaled by how much of it the frame can actually carry.
  const damageHp = Math.round((head.baseDamageHp * frame.warheadPermille) / 1000);

  // 6. Cost. Superlinear in capability, so no design is strictly better than another for less.
  const capabilityFp =
    (normalise(rangeKm, RANGE_CEILING_KM) * W_RANGE +
      normalise(speedCellsPerTick, SPEED_CEILING_FP) * W_SPEED +
      normalise(stealth, STEALTH_CEILING_FP) * W_STEALTH) /
    1000;
  const multiplierFp = lutSample(SUPERLINEAR_LUT, Math.round(capabilityFp), FP_ONE);
  const costUnits = frame.costUnits + drive.costUnits + head.costUnits + guide.costUnits + sig.costUnits;
  const costInd = Math.max(1, Math.round((costUnits * multiplierFp) / FP_ONE));

  // 7. Build time rises with cost but sublinearly — a missile twice as expensive does not take twice
  // as long, because the expensive part is materials rather than assembly.
  const buildTicks = Math.max(1, Math.round(Math.sqrt(costInd) * 2));

  return {
    id,
    displayName: id,
    archetype: "PROJECTILE",
    origin: "",
    costInd,
    buildTicks,
    hp: 0,
    stealth,
    speedCellsPerTick,
    detectionKm: 0,
    detectionDomains: [],
    minAltitude: drive.altitudeBand,
    maxAltitude: drive.altitudeBand,
    hostedSystems: [],
    munitionClass: drive.munitionClass,
    altitudeBand: drive.altitudeBand,
    rangeKm,
    accuracy: guide.accuracyFp,
    cepCells: FP_ONE,
    damageHp,
    // Preserve the selected payload in the ordinary arsenal row. Flight class cannot grant a
    // light HE charge the buried-target capability of an actual penetrating warhead.
    warheadEffect: build.warhead === 'penetrator' ? 'penetrator' :
      build.warhead === 'submunition' ? 'fragmentation' : 'blast',
    blastRadiusCells: 0,
    guidance: build.guidance,
    salvoCount: 1,
    decoyCount: 0,
    isNuclear: false,
    escalationScore: 0,
    denialRadiusCells: 0,
    denialTicks: 0,
  };
}

export { isDesignError };
export type { DesignError };
