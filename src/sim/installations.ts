import {
  INSTALLATION_MIN_SPACING_CELLS,
  INSTALLATION_REPAIR_DELAY_TICKS,
  INSTALLATION_REPAIR_HP_PER_TICK,
  MAX_INSTALLATIONS,
  MAX_PLAYERS,
  OWNER_MASK,
  TERRAIN_LAND_BIT,
  TERRAIN_MAGNITUDE_MASK,
  TERRAIN_MAGNITUDE_IMPASSABLE,
  TERRAIN_SHORELINE_BIT,
} from "./constants";
import { kmToCells } from "./fixed";
import { launchMunition, wrappedDeltaX } from "./strike";
import { launcherCanFire, queueLauncherReload, takeReadyRound, tickLauncherReloads } from './launchers';
import type { Command, Installation, InterceptorSiteSystem, SimState, StructureSystem } from "./types";

type PlaceableRow = StructureSystem | InterceptorSiteSystem;

/**
 * Installations — step 3. Placement, repair, and the reload rule that turns magazine depletion into
 * a supply problem rather than a one-shot trick.
 *
 * Installations live in a flat array indexed by id with a `Map<cell, id>` beside it for lookup, and
 * every loop walks them in ascending id order.
 */

/**
 * Place a delivered system on the map, consuming one from the player's inventory.
 *
 * Returns false rather than throwing: an invalid placement is a player mistake the UI should have
 * prevented, not a simulation fault, and a throw inside a command drain would take down the tick.
 */
/** The row this placement would use, or null if any precondition fails. */
/** Does this player hold one, and is there room for it? */
function canAfford(s: SimState, playerId: number, cell: number, weaponId: string): boolean {
  if (playerId < 1 || playerId > MAX_PLAYERS) return false;
  const player = s.players[playerId];
  if (player === undefined || !player.alive) return false;
  if (s.installations.length >= MAX_INSTALLATIONS) return false;
  if ((player.inventory.get(weaponId) ?? 0) <= 0) return false;
  return !s.installationIdByCell.has(cell);
}

/** Is the ground right for it? Owned land, plus a shoreline if the row demands one. */
function groundSuits(s: SimState, row: PlaceableRow, playerId: number, cell: number): boolean {
  const terrain = s.world.terrain[cell] ?? 0;
  if ((terrain & TERRAIN_LAND_BIT) === 0) return false;
  if ((terrain & TERRAIN_MAGNITUDE_MASK) === TERRAIN_MAGNITUDE_IMPASSABLE) return false;
  if (((s.world.ownership[cell] ?? OWNER_MASK) & OWNER_MASK) !== playerId) return false;
  if (row.archetype === "STRUCTURE" && row.requiresShoreline && (terrain & TERRAIN_SHORELINE_BIT) === 0) {
    return false;
  }
  return true;
}

function placeableRow(s: SimState, playerId: number, cell: number, weaponId: string): PlaceableRow | null {
  if (!canAfford(s, playerId, cell, weaponId)) return null;
  const row = s.arsenal.get(weaponId);
  if (row === undefined) return null;
  if (row.archetype !== "STRUCTURE" && row.archetype !== "INTERCEPTOR_SITE") return null;
  return groundSuits(s, row, playerId, cell) ? row : null;
}

/** Spacing is checked against the occupied cells, never by scanning the grid. */
function violatesSpacing(s: SimState, playerId: number, cell: number): boolean {
  if (INSTALLATION_MIN_SPACING_CELLS <= 0) return false;
  const spacingSq = INSTALLATION_MIN_SPACING_CELLS * INSTALLATION_MIN_SPACING_CELLS;
  const cx = cell % 2048;
  const cy = (cell / 2048) | 0;
  for (let i = 0; i < s.installations.length; i++) {
    const other = s.installations[i];
    if (other === undefined || other.hp <= 0 || other.ownerId !== playerId) continue;
    const dx = wrappedDeltaX(other.cell % 2048, cx);
    const dy = ((other.cell / 2048) | 0) - cy;
    if (dx * dx + dy * dy < spacingSq) return true;
  }
  return false;
}

