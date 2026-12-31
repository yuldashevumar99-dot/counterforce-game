import type {
  AirframeId,
  AltitudeBand,
  GuidanceId,
  MunitionClass,
  PropulsionId,
  SignatureId,
  SlotId,
  WarheadId,
} from "@/sim/types";

/**
 * The five component slots the player builds a missile from.
 *
 * Every option is a data row. New parts are new rows and need no new code — that is the
 * whole point of the shape. Values are tuned so the four prototype missiles are reproducible from
 * parts within ±25% (see `tests/calibration.test.ts`); if you change one, re-run that test.
 *
 * All Q16.16 values are committed as integer literals with the decimal in a comment. `src/design/**`
 * is under the determinism ban (STANDARDS.md §1.1), so nothing here may compute `0.25 * 65536` at
 * module load and nothing may reach for `Math.pow` in the cost curve.
 */

const FP = 65536;

export interface AirframeOption {
  readonly id: AirframeId;
  readonly label: string;
  readonly massBudget: number;
  readonly baseRangeKm: number;
  /** Multiplies the warhead component, per-mille. A compact frame carries a fraction of a charge. */
  readonly warheadPermille: number;
  readonly baseStealthFp: number;
  readonly costUnits: number;
  readonly description: string;
}

export interface PropulsionOption {
  readonly id: PropulsionId;
  readonly label: string;
  readonly massUnits: number;
  /** Scales the airframe's base range, per-mille. */
  readonly rangePermille: number;
  readonly speedCellsPerTickFp: number;
  readonly munitionClass: MunitionClass;
  readonly altitudeBand: AltitudeBand;
  readonly costUnits: number;
  readonly description: string;
}

export interface WarheadOption {
  readonly id: WarheadId;
  readonly label: string;
  readonly massUnits: number;
  readonly baseDamageHp: number;
  readonly costUnits: number;
  readonly description: string;
}

export interface GuidanceOption {
  readonly id: GuidanceId;
  readonly label: string;
  readonly massUnits: number;
  readonly accuracyFp: number;
  readonly costUnits: number;
  readonly description: string;
}

export interface SignatureOption {
  readonly id: SignatureId;
  readonly label: string;
  readonly massUnits: number;
  readonly stealthDeltaFp: number;
  readonly costUnits: number;
  /** Terrain-following is a flight mode, not a coating: it only works on a LOW profile. */
  readonly requiresLowProfile: boolean;
  readonly description: string;
}

export const AIRFRAMES: readonly AirframeOption[] = [
  {
    // Budget 12, not 10: the cheapest useful loadout — small motor, HE charge, inertial guidance and
    // terrain-following — weighs 11, and a frame that cannot carry the entry-level build is not a
    // frame, it is a dead end in the UI.
    id: "compact", label: "Compact", massBudget: 12, baseRangeKm: 640, warheadPermille: 400,
    baseStealthFp: 1966, costUnits: 1, // 0.03
    description: "A small cheap airframe: short legs, a light charge, and almost no unit cost.",
  },
  {
    id: "standard", label: "Standard", massBudget: 24, baseRangeKm: 1500, warheadPermille: 2700,
    baseStealthFp: 9830, costUnits: 12, // 0.15
    description: "A full-size cruise or theatre airframe. The default for anything with reach.",
  },
  {
    // 5000 per-mille, roughly 1.85x the standard frame. A heavy airframe is mostly charge, and this
    // is what lets an HE-armed hypersonic reach the ~500 hp the Kinzhal row is authored at without
    // needing the penetrator that boost-glide propulsion cannot physically carry.
    id: "heavy", label: "Heavy", massBudget: 44, baseRangeKm: 2100, warheadPermille: 5000,
    baseStealthFp: 6553, costUnits: 44, // 0.10
    description: "A large airframe for intercontinental reach and a heavy charge. Expensive.",
  },
];

