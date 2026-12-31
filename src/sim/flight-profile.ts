import { GRID_W } from './constants';
import { FP_ONE, fpDiv, fpMul, toFp } from './fixed';
import type { AltitudeBand, Munition, MunitionClass } from './types';

/** Schematic flight envelopes, not kilometre-altitude or six-degree-of-freedom physics. */
const PROFILES: Readonly<Record<MunitionClass, { readonly label: string; readonly description: string }>> = {
  DRONE: { label: 'Low / slow', description: 'Slow, low-level approach with a faint wake; no ballistic climb. Motor depends on the selected design.' },
  CRUISE: { label: 'Low / powered cruise', description: 'Low, level powered flight and a shallow terminal approach. No terrain-routing simulation yet.' },
  BALLISTIC: { label: 'Boost / ballistic arc / descent', description: 'Boost climb, high coasting arc, then a steep terminal descent. The dashed tether marks its true ground position.' },
  HYPERSONIC: { label: 'Boost / depressed high-speed arc', description: 'A lower, flatter high-speed envelope with terminal descent. This is a schematic profile, not a full aerodynamic model.' },
  AIRCRAFT: { label: 'Level / tactical approach', description: 'Powered level approach. This support strike is not yet a reusable aircraft mission.' },
};

export function flightProfile(kind: MunitionClass): (typeof PROFILES)[MunitionClass] { return PROFILES[kind]; }

/** Exact sub-cell ground distance on the short side of the horizontal map seam. */
export function remainingFlightDistanceFp(m: Pick<Munition, 'xFp' | 'yFp' | 'targetCell'>): number {
  let dx = toFp(m.targetCell % GRID_W) + FP_ONE / 2 - m.xFp;
  const width = toFp(GRID_W);
  if (dx > width / 2) dx -= width;
  if (dx < -width / 2) dx += width;
  const dy = toFp(Math.floor(m.targetCell / GRID_W)) + FP_ONE / 2 - m.yFp;
  return Math.round(Math.sqrt(dx * dx + dy * dy));
}

/** Progress inferred from elapsed ground travel and remaining distance; no mutable renderer state. */
export function flightProgressFp(m: Pick<Munition, 'xFp' | 'yFp' | 'targetCell' | 'launchTick' | 'speedCellsPerTickFp'>, tick: number): number {
  const remaining = remainingFlightDistanceFp(m);
  if (remaining === 0) return FP_ONE;
  const travelled = fpMul(toFp(Math.max(0, tick - m.launchTick)), m.speedCellsPerTickFp);
  return travelled > 0 ? Math.min(FP_ONE, fpDiv(travelled, travelled + remaining)) : 0;
}

/** Tactical bands preserve the row's ceiling: a high-speed label does not imply space flight. */
export function bandForProgress(base: AltitudeBand, kind: MunitionClass, progressFp: number): AltitudeBand {
  if (kind !== 'BALLISTIC' && kind !== 'HYPERSONIC') return base;
  if (base === 'LOW' || base === 'MEDIUM') return base;
  if (progressFp < 13107) return 'MEDIUM';
  if (progressFp < 52429) return base;
  return 'HIGH';
}

/** Relative visual height and its progress derivative. Only arithmetic, including in the sim layer. */
export function sampleFlightEnvelope(kind: MunitionClass, progress: number): { height: number; slope: number; phase: string; powered: boolean } {
  const p = Math.max(0, Math.min(1, progress));
  if (kind === 'BALLISTIC') return { height: 4 * p * (1 - p), slope: 4 - 8 * p,
    phase: p < .2 ? 'BOOST' : p < .8 ? 'COAST' : 'DESCENT', powered: p < .2 };
  if (kind === 'HYPERSONIC') {
    // Smooth boost to a broad depressed envelope, followed by a terminal descent.
    if (p < .18) { const t = p / .18; return { height: .38 * (2 * t - t * t), slope: .38 * (2 - 2 * t) / .18, phase: 'BOOST', powered: true }; }
    if (p <= .65) return { height: .38, slope: 0, phase: 'HIGH-SPEED', powered: false };
    const t = (p - .65) / .35;
    return { height: .38 * (1 - t * t), slope: -.76 * t / .35, phase: 'DESCENT', powered: false };
  }
  const level = kind === 'AIRCRAFT' ? .15 : kind === 'CRUISE' ? .045 : .025;
  const climb = .06, descent = .08;
  if (p < climb) return { height: level * p / climb, slope: level / climb, phase: 'DEPARTURE', powered: true };
  if (p > 1 - descent) return { height: level * (1 - p) / descent, slope: -level / descent, phase: 'APPROACH', powered: true };
  return { height: level, slope: 0, phase: kind === 'DRONE' ? 'LOW / SLOW' : 'LEVEL', powered: true };
}
