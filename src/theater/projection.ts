import { flightGeometry } from '@/render/flight-geometry';
import { GRID_W, OWNER_MASK, TICK_HZ } from '@/sim/constants';
import { installationTracked, isTracked } from '@/sim/detection';
import { FP_ONE } from '@/sim/fixed';
import type { Campaign } from '@/game/campaign';
import type {
  AltitudeBand, DetectionDomain, Installation, Munition, ReadonlySimState,
} from '@/sim/types';
import type { TheaterEvent, TheaterFrame, TheaterSite, TheaterTrack } from './types';

/** The human seat. The campaign has always seated the player at id 1. */
const HUMAN_PLAYER = 1;

/**
 * Scene units per grid cell. The whole frame is a representative diagram at this scale, which is
 * also the `zoom` handed to `flightGeometry` so its altitude curve lands in the same units.
 */
const CELL_UNITS = 12;

/** Seconds an effect stays on screen. Past this the renderer is told nothing about it at all. */
const EVENT_MAX_AGE_SECONDS = 3;

/**
 * Representative band rendering. A hostile contact is drawn at the height of the band it is
 * reported in — this is *not* an assumed trajectory, a climb profile or an inferred destination.
 * The player is being shown "a ballistic object, high", which is what a track actually says.
 */
const BAND_HEIGHT: Readonly<Record<AltitudeBand, number>> = { LOW: 9, MEDIUM: 36, HIGH: 85, EXO: 135 };

/** Height for an interception whose recorded trajectory did not carry a band. */
const INTERCEPT_HEIGHT_FALLBACK = 18;

/** Wrap a column difference onto the shorter way round the world. Accepts fractional columns. */
function wrapColumns(delta: number): number {
  const half = GRID_W / 2;
  return ((((delta + half) % GRID_W) + GRID_W) % GRID_W) - half;
}

function sceneX(originColumn: number, column: number): number {
  return wrapColumns(column - originColumn) * CELL_UNITS;
}

function sceneZ(originRow: number, row: number): number {
  return (row - originRow) * CELL_UNITS;
}

/** Anything that occupies a whole cell is drawn at the middle of it, hence the half-cell offset. */
function cellCenterX(originColumn: number, cell: number): number {
  return sceneX(originColumn, (cell % GRID_W) + 0.5);
}

function cellCenterZ(originRow: number, cell: number): number {
  return sceneZ(originRow, ((cell / GRID_W) | 0) + 0.5);
}

function labelOf(sim: ReadonlySimState, record: Installation): string {
  const row = sim.arsenal.get(record.weaponId) ?? sim.designs.get(record.weaponId);
  return row ? row.displayName : record.type;
}

/** Rounds are a real concept for exactly two types; everywhere else the readout is meaningless. */
function roundsOf(record: Installation): number | null {
  if (record.type === 'SAM_SITE') return record.interceptors;
  if (record.type === 'SILO') return record.magazine;
  return null;
}

function ownTrack(m: Munition, tick: number, alpha: number, originColumn: number, originRow: number): TheaterTrack {
  // Own flights are the player's own plan: the full geometry, including where they are going, is
  // information the player already has.
  const g = flightGeometry({
    xFp: m.xFp, yFp: m.yFp, targetCell: m.targetCell, launchTick: m.launchTick,
    speedCellsPerTickFp: m.speedCellsPerTickFp, stepXFp: m.stepXFp, stepYFp: m.stepYFp,
    munitionClass: m.munitionClass,
  }, tick, alpha, CELL_UNITS);
  return {
    key: `${m.id}:${m.launchTick}`,
    kind: m.munitionClass,
    owner: m.ownerId,
    x: sceneX(originColumn, g.x),
    y: g.height,
    z: sceneZ(originRow, g.y),
    // Scene bearing per the frame contract: 0 along +Z, increasing toward +X. Taken from the step
    // rather than the geometry's own angle so own tracks and contacts share one convention.
    heading: Math.atan2(m.stepXFp, m.stepYFp),
    powered: g.powered,
  };
}

