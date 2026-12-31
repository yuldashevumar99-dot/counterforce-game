import './command-timeline.css';
import { TICK_HZ } from '@/sim/constants';
import { pendingProductionQuotes } from '@/sim/production';
import type { BuildOrder, ReadonlySimState, WeaponSystem } from '@/sim/types';
import { installationArt, queueCompletionTicks } from './build-panel';
import { availableStock } from './orders';
import type { ProductView } from './types';

const text = (el: Element, value: string): void => { if (el.textContent !== value) el.textContent = value; };
const attr = (el: Element, name: string, value: string): void => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Same clock as the Build panel: identical tick source, speed scaling and rounding. */
const duration = (ticks: number, speed = 1): string => {
  const seconds = ticks / TICK_HZ / speed;
  return seconds < 10 ? `${Math.max(.1, seconds).toFixed(1)}s` : seconds < 60 ? `${Math.ceil(seconds)}s` : `${Math.floor(seconds / 60)}m ${Math.ceil(seconds % 60)}s`;
};
const isStructure = (s: WeaponSystem): boolean => s.archetype === 'STRUCTURE' || s.archetype === 'INTERCEPTOR_SITE';

interface TimelineEntry {
  key: string;
  label: string;
  system: WeaponSystem;
  quantity: number;
  ticks: number;
  pending: boolean;
  unitTicks?: readonly number[];
  unitIndex?: number;
}

/**
 * Compact read-only mirror of the production queue for the command-center rail.
 * Reads the same orders the Build panel reads; never mutates the sim and never emits
 * commands beyond the shell-handled `data-local="queue"` navigation.
 */
