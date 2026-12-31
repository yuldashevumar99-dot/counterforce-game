import { availableIndustryAfterPending } from './production';
import { GRID_CELLS, OWNER_MASK, TERRAIN_LAND_BIT, TERRAIN_MAGNITUDE_MASK } from './constants';
import { distanceSqCells } from './detection';
import { neighbours4 } from './world';
import { groundSupportPermille } from './tactical';
import type { Command, GroundOffensive, Player, SimState } from './types';

export const GROUND_ORDER_COST = 180;
export const GROUND_ORDER_TICKS = 450;
export const GROUND_CELL_SUPPLY = 2;
const adjacency = new Int32Array(4);
const queues = new WeakMap<SimState, { queue: Int32Array; parent: Int32Array; seen: Uint32Array; generation: number }>();

function isLand(s: SimState, cell: number): boolean {
  const terrain = s.world.terrain[cell] ?? 0;
  return cell >= 0 && cell < GRID_CELLS && !!(terrain & TERRAIN_LAND_BIT) && (terrain & TERRAIN_MAGNITUDE_MASK) !== 31;
}
function ownerAt(s: SimState, cell: number): number { return (s.world.ownership[cell] ?? OWNER_MASK) & OWNER_MASK; }

/** Reverse BFS through only the explicitly targeted country to a genuine adjoining friendly cell. */
export function offensivePath(s: SimState, playerId: number, targetCell: number): number[] | null {
  if (!isLand(s, targetCell) || ownerAt(s, targetCell) === playerId) return null;
  const nation = s.world.nations[targetCell];
  let workspace = queues.get(s);
  if (!workspace) {
    workspace = { queue: new Int32Array(GRID_CELLS), parent: new Int32Array(GRID_CELLS), seen: new Uint32Array(GRID_CELLS), generation: 0 };
    queues.set(s, workspace);
  }
  workspace.generation++;
  const generation = workspace.generation;
  let read = 0, written = 1;
  workspace.queue[0] = targetCell;
  workspace.seen[targetCell] = generation;
  while (read < written) {
    const cell = workspace.queue[read++] ?? 0;
    const count = neighbours4(cell, adjacency);
    for (let i = 0; i < count; i++) {
      const next = adjacency[i] ?? 0;
      if (!isLand(s, next) || workspace.seen[next] === generation) continue;
      if (ownerAt(s, next) === playerId) {
        const path = [next, cell];
        let cursor = cell;
        while (cursor !== targetCell) { cursor = workspace.parent[cursor] ?? targetCell; path.push(cursor); }
        return path;
      }
      if (s.world.nations[next] !== nation) continue;
      workspace.parent[next] = cell;
      workspace.seen[next] = generation;
      workspace.queue[written++] = next;
    }
  }
  return null;
}

export function groundOrderReason(s: SimState, playerId: number, targetCell: number, includePending = true): string | null {
  if (s.tactical?.mode !== 'sovereignty') return 'Explicit offensives are available in Sovereignty mode.';
  const player = s.players[playerId];
  if (!player?.alive || s.victory) return 'This campaign has ended.';
  if (!Number.isInteger(targetCell) || !isLand(s, targetCell)) return 'Choose foreign land. Ground forces cannot cross the sea.';
  if (ownerAt(s, targetCell) === playerId) return 'That land is already yours. Select a foreign border or headquarters.';
  if (includePending && s.pendingCommands.some(c => c.playerId === playerId && (c.kind === 'GROUND_OFFENSIVE' || c.kind === 'STOP_GROUND'))) return 'A ground order is already queued.';
  if ((includePending ? availableIndustryAfterPending(s, playerId) : player.industry) < GROUND_ORDER_COST) return 'Mobilization requires 180 industry.';
  if (player.manpower < 250) return 'At least 250 manpower is required to mobilize.';
  return null;
}