function contactTrack(m: Munition, alpha: number, originColumn: number, originRow: number): TheaterTrack {
  // A detected hostile is drawn from its observable state only: where it is, which way it is
  // moving, and which band it is reported in. `targetCell` is hidden knowledge and is not read
  // here — not for the position, not for a flight progress fraction, not for a terminal dive, and
  // not for anything a viewer could work backwards into a destination. The dead-reckoned step is
  // the same one a radar operator would draw with a pencil.
  const x = (m.xFp + m.stepXFp * alpha) / FP_ONE;
  const y = (m.yFp + m.stepYFp * alpha) / FP_ONE;
  const ballistic = m.munitionClass === 'BALLISTIC' || m.munitionClass === 'HYPERSONIC';
  return {
    key: `${m.id}:${m.launchTick}`,
    kind: m.munitionClass,
    owner: m.ownerId,
    x: sceneX(originColumn, x),
    y: BAND_HEIGHT[m.altitudeBand],
    z: sceneZ(originRow, y),
    heading: Math.atan2(m.stepXFp, m.stepYFp),
    powered: ballistic ? m.altitudeBand === 'MEDIUM' : true,
  };
}

/**
 * May the player see this explosion at all?
 *
 * The engine keeps no observer record for the moment an event fired, so there is nothing here to
 * ask. What is checked instead is the player's *current* local observation and the ground they
 * *currently* own. That is not a claim that this sensor, or any sensor, was there when it happened;
 * no such claim can be supported by the data the engine keeps. It is an explicitly provisional
 * stand-in, and it stays provisional until events carry immutable observation receipts of their own.
 *
 * `ownerId: 0` is deliberate. `isTracked` short-circuits to true for anything the observer owns, so
 * passing the firing player's id would make every own launch self-revealing. Owning the weapon is
 * not the same as being able to see where it went off.
 */
function effectVisible(sim: ReadonlySimState, cell: number, xFp: number, yFp: number,
  domain: DetectionDomain, band: AltitudeBand): boolean {
  if (((sim.world.ownership[cell] ?? 0) & OWNER_MASK) === HUMAN_PLAYER) return true;
  return isTracked(sim, HUMAN_PLAYER, { xFp, yFp, stealthFp: 0, ownerId: 0, domain, altitudeBand: band });
}

/**
 * Build one read-only frame for the 3D theater.
 *
 * `known` is the player's stored intelligence, indexed by installation id and therefore sparse. It
 * is read and never written, and neither is the simulation: this function is a pure projection.
 */
