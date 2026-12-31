import { FP_ONE, fpDiv, fpMul, toFp } from "./fixed";
import { isTracked } from './detection';
import { activeMunitions, despawnMunition, distanceToTargetFp, wrappedDeltaX } from "./strike";
import type {
  AltitudeBand,
  Installation,
  InterceptorSiteSystem,
  Munition,
  SimState,
} from "./types";

/**
 * Interception — step 9. **This is the file the product lives in.**
 *
 * Saturation is not implemented here. It emerges: a site has a finite magazine and a hard cap on how
 * many separate targets it can engage per tick, so enough cheap munitions arriving together exhaust
 * it and everything after them flies through untouched. There is deliberately no `if (incoming >
 * threshold)` anywhere in this file, and there must never be one.
 */

/** Candidate scratch, sized to a hard cap. Nothing in the per-site loop allocates. */
const CANDIDATE_CAP = 512;
const candidateId = new Int32Array(CANDIDATE_CAP);
const candidateEta = new Int32Array(CANDIDATE_CAP);
const candidateTaken = new Uint8Array(CANDIDATE_CAP);

const BAND_RANK: Readonly<Record<AltitudeBand, number>> = { LOW: 0, MEDIUM: 1, HIGH: 2, EXO: 3 };

/**
 * Speed at which a fire-control solution is comfortable. Above it, Pk falls off with the *square* of
 * the ratio, not linearly: doubling a target's speed does not halve the engagement window, it
 * roughly quarters the usable one once you account for the interceptor also needing to fly out.
 *
 * This is what makes a hypersonic nearly unstoppable without a special case. A Kinzhal at 1.5
 * cells/tick against this 0.5 reference gets (0.5/1.5)^2 = 0.111, turning an S-400's 0.18 base Pk
 * into an effective 0.02 per engagement — so surviving a full terminal pass is likely, not certain.
 * A Tomahawk at 0.20 is below the reference and takes no penalty at all.
 */
const FIRE_CONTROL_REFERENCE_FP = 32768; // 0.5 cells/tick

/**
 * Time-to-impact per munition, recomputed once at the top of each tick.
 *
 * It is a property of the munition, not of the site asking — every site would compute the same
 * number. Computing it inside the per-site loop meant a `Math.sqrt` for every (site, munition) pair:
 * ~14,800 of them per tick at 50 sites and 300 munitions, against the 300 actually needed.
 */
const etaByMunition = new Int32Array(8192);

function ticksToImpact(m: Munition): number {
  if (m.speedCellsPerTickFp <= 0) return 0x7fffffff;
  return (distanceToTargetFp(m) / m.speedCellsPerTickFp) | 0;
}

function refreshEta(s: SimState): void {
  const set = activeMunitions(s);
  for (let i = 0; i < set.count; i++) {
    const id = set.ids[i] ?? 0;
    const m = s.munitions[id];
    if (m !== undefined && m.active && id < etaByMunition.length) etaByMunition[id] = ticksToImpact(m);
  }
}

/** Squared distance in Q16.16 cells from a site cell to a munition, honouring the horizontal wrap. */
function distanceSqFpToSite(m: Munition, siteXFp: number, siteYFp: number): number {
  const dx = toFp(wrappedDeltaX((m.xFp / FP_ONE) | 0, (siteXFp / FP_ONE) | 0));
  const dy = siteYFp - m.yFp;
  return dx * dx + dy * dy;
}

/**
 * Effective probability of kill: the row's base for this munition class, reduced by the target's
 * stealth and by its speed. Q16.16 throughout — a float here would put the state hash at the mercy
 * of engine rounding.
 */
function effectivePk(basePkFp: number, m: Munition): number {
  let pk = fpMul(basePkFp, FP_ONE - m.stealthFp);
  if (m.speedCellsPerTickFp > FIRE_CONTROL_REFERENCE_FP) {
    const ratio = fpDiv(FIRE_CONTROL_REFERENCE_FP, m.speedCellsPerTickFp);
    pk = fpMul(pk, fpMul(ratio, ratio));
  }
  return pk;
}

/**
 * Gather every hostile munition this site could engage. Returns the count written into the scratch
 * arrays. Range and altitude are both hard gates — a site cannot reach what is above its ceiling,
 * which is why an EXO-capable ballistic row can evade a terminal system during mid-course.
 */
