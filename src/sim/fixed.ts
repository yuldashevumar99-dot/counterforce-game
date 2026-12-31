import { EARTH_EQUATOR_KM, GRID_W } from "./constants";

/**
 * Q16.16 fixed-point arithmetic.
 *
 * The whole simulation runs in this representation rather than in floats. A float64 add is exactly
 * rounded on every engine, so floats are not *inherently* nondeterministic — but every curve,
 * normalisation and accumulation built on them eventually reaches for `Math.exp` or `Math.pow`,
 * which are not required by ECMAScript to be correctly rounded. Staying in integers removes the
 * temptation and makes the state hash bit-exact by construction.
 *
 * A Q16.16 value is a plain int32 holding `realValue * 65536`. The integer part therefore spans
 * -32768..32767 and the fraction resolves to 1/65536 ≈ 0.0000153 — on a 2048-cell-wide grid that is
 * about 0.3 metres per step, far finer than anything the game reasons about.
 */

export const FP_SHIFT = 16;
export const FP_ONE = 1 << 16;
export const FP_HALF = 1 << 15;

/** Integer -> Q16.16. Values outside -32768..32767 do not fit and are a caller bug. */
export function toFp(n: number): number {
  return (n | 0) * FP_ONE;
}

/**
 * Q16.16 -> integer. This is an arithmetic shift, so it floors rather than truncating toward zero;
 * for the non-negative quantities that make up every documented use (distances, radii, counts,
 * costs) the two agree. It is deliberately identical to the bare `>> FP_SHIFT` written inline in
 * hot loops, because two rounding conventions in one codebase is a desync waiting to happen.
 */
export function fpToInt(fp: number): number {
  return fp >> FP_SHIFT;
}

/**
 * Q16.16 multiply — the single most-called function in the game, so its overflow behaviour is
 * worth spelling out.
 *
 * The naive form `(a * b) >> FP_SHIFT` is wrong. `a * b` is computed as a float64, which is exact
 * up to 2^53, but `>>` first applies ToInt32, which wraps modulo 2^32. Two Q16.16 values as small
 * as 1.0 and 40000.0 already produce a product of 2^16 * 40000 * 2^16 ≈ 1.7e14 — a hundred
 * thousand times past the int32 range — so the shift silently returns a wrapped value, and the
 * simulation continues with a plausible-looking wrong number.
 *
 * Splitting `a` into its integer part `ah` and its 16-bit fraction `al` keeps every intermediate
 * inside the float64 exact-integer range:
 *
 *     a * b / 2^16  ==  ah * b  +  al * b / 2^16
 *
 * `ah` is at most 2^15 and `b` at most 2^31, so `ah * b` peaks at 2^46; `al` is at most 2^16 - 1,
 * so `al * b` peaks just under 2^47. Both are exact in a float64. Dividing by 65536 is a
 * power-of-two rescale, which is exact in binary floating point, so `Math.floor` of it is the same
 * bit pattern on V8, JavaScriptCore and SpiderMonkey alike. `ah * b` is an integer, so the sum
 * equals `floor(a * b / 2^16)` exactly — the same value the naive shift *would* have produced had
 * it not wrapped.
 *
 * The closing `| 0` still wraps if the true *result* leaves int32. That is a caller bug, not
 * something this function can paper over: see `distSqFp` below for how the sim avoids it.
 */
export function fpMul(a: number, b: number): number {
  const ah = a >> FP_SHIFT;
  const al = a - ah * FP_ONE;
  return (ah * b + Math.floor((al * b) / FP_ONE)) | 0;
}

/**
 * Q16.16 divide. `a << FP_SHIFT` would overflow for any `a` past 0.5, so the numerator is scaled by
 * multiplication instead — exact in float64 for |a| < 2^37, which covers the whole int32 range.
 * IEEE-754 requires division to be correctly rounded, so the quotient is identical across engines,
 * and `Math.trunc` of it therefore is too.
 *
 * Dividing by zero returns 0. A NaN would spread through the ownership grid and the state hash and
 * be almost impossible to trace back, so the failure is made quiet and total rather than loud and
 * delayed; callers that can legitimately hit zero (a munition already on its target, an
 * uncontested air region) check first.
 */
export function fpDiv(a: number, b: number): number {
  if (b === 0) return 0;
  return Math.trunc((a * FP_ONE) / b) | 0;
}

/** Linear interpolation from `a` to `b`. `tFp` is Q16.16, normally in [0, FP_ONE]. */
export function fpLerp(a: number, b: number, tFp: number): number {
  return a + fpMul(b - a, tFp);
}

/**
 * Squared distance in Q16.16 cell units. Never take a root just to compare — `Math.sqrt` is
 * permitted (IEEE-754 requires it to be exactly rounded) but it is not free, and a comparison
 * against a squared radius answers the same question.
 *
 * The result is exact while the separation stays under 181 cells: `sqrt(2^31 / FP_ONE) = 181.02`,
 * past which the Q16.16 square leaves int32 and `fpMul` wraps. That is roughly 3,500 km on this
 * grid — longer than any engagement radius in the arsenal. Long-range checks (detection coverage,
 * strike reach) reject on whole cells first and only then square, which is why nothing in the
 * simulation asks this function for more than it can give.
 */
export function distSqFp(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return fpMul(dx, dx) + fpMul(dy, dy);
}

/**
 * Integer lookup-table interpolation — the only sanctioned way to get a curve (STANDARDS.md §1.2).
 *
 * `table` holds `n` samples spread evenly across `[0, xMaxFp]`, so sample `i` sits at
 * `i * xMaxFp / (n - 1)` and there are `n - 1` segments between them. Values at or past the ends
 * clamp. Everything between is `fpLerp` across one segment, so the whole curve is integer maths and
 * reproduces bit-for-bit anywhere.
 *
 * `xFp` must be non-negative and `xMaxFp` positive; the widest intermediate is
 * `xFp * segments * FP_ONE`, which stays inside the float64 exact range for any int32 input.
 */
export function lutSample(table: Int32Array, xFp: number, xMaxFp: number): number {
  const segments = table.length - 1;
  if (segments < 1 || xMaxFp <= 0) return table[0] ?? 0;
  if (xFp <= 0) return table[0] ?? 0;
  if (xFp >= xMaxFp) return table[segments] ?? 0;

  const positionFp = Math.floor((xFp * segments * FP_ONE) / xMaxFp);
  const index = positionFp >> FP_SHIFT;
  const lower = table[index] ?? 0;
  const upper = table[index + 1] ?? lower;
  return fpLerp(lower, upper, positionFp - index * FP_ONE);
}

/**
 * Kilometres -> whole grid cells, and back. STANDARDS.md §2 requires these two to be the only place
 * the conversion is written: mixing kilometres with cells silently is the number one bug class in a
 * simulation like this one, and an inlined `* 2048 / 40075` in a second file is how the two
 * definitions drift apart.
 *
 * They live in `fixed.ts` rather than `constants.ts` because they are integer arithmetic, not
 * tunables — the two numbers they are built from are in `constants.ts` where they belong.
 *
 * One cell is 40075 / 2048 = 19.567 km at the equator. The grid is equirectangular, so a cell is
 * narrower in real terms toward the poles; the game treats a cell as a fixed 19.567 km everywhere,
 * which is the same simplification that lets munitions fly straight lines in grid space.
 */
export function kmToCells(km: number): number {
  return Math.round((km * GRID_W) / EARTH_EQUATOR_KM);
}

export function cellsToKm(cells: number): number {
  return Math.round((cells * EARTH_EQUATOR_KM) / GRID_W);
}
