import { MAX_PLAYERS, OWNERSHIP_DENIAL_BIT, TROOP_DENSITY_MAX } from "./constants";
import { clearArrivals, despawnMunition, drainArrivals } from "./strike";
import { neighbours4 } from "./world";
import type { ProjectileSystem, SimState } from "./types";
import { addAirSupport } from './tactical';
import { structuralDamage } from './hardening';

/**
 * Impact resolution — step 10. Only munitions that survived step 9 and reached their target get
 * here, which is why interception is a separate step: a terminal intercept must be able to stop a
 * warhead that would otherwise land on the same tick.
 */

const neighbourBuf = new Int32Array(4);

/** Damage is dealt to the installation standing on the struck cell, if any. */
function damageInstallation(s: SimState, cell: number, row: ProjectileSystem, attackerId: number): number {
  const id = s.installationIdByCell.get(cell);
  if (id === undefined) return 0;
  const inst = s.installations[id];
  if (inst === undefined || inst.hp <= 0) return 0;

  const amount = Math.min(inst.hp, structuralDamage(s, row, inst));
  if (amount <= 0) return 0;

  inst.hp -= amount;
  inst.lastDamagedTick = s.tick;
  if (inst.hp > 0) return amount;

  inst.hp = 0;
  s.installationIdByCell.delete(cell);
  s.sourcesDirty = true;
  const owner = s.players[inst.ownerId];
  if (owner !== undefined && owner.installationsStanding > 0) owner.installationsStanding -= 1;

  // Countervalue accounting. Striking military capacity scores nothing; striking what a nation is
  // *made of* scores. The score is kept and hashed; no opponent reads it yet.
  const targetRow = s.arsenal.get(inst.weaponId);
  if (targetRow !== undefined && targetRow.archetype === "STRUCTURE" && targetRow.isCountervalue) {
    const attacker = s.players[attackerId];
    if (attacker !== undefined) attacker.countervalueScore += targetRow.costInd;
  }
  return amount;
}

/** Troops on and immediately around the struck cell. A warhead is not a precision instrument. */
function damageTroops(s: SimState, cell: number, amount: number): void {
  const centre = s.world.troopDensity[cell] ?? 0;
  s.world.troopDensity[cell] = centre > amount ? centre - amount : 0;

  const spill = (amount / 2) | 0;
  if (spill <= 0) return;
  const count = neighbours4(cell, neighbourBuf);
  for (let i = 0; i < count; i++) {
    const n = neighbourBuf[i] ?? 0;
    const d = s.world.troopDensity[n] ?? 0;
    const next = d > spill ? d - spill : 0;
    s.world.troopDensity[n] = next > TROOP_DENSITY_MAX ? TROOP_DENSITY_MAX : next;
  }
}

export function resolveImpacts(s: SimState): void {
  const arrivals = drainArrivals(s);
  if (arrivals.length === 0) return;

  // Ascending munition id, not arrival order: two runs must resolve simultaneous impacts identically
  // even if the flight loop ever visits them in a different sequence.
  arrivals.sort((a, b) => a - b);

  for (const id of arrivals) {
    const m = s.munitions[id];
    if (m === undefined || !m.active) continue;

    const row = s.arsenal.get(m.weaponId) ?? s.designs.get(m.weaponId);
    if (row === undefined || row.archetype !== "PROJECTILE") {
      despawnMunition(s, id);
      continue;
    }

    const cell = m.targetCell;
    // Accuracy decides whether the aimed cell is struck. A miss still spends the munition — it just
    // lands somewhere that does not matter, which is modelled as no effect rather than as scatter.
    const hit = s.rng.chance(row.accuracy);
    // Keep a bounded, deterministic event history for effects/audio. Presentation never guesses
    // impacts from disappearing pooled tracks (which may instead have been intercepted).
    const impactCell = hit ? cell : Math.min(s.world.terrain.length - 1, cell + 1);
    let structuralDamageHp = 0;
    if (hit) {
      if (row.munitionClass === 'AIRCRAFT') {
        const targetId = s.installationIdByCell.get(cell);
        const target = targetId === undefined ? undefined : s.installations[targetId];
        if (target && target.ownerId !== m.ownerId) structuralDamageHp = damageInstallation(s, cell, row, m.ownerId);
        // Support's ground pass already filters friendly cells. Generic splash damage must not
        // strike our own garrison when an aircraft is tasked over a friendly front or headquarters.
        addAirSupport(s, m.ownerId, cell, row.blastRadiusCells);
      } else {
        structuralDamageHp = damageInstallation(s, cell, row, m.ownerId);
        damageTroops(s, cell, row.damageHp);
      }

      if (row.denialTicks > 0) {
        const word = s.world.ownership[cell] ?? 0;
        s.world.ownership[cell] = word | OWNERSHIP_DENIAL_BIT;
      }
      if (row.isNuclear) {
        const attacker = s.players[m.ownerId];
        if (attacker !== undefined && m.ownerId >= 1 && m.ownerId <= MAX_PLAYERS) {
          attacker.countervalueScore += row.escalationScore;
        }
      }
    }
    s.impacts.push({ id: ++s.impactSeq, tick: s.tick, cell: impactCell, ownerId: m.ownerId,
      weaponId: m.weaponId, damageHp: row.damageHp, structuralDamageHp, hit });
    if (s.impacts.length > 256) s.impacts.splice(0, s.impacts.length - 256);
    despawnMunition(s, id);
  }
  clearArrivals(s);
}
