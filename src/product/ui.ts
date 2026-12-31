import { AIRFRAMES, PROPULSIONS, WARHEADS, GUIDANCES, SIGNATURES } from '@/design/components';
import { deriveWeaponSystem, isDesignError } from '@/design/derive';
import { TICK_HZ } from '@/sim/constants';
import { installationTracked, isTracked } from '@/sim/detection';
import { RECON_COST, AIR_SUPPORT_COST } from '@/sim/tactical';
import { siteSupplyStatus } from '@/sim/supply';
import { quoteProduction } from '@/sim/production';
import { installationProtection, structuralDamage, warheadProfile } from '@/sim/hardening';
import { flightProfile } from '@/sim/flight-profile';
import { availableIndustry, availableStock, queueHasRoom } from './orders';
import { createBuildPanel } from './build-panel';
import { batchCostSummary } from './cost-summary';
import { compactUSD, exactUSD, presentIndustryText } from './currency';
import { commandPackageArt, createCommandCenter } from './command-center';
import type { ComponentBuild, Installation, ReadonlySimState, WeaponSystem } from '@/sim/types';
import type { ProductActions, ProductUI, ProductView } from './types';
import './styles.css';
import './command-center.css';

const icons = {
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M5 7h14M5 17h14"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  cross: '<path d="m6 6 12 12M6 18 18 6"/>',
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 20 4M12 3v2M3 12h2M12 19v2M19 12h2"/>',
  target: '<circle cx="12" cy="12" r="6"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/>',
  build: '<path d="m3 10 9-6 9 6v10H3V10Zm6 10v-6h6v6M7 8V4"/>',
  sound: '<path d="M10 5 5 9H2v6h3l5 4V5Zm4 3a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-1.2.7-1.2 1.3-1.2 2.8m0 2v1"/>',
  home: '<path d="m3 11 9-8 9 8M5 9v12h14V9M9 21v-8h6v8"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="m7 4 14 8-14 8V4Z"/>',
  chevron: '<path d="m8 5 7 7-7 7"/>',
  aircraft: '<path d="m12 2 2 8 8 5v2l-8-2v5l3 2H7l3-2v-5l-8 2v-2l8-5 2-8Z"/>',
  ammo: '<path d="M4 9 7 3l3 6v12H4V9Zm10 0 3-6 3 6v12h-6V9ZM4 16h6m4 0h6"/>',
  supply: '<path d="M7 2h10v9H7V2ZM2 12h9v9H2v-9Zm11 0h9v9h-9v-9M10 2v9m4-9v9M5 12v9m3-9v9m8-9v9m3-9v9"/>',
  tank: '<path d="M4 14h15l3 4-3 3H4l-3-3 3-4Zm3 0V9h9l3 5M10 9V5h5v4M15 7h8"/><circle cx="6" cy="18" r="1"/><circle cx="12" cy="18" r="1"/><circle cx="18" cy="18" r="1"/>',
  flag: '<path d="M5 22V3m0 1c5-4 9 4 15 0v10c-6 4-10-4-15 0"/>',
  factory: '<path d="M3 21V10l6 3V7l6 4V3h5v18H3Zm4-5v2m5-2v2m5-2v2"/>',
  missile: '<path d="m18 3 3 3-8 11-6-6L18 3ZM7 11l-5 1 1 4 4 1m6 0-1 5-4-1-1-4m7-10 3 3M3 21l3-3"/>',
  drone: '<path d="M12 3v18m-9-8 9-4 9 4M7 20l5-3 5 3M3 4v5m18-5v5M1 6h4m14 0h4"/>',
  bolt: '<path d="m14 2-9 12h6l-1 8 9-12h-6l1-8Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 3"/>',
  range: '<path d="M3 17 17 3l4 4L7 21l-4-4Zm4-4 3 3m1-7 3 3m1-7 3 3"/>',
  headquarters: '<path d="M3 12h18v10H3V12Zm9 0V1l8 4-8 3M1 22h22M6 15h2v2H6v-2Zm10 0h2v2h-2v-2M11 22v-4h2v4"/>',
  silo: '<path d="M9 20V7l3-5 3 5v13H9Zm0-7-4 6v3m10-9 4 6v3M2 23h20M9 9h6"/>',
  launcher: '<path d="M2 15h13v-3h4l3 4v4H2v-5Zm2-2 6-10 2 1-6 10m2-1 6-10 2 1-6 10m2-1 6-10 2 1-6 10"/><circle cx="6" cy="22" r="1"/><circle cx="15" cy="22" r="1"/><circle cx="20" cy="22" r="1"/>',
  antenna: '<path d="M3 7q9 18 17 0-9 10-17 0Zm9 6 4-11m-4 11v9m-6 0h12M19 2q4 1 4 5"/>',
} as const;
type IconName = keyof typeof icons;
const icon = (name: IconName, cls = ''): string => `<svg class="cf-icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const esc = (value: string | number): string => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');
const compact = (n: number): string => n >= 1e6 ? `${(n / 1e6).toFixed(1)}m` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : fmt(n);
const time = (seconds: number): string => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
const titleCase = (value: string): string => value.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const systemIcon = (system: WeaponSystem | undefined): IconName => {
  if (!system) return 'target';
  if (system.archetype === 'INTERCEPTOR_SITE') return 'launcher';
  if (system.archetype === 'PROJECTILE') return system.munitionClass === 'DRONE' ? 'drone' : system.munitionClass === 'HYPERSONIC' ? 'bolt' : 'missile';
  if (system.archetype === 'STRUCTURE') return { COMMAND: 'headquarters', RADAR: 'antenna', SILO: 'silo', AIRBASE: 'aircraft', RELOAD_DEPOT: 'supply', FACTORY: 'factory', SAM_SITE: 'launcher', CITY: 'build', PORT: 'build', SHIPYARD: 'build' }[system.installationType] as IconName;
  return 'build';
};
const missileArt = (kind: string): string => `<svg class="cf-package-art" viewBox="0 0 200 70" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">${kind === 'DRONE' ? '<path d="m160 35-35-8-10-17H92l4 16-46 3-16-11H23l5 15H14v4h14l-5 15h11l16-11 46 3-4 16h23l10-17 35-8Z"/><path d="M130 35H25m24-6v12m66-31-3 18m3 32-3-18"/>' : '<path d="m182 35-27-7H45l-20-15H15l7 15H10v14h12L15 57h10l20-15h110l27-7Z"/><path d="M155 28v14M60 28v14m43-14L88 13H70l7 15m26 14L88 57H70l7-15M8 35H1"/>'}<path opacity=".2" stroke-dasharray="2 5" d="M0 35h200M155 4v62"/></svg>`;
const nations = [
  { id: 'USA', name: 'United States', short: 'United States', region: 'North America', color: '#8faabc', mark: 'US' },
  { id: 'RUS', name: 'Russia', short: 'Russia', region: 'Eurasia', color: '#b59b8d', mark: 'RU' },
  { id: 'CHN', name: 'China', short: 'China', region: 'East Asia', color: '#bf8f7f', mark: 'CN' },
  { id: 'FRA', name: 'France', short: 'France', region: 'Western Europe', color: '#b1bfa8', mark: 'FR' },
  { id: 'GBR', name: 'United Kingdom', short: 'United Kingdom', region: 'Northern Europe', color: '#a6a0b8', mark: 'GB' },
  { id: 'IND', name: 'India', short: 'India', region: 'South Asia', color: '#c4b07e', mark: 'IN' },
  { id: 'TUR', name: 'Türkiye', short: 'Türkiye', region: 'Eastern Mediterranean', color: '#c59494', mark: 'TR' },
];
const btn = (action: string, content: string, className = '', value?: string | number): string => `<button type="button" class="${className}" data-action="${action}"${value === undefined ? '' : ` data-value="${esc(value)}"`}>${content}</button>`;
const slotGroups = [
  { key: 'airframe', label: 'Airframe', hint: 'Payload capacity & signature', options: AIRFRAMES },
  { key: 'propulsion', label: 'Propulsion', hint: 'Speed, range & flight profile', options: PROPULSIONS },
  { key: 'warhead', label: 'Warhead', hint: 'Damage & target effectiveness', options: WARHEADS },
  { key: 'guidance', label: 'Guidance', hint: 'Accuracy & navigation', options: GUIDANCES },
  { key: 'signature', label: 'Signature', hint: 'Visibility to enemy radar', options: SIGNATURES },
] as const;

