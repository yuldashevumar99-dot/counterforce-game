import { FP_SHIFT } from "./fixed";

/**
 * The simulation's only source of randomness.
 *
 * `Math.random` is banned under `src/sim` and `src/design` and lint enforces it, but the deeper
 * rule is in STANDARDS.md §1.2: every draw comes from an `Rng` threaded through `SimState`. A
 * module-level generator would be shared by the two sims that `tests/determinism.test.ts` builds in
 * one process, and the second would inherit the first's stream.
 *
 * The generator is sfc32 — Chris Doty-Humphrey's small fast counter, 32-bit variant. It is chosen
 * over a floating-point PRNG for one reason: every operation below is an int32 add, xor, shift or
 * rotate, so there is no rounding anywhere and the sequence is bit-identical on any engine. It
 * passes PractRand well past the volumes this game draws and costs about the same as `Math.random`.
 */

/** Words of internal state, and the length of the buffer `snapshot` writes into. */
export const RNG_STATE_WORDS = 4;

/**
 * Rounds discarded after seeding. A counter-based generator seeded from a small integer starts with
 * visible structure in its low bits; twelve rounds is the figure sfc32's author gives for the state
 * to be thoroughly mixed, and it costs nothing at match setup.
 */
const WARMUP_ROUNDS = 12;

export interface Rng {
  nextU32(): number;
  nextInt(maxExclusive: number): number;
  /** Q16.16 fixed-point value in [0, FP_ONE). */
  nextFixed(): number;
  /** chanceFp is Q16.16 in [0, FP_ONE]. */
  chance(chanceFp: number): boolean;
  /** Independent stream derived from this one — for per-entity determinism. */
  fork(salt: number): Rng;
  /**
   * Write the four state words into a caller-supplied buffer. `hashState` has to fold the
   * generator's position into the determinism oracle, and the words are not otherwise reachable;
   * the caller supplies the buffer so a per-tick hash allocates nothing (STANDARDS.md §3).
   */
  snapshot(out: Int32Array): void;
}

/**
 * splitmix32 — the standard way to expand one seed integer into several well-separated words.
 * Feeding the same seed into all four sfc32 words would start the generator in a low-entropy state
 * that the warm-up has to work its way out of; splitmix32 avoids that in three multiplies.
 *
 * `Math.imul` is used throughout because a plain `*` on two 32-bit values overflows float64's exact
 * integer range and the low bits — the ones this mixer depends on — come back wrong.
 */
function splitmix32(state: number): number {
  let z = (state + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  return (z ^ (z >>> 15)) | 0;
}

class Sfc32Rng implements Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(a: number, b: number, c: number, d: number) {
    this.a = a | 0;
    this.b = b | 0;
    this.c = c | 0;
    this.d = d | 0;
    for (let i = 0; i < WARMUP_ROUNDS; i++) this.nextU32();
  }

  nextU32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /**
   * Uniform integer in [0, maxExclusive). Rejection sampling rather than a plain modulo: `u32 % n`
   * over-represents the first `2^32 % n` values, which for the small ranges this game draws (the
   * 8-wide frontier jitter, a target pick out of a candidate list) is a bias a
   * player would eventually see as a directional lean in the frontline.
   *
   * The rejection loop redraws with probability under `n / 2^32`, so it terminates in one iteration
   * essentially always — and however many iterations it takes, it takes the same number on every
   * engine, which is the only property that matters here.
   */
  nextInt(maxExclusive: number): number {
    const n = maxExclusive | 0;
    if (n <= 1) return 0;
    const limit = 0x100000000 - (0x100000000 % n);
    let r = this.nextU32();
    while (r >= limit) r = this.nextU32();
    return r % n;
  }

  /**
   * The top 16 bits of a draw, which is a Q16.16 value in [0, FP_ONE) — 0 through 65535 inclusive.
   * Returning fixed point rather than a float is deliberate: it keeps the entire simulation in
   * integers, so a probability roll and a distance comparison are the same kind of number.
   */
  nextFixed(): number {
    return this.nextU32() >>> FP_SHIFT;
  }

  /**
   * `nextFixed` tops out at 65535 and `chanceFp` of FP_ONE is 65536, so certainty is certain and a
   * `chanceFp` of 0 never fires. Both ends matter: a Pk of 0.00 in a SAM table must never kill and
   * a scripted always-hit must never miss.
   */
  chance(chanceFp: number): boolean {
    return this.nextFixed() < chanceFp;
  }

  /**
   * A child stream keyed by `salt`, derived from a *snapshot* of this generator's state without
   * advancing it. That is the important half: if forking consumed a draw, adding a `fork` call
   * anywhere would shift every subsequent draw in the same tick and desync a replay against a
   * build that did not have it. The cost is that `fork(7)` twice in a row returns the same stream,
   * which is exactly what per-entity determinism wants — salt with the entity id.
   */
  fork(salt: number): Rng {
    const s = salt | 0;
    return new Sfc32Rng(
      splitmix32(this.a ^ s),
      splitmix32(this.b ^ ((s + 0x6d2b79f5) | 0)),
      splitmix32(this.c ^ ((s + 0x1b873593) | 0)),
      splitmix32(this.d ^ ((s + 0x2545f491) | 0)),
    );
  }

  snapshot(out: Int32Array): void {
    out[0] = this.a;
    out[1] = this.b;
    out[2] = this.c;
    out[3] = this.d;
  }
}

export function createRng(seed: number): Rng {
  const s = seed | 0;
  return new Sfc32Rng(splitmix32(s), splitmix32(s ^ 0x51ed270b), splitmix32(s ^ 0x2545f491), 1);
}
