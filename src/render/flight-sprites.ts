import type { MunitionClass } from '@/sim/types';

export type FlightKind = MunitionClass | 'INTERCEPTOR';

/** Display dimensions only, in CSS pixels before map scaling; never physical dimensions. */
export const FLIGHT_DIMENSIONS: Readonly<Record<FlightKind, { rear: number; nose: number; span: number }>> = {
  DRONE: { rear: -15, nose: 18, span: 15 },
  CRUISE: { rear: -20, nose: 23, span: 13 },
  BALLISTIC: { rear: -21, nose: 23, span: 8 },
  HYPERSONIC: { rear: -23, nose: 25, span: 7 },
  AIRCRAFT: { rear: -19, nose: 25, span: 18 },
  INTERCEPTOR: { rear: -20, nose: 23, span: 7 },
};

const sprites = new Map<FlightKind, HTMLCanvasElement>();
const RESOLUTION = 4;

function gradient(ctx: CanvasRenderingContext2D, radius: number, dark = false): CanvasGradient {
  const g = ctx.createLinearGradient(0, -radius, 0, radius);
  for (const [position, color] of (dark
    ? [[0, '#596269'], [.22, '#bac2c4'], [.4, '#8b969a'], [.75, '#5c676d'], [1, '#303b42']]
    : [[0, '#899395'], [.22, '#eef0e9'], [.4, '#ced3cf'], [.75, '#919da0'], [1, '#53636c']]) as [number, string][]) {
    g.addColorStop(position, color);
  }
  return g;
}

function surface(ctx: CanvasRenderingContext2D, path: string, fill: string | CanvasGradient, edge = '#34434a'): void {
  const shape = new Path2D(path);
  ctx.fillStyle = fill; ctx.fill(shape);
  ctx.strokeStyle = edge; ctx.lineWidth = .32; ctx.stroke(shape);
}

function line(ctx: CanvasRenderingContext2D, path: string, color = 'rgba(39,53,61,.62)', width = .3): void {
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(new Path2D(path));
}

function fins(ctx: CanvasRenderingContext2D, rear: number, span: number, root = 9): void {
  surface(ctx, `M ${rear + root} -2 L ${rear + 2} ${-span} L ${rear - .5} ${-span} L ${rear + 1} -1 Z`, '#b7c0bd');
  surface(ctx, `M ${rear + root} 2 L ${rear + 2} ${span} L ${rear - .5} ${span} L ${rear + 1} 1 Z`, '#73838a');
  line(ctx, `M ${rear + 2.2} ${-span + .6} L ${rear + 2.8} -2`, '#e0e4df');
  line(ctx, `M ${rear + 2.2} ${span - .6} L ${rear + 2.8} 2`);
}

function fuselage(ctx: CanvasRenderingContext2D, rear: number, nose: number, radius: number, dark = false, cone = 10): void {
  const shoulder = nose - cone;
  const hull = `M ${nose} 0 Q ${nose - cone * .55} ${-radius} ${shoulder} ${-radius}
    L ${rear + 1} ${-radius} L ${rear} ${-radius * .7} L ${rear} ${radius * .7}
    L ${rear + 1} ${radius} L ${shoulder} ${radius} Q ${nose - cone * .55} ${radius} ${nose} 0 Z`;
  surface(ctx, hull, gradient(ctx, radius, dark));
  // Longitudinal highlight, panel joints, fasteners, and small access hatches survive downsampling.
  line(ctx, `M ${rear + 2} ${-radius * .62} L ${shoulder - .5} ${-radius * .62}`, 'rgba(255,255,241,.7)', .35);
  for (const x of [rear + 5, rear + 16, shoulder - 2]) {
    line(ctx, `M ${x} ${-radius + .15} Q ${x + .8} 0 ${x} ${radius - .15}`, 'rgba(36,51,58,.5)', .3);
    ctx.fillStyle = '#5d6b70'; ctx.fillRect(x + 1, radius * .2, .4, .4);
  }
  ctx.fillStyle = 'rgba(42,58,65,.7)'; ctx.fillRect(rear + 9, .35, 2.1, .65);
  ctx.fillStyle = 'rgba(246,244,227,.62)'; ctx.fillRect(rear + 9, .35, .5, .65);
  // Engine collar and dark nozzle, separate from the animated exhaust.
  surface(ctx, `M ${rear + 1} ${-radius * .8} L ${rear - 1} ${-radius * .62} L ${rear - 1} ${radius * .62} L ${rear + 1} ${radius * .8} Z`, '#34424a');
  line(ctx, `M ${rear - .5} ${-radius * .52} L ${rear - .5} ${radius * .52}`, '#879398', .5);
}