export function projectTheater(campaign: Campaign, known: readonly Installation[],
  selectedId: number | null, alpha: number): TheaterFrame {
  const sim = campaign.sim;
  // Sub-tick interpolation only. Anything outside [0, 1] is a caller bug, not a licence to
  // extrapolate a flight past the tick the simulation has actually resolved.
  const a = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 0;
  const originColumn = campaign.homeCell % GRID_W;
  const originRow = (campaign.homeCell / GRID_W) | 0;

  // --- Sites: stored records, overridden by live ones for what the player owns ------------------
  const merged = new Map<number, { record: Installation; live: boolean }>();
  for (let i = 0; i < known.length; i++) {
    const record = known[i];
    if (!record) continue; // sparse: indexed by installation id
    merged.set(record.id, { record, live: false });
  }
  for (const inst of sim.installations) {
    if (inst.ownerId === HUMAN_PLAYER) merged.set(inst.id, { record: inst, live: true });
  }

  const sites: TheaterSite[] = [];
  for (const entry of merged.values()) {
    const record = entry.record;
    // For an enemy site every field below comes off the stored record. A condition last observed as
    // destroyed stays destroyed on the map; the actual installation is never consulted to correct
    // hp, rounds or position behind the player's back.
    sites.push({
      id: record.id,
      kind: record.type,
      label: labelOf(sim, record),
      owner: record.ownerId,
      x: cellCenterX(originColumn, record.cell),
      z: cellCenterZ(originRow, record.cell),
      hp: record.hp,
      maxHp: record.maxHp,
      state: entry.live || installationTracked(sim, HUMAN_PLAYER, record) ? 'current' : 'last-known',
      rounds: roundsOf(record),
    });
  }
  // Ascending id, matching how the simulation iterates installations everywhere else.
  sites.sort((l, r) => l.id - r.id);

  // --- Tracks -----------------------------------------------------------------------------------
  const tracks: TheaterTrack[] = [];
  for (const m of sim.munitions) {
    if (!m.active) continue;
    const own = m.ownerId === HUMAN_PLAYER;
    if (!own) {
      // Copy the observable signature before asking detection; the pooled row itself never leaves
      // the simulation.
      const contact = {
        xFp: m.xFp, yFp: m.yFp, stealthFp: m.stealthFp, ownerId: m.ownerId,
        domain: 'AIR' as DetectionDomain, altitudeBand: m.altitudeBand,
      };
      if (!isTracked(sim, HUMAN_PLAYER, contact)) continue;
    }
    tracks.push(own
      ? ownTrack(m, sim.tick, a, originColumn, originRow)
      : contactTrack(m, a, originColumn, originRow));
  }

  // --- Events: authoritative only ----------------------------------------------------------------
  // Both lists are emitted by the simulation itself. A despawn is never read as an explosion: a
  // vanished munition could equally have been intercepted, and guessing would invent events.
  const events: TheaterEvent[] = [];
  for (const impact of sim.impacts) {
    const age = (sim.tick + a - impact.tick) / TICK_HZ;
    if (age < 0 || age > EVENT_MAX_AGE_SECONDS) continue;
    const column = impact.cell % GRID_W;
    const row = (impact.cell / GRID_W) | 0;
    // Zero stealth: a visible detonation is a fireball on the ground, not the platform that caused
    // it, and it does not inherit that platform's ability to hide.
    if (!effectVisible(sim, impact.cell, column * FP_ONE, row * FP_ONE, 'SURFACE', 'LOW')) continue;
    events.push({
      key: `impact:${impact.id}`,
      kind: 'impact',
      x: cellCenterX(originColumn, impact.cell),
      y: 0,
      z: cellCenterZ(originRow, impact.cell),
      hit: impact.hit,
      age,
    });
  }
  for (let i = 0; i < sim.engagements.length; i++) {
    const e = sim.engagements[i];
    if (!e) continue;
    const age = (sim.tick + a - e.tick) / TICK_HZ;
    if (age < 0 || age > EVENT_MAX_AGE_SECONDS) continue;
    const column = (e.xFp / FP_ONE) | 0;
    const row = (e.yFp / FP_ONE) | 0;
    const band = e.trajectory?.altitudeBand;
    if (!effectVisible(sim, row * GRID_W + column, e.xFp, e.yFp, 'AIR', band ?? 'MEDIUM')) continue;
    // The height comes off the event's own immutable trajectory record. The pool slot that munition
    // id refers to may already belong to a later launch, so it is never consulted for an old event.
    // The firing site's id appears in the key for stability only — its position, and whatever was
    // being shot at, stay out of the frame entirely. The list index is appended to every key, not
    // just the legacy ones: two batteries can resolve against the same munition on the same tick,
    // and simultaneous entries must still be distinguishable to the renderer.
    events.push({
      key: `engagement:${e.tick}:${e.siteInstallationId}:${e.munitionId}:${e.trajectory ? e.trajectory.launchTick : 'legacy'}:${i}`,
      kind: 'interception',
      x: sceneX(originColumn, e.xFp / FP_ONE),
      y: band ? BAND_HEIGHT[band] : INTERCEPT_HEIGHT_FALLBACK,
      z: sceneZ(originRow, e.yFp / FP_ONE),
      hit: e.hit,
      age,
    });
  }

  // --- Focus and selection -----------------------------------------------------------------------
  // A selection the player has no record of is not a selection.
  const selected = selectedId === null ? undefined : sites.find(s => s.id === selectedId);
  const anchor = selected ?? sites.find(s => s.owner === HUMAN_PLAYER && s.kind === 'COMMAND');
  const focus = anchor
    ? { x: anchor.x, z: anchor.z }
    : { x: cellCenterX(originColumn, campaign.homeCell), z: cellCenterZ(originRow, campaign.homeCell) };

  return { tick: sim.tick, selectedId: selected ? selected.id : null, focus, sites, tracks, events };
}
