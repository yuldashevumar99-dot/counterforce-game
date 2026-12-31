import { kmToCells } from './fixed';
import { distanceSqCells } from './detection';
import type { Installation, ReadonlySimState } from './types';

export const SAM_AMMO_ID = 'sam_interceptor';

export function siteSupplyStatus(s: ReadonlySimState, site: Installation): {
  covered: boolean; status: string; secondsToReload: number; depotId: number | null;
} {
  let depotId: number | null = null;
  let remaining = Infinity;
  for (const depot of s.installations) {
    if (depot.hp <= 0 || depot.ownerId !== site.ownerId || depot.type !== 'RELOAD_DEPOT') continue;
    const row = s.arsenal.get(depot.weaponId);
    if (row?.archetype !== 'STRUCTURE' || row.reloadIntervalTicks <= 0) continue;
    const radius = kmToCells(row.reloadRadiusKm);
    if (distanceSqCells(depot.cell, site.cell) > radius * radius) continue;
    const ticks = row.reloadIntervalTicks - ((s.tick + depot.id) % row.reloadIntervalTicks);
    if (ticks < remaining) { depotId = depot.id; remaining = ticks; }
  }
  const row = s.arsenal.get(site.weaponId);
  const capacity = row?.archetype === 'INTERCEPTOR_SITE' ? row.interceptors : 0;
  const reserve = s.players[site.ownerId]?.inventory.get(SAM_AMMO_ID) ?? 0;
  const covered = depotId !== null;
  return { covered, depotId, secondsToReload: covered ? Math.ceil(remaining / 10) : 0,
    status: site.hp <= 0 ? 'Destroyed' : site.interceptors >= capacity ? 'Magazine full' :
      !covered ? 'No depot in range — build one nearby' : reserve <= 0 ? 'Reserve empty — produce SAM interceptors' : 'Receiving rounds from depot' };
}

export function samSupplyStatus(s: ReadonlySimState): {
  reserve: number; queued: number; capacity: number; loaded: number; coveredSites: number; totalSites: number;
} {
  const player = s.players[1];
  let capacity = 0, loaded = 0, coveredSites = 0, totalSites = 0;
  for (const site of s.installations) {
    if (site.ownerId !== 1 || site.hp <= 0 || site.type !== 'SAM_SITE') continue;
    totalSites++;
    const row = s.arsenal.get(site.weaponId);
    if (row?.archetype === 'INTERCEPTOR_SITE') capacity += row.interceptors;
    loaded += site.interceptors;
    if (siteSupplyStatus(s, site).covered) coveredSites++;
  }
  let queued = player?.buildQueue.filter(q => q.weaponId === SAM_AMMO_ID).reduce((sum, q) => sum + q.quantity, 0) ?? 0;
  for (const c of s.pendingCommands) if (c.playerId === 1 && c.kind === 'BUILD' && c.weaponId === SAM_AMMO_ID) queued += c.quantity;
  return { reserve: player?.inventory.get(SAM_AMMO_ID) ?? 0, queued, capacity, loaded, coveredSites, totalSites };
}