export const PROPULSIONS: readonly PropulsionOption[] = [
  {
    id: "turbojet", label: "Small turbojet", massUnits: 2, rangePermille: 850,
    speedCellsPerTickFp: 6554, // 0.10 cells/tick
    munitionClass: "DRONE", altitudeBand: "LOW", costUnits: 1,
    description: "A cheap low-thrust jet. Slow and short-legged, and cheap enough to be expendable.",
  },
  {
    id: "turbofan", label: "Turbofan", massUnits: 4, rangePermille: 1300,
    speedCellsPerTickFp: 13107, // 0.20
    munitionClass: "CRUISE", altitudeBand: "LOW", costUnits: 53,
    description: "Efficient sustained cruise. The longest legs available, at subsonic speed.",
  },
  {
    id: "solid_rocket", label: "Solid rocket", massUnits: 8, rangePermille: 420,
    speedCellsPerTickFp: 42598, // 0.65
    munitionClass: "BALLISTIC", altitudeBand: "HIGH", costUnits: 106,
    description: "A ballistic boost: fast and hard to intercept, but short-ranged for its mass.",
  },
  {
    id: "boost_glide", label: "Boost-glide", massUnits: 14, rangePermille: 1120,
    speedCellsPerTickFp: 104858, // 1.60
    munitionClass: "HYPERSONIC", altitudeBand: "HIGH", costUnits: 78,
    description: "Boosts high, then glides at hypersonic speed. Almost nothing can engage it.",
  },
];

export const WARHEADS: readonly WarheadOption[] = [
  {
    id: "he_unitary", label: "HE unitary", massUnits: 6, baseDamageHp: 100, costUnits: 2,
    description: "A single high-explosive charge. Effective against soft and area targets.",
  },
  {
    id: "penetrator", label: "Penetrator", massUnits: 12, baseDamageHp: 180, costUnits: 14,
    description: "A hardened charge that defeats buried and reinforced structures. Heavy.",
  },
];

export const GUIDANCES: readonly GuidanceOption[] = [
  {
    id: "inertial", label: "Inertial", massUnits: 1, accuracyFp: 45875, costUnits: 1, // 0.70
    description: "Dead reckoning with no mid-course correction. Cheap, and it drifts.",
  },
  {
    id: "gps_ins", label: "GPS/INS", massUnits: 2, accuracyFp: 57672, costUnits: 4, // 0.88
    description: "Satellite-corrected inertial. Accurate until someone jams the constellation.",
  },
  {
    id: "tercom", label: "TERCOM", massUnits: 3, accuracyFp: 60293, costUnits: 8, // 0.92
    description: "Matches the ground it flies over against a stored map. Immune to GPS denial.",
  },
];

export const SIGNATURES: readonly SignatureOption[] = [
  {
    id: "none", label: "None", massUnits: 0, stealthDeltaFp: 0, costUnits: 0,
    requiresLowProfile: false,
    description: "No signature treatment.",
  },
  {
    id: "terrain_following", label: "Terrain-following", massUnits: 2, stealthDeltaFp: 9830, // +0.15
    costUnits: 3, requiresLowProfile: true,
    description: "Flies below radar horizon by hugging the ground. Only possible on a low profile.",
  },
];

export function airframe(id: AirframeId): AirframeOption | undefined {
  return AIRFRAMES.find((o) => o.id === id);
}
export function propulsion(id: PropulsionId): PropulsionOption | undefined {
  return PROPULSIONS.find((o) => o.id === id);
}
export function warhead(id: WarheadId): WarheadOption | undefined {
  return WARHEADS.find((o) => o.id === id);
}
export function guidance(id: GuidanceId): GuidanceOption | undefined {
  return GUIDANCES.find((o) => o.id === id);
}
export function signature(id: SignatureId): SignatureOption | undefined {
  return SIGNATURES.find((o) => o.id === id);
}

/** Slot ids in display order. */
export const SLOT_ORDER: readonly SlotId[] = ["AIRFRAME", "PROPULSION", "WARHEAD", "GUIDANCE", "SIGNATURE"];

export const FP_ONE_LOCAL = FP;