export function placeInstallation(s: SimState, playerId: number, cell: number, weaponId: string): boolean {
  const row = placeableRow(s, playerId, cell, weaponId);
  if (row === null) return false;
  if (violatesSpacing(s, playerId, cell)) return false;
  const player = s.players[playerId];
  if (player === undefined) return false;

  const isSite = row.archetype === "INTERCEPTOR_SITE";
  const isSilo = !isSite && (row as StructureSystem).installationType === 'SILO';
  const installation: Installation = {
    id: s.installations.length,
    type: isSite ? "SAM_SITE" : row.installationType,
    weaponId,
    ownerId: playerId,
    cell,
    hp: row.hp,
    maxHp: row.hp,
    interceptors: isSite ? row.interceptors : 0,
    magazine: isSite || isSilo ? 0 : row.magazine,
    lastDamagedTick: -1_000_000,
    hostPlatformUnitId: -1,
    ...(isSilo ? { readyRounds: new Map<string, number>(), reloadQueue: [], reloadTicksRemaining: 0 } : {}),
  };
  s.installations.push(installation);
  s.installationIdByCell.set(cell, installation.id);
  player.installationsStanding += 1;
  s.sourcesDirty = true;
  return true;
}

/**
 * Refill SAM magazines from depots.
 *
 * One interceptor per site per `reloadIntervalTicks`, capped at `maxConcurrentSites` per depot and
 * never above the site's own capacity. Deliberately slow: if a depot refunded a drained belt in a
 * few ticks, saturating it would cost the attacker nothing and the central mechanic would evaporate.
 * The attacker's question becomes whether they can drain faster than the defender refills, which is
 * a supply war — and it makes the depot itself a target worth a Tomahawk.
 */
function serveFromDepot(s: SimState, depot: Installation, depotRow: StructureSystem): void {
  const radius = kmToCells(depotRow.reloadRadiusKm);
  const radiusSq = radius * radius;
  const dxBase = depot.cell % 2048;
  const dyBase = (depot.cell / 2048) | 0;
  let served = 0;
  for (let j = 0; j < s.installations.length && served < depotRow.maxConcurrentSites; j++) {
    const site = s.installations[j];
    if (site === undefined || site.hp <= 0) continue;
    if (site.ownerId !== depot.ownerId || site.type !== "SAM_SITE") continue;
    const siteRow = s.arsenal.get(site.weaponId);
    if (siteRow === undefined || siteRow.archetype !== "INTERCEPTOR_SITE") continue;
    if (site.interceptors >= siteRow.interceptors) continue;

    const dx = wrappedDeltaX(site.cell % 2048, dxBase);
    const dy = ((site.cell / 2048) | 0) - dyBase;
    if (dx * dx + dy * dy > radiusSq) continue;
    const owner = s.players[site.ownerId];
    if (s.tactical && s.arsenal.has('sam_interceptor')) {
      // Production delivers rounds into reserve; a supplied depot transfers, never creates, them.
      const reserve = owner?.inventory.get('sam_interceptor') ?? 0;
      if (!owner || reserve <= 0) continue;
      owner.inventory.set('sam_interceptor', reserve - 1);
    } else {
      if (s.tactical && (!owner || owner.industry < 4)) continue;
      if (s.tactical && owner) owner.industry -= 4;
    }
    site.interceptors += 1;
    served += 1;
  }
}

