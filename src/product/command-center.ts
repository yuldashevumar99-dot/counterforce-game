import { createCommandTimeline } from './command-timeline';
import type { ProjectileSystem } from '@/sim/types';
import type { ProductView } from './types';

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const assetBase = (): string => {
  const env = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
  const base = env?.BASE_URL ?? '/';
  return base.endsWith('/') ? base : `${base}/`;
};

interface PackageArt {
  file: string;
  alt: string;
  note: string;
  credit: string;
  source: string;
  license: string;
  licenseUrl: string;
}

// Raster masters live in public/assets/arsenal. Values in the game remain fictional campaign
// balance: the artwork identifies the weapon family only, never a verified variant or capability.
const PACKAGE_ART: Record<string, PackageArt> = {
  tomahawk_blk_v: {
    file: 'tomahawk-catalogue-v1.webp',
    alt: 'Photo-based artwork of a Tomahawk-family cruise missile shown in isolated side profile against a dark studio background.',
    note: 'Artwork derived from a U.S. Navy photograph of a Tomahawk Block IV round; it is not an authenticated depiction of a Block V missile. In-game statistics are fictional campaign balance.',
    credit: 'Source photograph: U.S. Navy, public domain.',
    source: 'https://commons.wikimedia.org/wiki/File:Tomahawk_Block_IV_cruise_missile.jpg',
    license: 'Public Domain Mark 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
  },
  iskander_m: {
    file: 'iskander-catalogue-v1.webp',
    alt: 'Photo-based artwork of an Iskander-family short-range ballistic missile shown in isolated side profile against a dark studio background.',
    note: 'Family-based artwork: surface details are AI-inferred and do not document a specific round or unit. In-game statistics are fictional campaign balance.',
    credit: 'Source photograph: Alexey Ivanov / Mil.ru, modified with AI.',
    source: 'https://commons.wikimedia.org/wiki/File:CombatLaunching2018-08.jpg',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  },
  kinzhal: {
    file: 'kinzhal-catalogue-v1.webp',
    alt: 'Photo-based artwork of a Kinzhal-family air-launched missile shown in isolated side profile against a dark studio background.',
    note: 'Family-based artwork: surface details are AI-inferred and do not document a specific round or unit. In-game statistics are fictional campaign balance.',
    credit: 'Source photograph: Presidential Press and Information Office / kremlin.ru, modified with AI.',
    source: 'https://commons.wikimedia.org/wiki/File:2018_Moscow_Victory_Day_Parade_66.jpg',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  },
};

const artCache = new Map<string, string>();

/** Static, cached markup for the three photographic masters. Returns null for every other system. */
export function commandPackageArt(weapon: ProjectileSystem): string | null {
  const art = PACKAGE_ART[weapon.id];
  if (!art) return null;
  const cached = artCache.get(weapon.id);
  if (cached !== undefined) return cached;
  const src = `${assetBase()}assets/arsenal/${art.file}`;
  const html = `<figure class="cf-package-photo"><img src="${escapeHtml(src)}" alt="${escapeHtml(art.alt)}" width="1536" height="1024" loading="lazy" decoding="async"><figcaption>AI-rendered photo-based artwork</figcaption><details class="cf-photo-credit"><summary>Photo credit &amp; licence</summary><p>${escapeHtml(art.note)}</p><p>${escapeHtml(art.credit)} Licence: <a href="${escapeHtml(art.licenseUrl)}" target="_blank" rel="noreferrer noopener">${escapeHtml(art.license)}</a>. <a href="${escapeHtml(art.source)}" target="_blank" rel="noreferrer noopener">Source photograph</a>. No endorsement implied.</p></details></figure>`;
  artCache.set(weapon.id, html);
  return html;
}

interface CommandCenter {
  render(view: ProductView): void;
  destroy(): void;
}

/**
 * Additive command-center layout: it re-labels and re-parents existing panels, adds the
 * production-timeline host, and never rebuilds gameplay markup or IDs.
 */
