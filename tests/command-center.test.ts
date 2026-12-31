// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { createCommandTimeline } from '../src/product/command-timeline';
import { commandPackageArt, createCommandCenter } from '../src/product/command-center';
import type { ProductView } from '../src/product/types';
import { nextCommandSeq, pushCommand } from '../src/sim/sim';
import type { ComponentBuild, Installation, ProjectileSystem, SimState, WeaponSystem, WorldMapData } from '../src/sim/types';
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

/** Same fixture shape as the production-queue suite: real campaign maps, quiet bots, funded player. */
function fixture(): SimState {
  wireCampaignHooks();
  const s = createCampaign(map, 'FRA', 'standard', 529, 'sovereignty', manifest).sim;
  if (s.tactical) {
    s.tactical.nextBotStrike.fill(999999);
    s.tactical.nextBotGround.fill(999999);
  }
  const player = s.players[1];
  if (!player) throw new Error('Missing player');
  player.industry = 1000000;
  player.buildQueue.length = 0;
  s.pendingCommands.length = 0;
  return s;
}

function row(s: SimState, id: string, buildTicks: number): WeaponSystem {
  const template = s.arsenal.get('tomahawk_blk_v');
  if (!template) throw new Error('Missing projectile template');
  const system: WeaponSystem = { ...template, id, displayName: id, buildTicks, costInd: 1 };
  s.designs.set(id, system);
  return system;
}

const isStructure = (w: WeaponSystem): boolean => w.archetype === 'STRUCTURE' || w.archetype === 'INTERCEPTOR_SITE';