export function createCommandTimeline(host: HTMLElement): { render(view: ProductView): void; destroy(): void } {
  const shell = document.createElement('div');
  shell.className = 'cf-timeline-shell';
  shell.innerHTML = '<div class="cf-timeline-head"><span class="cf-timeline-eyebrow">Production timeline</span><span class="cf-timeline-status"></span><button type="button" class="cf-timeline-queue" data-local="queue">View queue ↑</button></div><p class="cf-timeline-idle"></p><ol class="cf-timeline-rail" tabindex="0" aria-label="Production orders"></ol>';
  const status = shell.querySelector<HTMLElement>('.cf-timeline-status')!;
  const idle = shell.querySelector<HTMLElement>('.cf-timeline-idle')!;
  const rail = shell.querySelector<HTMLElement>('.cf-timeline-rail')!;
  host.append(shell);

  const rows = new Map<string, HTMLElement>();
  let orderIds = new WeakMap<BuildOrder, number>();
  let serial = 0;
  let lastSim: ReadonlySimState | null = null;

  /** Wheel-to-rail scrolling stays inside the host and never steals page scroll it cannot use. */
  const onWheel = (event: WheelEvent): void => {
    if (event.ctrlKey || event.deltaY === 0 || rail.scrollWidth <= rail.clientWidth) return;
    const before = rail.scrollLeft;
    rail.scrollLeft = before + event.deltaY;
    if (rail.scrollLeft !== before) event.preventDefault();
  };
  rail.addEventListener('wheel', onWheel, { passive: false });

  /** Restart, menu or a fresh sim must not leave a single stale order behind. */
  function reset(sim: ReadonlySimState | null): void {
    for (const row of rows.values()) row.remove();
    rows.clear();
    orderIds = new WeakMap();
    lastSim = sim;
  }

  function ensureRow(entry: TimelineEntry): HTMLElement {
    const cached = rows.get(entry.key);
    if (cached) return cached;
    const row = document.createElement('li');
    row.className = 'cf-timeline-row';
    row.dataset.timelineKey = entry.key;
    row.innerHTML = `<span class="cf-timeline-art">${installationArt(entry.system)}</span><div class="cf-timeline-copy"><strong></strong><span class="cf-timeline-meta"></span><div class="cf-timeline-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0%"><i></i></div></div><span class="cf-timeline-eta"><small></small><b></b></span>`;
    text(row.querySelector('strong')!, entry.label);
    attr(row, 'title', entry.label);
    attr(row.querySelector('.cf-timeline-track')!, 'aria-label', `${entry.label} · current unit progress`);
    rows.set(entry.key, row);
    return row;
  }

  return {
    render(view): void {
      const sim = view.sim, player = sim?.players[1];
      if (!sim || !player || view.screen !== 'game') {
        if (lastSim || rows.size) reset(null);
        shell.hidden = true;
        return;
      }
      if (lastSim !== sim) reset(sim);
      shell.hidden = false;

      const paused = view.paused || view.showHelp || view.showDesigner || view.screen !== 'game';
      const throughput = sim.tactical && sim.installations.some(i => i.ownerId === player.id && i.type === 'COMMAND' && i.hp > 0) ? 2 : 1;
      const entries: TimelineEntry[] = [];
      for (const order of player.buildQueue) {
        const system = sim.arsenal.get(order.weaponId) ?? sim.designs.get(order.weaponId);
        if (!system) continue;
        let id = orderIds.get(order);
        if (id === undefined) orderIds.set(order, id = ++serial);
        entries.push({
          key: `active-${id}`, label: system.displayName, system, quantity: order.quantity,
          ticks: order.ticksRemaining, pending: false,
          ...(order.unitTicks ? { unitTicks: order.unitTicks, unitIndex: order.unitIndex ?? 0 } : {}),
        });
      }
      for (const pending of pendingProductionQuotes(sim, player.id)) {
        const custom = sim.pendingCommands.some(c => c.playerId === player.id && c.seq === pending.seq && c.kind === 'COMMIT_DESIGN');
        entries.push({
          key: `pending-${pending.seq}`, label: custom ? 'Custom missile design' : pending.row.displayName,
          system: pending.row, quantity: pending.quote.quantity,
          ticks: pending.quote.unitTicks[0] ?? pending.row.buildTicks, pending: true,
          unitTicks: pending.quote.unitTicks, unitIndex: 0,
        });
      }
      const totals = queueCompletionTicks(entries, throughput);
      const first = entries[0];
      const units = entries.reduce((n, e) => n + e.quantity, 0);
      let ready = 0;
      for (const system of [...sim.arsenal.values(), ...sim.designs.values()]) {
        if (isStructure(system)) ready += availableStock(sim, system.id);
      }
      const placements = sim.pendingCommands.filter(c => c.playerId === player.id && c.kind === 'PLACE_INSTALLATION').length;

      shell.dataset.state = first ? paused ? 'paused' : first.pending ? 'pending' : 'building' : ready || placements ? 'ready' : 'idle';
      text(status, first
        ? `${plural(entries.length, 'order')} · ${plural(units, 'unit')} · ${paused ? 'Paused' : first.pending ? 'Received' : 'Building'}${paused ? '' : ` · first order ${duration(totals[0] ?? 0, view.speed)}`}`
        : ready ? `${plural(ready, 'installation')} ready to place`
        : placements ? `${plural(placements, 'placement')} deploying`
        : 'No orders in production');

      rail.hidden = entries.length === 0;
      idle.hidden = entries.length > 0;
      if (!entries.length) {
        const extra = [ready ? `${plural(ready, 'installation')} ready to place` : '', placements ? `${plural(placements, 'placement')} deploying` : '']
          .filter(Boolean).join(' · ');
        text(idle, `Production idle — queue equipment in Build${extra ? ` · ${extra}` : ''}`);
      }

      entries.forEach((entry, index) => {
        const row = ensureRow(entry);
        if (rail.children[index] !== row) rail.insertBefore(row, rail.children[index] ?? null);
        const leading = index === 0 && !entry.pending;
        const unitTicks = entry.unitTicks?.[entry.unitIndex ?? 0] ?? entry.system.buildTicks;
        const progress = leading && unitTicks > 0
          ? Math.max(0, Math.min(100, Math.round((unitTicks - entry.ticks) / unitTicks * 100)))
          : 0;
        row.dataset.state = entry.pending ? 'pending' : paused ? 'paused' : leading ? 'building' : 'waiting';
        text(row.querySelector('.cf-timeline-meta')!, `${plural(entry.quantity, 'unit')} left · ${entry.pending
          ? paused ? 'received · resume to start' : 'received · starting'
          : paused ? 'paused' : leading ? 'building current unit' : 'waiting in line'}`);
        const eta = row.querySelector('.cf-timeline-eta')!;
        text(eta.querySelector('small')!, paused ? 'On resume' : 'ETA');
        text(eta.querySelector('b')!, duration(totals[index] ?? 0, view.speed));
        const track = row.querySelector<HTMLElement>('.cf-timeline-track')!;
        if (track.getAttribute('aria-valuenow') !== String(progress)) {
          attr(track, 'aria-valuenow', String(progress));
          attr(track, 'aria-valuetext', `${progress}%`);
          track.querySelector<HTMLElement>('i')!.style.width = `${progress}%`;
        }
      });

      const live = new Set(entries.map(e => e.key));
      for (const [key, row] of rows) if (!live.has(key)) { row.remove(); rows.delete(key); }
    },
    destroy(): void {
      rail.removeEventListener('wheel', onWheel);
      reset(null);
      shell.remove();
    },
  };
}