export function createCommandCenter(root: HTMLElement): CommandCenter {
  const game = root.querySelector<HTMLElement>('#cf-game');
  const operations = root.querySelector<HTMLElement>('.cf-right-dock');
  const intelligence = root.querySelector<HTMLElement>('.cf-left-dock');
  const target = root.querySelector<HTMLElement>('#cf-selected-target');
  const support = root.querySelector<HTMLElement>('#cf-friendly-support');
  const artwork = root.querySelector<HTMLElement>('#cf-package-visual');
  if (!game || !operations || !intelligence || !target || !support || !artwork) {
    return { render: () => {}, destroy: () => {} };
  }

  root.classList.add('cf-command-center');
  operations.classList.add('cf-command-dock');
  intelligence.classList.add('cf-intelligence-dock');

  const status = document.createElement('span');
  status.className = 'cf-command-status';
  status.dataset.game = '';
  status.textContent = 'SIMULATION · LOCAL';
  const clock = root.querySelector<HTMLElement>('.cf-header-end .cf-clock');
  if (clock) clock.before(status);
  else root.querySelector<HTMLElement>('.cf-header-end')?.prepend(status);

  // Stable anchors recorded once, so the mobile breakpoint can return blocks to their origin.
  const anchorFor = (element: HTMLElement): HTMLElement => {
    const anchor = document.createElement('span');
    anchor.className = 'cf-dock-anchor';
    anchor.hidden = true;
    element.before(anchor);
    return anchor;
  };
  const targetAnchor = anchorFor(target);
  const supportAnchor = anchorFor(support);
  const artworkAnchor = anchorFor(artwork);

  const intelPanel = document.createElement('section');
  intelPanel.className = 'cf-panel cf-intel-panel';
  intelPanel.innerHTML = '<div class="cf-intel-slot"></div>';
  const packagePanel = document.createElement('details');
  packagePanel.className = 'cf-panel cf-package-panel';
  packagePanel.innerHTML = '<summary>Equipment reference<span class="cf-package-name"></span></summary><div class="cf-package-slot"></div>';
  const intelSlot = intelPanel.querySelector<HTMLElement>('.cf-intel-slot');
  const packageSlot = packagePanel.querySelector<HTMLElement>('.cf-package-slot');
  intelligence.prepend(intelPanel);
  intelligence.querySelector('.cf-objective-panel')?.after(packagePanel);
  if (!packagePanel.parentElement) intelligence.append(packagePanel);

  const timelineHost = document.createElement('section');
  timelineHost.id = 'cf-command-timeline';
  timelineHost.className = 'cf-command-timeline';
  timelineHost.setAttribute('aria-label', 'Production timeline');
  game.append(timelineHost);
  const timeline = createCommandTimeline(timelineHost);
  const timelineRail = timelineHost.querySelector<HTMLElement>('.cf-timeline-rail');
  if (timelineRail) timelineRail.id = 'cf-production-rail';
  const expandTimeline = document.createElement('button');
  expandTimeline.type = 'button';
  expandTimeline.className = 'cf-timeline-expand';
  expandTimeline.setAttribute('aria-controls', 'cf-production-rail');
  timelineHost.querySelector('.cf-timeline-head')?.append(expandTimeline);
  let timelineExpanded = false;
  let hadActiveOrders: boolean | null = null;
  const setTimelineExpanded = (expanded: boolean): void => {
    timelineExpanded = expanded;
    root.classList.toggle('cf-production-expanded', expanded);
    timelineHost.classList.toggle('is-collapsed', !expanded);
    expandTimeline.textContent = expanded ? 'Collapse' : 'Expand';
    expandTimeline.setAttribute('aria-expanded', String(expanded));
  };
  const onTimelineToggle = (): void => setTimelineExpanded(!timelineExpanded);
  expandTimeline.addEventListener('click', onTimelineToggle);
  setTimelineExpanded(false);

  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : null;
  let compact: boolean | null = null;
  const applyLayout = (next: boolean): void => {
    if (next === compact) return;
    compact = next;
    if (next) {
      targetAnchor.before(target);
      supportAnchor.before(support);
      artworkAnchor.before(artwork);
    } else {
      intelSlot?.append(target, support);
      packageSlot?.append(artwork);
    }
    intelPanel.hidden = next;
  };
  const onQueryChange = (): void => applyLayout(query?.matches === true);
  if (query) {
    if (typeof query.addEventListener === 'function') query.addEventListener('change', onQueryChange);
    else if (typeof query.addListener === 'function') query.addListener(onQueryChange);
  }
  applyLayout(query?.matches === true);

  let packageHidden: boolean | null = null;
  const render = (view: ProductView): void => {
    const player = view.sim?.players.find(p => p.isHuman) ?? null;
    const friendly = !!(view.selected && player && view.selected.ownerId === player.id);
    const hidden = compact === true || !view.selectedWeapon || friendly;
    if (hidden !== packageHidden) {
      packageHidden = hidden;
      packagePanel.hidden = hidden;
    }
    const packageName = packagePanel.querySelector('.cf-package-name');
    if (packageName && packageName.textContent !== (view.selectedWeapon?.displayName ?? '')) packageName.textContent = view.selectedWeapon?.displayName ?? '';
    timeline.render(view);
    const activeOrders = !!timelineHost.querySelector('.cf-timeline-row');
    if (activeOrders !== hadActiveOrders) {
      hadActiveOrders = activeOrders;
      setTimelineExpanded(activeOrders);
    }
  };

  const destroy = (): void => {
    expandTimeline.removeEventListener('click', onTimelineToggle);
    timeline.destroy();
    if (query) {
      if (typeof query.removeEventListener === 'function') query.removeEventListener('change', onQueryChange);
      else if (typeof query.removeListener === 'function') query.removeListener(onQueryChange);
    }
    targetAnchor.before(target);
    supportAnchor.before(support);
    artworkAnchor.before(artwork);
    for (const element of [targetAnchor, supportAnchor, artworkAnchor, status, intelPanel, packagePanel, timelineHost]) element.remove();
    operations.classList.remove('cf-command-dock');
    intelligence.classList.remove('cf-intelligence-dock');
    root.classList.remove('cf-command-center', 'cf-production-expanded');
  };

  return { render, destroy };
}