function view(s: SimState | null, changes: Partial<ProductView> = {}): ProductView {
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

function timeline() {
  const host = document.createElement('section');
  document.body.replaceChildren(host);
  const api = createCommandTimeline(host);
  const shell = host.querySelector<HTMLElement>('.cf-timeline-shell')!;
  return {
    host, api, shell,
    rail: shell.querySelector<HTMLElement>('.cf-timeline-rail')!,
    status: shell.querySelector<HTMLElement>('.cf-timeline-status')!,
    idle: shell.querySelector<HTMLElement>('.cf-timeline-idle')!,
    rows: () => [...shell.querySelectorAll<HTMLElement>('.cf-timeline-row')],
  };
}

const progressOf = (row: HTMLElement): string | null => row.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow');
const etaLabel = (row: HTMLElement): string => row.querySelector('.cf-timeline-eta small')!.textContent ?? '';
const etaValue = (row: HTMLElement): string => row.querySelector('.cf-timeline-eta b')!.textContent ?? '';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('command timeline', () => {
  it('mirrors accepted BUILD and COMMIT_DESIGN orders on every tab without touching the sim', () => {
    const s = fixture(), p = s.players[1]!;
    const regular = s.arsenal.get('tomahawk_blk_v')!;
    pushCommand(s, { kind: 'BUILD', weaponId: regular.id, quantity: 2, playerId: 1, seq: nextCommandSeq(s) });
    pushCommand(s, { kind: 'COMMIT_DESIGN', build: blueprint, quantity: 3, playerId: 1, seq: nextCommandSeq(s) });
    const before = { industry: p.industry, queue: p.buildQueue.length, tick: s.tick, commands: s.pendingCommands.length, inventory: p.inventory.size };

    const t = timeline();
    for (const activeTab of ['strike', 'intel', 'build', 'ground'] as const) {
      t.api.render(view(s, { activeTab }));
      const pending = t.rows().filter(r => r.dataset.state === 'pending');
      expect(pending, activeTab).toHaveLength(2);
      const labels = pending.map(r => r.querySelector('strong')!.textContent ?? '');
      expect(labels.every(l => l.length > 0), activeTab).toBe(true);
      expect(new Set(labels).size, activeTab).toBe(2);
      expect(t.shell.dataset.state, activeTab).toBe('pending');
      expect(pending.map(progressOf)).toEqual(['0', '0']);
    }

    expect(p.industry).toBe(before.industry);
    expect(p.buildQueue).toHaveLength(before.queue);
    expect(s.tick).toBe(before.tick);
    expect(s.pendingCommands).toHaveLength(before.commands);
    expect(p.inventory.size).toBe(before.inventory);
    t.api.destroy();
  });

  it('reads current-unit progress from unitTicks/unitIndex and clamps it', () => {
    const s = fixture(), p = s.players[1]!;
    const system = row(s, 'timeline_progress', 10);
    const order = { weaponId: system.id, quantity: 3, ticksRemaining: 4, unitTicks: [10, 8, 6], unitIndex: 1 };
    p.buildQueue.push(order, { weaponId: system.id, quantity: 1, ticksRemaining: 10 });
    const t = timeline();

    t.api.render(view(s));
    // Leading unit is the second of three: 8 - 4 of 8 ticks done; the queued order has not started.
    expect(t.rows().map(progressOf)).toEqual(['50', '0']);
    expect(t.rows()[0]!.querySelector<HTMLElement>('.cf-timeline-track i')!.style.width).toBe('50%');
    expect(t.rows()[0]!.querySelector('[role="progressbar"]')!.getAttribute('aria-valuetext')).toBe('50%');

    order.ticksRemaining = 20;
    t.api.render(view(s));
    expect(progressOf(t.rows()[0]!)).toBe('0');

    order.ticksRemaining = -3;
    t.api.render(view(s));
    expect(progressOf(t.rows()[0]!)).toBe('100');
    t.api.destroy();
  });

  it('scales the ETA with speed and reports paused, help and designer overlays as on-resume work', () => {
    const s = fixture(), p = s.players[1]!;
    expect(s.installations.some(i => i.ownerId === p.id && i.type === 'COMMAND' && i.hp > 0)).toBe(true);
    const system = row(s, 'timeline_eta', 9);
    p.buildQueue.push({ weaponId: system.id, quantity: 1, ticksRemaining: 9 });
    const t = timeline();

    t.api.render(view(s));
    expect(t.shell.dataset.state).toBe('building');
    expect(etaLabel(t.rows()[0]!)).toBe('ETA');
    expect(etaValue(t.rows()[0]!)).toBe('0.5s');
    expect(t.status.textContent).toContain('first order 0.5s');

    t.api.render(view(s, { speed: 3 }));
    expect(etaValue(t.rows()[0]!)).toBe('0.2s');

    for (const change of [{ paused: true }, { showHelp: true }, { showDesigner: true }]) {
      t.api.render(view(s, change));
      expect(t.shell.dataset.state, JSON.stringify(change)).toBe('paused');
      expect(t.rows()[0]!.dataset.state).toBe('paused');
      expect(etaLabel(t.rows()[0]!)).toBe('On resume');
      expect(t.status.textContent).toContain('Paused');
      expect(t.status.textContent).not.toContain('next');
    }

    expect(s.tick).toBe(0);
    expect(p.buildQueue[0]?.ticksRemaining).toBe(9);
    t.api.destroy();
  });

  it('keeps row identity stable across renders and drops finished orders', () => {
    const s = fixture(), p = s.players[1]!;
    const system = row(s, 'timeline_identity', 10);
    const first = { weaponId: system.id, quantity: 2, ticksRemaining: 10 };
    p.buildQueue.push(first);
    const t = timeline();

    t.api.render(view(s));
    const node = t.rows()[0]!;
    const key = node.dataset.timelineKey;
    expect(key).toBeTruthy();

    first.ticksRemaining = 4;
    t.api.render(view(s));
    expect(t.rows()[0]).toBe(node);

    const second = { weaponId: system.id, quantity: 1, ticksRemaining: 10 };
    p.buildQueue.push(second);
    t.api.render(view(s));
    expect(t.rows()[0]).toBe(node);
    expect(t.rows()[0]!.dataset.timelineKey).toBe(key);
    expect(t.rows()).toHaveLength(2);
    expect(t.rows()[1]!.dataset.state).toBe('waiting');

    p.buildQueue.splice(0, 1);
    t.api.render(view(s));
    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0]).not.toBe(node);
    expect(t.shell.contains(node)).toBe(false);

    p.buildQueue.length = 0;
    t.api.render(view(s));
    expect(t.rows()).toHaveLength(0);
    expect(t.rail.hidden).toBe(true);
    expect(t.idle.hidden).toBe(false);
    t.api.destroy();
  });

  it('clears stale rows for a fresh sim and hides entirely outside the game screen', () => {
    const s = fixture(), p = s.players[1]!;
    const system = row(s, 'timeline_stale', 10);
    p.buildQueue.push({ weaponId: system.id, quantity: 1, ticksRemaining: 10 });
    const t = timeline();

    t.api.render(view(s));
    expect(t.rows()).toHaveLength(1);

    const restarted = fixture();
    t.api.render(view(restarted));
    expect(t.rows()).toHaveLength(0);
    expect(t.shell.hidden).toBe(false);

    t.api.render(view(s));
    expect(t.rows()).toHaveLength(1);
    t.api.render(view(s, { screen: 'menu' }));
    expect(t.shell.hidden).toBe(true);
    expect(t.rows()).toHaveLength(0);
    t.api.render(view(null));
    expect(t.shell.hidden).toBe(true);
    t.api.destroy();
  });

  it('reports idle, ready-to-place and deploying states honestly', () => {
    const s = fixture(), p = s.players[1]!;
    const structure = [...s.arsenal.values()].find(isStructure);
    expect(structure).toBeDefined();
    for (const w of s.arsenal.values()) if (isStructure(w)) p.inventory.set(w.id, 0);
    const t = timeline();

    t.api.render(view(s));
    expect(t.shell.dataset.state).toBe('idle');
    expect(t.status.textContent).toBe('No orders in production');
    expect(t.idle.hidden).toBe(false);
    expect(t.idle.textContent).toContain('Build');

    p.inventory.set(structure!.id, 2);
    t.api.render(view(s));
    expect(t.shell.dataset.state).toBe('ready');
    expect(t.status.textContent).toContain('2 installations ready to place');

    p.inventory.set(structure!.id, 0);
    // Minimal placement command: the timeline only filters on kind, owner and seq.
    (s.pendingCommands as unknown as { kind: string; playerId: number; seq: number }[])
      .push({ kind: 'PLACE_INSTALLATION', playerId: p.id, seq: nextCommandSeq(s) });
    t.api.render(view(s));
    expect(t.shell.dataset.state).toBe('ready');
    expect(t.status.textContent).toContain('1 placement deploying');
    expect(t.idle.textContent).toContain('deploying');
    t.api.destroy();
  });

  it('offers a queue shortcut and tears its host markup down on destroy', () => {
    const s = fixture();
    const t = timeline();
    t.api.render(view(s));
    expect(t.shell.querySelector('[data-local="queue"]')).not.toBeNull();
    t.api.destroy();
    expect(t.host.querySelector('.cf-timeline-shell')).toBeNull();
    expect(t.host.children).toHaveLength(0);
  });

  // Keyboard rail contract: the horizontal rail must be reachable and scrollable from the keyboard.
  it('exposes the production rail as a keyboard-focusable scroll region', () => {
    const s = fixture(), p = s.players[1]!;
    const system = row(s, 'timeline_keyboard', 10);
    p.buildQueue.push({ weaponId: system.id, quantity: 1, ticksRemaining: 10 });
    const t = timeline();
    t.api.render(view(s));
    expect(t.rail.getAttribute('tabindex')).toBe('0');
    expect(t.rail.getAttribute('aria-label') ?? t.host.getAttribute('aria-label')).toBeTruthy();
    t.api.destroy();
  });
});