function paintSprite(ctx: CanvasRenderingContext2D, kind: FlightKind): void {
  const { rear, nose, span } = FLIGHT_DIMENSIONS[kind];
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  if (kind === 'DRONE') {
    // Delta-wing loitering airframe: broad swept planform with twin wingtip fins and pusher engine.
    surface(ctx, 'M 15 0 L -11 -15 L -14 -14.5 L -12 -2 L -12 2 L -14 14.5 L -11 15 Z', gradient(ctx, 15));
    surface(ctx, 'M 9 -.5 L -10 -12.2 L -10.8 -11 L -7 -2 Z', '#c5cdc8');
    surface(ctx, 'M 9 .5 L -10 12.2 L -10.8 11 L -7 2 Z', '#87979b');
    line(ctx, 'M -8 -4 L -10.5 -12 M -8 4 L -10.5 12');
    line(ctx, 'M -11.5 -14 L -12.5 -5 M -11.5 14 L -12.5 5', '#44565e', .8);
    fuselage(ctx, -13, nose, 2.3, false, 9);
    surface(ctx, 'M -13 -1.6 L -16 -1.2 L -16 1.2 L -13 1.6 Z', '#424e50');
    line(ctx, 'M -16.8 -5.3 L -16.8 5.3', 'rgba(205,219,215,.45)', 1.1);
    line(ctx, 'M -16.8 -4 L -16.8 -1 M -16.8 1 L -16.8 4', '#465c66', .7);
  } else if (kind === 'AIRCRAFT') {
    // Twin-engine tactical aircraft, maintaining the same material language as the missile sprites.
    surface(ctx, 'M 10 -2 L -6 -18 L -12 -18 L -8 -4 L -18 -10 L -22 -10 L -17 0 L -22 10 L -18 10 L -8 4 L -12 18 L -6 18 L 10 2 Z', gradient(ctx, 18, true));
    line(ctx, 'M -4 -7 L -8 -15 L -10 -15 M -4 7 L -8 15 L -10 15', '#d0d8d4', .4);
    surface(ctx, 'M 0 -3 L -4 -5 L -19 -4 L -20 -2 L -3 -1 Z', gradient(ctx, 5));
    surface(ctx, 'M 0 3 L -4 5 L -19 4 L -20 2 L -3 1 Z', gradient(ctx, 5, true));
    fuselage(ctx, rear + 2, nose, 3, true, 12);
    surface(ctx, 'M 14 0 Q 11 -1.8 6 -1.5 L 3 0 L 6 1.5 Q 11 1.8 14 0 Z', '#243c4b');
    line(ctx, 'M 11 -.5 L 6 -.9', '#96bac6', .65);
    surface(ctx, 'M -8 -2 L -15 -7 L -17 -7 L -14 -1 Z', '#9aa7aa');
    surface(ctx, 'M -8 2 L -15 7 L -17 7 L -14 1 Z', '#536974');
    ctx.fillStyle = '#263b46'; ctx.fillRect(-20, -4, 2, 2); ctx.fillRect(-20, 2, 2, 2);
  } else {
    fins(ctx, rear, kind === 'CRUISE' ? 6 : span, kind === 'INTERCEPTOR' ? 11 : 9);
    if (kind === 'CRUISE') {
      // Straight deployed main wings, slender tube, tapered nose and small cruciform tail.
      surface(ctx, 'M 2 -1 L -.5 -13 L -4.5 -13 L -4 -1 Z', '#bfc9c7');
      surface(ctx, 'M 2 1 L -.5 13 L -4.5 13 L -4 1 Z', '#85969c');
      line(ctx, 'M -3.8 -12 L -3.5 -3 M -3.8 12 L -3.5 3');
      line(ctx, 'M -.8 -12 L .7 -3', '#edf0e7', .4);
      fuselage(ctx, rear, nose, 2.2, false, 8);
      surface(ctx, 'M 23 0 Q 20 -1.9 17 -2.2 L 17 2.2 Q 20 1.9 23 0 Z', gradient(ctx, 2.2, true));
      surface(ctx, 'M -15 1.2 L -9 1.2 L -10.5 3 L -14.5 3 Z', '#526b77');
      line(ctx, 'M -13.5 2.6 L -10.7 2.6', '#182b36', .65);
    } else if (kind === 'BALLISTIC') {
      fuselage(ctx, rear, nose, 3.55, true, 14);
      surface(ctx, 'M 23 0 Q 15 -3.55 9 -3.55 L 9 3.55 Q 15 3.55 23 0 Z', gradient(ctx, 3.55));
      line(ctx, 'M 9 -3.4 Q 9.8 0 9 3.4');
      line(ctx, 'M -17 -.5 L 5 -.5', 'rgba(231,233,217,.28)', .45);
    } else if (kind === 'HYPERSONIC') {
      fuselage(ctx, rear, nose, 3.1, true, 16);
      surface(ctx, 'M 25 0 Q 16 -3.1 9 -3.1 L 9 3.1 Q 16 3.1 25 0 Z', gradient(ctx, 3.1));
      line(ctx, 'M 9 -2.9 Q 10 0 9 2.9');
      surface(ctx, 'M -19 -1.2 L 5 -1.2 L 8 -.4 L -19 -.4 Z', '#929e9e');
      line(ctx, 'M -18 -1.2 L 4 -1.2', '#dce0d7', .3);
    } else {
      fuselage(ctx, rear, nose, 1.8, false, 10);
      surface(ctx, 'M 23 0 Q 17 -1.8 13 -1.8 L 13 1.8 Q 17 1.8 23 0 Z', '#bac4c1');
      surface(ctx, 'M 3 -1.3 L -2 -5 L -4 -5 L -1 -1 Z', '#cbd5d0');
      surface(ctx, 'M 3 1.3 L -2 5 L -4 5 L -1 1 Z', '#7d919b');
      line(ctx, 'M 12 -1.7 L 12 1.7', '#586970', .5);
      line(ctx, 'M -14 -1.7 L -14 1.7', '#465c68', .6);
    }
  }
}