function runReloadDepots(s: SimState): void {
  for (let i = 0; i < s.installations.length; i++) {
    const depot = s.installations[i];
    if (depot === undefined || depot.hp <= 0 || depot.type !== "RELOAD_DEPOT") continue;
    const depotRow = s.arsenal.get(depot.weaponId);
    if (depotRow === undefined || depotRow.archetype !== "STRUCTURE") continue;
    if (depotRow.reloadIntervalTicks <= 0) continue;
    // Phase by depot id so every depot in a belt does not fire on the same tick.
    if ((s.tick + depot.id) % depotRow.reloadIntervalTicks !== 0) continue;
    serveFromDepot(s, depot, depotRow);
  }
}

/**
 * The commands `sim.ts` does not handle natively. Returns true if this consumed the command.
 *
 * Lives here rather than in `sim.ts` because both cases are about things standing on the map, and
 * because `sim.ts` is the spine: a feature replaces its own hook entry, it does not grow the spine. `LAUNCH_MUNITION` delegates straight to `strike.ts`.
 */
function consumeOne(s: SimState, playerId: number, weaponId: string): void {
  const player = s.players[playerId];
  if (player === undefined) return;
  const held = player.inventory.get(weaponId) ?? 0;
  if (held <= 1) player.inventory.delete(weaponId);
  else player.inventory.set(weaponId, held - 1);
}

function applyLaunch(s: SimState, playerId: number, weaponId: string, launcherId: number, targetCell: number): void {
  const player = s.players[playerId];
  if (player === undefined || !player.alive) return;
  if (!Number.isInteger(targetCell) || targetCell < 0 || targetCell >= s.world.terrain.length) return;
  const launcher = s.installations[launcherId];
  if (launcher === undefined || launcher.hp <= 0 || launcher.ownerId !== playerId) return;
  // Launch capability is a property of the structure, not a convenience. Letting a strike
  // leave from any installation would make a factory a launcher, which erases the decision forward
  // basing exists to create.
  if (launcher.type !== "SILO") return;

  // Range is checked at launch, not in flight: a munition already in the air must not evaporate
  // because its target moved out of reach.
  const row = s.arsenal.get(weaponId) ?? s.designs.get(weaponId);
  if (row === undefined || row.archetype !== "PROJECTILE") return;
  if (row.munitionClass === 'AIRCRAFT') return;
  if (!launcherCanFire(s, launcher, weaponId)) return;
  const dx = wrappedDeltaX(launcher.cell % 2048, targetCell % 2048);
  const dy = ((targetCell / 2048) | 0) - ((launcher.cell / 2048) | 0);
  const reach = kmToCells(row.rangeKm);
  if (dx * dx + dy * dy > reach * reach) return;

  if (launchMunition(s, playerId, weaponId, launcher.cell, targetCell) >= 0) {
    if (launcher.readyRounds) {
      takeReadyRound(launcher, weaponId);
      queueLauncherReload(launcher, weaponId);
    }
    consumeOne(s, playerId, weaponId);
    if (player.isHuman && s.tactical) s.tactical.playerLaunches++;
  }
}

export function applyCombatCommand(s: SimState, c: Command): boolean {
  if (c.kind === "PLACE_INSTALLATION") {
    if (placeInstallation(s, c.playerId, c.cell, c.weaponId)) consumeOne(s, c.playerId, c.weaponId);
    return true;
  }
  if (c.kind === "LAUNCH_MUNITION") {
    applyLaunch(s, c.playerId, c.weaponId, c.launcherInstallationId, c.targetCell);
    return true;
  }
  return false;
}

export function tickInstallations(s: SimState): void {
  for (let i = 0; i < s.installations.length; i++) {
    const inst = s.installations[i];
    if (inst === undefined || inst.hp <= 0) continue;
    if (inst.hp >= inst.maxHp) continue;
    if (s.tick - inst.lastDamagedTick < INSTALLATION_REPAIR_DELAY_TICKS) continue;
    inst.hp += INSTALLATION_REPAIR_HP_PER_TICK;
    if (inst.hp > inst.maxHp) inst.hp = inst.maxHp;
  }
  runReloadDepots(s);
  tickLauncherReloads(s);
}