/** Presentation memory contains only the previously observed air-picture state.
 * Eight tracks is a fictional UI grouping threshold, not an inferred enemy plan. */
export function createAirPictureStatus(): (sim: ReadonlySimState | null, observerId: number | null) => { title: string; detail: string } | null {
  let previousSim: ReadonlySimState | null = null;
  let previousObserver: number | null = null;
  let previousTick = -1;
  let hadTracks = false;
  let recoveryUntil = -1;
  return (sim, observerId) => {
    if (sim !== previousSim || observerId !== previousObserver || !sim || sim.tick < previousTick) {
      previousSim = sim;
      previousObserver = observerId;
      hadTracks = false;
      recoveryUntil = -1;
    }
    previousTick = sim?.tick ?? -1;
    if (!sim || observerId === null) return null;
    const tracks = sim.munitions.filter(m => m.active && m.ownerId !== observerId && isTracked(sim, observerId, {
      ownerId: m.ownerId, xFp: m.xFp, yFp: m.yFp, stealthFp: m.stealthFp, altitudeBand: m.altitudeBand, domain: 'AIR',
    })).length;
    if (tracks > 0) {
      hadTracks = true;
      recoveryUntil = -1;
      const ownSites = new Set(sim.installations.filter(site => site.ownerId === observerId && site.type === 'SAM_SITE').map(site => site.id));
      const engagements = sim.engagements.filter(event => event.tick <= sim.tick && event.tick > sim.tick - 4 * TICK_HZ && ownSites.has(event.siteInstallationId)).length;
      return {
        title: tracks >= 8 ? `Coordinated raid · ${tracks} tracks` : `${tracks} hostile ${tracks === 1 ? 'track' : 'tracks'}`,
        detail: engagements > 0 ? `${engagements} defensive ${engagements === 1 ? 'engagement' : 'engagements'} · last 4s` : 'Tracks under observation · protect command and industry',
      };
    }
    if (hadTracks) {
      hadTracks = false;
      recoveryUntil = sim.tick + 8 * TICK_HZ;
    }
    return sim.tick < recoveryUntil ? { title: 'Air picture clear', detail: 'No hostile tracks observed · assess damage and resupply' } : null;
  };
}

