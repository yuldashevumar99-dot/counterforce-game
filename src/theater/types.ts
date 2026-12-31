import type { MunitionClass } from '@/sim/types';

/**
 * The permitted view of the theater, exactly as Babylon3D consumes it.
 *
 * Two rules hold for everything in this file:
 *
 *   1. **It is a copy.** Nothing in a frame aliases a simulation record, a pooled munition row or a
 *      stored intelligence record. The renderer may write to any of it; the world will not notice.
 *   2. **It is the player's evidence, not the world.** A frame carries what the human seat (player 1)
 *      may legitimately see — own forces, stored observations, and current sensor contacts. Hidden
 *      truth never reaches it, not directly and not through a derived number.
 *
 * Coordinates are scene units of a representative diagram: 12 units to a grid cell, altitude
 * exaggerated by band. They are not metres, not terrain elevation, and not a physics trajectory.
 */
export interface TheaterFrame {
  tick: number;
  selectedId: number | null;
  focus: { x: number; z: number };
  sites: TheaterSite[];
  tracks: TheaterTrack[];
  events: TheaterEvent[];
}

/**
 * One installation as the player understands it. For an enemy site every field is the stored
 * reading — including a condition observed as destroyed, which stays as recorded until something
 * looks again.
 */
export interface TheaterSite {
  id: number;
  /** The installation type, e.g. `SAM_SITE`. A string so the renderer never imports sim enums. */
  kind: string;
  label: string;
  owner: number;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  /**
   * `current` means the site is observable *now* — anything the player owns, or an enemy site a
   * live sensor is presently holding. It does not mean these numbers were sampled this tick: for an
   * enemy site every field is still the latest supplied stored record, which the engine refreshes on
   * its own observation cadence (every fifth tick), so even a `current` enemy reading can trail the
   * world by a few ticks. `last-known` is a stored record with nothing looking at it at all.
   */
  state: 'current' | 'last-known';
  /** SAM interceptors or silo rounds. `null` where the concept does not apply to this type. */
  rounds: number | null;
}

/** One object in the air: own flights, and hostiles currently held by a sensor. */
export interface TheaterTrack {
  /** Munition id plus launch tick. Pool slots are reused, so the id alone is not an identity. */
  key: string;
  kind: MunitionClass;
  owner: number;
  x: number;
  /** Representative altitude in scene units. For a hostile it derives only from its altitude band. */
  y: number;
  z: number;
  /**
   * Renderer coordinate contract: radians, `0` points along `+Z`, increasing toward `+X`. It is a
   * scene bearing rather than a simulation angle — `atan2(stepX, stepZ)`, arguments in that order —
   * and own flights and hostile contacts are both projected under this one convention.
   */
  heading: number;
  powered: boolean;
}

/** A short-lived effect: a ground detonation or an interception flash. */
export interface TheaterEvent {
  key: string;
  kind: 'impact' | 'interception';
  x: number;
  y: number;
  z: number;
  hit: boolean;
  /** Seconds of simulated time since the event, sub-tick interpolation included. */
  age: number;
}
