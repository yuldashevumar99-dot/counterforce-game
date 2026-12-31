import { GRID_W, OWNER_MASK } from './constants';
import { distanceSqCells } from './detection';
import { kmToCells } from './fixed';
import { launchMunition } from './strike';
import type { Command, SimState } from './types';

export const RECON_COST = 90;
export const AIR_SUPPORT_COST = 240;
export const RECON_COOLDOWN = 450;
export const AIR_COOLDOWN = 600;

export function tacticalActionReason(s: SimState, playerId: number, action: 'recon' | 'air', cell: number): string | null {
  const t = s.tactical;
  const p = s.players[playerId];
  if (!t || !p?.alive || s.victory) return 'No active operation.';
  if (!Number.isInteger(cell) || cell < 0 || cell >= s.world.terrain.length) return 'Select a location on the map.';
  const ready = action === 'recon' ? t.reconReadyAt[playerId] : t.airReadyAt[playerId];
  if ((ready ?? 0) > s.tick) return action === 'recon' ? 'Reconnaissance is re-tasking.' : 'The air wing is refueling.';
  const price = action === 'recon' ? RECON_COST : AIR_SUPPORT_COST;
  if (p.industry < price) return `Requires ${price} industry.`;
  const base = s.installations.find(i => i.ownerId === playerId && i.hp > 0 && i.type === (action === 'recon' ? 'RADAR' : 'AIRBASE'));
  if (!base) return action === 'recon' ? 'Build and deploy an early-warning radar.' : 'Build and deploy a tactical airbase.';
  if (action === 'air') {
    const row = s.arsenal.get('air_support');
    const range = row?.archetype === 'PROJECTILE' ? kmToCells(row.rangeKm) : 0;
    if (distanceSqCells(base.cell, cell) > range * range) return 'Target is outside the airbase combat radius.';
    if (s.munitionFreeCount <= 0) return 'Airspace is at capacity.';
  }
  return null;
}

export function applyTacticalCommand(s: SimState, c: Command): boolean {
  if (c.kind !== 'TACTICAL_ACTION') return false;
  if (tacticalActionReason(s, c.playerId, c.action, c.targetCell)) return true;
  const t = s.tactical;
  const p = s.players[c.playerId];
  if (!t || !p) return true;
  if (c.action === 'recon') {
    p.industry -= RECON_COST;
    t.reconCells[c.playerId] = c.targetCell;
    t.reconUntil[c.playerId] = s.tick + 300;
    t.reconReadyAt[c.playerId] = s.tick + RECON_COOLDOWN;
    if (p.isHuman) t.reconUsed = true;
  } else {
    const base = s.installations.find(i => i.ownerId === c.playerId && i.hp > 0 && i.type === 'AIRBASE');
    if (base && launchMunition(s, c.playerId, 'air_support', base.cell, c.targetCell) >= 0) {
      p.industry -= AIR_SUPPORT_COST;
      t.airReadyAt[c.playerId] = s.tick + AIR_COOLDOWN;
      if (p.isHuman) t.supportUsed = true;
    }
  }
  return true;
}

/** Air control is local, temporary and granted only when the support aircraft survives its flight. */
export function addAirSupport(s: SimState, ownerId: number, cell: number, radius: number): void {
  const t = s.tactical;
  if (!t) return;
  t.airZones.push({ ownerId, cell, untilTick: s.tick + 300, radius: Math.max(10, radius) });
  const cx = cell % GRID_W;
  const cy = (cell / GRID_W) | 0;
  for (let y = cy - radius; y <= cy + radius; y++) {
    for (let x = cx - radius; x <= cx + radius; x++) {
      if (y < 0 || y >= 1024 || x < 0 || x >= GRID_W) continue;
      const target = y * GRID_W + x;
      if (distanceSqCells(cell, target) > radius * radius) continue;
      if (((s.world.ownership[target] ?? 0) & OWNER_MASK) === ownerId) continue;
      s.world.troopDensity[target] = Math.floor((s.world.troopDensity[target] ?? 0) * 0.4);
    }
  }
}

export function groundSupportPermille(s: SimState, ownerId: number, cell: number): number {
  const t = s.tactical;
  if (!t) return 1000;
  for (const zone of t.airZones) {
    if (zone.ownerId === ownerId && zone.untilTick > s.tick && distanceSqCells(cell, zone.cell) <= zone.radius * zone.radius) return 1500;
  }
  return 1000;
}

export function tickTactical(s: SimState): void {
  const state = s.tactical;
  if (!state) return;
  const zones = state.airZones;
  for (let id = 1; id < s.players.length; id++) {
    const command = s.installations[state.commandIds[id] ?? -1];
    const player = s.players[id];
    if (player && command && (command.hp <= 0 || command.ownerId !== id)) player.alive = false;
  }
  for (let i = zones.length - 1; i >= 0; i--) if ((zones[i]?.untilTick ?? 0) <= s.tick) zones.splice(i, 1);
}
