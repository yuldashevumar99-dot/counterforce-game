// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { queueCompletionTicks, createBuildPanel } from '../src/product/build-panel';
import type { ProductView } from '../src/product/types';
import { MAX_BUILD_QUEUE_LENGTH } from '../src/sim/constants';
import { drainCellDeltas, nextCommandSeq, pushCommand, step } from '../src/sim/sim';
import { designIdForBuild } from '../src/design/commands';
import { deriveWeaponSystem, isDesignError } from '../src/design/derive';
import type { BuildOrder, ComponentBuild, SimState, WeaponSystem, WorldMapData } from '../src/sim/types';
import type { MapManifest } from '../src/data/map/types';

const folder = `${process.cwd()}/public/maps/world`;
const manifest = JSON.parse(readFileSync(`${folder}/manifest.json`, 'utf8')) as MapManifest;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${folder}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${folder}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${folder}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${folder}/ocean.bin.gz`))).buffer),
};
const blueprint: ComponentBuild = { airframe: 'compact', propulsion: 'turbojet', warhead: 'he_unitary', guidance: 'inertial', signature: 'none' };

function fixture(throughput = 2): SimState {
  wireCampaignHooks();
  const s = createCampaign(map, 'FRA', 'standard', 529, 'sovereignty', manifest).sim;
  if (s.tactical) {
    s.tactical.nextBotStrike.fill(999999);
    s.tactical.nextBotGround.fill(999999);
  }
  if (throughput === 1) {
    delete s.tactical;
    for (const p of s.players) p.forceRatioPermille = 0;
  }
  const player = s.players[1];
  if (!player) throw new Error('Missing player');
  player.industry = 1000000;
  player.buildQueue.length = 0;
  return s;
}

function row(s: SimState, id: string, buildTicks: number): WeaponSystem {
  const template = s.arsenal.get('tomahawk_blk_v');
  if (!template) throw new Error('Missing projectile template');
  const system: WeaponSystem = { ...template, id, displayName: id, buildTicks, costInd: 1 };
  s.designs.set(id, system);
  return system;
}

/** Completions measured through the real command/economy/simulation pipeline. */
function actualCompletions(s: SimState, orders: readonly BuildOrder[]): number[] {
  const completed = orders.map(() => -1);
  for (let elapsed = 1; elapsed <= 1000 && completed.includes(-1); elapsed++) {
    step(s);
    orders.forEach((order, i) => { if (completed[i] === -1 && !s.players[1]?.buildQueue.includes(order)) completed[i] = elapsed; });
    if (elapsed % 20 === 0) drainCellDeltas(s);
  }
  expect(completed.every(t => t >= 0)).toBe(true);
  return completed;
}

function view(s: SimState, changes: Partial<ProductView> = {}): ProductView {
  return {
    mode: 'sovereignty', screen: 'game', loading: false, sim: s, nationId: 'FRA', nationName: 'France',
    difficulty: 'standard', speed: 1, paused: false, sound: false, selected: null, selectedWeapon: null,
    quantity: 10, preview: null, activeTab: 'build', showDesigner: false, showHelp: false, blueprint,
    placement: '', objective: { title: '', detail: '', progress: 0, checklist: [] }, notices: [],
    knownInstallations: [], reconSeconds: 0, airSupportSeconds: 0, mapLayer: 'political', groundTargeting: false,
    ground: { active: false, targetCell: -1, remainingSeconds: 0, captured: 0, label: '', reason: '' },
    sam: { reserve: 0, queued: 0, capacity: 0, loaded: 0, coveredSites: 0, totalSites: 0 }, result: null,
    ...changes,
  };
}

function panel() {
  const root = document.createElement('div');
  root.innerHTML = '<div class="cf-tabs"><span id="cf-build-badge"></span></div><section id="cf-production-queue"></section><section id="cf-structure-list"></section><section id="cf-production-list"></section>';
  document.body.replaceChildren(root);
  return { root, renderer: createBuildPanel(root) };
}

describe('production queue estimates', () => {
  it.each([1, 2])('matches actual FIFO completions at throughput %i across odd/even units and carry into later orders', throughput => {
    const s = fixture(throughput);
    const p = s.players[1]!;
    for (const buildTicks of [1, 2, 3, 5, 6, 9]) {
      for (const quantity of [1, 2, 4]) {
        const first = row(s, 'eta_first', buildTicks);
        const second = row(s, 'eta_second', 4);
        const third = row(s, 'eta_third', 1);
        const entries = [
          { system: first, ticks: Math.max(1, buildTicks - 1), quantity },
          { system: second, ticks: second.buildTicks, quantity: 2 },
          { system: third, ticks: third.buildTicks, quantity: 1 },
        ];
        const orders = entries.map(e => ({ weaponId: e.system.id, ticksRemaining: e.ticks, quantity: e.quantity }));
        p.buildQueue.push(...orders);
        const projection = queueCompletionTicks(entries, throughput);
        const actual = actualCompletions(s, orders);
        expect(projection, `ticks=${buildTicks} quantity=${quantity}`).toEqual(actual);
        expect(entries[0]?.quantity).toBe(quantity);
      }
    }
  });

  it('uses arithmetic jumps for long durations and preserves same-tick completion carry', () => {
    const s = fixture();
    const first = row(s, 'long_order', 1000000000);
    const next = row(s, 'last_one_tick_unit', 1);
    expect(queueCompletionTicks([{ ticks: first.buildTicks, quantity: 1, system: first }, { ticks: 1, quantity: 1, system: next }], 2))
      .toEqual([500000000, 500000000]);
    expect(queueCompletionTicks([], 2)).toEqual([]);
  });

  it('projects pending BUILD and COMMIT_DESIGN orders before they spend industry, then matches delivery ticks', () => {
    const s = fixture(), p = s.players[1]!;
    const regular = s.arsenal.get('tomahawk_blk_v')!;
    const derived = deriveWeaponSystem(blueprint, designIdForBuild(blueprint));
    if (isDesignError(derived)) throw new Error('Invalid fixture design');
    pushCommand(s, { kind: 'BUILD', weaponId: regular.id, quantity: 2, playerId: 1, seq: nextCommandSeq(s) });
    pushCommand(s, { kind: 'COMMIT_DESIGN', build: blueprint, quantity: 3, playerId: 1, seq: nextCommandSeq(s) });
    const beforeIndustry = p.industry;
    const beforeRegular = p.inventory.get(regular.id) ?? 0;
    const expected = queueCompletionTicks([
      { system: regular, ticks: regular.buildTicks, quantity: 2 },
      { system: derived, ticks: derived.buildTicks, quantity: 3 },
    ], 2);
    const { root, renderer } = panel();
    renderer.render(view(s, { paused: true }));
    expect(root.querySelectorAll('[data-state="pending"]')).toHaveLength(2);
    expect(root.querySelectorAll('.cf-live-order-eta')[0]?.textContent).toContain('On resume');
    expect(p.industry).toBe(beforeIndustry);
    expect(p.buildQueue).toHaveLength(0);
    const actual: [number, number] = [-1, -1];
    for (let ticks = 1; ticks <= 500 && actual.includes(-1); ticks++) {
      step(s);
      if (actual[0] < 0 && (p.inventory.get(regular.id) ?? 0) === beforeRegular + 2) actual[0] = ticks;
      if (actual[1] < 0 && (p.inventory.get(derived.id) ?? 0) === 3) actual[1] = ticks;
    }
    expect(actual).toEqual(expected);
    expect(p.industry).toBeLessThan(beforeIndustry + s.tick * p.industryPerTick);
  });

  it('renders speed-adjusted ETA and treats help/designer overlays as paused production', () => {
    const s = fixture(), p = s.players[1]!;
    const system = row(s, 'eta_ui', 9);
    p.buildQueue.push({ weaponId: system.id, quantity: 1, ticksRemaining: 9 });
    const { root, renderer } = panel();
    renderer.render(view(s));
    expect(root.querySelector('.cf-live-order-eta')?.textContent).toBe('ETA\n0.5s');
    renderer.render(view(s, { speed: 3 }));
    expect(root.querySelector('.cf-live-order-eta')?.textContent).toBe('ETA\n0.2s');
    for (const change of [{ paused: true }, { showHelp: true }, { showDesigner: true }]) {
      renderer.render(view(s, change));
      expect(root.querySelector('#cf-line-state')?.textContent).toBe('Paused');
      expect(root.querySelector('.cf-live-order-eta')?.textContent).toContain('On resume');
    }
    expect(s.tick).toBe(0);
    expect(p.buildQueue[0]?.ticksRemaining).toBe(9);
  });

  it('keeps progress bounded and waiting/pending units at zero progress', () => {
    const s = fixture(), p = s.players[1]!;
    const system = row(s, 'eta_progress', 10);
    const first = { weaponId: system.id, quantity: 1, ticksRemaining: 5 };
    p.buildQueue.push(first, { weaponId: system.id, quantity: 1, ticksRemaining: 10 });
    const { root, renderer } = panel();
    renderer.render(view(s));
    expect([...root.querySelectorAll('[role="progressbar"]')].map(n => n.getAttribute('aria-valuenow'))).toEqual(['50', '0']);
    first.ticksRemaining = 11;
    renderer.render(view(s));
    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0');
    first.ticksRemaining = -1;
    renderer.render(view(s));
    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('100');
  });

  it('reserves paused production costs and queue slots before enabling another order', () => {
    const s = fixture(), p = s.players[1]!;
    p.industry = 500;
    pushCommand(s, { kind: 'BUILD', weaponId: 's400_triumf', quantity: 1, playerId: 1, seq: nextCommandSeq(s) });
    const { root, renderer } = panel();
    renderer.render(view(s, { paused: true }));
    expect(root.querySelector<HTMLButtonElement>('[data-system="factory"] button[data-action]')?.disabled).toBe(true);
    expect(root.querySelector('[data-system="factory"] .cf-equipment-status')?.textContent).toContain('Need $270,000 more');
    p.industry = 1000000;
    s.pendingCommands.length = 0;
    for (let i = 0; i < MAX_BUILD_QUEUE_LENGTH; i++) p.buildQueue.push({ weaponId: 'shahed_136', quantity: 1, ticksRemaining: 6 });
    renderer.render(view(s));
    expect(root.querySelector<HTMLButtonElement>('[data-system="factory"] button[data-action]')?.disabled).toBe(true);
    expect(root.querySelector('[data-system="factory"] .cf-equipment-status')?.textContent).toBe('Production queue full');
    expect(root.querySelectorAll('.cf-live-order')).toHaveLength(MAX_BUILD_QUEUE_LENGTH);
  });

  it('refreshes mode-specific equipment descriptions when starting a new campaign', () => {
    const s = fixture();
    const { root, renderer } = panel();
    renderer.render(view(s, { mode: 'operation' }));
    expect(root.querySelector('[data-system="city"]')?.textContent).toContain('250,000');
    const restarted = fixture();
    renderer.render(view(restarted, { mode: 'sovereignty' }));
    expect(root.querySelector('[data-system="city"]')?.textContent).toContain('12,000');
    expect(root.querySelector('[data-system="city"]')?.textContent).not.toContain('250,000');
    expect(root.querySelector('[data-system="factory"]')?.textContent).toContain('$20,000 per game second');
    expect(root.querySelector('[data-system="command"]')?.textContent).toContain('original headquarters');
  });
});