interface QueryStub {
  query: MediaQueryList;
  listeners: Set<() => void>;
  set(matches: boolean): void;
}

/** Minimal MediaQueryList stub; `legacy` exercises the addListener fallback path only. */
function stubMatchMedia(initial: boolean, legacy = false): QueryStub {
  const listeners = new Set<() => void>();
  const add = (_type: string, listener: () => void): void => { listeners.add(listener); };
  const remove = (_type: string, listener: () => void): void => { listeners.delete(listener); };
  const query = legacy
    ? { matches: initial, media: '(max-width: 760px)', addListener: (l: () => void) => listeners.add(l), removeListener: (l: () => void) => listeners.delete(l) }
    : { matches: initial, media: '(max-width: 760px)', addEventListener: add, removeEventListener: remove };
  vi.stubGlobal('matchMedia', vi.fn(() => query));
  return {
    query: query as unknown as MediaQueryList,
    listeners,
    set(matches: boolean): void {
      (query as { matches: boolean }).matches = matches;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Tiny stand-in for the real shell: only the anchors createCommandCenter re-parents. */
function commandHost(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = [
    '<header><div class="cf-header-end"><span class="cf-clock">00:00</span></div></header>',
    '<main id="cf-game"></main>',
    '<aside class="cf-left-dock"><section id="cf-existing-intel"></section></aside>',
    '<aside class="cf-right-dock">',
    '<section id="cf-dock-top"></section><section id="cf-selected-target"></section>',
    '<section id="cf-friendly-support"></section><section id="cf-package-visual"></section>',
    '<section id="cf-dock-bottom"></section></aside>',
  ].join('');
  document.body.replaceChildren(root);
  return root;
}

const ORIGINAL_DOCK = ['cf-dock-top', 'cf-selected-target', 'cf-friendly-support', 'cf-package-visual', 'cf-dock-bottom'];
const dockIds = (root: HTMLElement): string[] => [...root.querySelector('.cf-right-dock')!.children].map(c => c.id).filter(Boolean);

describe('command center layout', () => {
  it('moves target and support between the intelligence dock and their origin across breakpoints', () => {
    const media = stubMatchMedia(false);
    const root = commandHost();
    const center = createCommandCenter(root);
    const target = root.querySelector<HTMLElement>('#cf-selected-target')!;
    const support = root.querySelector<HTMLElement>('#cf-friendly-support')!;
    const artwork = root.querySelector<HTMLElement>('#cf-package-visual')!;
    const intelSlot = root.querySelector<HTMLElement>('.cf-intel-panel .cf-intel-slot')!;
    const packageSlot = root.querySelector<HTMLElement>('.cf-package-panel .cf-package-slot')!;

    expect(root.classList.contains('cf-command-center')).toBe(true);
    expect(root.querySelectorAll('.cf-dock-anchor')).toHaveLength(3);
    expect(target.parentElement).toBe(intelSlot);
    expect(support.parentElement).toBe(intelSlot);
    expect([...intelSlot.children]).toEqual([target, support]);
    expect(artwork.parentElement).toBe(packageSlot);
    expect(dockIds(root)).toEqual(['cf-dock-top', 'cf-dock-bottom']);

    media.set(true);
    expect(dockIds(root)).toEqual(ORIGINAL_DOCK);
    expect(intelSlot.children).toHaveLength(0);
    expect(root.querySelector<HTMLElement>('.cf-intel-panel')!.hidden).toBe(true);

    media.set(false);
    expect([...intelSlot.children]).toEqual([target, support]);
    expect(artwork.parentElement).toBe(packageSlot);
    expect(root.querySelector<HTMLElement>('.cf-intel-panel')!.hidden).toBe(false);

    center.destroy();
  });

  it('starts compact when the breakpoint already matches', () => {
    stubMatchMedia(true);
    const root = commandHost();
    const center = createCommandCenter(root);
    expect(dockIds(root)).toEqual(ORIGINAL_DOCK);
    center.destroy();
    expect(dockIds(root)).toEqual(ORIGINAL_DOCK);
  });

  it('restores the original parent and order and drops its listeners on destroy', () => {
    const media = stubMatchMedia(false);
    const root = commandHost();
    const center = createCommandCenter(root);
    expect(media.listeners.size).toBe(1);

    const clock = root.querySelector<HTMLElement>('.cf-clock')!;
    expect(clock.previousElementSibling?.classList.contains('cf-command-status')).toBe(true);
    expect(root.querySelector('#cf-command-timeline')).not.toBeNull();

    center.destroy();
    expect(media.listeners.size).toBe(0);
    expect(dockIds(root)).toEqual(ORIGINAL_DOCK);
    expect(root.querySelectorAll('.cf-dock-anchor')).toHaveLength(0);
    expect(root.querySelector('.cf-intel-panel')).toBeNull();
    expect(root.querySelector('.cf-package-panel')).toBeNull();
    expect(root.querySelector('.cf-command-status')).toBeNull();
    expect(root.querySelector('#cf-command-timeline')).toBeNull();
    expect(root.classList.contains('cf-command-center')).toBe(false);
    expect(root.querySelector('.cf-right-dock')!.classList.contains('cf-command-dock')).toBe(false);
    expect(root.querySelector('.cf-left-dock')!.classList.contains('cf-intelligence-dock')).toBe(false);

    // A late breakpoint change must not touch the DOM once the center is gone.
    media.set(true);
    expect(dockIds(root)).toEqual(ORIGINAL_DOCK);
  });

  it('supports the legacy addListener media-query API', () => {
    const media = stubMatchMedia(false, true);
    const root = commandHost();
    const center = createCommandCenter(root);
    expect(media.listeners.size).toBe(1);
    media.set(true);
    expect(dockIds(root)).toEqual(ORIGINAL_DOCK);
    center.destroy();
    expect(media.listeners.size).toBe(0);
  });

  it('is a no-op when the shell is missing the anchors it re-parents', () => {
    stubMatchMedia(false);
    const root = document.createElement('div');
    root.innerHTML = '<main id="cf-game"></main>';
    document.body.replaceChildren(root);
    const center = createCommandCenter(root);
    expect(() => { center.render(view(null)); center.destroy(); }).not.toThrow();
    expect(root.classList.contains('cf-command-center')).toBe(false);
    expect(root.querySelector('#cf-command-timeline')).toBeNull();
  });

  it('hides the ordnance panel for friendly selections and on compact layouts', () => {
    const media = stubMatchMedia(false);
    const s = fixture();
    const human = s.players.find(p => p.isHuman);
    expect(human).toBeDefined();
    const friendly = s.installations.find(i => i.ownerId === human!.id) as Installation | undefined;
    const hostile = s.installations.find(i => i.ownerId !== human!.id) as Installation | undefined;
    expect(friendly).toBeDefined();
    expect(hostile).toBeDefined();
    const weapon = s.arsenal.get('tomahawk_blk_v') as unknown as ProjectileSystem;

    const root = commandHost();
    const center = createCommandCenter(root);
    const panel = root.querySelector<HTMLElement>('.cf-package-panel')!;

    center.render(view(s, { selected: hostile!, selectedWeapon: weapon }));
    expect(panel.hidden).toBe(false);

    center.render(view(s, { selected: friendly!, selectedWeapon: weapon }));
    expect(panel.hidden).toBe(true);

    center.render(view(s, { selected: hostile!, selectedWeapon: null }));
    expect(panel.hidden).toBe(true);

    center.render(view(s, { selected: hostile!, selectedWeapon: weapon }));
    expect(panel.hidden).toBe(false);

    media.set(true);
    center.render(view(s, { selected: hostile!, selectedWeapon: weapon }));
    expect(panel.hidden).toBe(true);

    center.destroy();
  });
});

describe('commandPackageArt', () => {
  const s = fixture();
  const ids = ['tomahawk_blk_v', 'iskander_m', 'kinzhal'];
  const weapon = (id: string): ProjectileSystem => ({ ...(s.arsenal.get('tomahawk_blk_v') as WeaponSystem), id }) as unknown as ProjectileSystem;
  const parse = (html: string): HTMLElement => {
    const holder = document.createElement('div');
    holder.innerHTML = html;
    return holder;
  };

  it('returns null for systems without a photographic master', () => {
    expect(commandPackageArt(weapon('shahed_136'))).toBeNull();
    expect(commandPackageArt(weapon('not_in_catalogue'))).toBeNull();
  });

  it('caches markup per system id', () => {
    for (const id of ids) {
      const first = commandPackageArt(weapon(id));
      expect(first).not.toBeNull();
      expect(commandPackageArt(weapon(id))).toBe(first);
    }
  });

  it('credits three distinct source photographs with safe outbound links', () => {
    const sources = new Set<string>();
    for (const id of ids) {
      const holder = parse(commandPackageArt(weapon(id))!);
      const links = [...holder.querySelectorAll<HTMLAnchorElement>('.cf-photo-credit a')];
      expect(links.length, id).toBeGreaterThanOrEqual(2);
      for (const link of links) {
        expect(link.getAttribute('href'), id).toMatch(/^https:\/\//);
        expect(link.getAttribute('target'), id).toBe('_blank');
        expect(link.getAttribute('rel') ?? '', id).toContain('noopener');
        expect(link.getAttribute('rel') ?? '', id).toContain('noreferrer');
      }
      const source = links.find(a => /source photograph/i.test(a.textContent ?? ''));
      expect(source, id).toBeDefined();
      sources.add(source!.getAttribute('href')!);
      const licence = links.find(a => a !== source);
      expect(licence!.getAttribute('href'), id).toMatch(/creativecommons\.org/);
      const image = holder.querySelector('img')!;
      expect(image.getAttribute('alt')!.length, id).toBeGreaterThan(0);
      expect(image.getAttribute('loading'), id).toBe('lazy');
    }
    expect(sources.size).toBe(3);
  });

  it('labels the imagery as artwork and never claims to depict a real round', () => {
    for (const id of ids) {
      const holder = parse(commandPackageArt(weapon(id))!);
      const caption = holder.querySelector('figcaption')!.textContent ?? '';
      const credit = holder.querySelector('.cf-photo-credit')!.textContent ?? '';
      expect(caption, id).toMatch(/artwork/i);
      expect(caption, id).toMatch(/\bAI\b/);
      expect(credit, id).toMatch(/fictional/i);
      for (const claim of [/actual photograph/i, /real photograph/i, /authentic photograph/i, /verified (photo|depiction|variant)/i, /exact (photo|depiction)/i, /documents this specific/i]) {
        expect(`${caption} ${credit}`, `${id} ${claim}`).not.toMatch(claim);
      }
    }
  });
});