function gatherCandidates(
  s: SimState,
  site: Installation,
  row: InterceptorSiteSystem,
  siteXFp: number,
  siteYFp: number,
): number {
  const ownerId = site.ownerId;
  const minRank = BAND_RANK[row.minAltitude];
  const maxRank = BAND_RANK[row.maxAltitude];
  const rangeFp = toFp(row.rangeCells);
  const rangeSqFp = rangeFp * rangeFp;
  const set = activeMunitions(s);
  let count = 0;
  // The live set, not the 4,096-slot pool. This loop runs once per site per tick, so scanning empty
  // slots here was costing 37% of the whole tick budget at 50 sites.
  for (let i = 0; i < set.count && count < CANDIDATE_CAP; i++) {
    const id = set.ids[i] ?? 0;
    const m = s.munitions[id];
    if (m === undefined || !m.active) continue;
    if (m.ownerId === ownerId) continue;
    const rank = BAND_RANK[m.altitudeBand];
    if (rank < minRank || rank > maxRank) continue;
    if (distanceSqFpToSite(m, siteXFp, siteYFp) > rangeSqFp) continue;
    if (!isTracked(s, ownerId, { xFp: m.xFp, yFp: m.yFp, stealthFp: m.stealthFp, ownerId: m.ownerId, domain: "AIR", altitudeBand: m.altitudeBand })) continue;
    candidateId[count] = id;
    candidateEta[count] = etaByMunition[id] ?? 0x7fffffff;
    count += 1;
  }
  return count;
}

/**
 * Index of the unengaged candidate with the lowest time-to-impact, or -1.
 *
 * A selection scan rather than a sort: only `engagementsPerTick` targets are ever taken, and that is
 * at most single digits, so k passes over n candidates beats sorting n of them — and it allocates
 * nothing. Ties break on ascending munition id so two runs cannot disagree about which of two
 * equally urgent tracks was engaged.
 */
function takeMostUrgent(count: number): number {
  let best = -1;
  let bestEta = 0x7fffffff;
  for (let i = 0; i < count; i++) {
    if (candidateTaken[i] === 1) continue;
    const eta = candidateEta[i] ?? 0x7fffffff;
    if (eta < bestEta || (eta === bestEta && best >= 0 && (candidateId[i] ?? 0) < (candidateId[best] ?? 0))) {
      best = i;
      bestEta = eta;
    }
  }
  if (best >= 0) candidateTaken[best] = 1;
  return best;
}

export function tickDefense(s: SimState): void {
  refreshEta(s);
  // Ascending installation id. Which site gets first refusal on a shared target must not depend on
  // array ordering that could differ between two runs.
  for (let i = 0; i < s.installations.length; i++) {
    const site = s.installations[i];
    if (site === undefined || site.hp <= 0) continue;
    if (site.interceptors <= 0) continue; // empty magazine: engages nothing until a depot refills it

    const row = s.arsenal.get(site.weaponId);
    if (row === undefined || row.archetype !== "INTERCEPTOR_SITE") continue;

    const siteXFp = toFp(site.cell % 2048) + 32768;
    const siteYFp = toFp((site.cell / 2048) | 0) + 32768;
    const count = gatherCandidates(s, site, row, siteXFp, siteYFp);
    if (count === 0) continue;
    candidateTaken.fill(0, 0, count);
    engageCandidates(s, site, row, count);
  }
}

/**
 * Spend this site's engagements on the most urgent tracks it can see.
 *
 * The loop ends on whichever runs out first — the per-tick engagement cap or the magazine. That is
 * the entire saturation mechanic, and there is deliberately no third condition.
 */
function engageCandidates(
  s: SimState,
  site: Installation,
  row: InterceptorSiteSystem,
  count: number,
): void {
  let engagements = row.engagementsPerTick;
  while (engagements > 0 && site.interceptors > 0) {
    const pick = takeMostUrgent(count);
    if (pick < 0) break;
    const munitionId = candidateId[pick] ?? 0;
    const m = s.munitions[munitionId];
    if (m === undefined || !m.active) continue;

    // One interceptor per engagement, hit or miss. A miss still costs a missile — that single rule
    // is what makes cheap munitions a weapon against expensive defences.
    site.interceptors -= 1;
    engagements -= 1;
    m.engagedCount += 1;

    const pk = effectivePk(row.pkTable[m.munitionClass], m);
    let hit = s.rng.chance(pk);

    // A decoy absorbs one engagement outright: the interceptor is spent on a false track.
    if (hit && m.decoysLeft > 0) {
      m.decoysLeft -= 1;
      hit = false;
    }

    s.engagements.push({
      tick: s.tick,
      siteInstallationId: site.id,
      munitionId,
      hit,
      interceptorsLeft: site.interceptors,
      xFp: m.xFp,
      yFp: m.yFp,
      trajectory: { ownerId: m.ownerId, munitionClass: m.munitionClass, altitudeBand: m.altitudeBand,
        stealthFp: m.stealthFp, launchTick: m.launchTick, targetCell: m.targetCell,
        speedCellsPerTickFp: m.speedCellsPerTickFp, stepXFp: m.stepXFp, stepYFp: m.stepYFp },
    });

    if (hit) despawnMunition(s, munitionId);
  }
}
