import { deriveWeaponSystem, isDesignError } from './derive';
import type { Command, SimState } from '@/sim/types';
import { MAX_BUILD_QUEUE_LENGTH } from '@/sim/constants';
import { quoteProduction } from '@/sim/production';
import { designIdForBuild } from './identity';

export { designIdForBuild } from './identity';

export function applyDesignCommand(s: SimState, c: Command): boolean {
  if (c.kind !== 'COMMIT_DESIGN') return false;
  const p = s.players[c.playerId];
  if (!p?.alive) return true;
  const row = deriveWeaponSystem(c.build, designIdForBuild(c.build));
  if (isDesignError(row)) return true;
  const quantity = Math.max(0, Math.min(99, c.quantity | 0));
  const quote = quoteProduction(s, c.playerId, row, quantity, false);
  if (quantity > 0 && (!quote.valid || p.industry < quote.totalCost || p.buildQueue.length >= MAX_BUILD_QUEUE_LENGTH)) return true;
  const label = `${c.build.airframe === 'compact' ? 'Kestrel' : c.build.airframe === 'heavy' ? 'Atlas' : 'Peregrine'} / ${c.build.propulsion.replace('_', ' ')}`;
  const alreadySaved = s.designs.has(row.id);
  s.designs.set(row.id, { ...row, displayName: label });
  // The inventory key also records saved but not yet produced blueprints for this player's browser.
  if (!p.inventory.has(row.id)) p.inventory.set(row.id, 0);
  if (s.tactical && p.isHuman && !alreadySaved) s.tactical.blueprintsSaved++;
  if (quantity > 0) {
    p.industry -= quote.totalCost;
    p.buildQueue.push({ weaponId: row.id, quantity, ticksRemaining: quote.unitTicks[0] ?? row.buildTicks,
      unitTicks: quote.unitTicks, unitIndex: 0 });
  }
  return true;
}
