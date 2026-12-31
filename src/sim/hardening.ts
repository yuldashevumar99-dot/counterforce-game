import type { Installation, ProjectileSystem, ReadonlySimState } from './types';

/**
 * Campaign abstraction, not a claim that all real headquarters are underground. The installation's
 * HP represents a buried command core. Surface troops/equipment remain separately vulnerable, so
 * a harmless core hit can still suppress troops and saturate the finite defensive magazines.
 * Legacy prototype simulations retain their authored direct-damage calibration.
 */
export const HARDENED_PENETRATOR_PERMILLE = 850;

export interface WarheadProfile {
  readonly kind: NonNullable<ProjectileSystem['warheadEffect']>;
  readonly label: string;
  readonly description: string;
  readonly canDamageHardened: boolean;
}

/** Same capability check feeds combat and UI; an airframe's class alone never grants penetration. */
export function warheadProfile(row: ProjectileSystem): WarheadProfile {
  const kind = row.warheadEffect ?? 'blast';
  if (kind === 'penetrator') {
    // The designer's slow drone motor is not a deep-target delivery vehicle. Even a named
    // penetrator on that frame cannot bypass the HQ rule; full missile delivery is required.
    const canDamageHardened = row.damageHp >= 100 && row.munitionClass !== 'DRONE' && row.munitionClass !== 'AIRCRAFT';
    return { kind, label: canDamageHardened ? 'Penetrator' : 'Surface penetrator', canDamageHardened,
      description: canDamageHardened ? 'Penetrating payload: 85% structural damage against the modeled buried HQ core; full damage against exposed installations.' :
        'Surface targets only. The buried HQ core requires a full-size missile penetrator (100+ payload), not drone or tactical-support delivery.' };
  }
  if (kind === 'decoy') return { kind, label: 'Decoy payload', canDamageHardened: false,
    description: 'Creates extra defensive tracks and drains magazines. Cannot damage a buried HQ core.' };
  return { kind, label: kind === 'fragmentation' ? 'Fragmentation' : 'Surface blast', canDamageHardened: false,
    description: 'Damages exposed installations and troops; cannot damage the modeled buried HQ core. Use a penetrating missile after suppressing its defenses.' };
}

export function installationProtection(sim: ReadonlySimState, target: Pick<Installation, 'type'>): {
  kind: 'hardened' | 'surface'; label: string; description: string;
} {
  if (sim.tactical && target.type === 'COMMAND') return { kind: 'hardened', label: 'Hardened / buried core',
    description: 'This scenario models a protected underground command core. Drones, decoys and ordinary blast do no core damage. Penetrating missiles deal 85% of their payload damage.' };
  return { kind: 'surface', label: 'Exposed installation', description: 'Exposed installation: direct hits apply full payload damage.' };
}

/** Damage potential for a direct hit, before clamping to remaining HP. No state mutation or RNG. */
export function structuralDamage(sim: ReadonlySimState, row: ProjectileSystem, target: Pick<Installation, 'type'>): number {
  const raw = Math.max(0, Math.floor(row.damageHp));
  if (!sim.tactical || target.type !== 'COMMAND') return raw;
  return warheadProfile(row).canDamageHardened ? Math.floor(raw * HARDENED_PENETRATOR_PERMILLE / 1000) : 0;
}
