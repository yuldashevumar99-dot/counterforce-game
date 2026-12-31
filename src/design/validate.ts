import type { ComponentBuild, SlotId } from "@/sim/types";
import { airframe, guidance, propulsion, signature, warhead } from "./components";

/**
 * Hard incompatibilities.
 *
 * Every rule here comes from physics rather than from balance, which is why they feel fair rather
 * than arbitrary — a player who is told "terrain-following needs a low profile" learns something
 * true, and cannot argue the designer is just gating them.
 *
 * Each error names the slot that caused it, because the designer shows the message inline at that slot.
 * The text is user-facing: write it as an explanation, not as a validation code.
 */
export interface DesignError {
  readonly ok: false;
  readonly slot: SlotId;
  readonly message: string;
}

export function isDesignError(v: unknown): v is DesignError {
  return typeof v === "object" && v !== null && "ok" in v && (v as { ok: unknown }).ok === false;
}

function err(slot: SlotId, message: string): DesignError {
  return { ok: false, slot, message };
}

/**
 * Returns the first violated rule, or null. First rather than all: the designer shows one message at one
 * slot, and a list of five simultaneous complaints is not something a player can act on.
 */
/** Every slot resolves to a known option, or the first one that does not. */
function unknownComponent(build: ComponentBuild): DesignError | null {
  if (airframe(build.airframe) === undefined) return err("AIRFRAME", `Unknown airframe "${build.airframe}".`);
  if (propulsion(build.propulsion) === undefined) return err("PROPULSION", `Unknown propulsion "${build.propulsion}".`);
  if (warhead(build.warhead) === undefined) return err("WARHEAD", `Unknown warhead "${build.warhead}".`);
  if (guidance(build.guidance) === undefined) return err("GUIDANCE", `Unknown guidance "${build.guidance}".`);
  if (signature(build.signature) === undefined) return err("SIGNATURE", `Unknown signature option "${build.signature}".`);
  return null;
}

/** The physics rules. Every one of these is true of the real thing, which is why they feel fair. */
function violatesPhysics(build: ComponentBuild): DesignError | null {
  const drive = propulsion(build.propulsion);
  const sig = signature(build.signature);
  if (drive === undefined || sig === undefined) return null;

  // Re-entry at hypersonic speed heats the nose past what a hardened penetrator case survives, and
  // mass is what a glide vehicle has least of.
  if (build.propulsion === "boost_glide" && build.warhead === "penetrator") {
    return err("WARHEAD", "A boost-glide vehicle cannot carry a penetrator: re-entry heating and mass both rule it out.");
  }
  // Terrain-following and TERCOM are both flight modes that need ground beneath them at altitude.
  if (sig.requiresLowProfile && drive.altitudeBand !== "LOW") {
    return err("SIGNATURE", `Terrain-following needs a low-altitude profile; ${drive.label} flies ${drive.altitudeBand}.`);
  }
  if (build.guidance === "tercom" && drive.altitudeBand !== "LOW") {
    return err("GUIDANCE", `TERCOM matches the ground it overflies, so it needs a low profile; ${drive.label} flies ${drive.altitudeBand}.`);
  }
  // Not a physics law but the same kind of honest constraint: a small motor cannot lift a big frame.
  if (build.airframe === "heavy" && build.propulsion === "turbojet") {
    return err("PROPULSION", "A small turbojet cannot lift a heavy airframe. Fit a larger motor.");
  }
  return null;
}

function overMassBudget(build: ComponentBuild): DesignError | null {
  const frame = airframe(build.airframe);
  const drive = propulsion(build.propulsion);
  const head = warhead(build.warhead);
  const guide = guidance(build.guidance);
  const sig = signature(build.signature);
  if (frame === undefined || drive === undefined || head === undefined || guide === undefined || sig === undefined) {
    return null;
  }
  const massUsed = drive.massUnits + head.massUnits + guide.massUnits + sig.massUnits;
  if (massUsed <= frame.massBudget) return null;
  return err(
    "AIRFRAME",
    `This loadout weighs ${massUsed} against the ${frame.label} airframe's ${frame.massBudget}. Drop mass or fit a larger frame.`,
  );
}

export function validateBuild(build: ComponentBuild): DesignError | null {
  return unknownComponent(build) ?? violatesPhysics(build) ?? overMassBudget(build);
}