/** Synchronous transparent artwork, cached once per family at 4× to stay crisp through rotation. */
export function getFlightSprite(kind: FlightKind): HTMLCanvasElement {
  const cached = sprites.get(kind);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 56 * RESOLUTION; canvas.height = 44 * RESOLUTION;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('A 2D canvas is required for flight artwork.');
  ctx.scale(RESOLUTION, RESOLUTION); ctx.translate(28, 22);
  paintSprite(ctx, kind);
  sprites.set(kind, canvas);
  return canvas;
}

/** Caller owns heading, position and scale. Allegiance is a small map annotation beside the airframe. */
export function drawFlightBody(ctx: CanvasRenderingContext2D, kind: FlightKind, color: string): void {
  ctx.save();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.shadowColor = 'rgba(4,15,22,.8)'; ctx.shadowBlur = 1.4; ctx.shadowOffsetY = .8;
  ctx.drawImage(getFlightSprite(kind), -28, -22, 56, 44);
  ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  const { rear, span } = FLIGHT_DIMENSIONS[kind];
  ctx.strokeStyle = '#22343d'; ctx.lineWidth = 2.8;
  ctx.beginPath(); ctx.moveTo(rear + 3, span + 2); ctx.lineTo(rear + 8, span + 2); ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.stroke();
  ctx.restore();
}