export function applyGroundCommand(s: SimState, c: Command): boolean {
  if (c.kind === 'STOP_GROUND') {
    const order = s.tactical?.groundOrders[c.playerId];
    if (order) { order.active = false; order.reason = 'Offensive halted by command.'; }
    return true;
  }
  if (c.kind !== 'GROUND_OFFENSIVE') return false;
  if (groundOrderReason(s, c.playerId, c.targetCell, false)) return true;
  const path = offensivePath(s, c.playerId, c.targetCell);
  const state = s.tactical, player = s.players[c.playerId];
  if (!state || !player || !path) return true;
  player.industry -= GROUND_ORDER_COST;
  state.groundOrders[c.playerId] = {
    active: true, originCell: path[0] ?? c.targetCell, frontCell: path[0] ?? c.targetCell,
    targetCell: c.targetCell, targetNationId: s.world.nations[c.targetCell] ?? -1,
    startedTick: s.tick, endsTick: s.tick + GROUND_ORDER_TICKS, captured: 0,
    manpowerSpent: 0, industrySpent: GROUND_ORDER_COST, path, cursor: 1, reason: 'Advancing toward the designated objective.',
  };
  return true;
}

function nextCell(s: SimState, p: Player, order: GroundOffensive): number {
  while (order.cursor < order.path.length && ownerAt(s, order.path[order.cursor] ?? 0) === p.id) order.cursor++;
  const route = order.path[order.cursor];
  if (route === undefined) return -1;
  // Secure a narrow corridor around the lead units on every second conquest.
  if (order.captured % 2 === 1) {
    const count = neighbours4(order.frontCell, adjacency);
    for (let i = 0; i < count; i++) {
      const flank = adjacency[i] ?? -1;
      if (isLand(s, flank) && ownerAt(s, flank) !== p.id && s.world.nations[flank] === order.targetNationId && distanceSqCells(flank, route) <= 4) return flank;
    }
  }
  return route;
}

export function tickGroundOrders(s: SimState, cellCost: (s: SimState, cell: number) => number,
  conquer: (s: SimState, p: Player, cell: number, cost: number) => void): void {
  if (s.tick % 10 !== 0 || !s.tactical) return;
  for (let id = 1; id < s.players.length; id++) {
    const p = s.players[id], order = s.tactical.groundOrders[id];
    if (!order?.active) continue;
    const headquarters = s.installations[s.tactical.commandIds[id] ?? -1];
    if (!p?.alive || !headquarters || headquarters.hp <= 0 || headquarters.ownerId !== id) {
      order.active = false; order.reason = 'Offensive halted: headquarters command was lost.'; continue;
    }
    if (s.tick >= order.endsTick) { order.active = false; order.reason = 'Offensive complete. Issue a new order to advance again.'; continue; }
    const budget = Math.max(1, Math.floor(p.forceRatioPermille / 200));
    for (let n = 0; n < budget; n++) {
      const cell = nextCell(s, p, order);
      if (cell < 0) { order.active = false; order.reason = 'Designated objective secured.'; break; }
      const count = neighbours4(cell, adjacency);
      let connected = false;
      for (let i = 0; i < count; i++) if (ownerAt(s, adjacency[i] ?? 0) === id) connected = true;
      if (!connected) { order.active = false; order.reason = 'The supply corridor was cut. Issue a new order.'; break; }
      let cost = cellCost(s, cell);
      const defender = s.players[ownerAt(s, cell)];
      if (defender && defender.id > 0) cost = Math.floor(cost * (2000 - defender.forceRatioPermille) / 1000);
      const installationId = s.installationIdByCell.get(cell);
      const installation = installationId === undefined ? undefined : s.installations[installationId];
      if (installation && installation.ownerId !== id && installation.hp > 0) cost += installation.hp * 5;
      cost = Math.max(1, Math.floor(cost * 1000 / groundSupportPermille(s, id, cell)));
      if (p.manpower < cost || p.industry < GROUND_CELL_SUPPLY) {
        order.active = false; order.reason = 'Offensive stopped: insufficient manpower or industry supplies.'; break;
      }
      p.industry -= GROUND_CELL_SUPPLY;
      conquer(s, p, cell, cost);
      order.captured++; order.manpowerSpent += cost; order.industrySpent += GROUND_CELL_SUPPLY;
      if (cell === order.path[order.cursor]) { order.frontCell = cell; order.cursor++; }
    }
  }
}