export function createProductUI(root: HTMLElement, actions: ProductActions): ProductUI {
  root.classList.add('cf-root');
  root.innerHTML = `
    <div class="cf-map" id="cf-map-host" aria-label="Interactive strategic world map"></div>
    <div class="cf-map-shade"></div>
    <header class="cf-header">
      <a class="cf-brand" href="#" data-action="menu" aria-label="Counterforce menu">${icon('globe')}<span>COUNTERFORCE<small>STRATEGIC COMMAND</small></span></a>
      <div class="cf-header-game" data-game><span class="cf-national-mark" id="cf-nation-mark">FR</span><span class="cf-nation" id="cf-header-nation">France</span><i></i><div class="cf-resource"><span>Budget · USD</span><strong id="cf-industry">—</strong><small id="cf-income"></small></div><div class="cf-resource"><span>Manpower</span><strong id="cf-manpower">—</strong></div><div class="cf-resource cf-territory"><span>Territory</span><strong id="cf-territory">—</strong></div></div>
      <div class="cf-header-end"><span class="cf-menu-meta" data-menu>COMMAND THE MAP. CHANGE THE BALANCE.</span><div class="cf-clock" data-game><span id="cf-live-indicator" class="cf-live-dot"></span><span id="cf-clock">00:00</span></div>${btn('sound', icon('sound'), 'cf-icon-button', undefined)}${btn('help', icon('help'), 'cf-icon-button')}</div>
    </header>
    <section class="cf-menu" id="cf-menu" aria-label="New operation">
      <div class="cf-menu-intro"><span class="cf-eyebrow"><span class="cf-live-dot"></span> A WORLD IN THE BALANCE</span><h1>Every defense<br>has a <em>breaking point.</em></h1><p>Find it. Overwhelm it. Control the sky.</p><div class="cf-mode-grid" aria-label="Game mode"><button type="button" data-action="mode" data-value="operation" class="cf-mode-card">${icon('target')}<span><strong>Operation</strong><small>Break the defense. Eliminate two headquarters.</small><i>8 MIN · TACTICAL CAMPAIGN</i></span><b>01</b></button></div>
      </div>
      <div class="cf-deploy-panel"><div class="cf-section-heading"><div><span class="cf-eyebrow">NEW OPERATION</span><h2>Choose your command</h2></div><span class="cf-secondary">Single player · 7 nations</span></div><div class="cf-nation-grid">${nations.map(n => `<button type="button" data-action="nation" data-value="${n.id}" class="cf-nation-card" style="--nation-color:${n.color}"><span class="cf-country-code">${n.mark}</span><span class="cf-country-name">${n.short}</span><span class="cf-country-region">${n.region}</span><span class="cf-country-check">✓</span></button>`).join('')}</div><div class="cf-deploy-footer"><div class="cf-difficulty"><label for="cf-difficulty">Operation intensity</label><select id="cf-difficulty" data-action="difficulty"><option value="standard">Standard</option><option value="relaxed">Relaxed</option></select><span id="cf-difficulty-hint">Adaptive opponents. Every decision counts.</span></div><button type="button" id="start-btn" data-action="start" class="cf-primary cf-deploy-button"><span>Begin operation</span>${icon('arrow')}</button></div></div>
      <div class="cf-menu-bottom"><span>A modern strategy game</span><span>Scroll to explore the world · Drag to pan</span><span>COUNTERFORCE / 01</span></div>
    </section>
    <main class="cf-game" id="cf-game" hidden>
      <aside class="cf-left-dock"><section class="cf-panel cf-objective-panel"><div class="cf-panel-cap"><span class="cf-eyebrow">MISSION</span></div><h2 id="cf-objective-title"></h2><p id="cf-objective-detail"></p><div class="cf-progress"><span id="cf-objective-progress"></span></div><details class="cf-mission-details"><summary>Mission priorities <span id="cf-priority-count"></span></summary><div id="cf-objective-checklist" class="cf-checklist"></div></details></section><section class="cf-panel cf-feed-panel"><p id="cf-latest-notice" class="cf-latest-notice" aria-live="polite"></p><details class="cf-feed-history"><summary>Recent activity</summary><div id="cf-feed" class="cf-feed" aria-relevant="additions"></div></details></section></aside>
      <div class="cf-map-caption"><span class="cf-eyebrow">OPERATIONAL THEATRE</span><span id="cf-theatre-caption">Political control</span><div id="cf-mobile-operation" class="cf-mobile-operation"></div></div>
      <div class="cf-map-tools">${btn('zoom-in', '+', 'cf-icon-button')}${btn('zoom-out', '−', 'cf-icon-button')}${btn('home', icon('home'), 'cf-icon-button')}</div>
      <div id="cf-threat" class="cf-threat" hidden></div><div id="cf-placement" class="cf-placement" hidden></div>
      <aside class="cf-right-dock cf-panel"><button type="button" class="cf-console-collapse" data-local="collapse-console" aria-expanded="true" aria-controls="cf-console-content"><span>Command console</span><span class="cf-collapse-label">Minimize</span>${icon('chevron')}</button><div class="cf-console-heading"><div><h2>Orders</h2></div>${icon('target')}</div><div class="cf-tabs" role="tablist" aria-label="Command panels">${btn('tab', `${icon('missile')}Strike`, 'cf-tab', 'strike')}${btn('tab', `${icon('build')}Build<span id="cf-build-badge" class="cf-build-badge" hidden></span>`, 'cf-tab', 'build')}${btn('tab', `${icon('radar')}Intel`, 'cf-tab', 'intel')}</div><div id="cf-console-content" class="cf-console-scroll">
        <section id="cf-strike-tab" role="tabpanel"><div id="cf-selected-target"></div><div id="cf-friendly-support"></div><div id="cf-strike-controls"><div class="cf-field"><label for="cf-weapon">Strike package</label><select id="cf-weapon" data-action="weapon"></select></div><details class="cf-mobile-reference"><summary>Equipment reference</summary><div id="cf-package-visual" class="cf-package-visual"></div></details><div id="cf-weapon-stats" class="cf-weapon-stats"></div><div class="cf-field"><div class="cf-field-heading"><label>Salvo size</label><span id="cf-stock"></span></div><div class="cf-segmented">${[1, 5, 10, 20].map(q => btn('quantity', String(q), '', q)).join('')}</div></div><div id="cf-order-preview" class="cf-order-preview"></div><button type="button" data-action="launch" id="cf-launch" class="cf-primary cf-launch">${icon('arrow')}<span>Authorize strike</span><kbd>L</kbd></button><p id="cf-launch-reason" class="cf-launch-reason"></p></div><button type="button" class="cf-designer-link" data-action="designer"><span>${icon('build')}Missile designer</span>${icon('chevron')}</button><details class="cf-known-targets"><summary>Known targets <span id="cf-target-count"></span></summary><div id="cf-target-list" class="cf-target-list"></div></details></section>
        <section id="cf-ground-tab" role="tabpanel" hidden><div class="cf-ground-hero">${icon('tank')}<span class="cf-eyebrow">LAND OPERATIONS</span><h3>Move the front.</h3><p id="cf-ground-intro"></p></div><div id="cf-ground-status" class="cf-ground-status"></div><button type="button" data-action="ground-target" id="cf-ground-target" class="cf-secondary-button cf-wide">${icon('flag')} Select objective on map</button><div id="cf-ground-cost" class="cf-ground-cost"></div><button type="button" data-action="ground-launch" id="cf-ground-launch" class="cf-primary cf-wide">${icon('tank')} Launch offensive</button><button type="button" data-action="ground-stop" id="cf-ground-stop" class="cf-stop-button cf-wide">${icon('pause')} Halt offensive</button><p id="cf-ground-reason" class="cf-launch-reason"></p><div class="cf-ground-flow"><span>${icon('flag')}Choose</span>${icon('chevron')}<span>${icon('tank')}Advance</span>${icon('chevron')}<span>${icon('globe')}Capture</span></div><div class="cf-intel-note">${icon('shield')}<p>Open a route with strikes and air support. Troops cross connected land; an overseas target needs a land route.</p></div></section>
        <section id="cf-build-tab" role="tabpanel" hidden><div id="cf-production-queue" class="cf-production-queue"></div><nav class="cf-build-jumps" aria-label="Build categories"><button type="button" data-local="build-jump" data-value="cf-installations-heading">${icon('build')}Installations</button><button type="button" data-local="build-jump" data-value="cf-sam-supply">${icon('ammo')}SAM ammo</button><button type="button" data-local="build-jump" data-value="cf-munitions-heading">${icon('missile')}Munitions</button></nav><div class="cf-subsection-head" id="cf-installations-heading"><h3>Installations</h3><span>Queue → Place</span></div><div id="cf-structure-list"></div><div id="cf-sam-supply" class="cf-sam-supply"></div><div class="cf-subsection-head" id="cf-munitions-heading"><h3>Munitions</h3><span id="cf-production-quantity"></span></div><div class="cf-field"><label>Production quantity</label><div class="cf-segmented">${[1, 5, 10, 20].map(q => btn('quantity', String(q), '', q)).join('')}</div></div><div id="cf-production-list"></div></section>
        <section id="cf-intel-tab" role="tabpanel" hidden><div class="cf-section-intro"><h3>See the opening</h3><p>Reveal enemy installations and assess the defense before committing weapons.</p></div><div class="cf-support-card">${icon('radar')}<h3>Reconnaissance sweep</h3><p>Identify installations near your operational theatre.</p><button type="button" data-action="recon" id="cf-recon" class="cf-secondary-button">Launch recon · ${exactUSD(RECON_COST)}</button><span id="cf-recon-status" class="cf-secondary"></span></div><div class="cf-support-card">${icon('aircraft')}<h3>Air support</h3><p>Send a strike aircraft through a cleared corridor. Enemy defenses can intercept it; if it gets through, it hits everything in a wide radius.</p><button type="button" data-action="air" id="cf-air" class="cf-secondary-button">Commit aircraft · ${exactUSD(AIR_SUPPORT_COST)}</button><span id="cf-air-status" class="cf-secondary"></span></div><div class="cf-intel-note">${icon('shield')}<p>Destroy radar to weaken detection. Drain a SAM magazine to open a strike corridor. Target reload depots to keep it open.</p></div></section>
      </div></aside>
      <footer class="cf-bottom-bar"><div class="cf-speed-control">${btn('pause', icon('pause'), 'cf-icon-button')}${[1, 2, 3].map(s => btn('speed', `${s}×`, 'cf-speed', s)).join('')}</div><span class="cf-toolbar-divider"></span><div class="cf-layer-control" aria-label="Map overlay">${btn('layer', `${icon('globe')}<span>Political</span>`, '', 'political')}${btn('layer', `${icon('shield')}<span>Air defense</span>`, '', 'defense')}${btn('layer', `${icon('radar')}<span>Radar</span>`, '', 'radar')}</div><div class="cf-visual-legend" aria-label="Map symbols">${([['headquarters', 'Headquarters'], ['launcher', 'SAM defense'], ['antenna', 'Radar'], ['supply', 'Reload depot'], ['factory', 'Industry'], ['silo', 'Missile silo']] as [IconName, string][]).map(([name, label]) => `<span tabindex="0" title="${label}" aria-label="${label}">${icon(name)}</span>`).join('')}</div></footer>
    </main>
    <section id="cf-designer" class="cf-overlay" hidden><div class="cf-designer-modal" role="dialog" aria-modal="true" aria-labelledby="cf-designer-title"><header class="cf-modal-header"><div><span class="cf-eyebrow">RESEARCH & DEVELOPMENT</span><h2 id="cf-designer-title">Missile designer</h2></div>${btn('designer', icon('cross'), 'cf-icon-button')}</header><p class="cf-modal-intro">Build for the defense you need to defeat. Each component changes the balance.</p><div class="cf-designer-layout"><div class="cf-component-slots">${slotGroups.map((slot, i) => `<div class="cf-component"><span class="cf-component-number">0${i + 1}</span><div><label for="cf-slot-${slot.key}">${slot.label}</label><small>${slot.hint}</small><select id="cf-slot-${slot.key}" data-slot="${slot.key}">${slot.options.map(o => `<option value="${o.id}">${o.label}</option>`).join('')}</select><p id="cf-slot-desc-${slot.key}"></p></div></div>`).join('')}</div><aside class="cf-design-summary"><div class="cf-missile-drawing" aria-hidden="true"><svg viewBox="0 0 120 370"><path d="m60 12 15 52v210H45V64L60 12Z"/><path d="M45 137 15 211v21l30-22m30-73 30 74v21l-30-22M45 246l-18 53v16l18-17m30-52 18 53v16l-18-17M50 274v29h20v-29M54 304v27m12-27v27M45 79h30M45 115h30M45 239h30"/><path class="cf-drawing-guide" d="M5 65h110M5 274h110M60 0v355"/></svg><span>CONFIGURATION / LIVE</span></div><div id="cf-design-stats"></div><div id="cf-design-error" class="cf-design-error" role="status"></div><div class="cf-field"><label for="cf-design-quantity">Production quantity</label><select id="cf-design-quantity" data-action="quantity">${[1, 5, 10, 20].map(q => `<option value="${q}">${q} ${q === 1 ? 'missile' : 'missiles'}</option>`).join('')}</select></div><button type="button" data-action="commit-design" id="cf-commit-design" class="cf-primary">Queue production ${icon('arrow')}</button><p class="cf-secondary cf-design-cost" id="cf-design-cost"></p></aside></div></div></section>
    <section id="cf-help" class="cf-overlay" hidden><div class="cf-help-modal" role="dialog" aria-modal="true" aria-labelledby="cf-help-title"><header class="cf-modal-header"><div><span class="cf-eyebrow">FIELD MANUAL</span><h2 id="cf-help-title">The art of the opening</h2></div>${btn('help', icon('cross'), 'cf-icon-button')}</header><div class="cf-help-steps"><article><span>01</span><div><h3>Read the defense</h3><p>Use Intel to reveal targets. Select an enemy installation on the map or in your known-target list. Air defense and Radar overlays show coverage.</p></div></article><article><span>02</span><div><h3>Make a corridor</h3><p>Cheap drones consume finite interceptors. Watch the magazine marks fall, then send precision weapons through the opening. A reload depot can close it again.</p></div></article><article><span>03</span><div><h3>Reach enemy command</h3><p>Destroy both enemy headquarters within eight minutes while protecting your own. Build factories, clear a corridor, and put your heaviest missiles through it before the depots refill the gap.</p></div></article></div><div class="cf-help-keys"><span><kbd>Space</kbd> Pause</span><span><kbd>D</kbd> Missile designer</span><span><kbd>R</kbd> Reconnaissance</span><span><kbd>A</kbd> Air support</span><span><kbd>L</kbd> Launch strike</span><span><kbd>Esc</kbd> Close / cancel</span><span><kbd>+</kbd><kbd>−</kbd> Zoom</span><span><kbd>H</kbd> Home theatre</span><span><kbd>F</kbd> Fullscreen</span></div><p class="cf-help-victory">Operation objective: destroy two enemy headquarters before 08:00. Your headquarters must survive. Factories fund the operation; territory alone does not win it.</p><details class="cf-audio-settings"><summary>Audio &amp; credits</summary><label class="cf-music-switch"><input id="cf-music-toggle" type="checkbox" checked>Background music</label><label class="cf-music-level" for="cf-music-volume">Music volume<input id="cf-music-volume" type="range" min="0" max="60" step="1" value="16" aria-label="Music volume"></label><p>“Intervention” by Scott Buckley — released under CC BY 4.0. <a href="https://www.scottbuckley.com.au" target="_blank" rel="noopener noreferrer">www.scottbuckley.com.au</a>. <a href="assets/audio/CREDITS.md" target="_blank" rel="noopener noreferrer">Music credits</a>.</p><p>The header sound control mutes both effects and music.</p></details><p class="cf-secondary">USD amounts are fictional game prices; time and funding are compressed for play.</p></div></section>
    <section id="cf-result" class="cf-overlay cf-result-overlay" hidden><div class="cf-result-modal"><span class="cf-eyebrow" id="cf-result-kicker">OPERATION COMPLETE</span><h1 id="cf-result-title"></h1><p id="cf-result-detail"></p><div id="cf-result-metrics" class="cf-result-metrics"></div><div class="cf-result-actions">${btn('restart', `New operation ${icon('arrow')}`, 'cf-primary')}${btn('menu', 'Change command', 'cf-secondary-button')}</div></div></section>
  `;
  let current: ProductView | null = null;
  let overlayBefore = '';
  let focusBeforeOverlay: HTMLElement | null = null;
  const airPicture = createAirPictureStatus();
  const node = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const result = root.querySelector<T>(`#${id}`);
    if (!result) throw new Error(`Missing product UI element: ${id}`);
    return result;
  };
  const mapHost = node('cf-map-host');
  const batchQuote = document.createElement('section'); batchQuote.id = 'cf-strike-batch-cost'; batchQuote.className = 'cf-batch-quote';
  node('cf-order-preview').before(batchQuote);
  const targetEffect = document.createElement('div'); targetEffect.id = 'cf-target-effect'; targetEffect.className = 'cf-target-effect';
  node('cf-order-preview').after(targetEffect);
  const flightInfo = document.createElement('details'); flightInfo.className = 'cf-flight-info';
  flightInfo.innerHTML = '<summary>Technical profile <span id="cf-flight-profile"></span></summary><p id="cf-flight-description"></p><p id="cf-warhead-description"></p>';
  node('cf-launch-reason').after(flightInfo);
  const designCapability = document.createElement('p'); designCapability.id = 'cf-design-capability'; designCapability.className = 'cf-secondary cf-design-capability';
  node('cf-design-stats').after(designCapability);
  // Keep the price above the quantity selector: it remains visible when a short modal scrolls
  // that selector into view, rather than hiding the cost beneath the purchase button.
  node('cf-design-quantity').closest('.cf-field')!.before(node('cf-design-cost'));
  const buildPanel = createBuildPanel(root);
  const commandCenter = createCommandCenter(root);
  root.querySelector<HTMLElement>('.cf-help-steps')!.id = 'cf-help-steps';
  root.querySelector<HTMLElement>('.cf-help-victory')!.id = 'cf-help-victory';
  const setText = (id: string, value: string): void => { const el = node(id); if (el.textContent !== value) el.textContent = value; };
  const setHtml = (id: string, value: string): void => {
    const el = node(id);
    if (el.dataset.html === value) return;
    const active = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement : null;
    const action = active?.dataset.action;
    const actionValue = active?.dataset.value;
    const disclosures = new Map([...el.querySelectorAll<HTMLDetailsElement>('details[data-disclosure]')].map(detail => [detail.dataset.disclosure, detail.open]));
    el.innerHTML = value;
    el.dataset.html = value;
    el.querySelectorAll<HTMLDetailsElement>('details[data-disclosure]').forEach(detail => { detail.open = disclosures.get(detail.dataset.disclosure) ?? detail.open; });
    if (action) el.querySelector<HTMLElement>(`[data-action="${CSS.escape(action)}"]${actionValue === undefined ? '' : `[data-value="${CSS.escape(actionValue)}"]`}`)?.focus({ preventScroll: true });
  };
  const setValue = (id: string, value: string): void => { const input = node<HTMLInputElement | HTMLSelectElement>(id); if (document.activeElement !== input && input.value !== value) input.value = value; };
  const setDisabled = (id: string, value: boolean): void => { node<HTMLButtonElement>(id).disabled = value; };
  const selectAction = (action: string, value: string | number): void => root.querySelectorAll<HTMLButtonElement>(`button[data-action="${action}"]`).forEach(el => {
    const active = el.dataset.value === String(value);
    el.classList.toggle('is-active', active);
    el.setAttribute(action === 'tab' ? 'aria-selected' : 'aria-pressed', String(active));
    if (action === 'tab') el.setAttribute('role', 'tab');
  });
  const getSystem = (view: ProductView, id: string): WeaponSystem | undefined => view.sim?.designs.get(id) ?? view.sim?.arsenal.get(id);
  const systemName = (view: ProductView, site: Installation): string => getSystem(view, site.weaponId)?.displayName ?? titleCase(site.type);

  function render(view: ProductView): void {
    current = view;
    const inGame = view.screen !== 'menu';
    root.dataset.screen = view.screen;
    root.dataset.mode = view.mode;
    node('cf-menu').hidden = inGame;
    node('cf-game').hidden = !inGame;
    node('cf-result').hidden = view.screen !== 'result';
    node('cf-designer').hidden = !view.showDesigner;
    node('cf-help').hidden = !view.showHelp;
    root.querySelectorAll<HTMLElement>('[data-game]').forEach(el => { el.hidden = !inGame; });
    root.querySelectorAll<HTMLElement>('[data-menu]').forEach(el => { el.hidden = inGame; });
    selectAction('nation', view.nationId);
    selectAction('mode', view.mode);
    selectAction('tab', view.activeTab);
    selectAction('quantity', view.quantity);
    selectAction('speed', view.speed);
    selectAction('layer', view.mapLayer);
    setValue('cf-difficulty', view.difficulty);
    setText('cf-difficulty-hint', view.difficulty === 'relaxed' ? 'More room to learn. A measured pace.' : 'Adaptive opponents. Every decision counts.');
    const start = node<HTMLButtonElement>('start-btn');
    start.disabled = view.loading;
    start.querySelector('span')!.textContent = view.loading ? 'Preparing world…' : view.mode === 'sovereignty' ? 'Begin sovereignty' : 'Begin operation';
    setHtml('cf-help-steps', `<article><span>${icon('radar')}</span><div><h3>Find the opening</h3><p>Recon reveals defenses. Select an icon to inspect health, ammunition, and firing solutions.</p></div></article><article><span>${icon('ammo')}</span><div><h3>Keep the magazines fed</h3><p>Build SAM ammunition, then let nearby depots move reserve rounds into your sites. Cheap drone waves can exhaust an enemy magazine.</p></div></article><article><span>${icon(view.mode === 'sovereignty' ? 'tank' : 'target')}</span><div><h3>${view.mode === 'sovereignty' ? 'Order the offensive' : 'Reach enemy command'}</h3><p>${view.mode === 'sovereignty' ? 'Country borders stay fixed until ground troops advance. Pick a land objective in Ground, launch an offensive, and use the commitment slider to set its tempo.' : 'Clear strike corridors and destroy both enemy headquarters before eight minutes. Keep your own headquarters standing.'}</p></div></article>`);
    setText('cf-help-victory', (view.mode === 'sovereignty' ? `Sovereignty: disable both rival headquarters, or lead territorial gains at 30:00. Each offensive costs ${exactUSD(180)} to mobilize and runs for 45 seconds; each captured cell also spends troops and budget.` : 'Operation: destroy two enemy headquarters before 08:00 and protect your own. Depot supply spends reserve ammunition: one round per site every 9 seconds within 340 km.') + ' Headquarters model buried cores: use penetrating missiles after suppressing defenses. Drones and ordinary blast cannot damage the core.');
    root.querySelector<HTMLButtonElement>('[data-action="sound"]')?.setAttribute('aria-label', view.sound ? 'Mute sound' : 'Enable sound');
    root.querySelector<HTMLButtonElement>('[data-action="sound"]')?.setAttribute('aria-pressed', String(view.sound));
    root.querySelectorAll<HTMLButtonElement>('[data-action="help"]').forEach(b => b.setAttribute('aria-label', b.closest('#cf-help') ? 'Close field manual' : 'Field manual'));
    root.querySelector<HTMLButtonElement>('[data-action="zoom-in"]')?.setAttribute('aria-label', 'Zoom in');
    root.querySelector<HTMLButtonElement>('[data-action="zoom-out"]')?.setAttribute('aria-label', 'Zoom out');
    root.querySelector<HTMLButtonElement>('[data-action="home"]')?.setAttribute('aria-label', 'Return to your theatre');
    setText('cf-header-nation', view.nationName);
    setText('cf-nation-mark', nations.find(n => n.id === view.nationId)?.mark ?? view.nationId.slice(0, 2));
    const sim = view.sim;
    const player = sim?.players.find(p => p.isHuman);
    const airStatus = airPicture(view.screen === 'game' ? sim : null, player?.id ?? null);
    node('cf-threat').hidden = !airStatus;
    if (airStatus) setHtml('cf-threat', `${icon('shield')}<div><strong>${esc(airStatus.title)}</strong><span>${esc(airStatus.detail)}</span></div>`);
    if (sim && player) {
      const unreservedIndustry = availableIndustry(sim);
      const canQueue = queueHasRoom(sim);
      setText('cf-industry', compactUSD(player.industry));
      node('cf-industry').title = `${exactUSD(player.industry)} balance · ${exactUSD(unreservedIndustry)} unreserved after pending orders`;
      setText('cf-income', `+${exactUSD(player.industryPerTick * TICK_HZ)}/s`);
      setText('cf-manpower', compact(player.manpower));
      setText('cf-territory', `${compact(player.cells.size)} cells`);
      setText('cf-clock', time(sim.tick / TICK_HZ));
      setHtml('cf-mobile-operation', `<strong>${time(sim.tick / TICK_HZ)} <span>/ ${time(sim.config.matchTickCap / TICK_HZ)}</span></strong><p>${esc(view.objective.detail)}</p>`);
      node('cf-live-indicator').classList.toggle('is-paused', view.paused);
      const pause = root.querySelector<HTMLButtonElement>('[data-action="pause"]');
      if (pause && pause.dataset.paused !== String(view.paused)) { pause.innerHTML = icon(view.paused ? 'play' : 'pause'); pause.dataset.paused = String(view.paused); pause.setAttribute('aria-label', view.paused ? 'Resume simulation' : 'Pause simulation'); }
      setText('cf-objective-title', view.objective.title);
      setText('cf-objective-detail', view.objective.detail);
      setText('cf-priority-count', `${view.objective.checklist.filter(item => item.done).length}/${view.objective.checklist.length}`);
      node('cf-objective-progress').style.width = `${Math.max(0, Math.min(100, view.objective.progress * 100))}%`;
      setHtml('cf-objective-checklist', view.objective.checklist.map(item => `<div class="${item.done ? 'is-done' : ''}"><span>${item.done ? '✓' : ''}</span>${esc(item.text)}</div>`).join(''));
      setHtml('cf-feed', view.notices.slice(0, 6).map(notice => `<div class="cf-feed-item cf-tone-${notice.tone}"><span class="cf-feed-dot"></span><p>${esc(notice.text)}</p></div>`).join('') || '<p class="cf-empty">Command link established.<br>Awaiting your orders.</p>');
      setText('cf-latest-notice', view.notices[0]?.text ?? 'Command link established. Awaiting orders.');
      node('cf-latest-notice').classList.toggle('cf-amber', view.notices[0]?.tone === 'warning');
      setText('cf-theatre-caption', { political: 'Political control', defense: 'Air defense coverage', radar: 'Detection coverage' }[view.mapLayer]);
      for (const tab of ['strike', 'build', 'intel']) node(`cf-${tab}-tab`).hidden = view.activeTab !== tab;
      const target = view.selected;
      const friendlyTarget = target?.ownerId === player.id;
      node('cf-strike-controls').hidden = friendlyTarget;
      node('cf-friendly-support').hidden = !friendlyTarget;
      if (target) {
        const system = getSystem(view, target.weaponId);
        const owner = sim.players.find(p => p.id === target.ownerId);
        const stale = target.ownerId !== player.id && !installationTracked(sim, player.id, target);
        const capacity = system?.archetype === 'INTERCEPTOR_SITE' ? system.interceptors : 0;
        const magazine = capacity > 0 ? `<div class="cf-magazine-heading"><span>${stale ? 'Last observed magazine' : 'Interceptor magazine'}</span><strong>${target.interceptors}<span> / ${capacity}</span></strong></div><div class="cf-magazine" aria-label="${stale ? 'Last known: ' : ''}${target.interceptors} of ${capacity} interceptors">${Array.from({ length: Math.min(capacity, 60) }, (_, i) => `<i class="${i < target.interceptors ? 'is-loaded' : ''}"></i>`).join('')}</div>` : '';
        setHtml('cf-selected-target', `<div class="cf-target-heading"><span class="cf-eyebrow">${friendlyTarget ? 'YOUR INSTALLATION' : 'SELECTED TARGET'}</span><span class="cf-target-kind ${friendlyTarget ? 'is-friendly' : ''}">${esc(owner?.nationId ?? 'Unknown')}</span></div><div class="cf-target-title">${icon(systemIcon(system))}<div><h3>${esc(systemName(view, target))}</h3><span>${esc(titleCase(target.type))}${target.hp <= 0 ? ' · Destroyed' : ''}</span></div></div>${stale ? '<p class="cf-last-known">Last known · recon to refresh</p>' : ''}<div class="cf-health ${friendlyTarget ? 'is-friendly' : ''}"><span style="width:${Math.max(0, target.hp / target.maxHp * 100)}%"></span></div><div class="cf-health-caption"><span>${stale ? 'Last observed integrity' : 'Structural integrity'}</span><span>${fmt(target.hp)} / ${fmt(target.maxHp)}</span></div>${magazine}`);
        if (friendlyTarget && target.type === 'SAM_SITE') {
          const supply = siteSupplyStatus(sim, target);
          setHtml('cf-friendly-support', `<div class="cf-site-supply"><div>${icon('supply')}<strong>${esc(supply.status)}</strong></div><div class="cf-supply-facts"><span>${icon('ammo')}${view.sam.reserve} reserve</span><span>${icon('clock')}${supply.covered && target.interceptors < capacity && view.sam.reserve > 0 ? `Reload window in ${supply.secondsToReload}s` : supply.covered ? 'Depot connected' : 'Depot required'}</span></div>${btn('tab', `${icon('ammo')} Ammunition · view batch prices`, 'cf-secondary-button cf-wide', 'build')}</div>`);
        } else if (friendlyTarget) setHtml('cf-friendly-support', `<div class="cf-site-supply"><div>${icon(systemIcon(system))}<strong>${target.hp > 0 ? 'Operational' : 'Offline'}</strong></div>${btn('tab', `${icon('build')} Manage production`, 'cf-secondary-button cf-wide', 'build')}</div>`);
      } else {
        const headquarters = view.knownInstallations.filter(site => site.ownerId !== player.id && site.type === 'COMMAND' && site.hp > 0);
        setHtml('cf-selected-target', `<div class="cf-no-target">${icon('target')}<h3>Select a target</h3><p>Click a map icon or choose an objective.</p>${headquarters.length ? `<div class="cf-quick-targets">${headquarters.map((site, index) => `<button type="button" data-action="select-target" data-value="${site.id}">${icon('headquarters')}<span>Enemy headquarters ${index + 1}</span>${icon('chevron')}</button>`).join('')}</div>` : '<p>Use Intel to reveal targets.</p>'}</div>`);
      }
      const projectiles = [...sim.arsenal.values(), ...sim.designs.values()].filter(s => s.archetype === 'PROJECTILE' && s.id !== 'air_support');
      setHtml('cf-weapon', projectiles.map(s => `<option value="${esc(s.id)}">${esc(s.displayName)}</option>`).join(''));
      setValue('cf-weapon', view.selectedWeapon?.id ?? '');
      const weapon = view.selectedWeapon;
      const weaponQuote = weapon ? quoteProduction(sim, player.id, weapon, view.quantity) : null;
      flightInfo.hidden = !weapon;
      if (weapon) {
        const profile = flightProfile(weapon.munitionClass);
        setText('cf-flight-profile', profile.label);
        setText('cf-flight-description', profile.description);
        setText('cf-warhead-description', warheadProfile(weapon).description);
      }
      if (weaponQuote) {
        const cost = batchCostSummary(weaponQuote, view.quantity, unreservedIndustry);
        setHtml('cf-strike-batch-cost', `<span class="cf-eyebrow">REPLACEMENT · ${view.quantity}×</span><strong>${exactUSD(weaponQuote.totalCost)}</strong><span>${esc(cost.budget)}</span><details data-disclosure="batch-cost"><summary>Cost breakdown</summary><small>${esc(cost.breakdown)}</small><small>Launching uses existing stock. Produce replacements in Build.</small></details>`);
        node('cf-strike-batch-cost').classList.toggle('is-unaffordable', !cost.affordable);
      } else setHtml('cf-strike-batch-cost', '');
      if (target && weapon && !friendlyTarget) {
        const protection = installationProtection(sim, target), effect = warheadProfile(weapon);
        const perHit = structuralDamage(sim, weapon, target);
        setHtml('cf-target-effect', `<div>${icon('shield')}<strong>${perHit === 0 ? 'No effect on command core' : `${perHit} damage per direct hit`}</strong></div>${perHit === 0 ? '<p class="cf-amber">Select a penetrating payload to damage this target.</p>' : '<small>Before interception and accuracy.</small>'}<details data-disclosure="target-protection"><summary>Target protection &amp; payload</summary><p><strong>${esc(protection.label)}</strong> · ${esc(effect.label)}</p><p>${esc(protection.description)}</p>${perHit === 0 ? '<p>Drones can still draw SAM fire.</p>' : '<p>This is a per-hit estimate, not a guaranteed salvo result.</p>'}</details>`);
      } else setHtml('cf-target-effect', '');
      node('cf-target-effect').hidden = !target || !weapon || friendlyTarget;
      setHtml('cf-package-visual', weapon ? `${commandPackageArt(weapon) ?? missileArt(weapon.munitionClass)}<span>${esc(titleCase(weapon.munitionClass))}</span>` : '');
      setHtml('cf-weapon-stats', weapon ? `<span title="Weapon range">${icon('range')}${fmt(weapon.rangeKm)} km</span><span title="Warhead damage">${icon('bolt')}${fmt(weapon.damageHp)} damage</span><span title="Available stock">${icon('supply')}${availableStock(sim, weapon.id)} ready</span>` : '<span>No weapon selected</span>');
      const stock = availableStock(sim, weapon?.id ?? '');
      setText('cf-stock', `${stock} in stock`);
      node('cf-stock').title = `${stock} in stock · ${exactUSD(unreservedIndustry)} available to manufacture replacements`;
      const preview = view.preview;
      node('cf-order-preview').hidden = !target;
      const origins = preview?.launchers.length ?? 0;
      setHtml('cf-order-preview', target && preview ? `<div><span>Distance</span><strong>${fmt(preview.distanceKm)} km</strong></div><div><span>Flight time</span><strong>${fmt(preview.flightSeconds)} sec</strong></div><div><span>Launch origins</span><strong class="${origins > 1 ? 'cf-sage' : ''}">${origins ? `${origins} ${origins === 1 ? 'battery' : 'batteries'}` : 'No ready battery'}</strong></div><div><span>Defensive sites</span><strong class="${preview.defenses.length ? 'cf-amber' : 'cf-sage'}">${preview.defenses.length ? preview.defenses.length + ' in corridor' : 'Clear corridor'}</strong></div>` : '<p class="cf-empty">A firing solution appears when you select a target.</p>');
      setDisabled('cf-launch', !preview?.valid || !target || target.hp <= 0 || stock < view.quantity);
      setText('cf-launch-reason', preview?.valid && stock >= view.quantity ? `${view.quantity} ${view.quantity === 1 ? 'weapon' : 'weapons'} ready across ${origins} ${origins === 1 ? 'battery' : 'batteries'}` : stock < view.quantity ? 'Wait for battery loading or reduce the salvo.' : preview?.reason || 'Select a target to calculate a firing solution.');
      const known = view.knownInstallations.filter(i => i.ownerId !== player.id && i.hp > 0);
      setText('cf-target-count', `${known.length} identified`);
      setHtml('cf-target-list', known.map(site => `<button type="button" class="cf-target-row ${target?.id === site.id ? 'is-active' : ''}" data-action="select-target" data-value="${site.id}">${icon(systemIcon(getSystem(view, site.weaponId)))}<span><strong>${esc(systemName(view, site))}</strong><small>${esc(titleCase(site.type))} · ${fmt(site.hp)} HP${installationTracked(sim, player.id, site) ? '' : ' · Last known'}</small></span>${icon('chevron')}</button>`).join('') || '<p class="cf-empty">No targets identified.<br>Launch a reconnaissance sweep in Intel.</p>');
      setText('cf-production-quantity', `${view.quantity} per order`);
      const ammo = sim.arsenal.get('sam_interceptor');
      const ammoButtons = [10, 20].map(q => {
        const quote = ammo ? quoteProduction(sim, player.id, ammo, q) : null;
        const cost = quote ? batchCostSummary(quote, q, unreservedIndustry) : null;
        return `<button type="button" class="cf-secondary-button" data-action="produce-ammo" data-value="${q}" ${!canQueue || !quote?.valid || !cost?.affordable ? 'disabled' : ''}>${icon('ammo')}+${q}<small>${quote ? exactUSD(quote.totalCost) : '—'} total</small><small>${cost ? esc(cost.budget) : 'Unavailable'}</small></button>`;
      }).join('');
      setHtml('cf-sam-supply', `<div class="cf-supply-heading">${icon('ammo')}<div><span class="cf-eyebrow">AIR DEFENSE LOGISTICS</span><h3>SAM ammunition</h3></div><span class="cf-supply-badge">${view.sam.coveredSites}/${view.sam.totalSites} supplied</span></div><div class="cf-supply-numbers"><div><strong>${view.sam.reserve}</strong><span>Reserve</span></div><div><strong>${view.sam.queued}</strong><span>In production</span></div><div><strong>${view.sam.loaded}<small>/${view.sam.capacity}</small></strong><span>Loaded</span></div></div><div class="cf-ammo-actions">${ammoButtons}</div><div class="cf-supply-route"><span>${icon('factory')}Produce</span>${icon('chevron')}<span>${icon('supply')}Depot</span>${icon('chevron')}<span>${icon('shield')}SAM</span></div><p>Depots move 1 reserve round per site every 9s within 340 km. Orders share munition capacity; total includes any overload.</p>`);
      buildPanel.render(view);
      const groundPending = sim.pendingCommands.some(c => c.playerId === player.id && c.kind === 'GROUND_OFFENSIVE');
      const stopPending = sim.pendingCommands.some(c => c.playerId === player.id && c.kind === 'STOP_GROUND');
      const ground = view.ground;
      setText('cf-ground-intro', view.mode === 'sovereignty' ? 'Borders move only when troops advance.' : 'Explicit ground offensives are available in Sovereignty.');
      setHtml('cf-ground-status', `<div class="cf-ground-target-label">${icon('flag')}<span>${esc(ground.label || (ground.targetCell >= 0 ? 'Land objective selected' : 'No objective selected'))}</span></div><div class="cf-ground-metrics"><div><strong>${ground.active ? Math.ceil(ground.remainingSeconds) + 's' : '45s'}</strong><span>${ground.active ? 'Remaining' : 'Duration'}</span></div><div><strong>${fmt(ground.captured)}</strong><span>Cells captured</span></div><div><strong>${Math.round(player.forceRatioPermille / 10)}%</strong><span>Commitment</span></div></div>${ground.active ? `<div class="cf-progress"><span style="width:${Math.max(0, Math.min(100, ground.remainingSeconds / 45 * 100))}%"></span></div>` : ''}`);
      setHtml('cf-ground-cost', `<span>${icon('factory')}${exactUSD(180)} <small>mobilization</small></span><span>${icon('tank')}Troops + budget <small>per capture</small></span>`);
      setDisabled('cf-ground-target', view.mode !== 'sovereignty' || ground.active || groundPending);
      setDisabled('cf-ground-launch', view.mode !== 'sovereignty' || ground.active || groundPending || ground.targetCell < 0 || unreservedIndustry < 180);
      node('cf-ground-launch').hidden = ground.active;
      node('cf-ground-stop').hidden = !ground.active && !groundPending;
      setDisabled('cf-ground-stop', stopPending);
      setText('cf-ground-reason', view.mode !== 'sovereignty' ? 'Sovereignty mode required' : stopPending ? 'Halt order queued' : groundPending ? 'Offensive queued · awaiting simulation' : view.groundTargeting ? 'Choose enemy land on the map' : presentIndustryText(ground.reason || (unreservedIndustry < 180 ? `Requires ${exactUSD(180)} unreserved budget` : 'Select an objective, then mobilize.')));
      const reconPending = sim.pendingCommands.some(c => c.playerId === player.id && c.kind === 'TACTICAL_ACTION' && c.action === 'recon');
      const airPending = sim.pendingCommands.some(c => c.playerId === player.id && c.kind === 'TACTICAL_ACTION' && c.action === 'air');
      setDisabled('cf-recon', reconPending || view.reconSeconds > 0 || unreservedIndustry < RECON_COST);
      setText('cf-recon-status', reconPending ? 'Queued · awaiting simulation' : view.reconSeconds > 0 ? `Available in ${Math.ceil(view.reconSeconds)} seconds` : unreservedIndustry < RECON_COST ? `Requires ${exactUSD(RECON_COST)} unreserved budget` : 'Sensors ready');
      setDisabled('cf-air', airPending || view.airSupportSeconds > 0 || unreservedIndustry < AIR_SUPPORT_COST);
      setText('cf-air-status', airPending ? 'Queued · awaiting simulation' : view.airSupportSeconds > 0 ? `Available in ${Math.ceil(view.airSupportSeconds)} seconds` : unreservedIndustry < AIR_SUPPORT_COST ? `Requires ${exactUSD(AIR_SUPPORT_COST)} unreserved budget` : 'Air wing ready');
      node('cf-placement').hidden = !view.placement && !view.groundTargeting;
      if (view.placement) setHtml('cf-placement', `${icon('build')}<span>Place ${esc(getSystem(view, view.placement)?.displayName ?? 'installation')} on your territory</span>${btn('cancel-place', 'Cancel', 'cf-small-button')}`);
      else if (view.groundTargeting) setHtml('cf-placement', `${icon('flag')}<span>Choose an enemy land objective</span>${btn('cancel-place', 'Cancel', 'cf-small-button')}`);
      if (view.showDesigner) {
        for (const slot of slotGroups) {
          setValue(`cf-slot-${slot.key}`, view.blueprint[slot.key]);
          setText(`cf-slot-desc-${slot.key}`, slot.options.find(o => o.id === view.blueprint[slot.key])?.description ?? '');
        }
        setValue('cf-design-quantity', String(view.quantity));
        const design = deriveWeaponSystem(view.blueprint);
        const invalid = isDesignError(design);
        const designQuote = invalid ? null : quoteProduction(sim, player.id, design, view.quantity);
        const designCost = designQuote ? batchCostSummary(designQuote, view.quantity, unreservedIndustry) : null;
        for (const slot of slotGroups) {
          const input = node<HTMLSelectElement>(`cf-slot-${slot.key}`);
          const slotInvalid = invalid && design.slot.toLowerCase() === slot.key;
          input.setAttribute('aria-invalid', String(slotInvalid));
          if (slotInvalid) input.setAttribute('aria-describedby', 'cf-design-error');
          else input.removeAttribute('aria-describedby');
        }
        setText('cf-design-error', invalid ? design.message : 'Configuration valid. Ready for production.');
        node('cf-design-error').classList.toggle('is-valid', !invalid);
        setDisabled('cf-commit-design', invalid || !canQueue || !designQuote?.valid || !designCost?.affordable);
        setHtml('cf-design-stats', invalid ? '<h3>Configuration incomplete</h3><p class="cf-secondary">Adjust the highlighted constraint to calculate a flight profile.</p>' : `<span class="cf-eyebrow">DERIVED FLIGHT PROFILE</span><h3>${esc(titleCase(design.munitionClass))}</h3><dl><div><dt>Range</dt><dd>${fmt(design.rangeKm)} km</dd></div><div><dt>Warhead damage</dt><dd>${fmt(design.damageHp)}</dd></div><div><dt>Stealth</dt><dd>${Math.round(design.stealth / 65536 * 100)}%</dd></div><div><dt>Accuracy</dt><dd>${Math.round(design.accuracy / 65536 * 100)}%</dd></div><div><dt>Flight profile</dt><dd>${esc(titleCase(design.altitudeBand))}</dd></div><div><dt>Base work</dt><dd>${(design.buildTicks / TICK_HZ).toFixed(1)}s / unit</dd></div></dl>`);
        setText('cf-design-capability', invalid ? '' : `${warheadProfile(design).description} Base work excludes HQ throughput and overload; the production queue shows the actual delivery estimate.`);
        setText('cf-design-cost', !designCost ? '' : `${designCost.total}. ${designCost.budget}. ${designCost.breakdown}.${!canQueue ? ' Production queue is full.' : ''}`);
      }
      if (view.screen === 'result' && view.result) {
        setText('cf-result-kicker', view.result.won ? 'OPERATION SUCCESSFUL' : 'OPERATION CONCLUDED');
        setText('cf-result-title', view.result.title);
        setText('cf-result-detail', view.result.detail);
        setHtml('cf-result-metrics', `<div><strong>${time(sim.tick / TICK_HZ)}</strong><span>Campaign time</span></div><div><strong>${compact(player.cells.size)}</strong><span>Territory held</span></div><div><strong>${player.installationsStanding}</strong><span>Installations</span></div>`);
      }
    }
    commandCenter.render(view);
    const overlay = view.showHelp ? 'cf-help' : view.showDesigner ? 'cf-designer' : view.screen === 'result' ? 'cf-result' : '';
    if (overlay !== overlayBefore) {
      if (overlay) {
        if (!overlayBefore) focusBeforeOverlay = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        node(overlay).querySelector<HTMLElement>('button:not([disabled]), select')?.focus({ preventScroll: true });
      } else focusBeforeOverlay?.focus({ preventScroll: true });
      overlayBefore = overlay;
    }
  }

  const handleClick = (event: MouseEvent): void => {
    const queueLink = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-local="queue"]') : null;
    if (queueLink) { actions.action('tab', 'build'); root.classList.remove('is-console-collapsed'); node('cf-production-queue').scrollIntoView({ block: 'start', behavior: 'instant' }); return; }
    const jump = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-local="build-jump"]') : null;
    if (jump?.dataset.value) { node(jump.dataset.value).scrollIntoView({ block: 'start', behavior: 'instant' }); return; }
    const local = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-local="collapse-console"]') : null;
    if (local) {
      const collapsed = root.classList.toggle('is-console-collapsed');
      local.setAttribute('aria-expanded', String(!collapsed));
      const label = local.querySelector('.cf-collapse-label');
      if (label) label.textContent = collapsed ? 'Expand' : 'Minimize';
      return;
    }
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-action]') : null;
    if (!target || target instanceof HTMLSelectElement || target instanceof HTMLInputElement || (target instanceof HTMLButtonElement && target.disabled)) return;
    event.preventDefault();
    const action = target.dataset.action;
    if (!action) return;
    const value = target.dataset.value;
    const revealQueue = current?.activeTab === 'build' && (action === 'produce' || action === 'produce-ammo' || (action === 'build' && current.sim && availableStock(current.sim, value ?? '') === 0));
    actions.action(action, value !== undefined && ['speed', 'quantity', 'select-target', 'produce-ammo'].includes(action) ? Number(value) : value);
    if (revealQueue) node('cf-production-queue').scrollIntoView({ block: 'start', behavior: 'instant' });
  };
  const handleChange = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) return;
    if (input.dataset.slot && current) {
      actions.action('blueprint', { ...current.blueprint, [input.dataset.slot]: input.value } as ComponentBuild);
      return;
    }
    if (input.dataset.action) actions.action(input.dataset.action, ['quantity', 'force'].includes(input.dataset.action) ? Number(input.value) : input.value);
  };
  const handleInput = (event: Event): void => {
    if (event.target instanceof HTMLInputElement && event.target.dataset.action === 'force') {
      setText('cf-force-value', `${Math.round(Number(event.target.value) / 10)}%`);
    }
  };
  const handleKey = (event: KeyboardEvent): void => {
    if (!overlayBefore) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); actions.action(overlayBefore === 'cf-help' ? 'help' : overlayBefore === 'cf-designer' ? 'designer' : 'menu'); return; }
    if (event.key !== 'Tab') return;
    const focusables = [...node(overlayBefore).querySelectorAll<HTMLElement>('button:not([disabled]), select, input, [tabindex="0"]')].filter(el => !el.hidden);
    const first = focusables[0]; const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  root.addEventListener('click', handleClick);
  root.addEventListener('change', handleChange);
  root.addEventListener('input', handleInput);
  document.addEventListener('keydown', handleKey, true);
  root.querySelector<HTMLButtonElement>('#cf-designer .cf-modal-header button')?.setAttribute('aria-label', 'Close missile designer');
  root.querySelector<HTMLButtonElement>('#cf-help .cf-modal-header button')?.setAttribute('aria-label', 'Close field manual');
  return { mapHost, render, destroy: () => {
    root.removeEventListener('click', handleClick);
    root.removeEventListener('change', handleChange);
    root.removeEventListener('input', handleInput);
    document.removeEventListener('keydown', handleKey, true);
    commandCenter.destroy();
    root.innerHTML = '';
    root.classList.remove('cf-root', 'is-console-collapsed');
    delete root.dataset.screen;
  } };
}
