import { flightProgressFp, remainingFlightDistanceFp, sampleFlightEnvelope } from '@/sim/flight-profile';
import type { Munition } from '@/sim/types';

/** A 2.5D diagram over a 2D ground track. Altitude is intentionally exaggerated, never map distance. */
export function flightGeometry(m: Pick<Munition, 'xFp' | 'yFp' | 'targetCell' | 'launchTick' | 'speedCellsPerTickFp' |
  'stepXFp' | 'stepYFp' | 'munitionClass'>, tick: number, alpha: number, zoom: number) {
  const remaining = remainingFlightDistanceFp(m) / 65536;
  const speed = m.speedCellsPerTickFp / 65536;
  const interpolation = speed > 0 ? Math.min(Math.max(0, alpha), remaining / speed) : 0;
  const x = (m.xFp + m.stepXFp * interpolation) / 65536;
  const y = (m.yFp + m.stepYFp * interpolation) / 65536;
  const progress = flightProgressFp({ ...m, xFp: x * 65536, yFp: y * 65536 }, tick + interpolation) / 65536;
  const travelled = Math.max(0, tick + interpolation - m.launchTick) * speed;
  const totalPixels = Math.max(1, (travelled + Math.max(0, remaining - speed * interpolation)) * zoom);
  const altitudeScale = Math.min(108, Math.max(28, Math.sqrt(totalPixels) * 4));
  const envelope = sampleFlightEnvelope(m.munitionClass, progress);
  const heading = Math.atan2(m.stepYFp, m.stepXFp);
  const dx = Math.cos(heading) * totalPixels;
  const dy = Math.sin(heading) * totalPixels;
  const angle = Math.atan2(dy - envelope.slope * altitudeScale, dx);
  return { x, y, progress, height: envelope.height * altitudeScale, angle, heading,
    altitudeScale, totalPixels, dx, dy, phase: envelope.phase, powered: envelope.powered };
}
