import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createCampaign, wireCampaignHooks } from '../src/game/campaign';
import { rebuildDetection } from '../src/sim/detection';
import { drainCellDeltas, step } from '../src/sim/sim';
import { launchMunition } from '../src/sim/strike';
import { projectTheater } from '../src/theater/projection';
import type { Campaign } from '../src/game/campaign';
import type { Installation, ProjectileSystem, SimState, WorldMapData } from '../src/sim/types';

const dir = `${process.cwd()}/public/maps/world`;
const map: WorldMapData = {
  terrain: new Uint8Array(gunzipSync(readFileSync(`${dir}/map.bin.gz`))),
  nations: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/nations.bin.gz`))).buffer),
  nav: new Uint8Array(gunzipSync(readFileSync(`${dir}/map8x.bin.gz`))),
  oceanComponent: new Uint16Array(new Uint8Array(gunzipSync(readFileSync(`${dir}/ocean.bin.gz`))).buffer),
};

const GRID_W = 2048;
const FP_ONE = 65536;
const CELL_UNITS = 12;

function setup(): Campaign { wireCampaignHooks(); return createCampaign(map, 'FRA', 'relaxed'); }
function run(s: SimState, ticks: number): void { for (let n = 0; n < ticks; n++) { step(s); drainCellDeltas(s); } }
function known(s: SimState): Installation[] { return s.tactical!.known[1]!; }

/** Point the player's reconnaissance at a cell and let the engine record what it reads. */
function observe(s: SimState, cell: number): void {
  const t = s.tactical!;
  t.reconCells[1] = cell;
  t.reconUntil[1] = s.tick + 50;
  while (s.tick % 5 !== 0) { step(s); drainCellDeltas(s); }
  rebuildDetection(s);
}

/** Close every reconnaissance window. Only the stored records and live sensors remain. */
function blind(s: SimState): void { s.tactical!.reconUntil.fill(0); }

function cellAt(c: Campaign, dColumn: number, dRow: number): number {
  const column = c.homeCell % GRID_W;
  const row = (c.homeCell / GRID_W) | 0;
  return (row + dRow) * GRID_W + ((column + dColumn + GRID_W) % GRID_W);
}

/** The contract's cell-centre projection, restated independently of the implementation. */
function sceneOf(c: Campaign, cell: number): { x: number; z: number } {
  const homeColumn = c.homeCell % GRID_W;
  const homeRow = (c.homeCell / GRID_W) | 0;
  const half = GRID_W / 2;
  const raw = (cell % GRID_W) + 0.5 - homeColumn;
  const wrapped = ((((raw + half) % GRID_W) + GRID_W) % GRID_W) - half;
  return { x: wrapped * CELL_UNITS, z: (((cell / GRID_W) | 0) + 0.5 - homeRow) * CELL_UNITS };
}

function snapshot(s: SimState): unknown {
  return JSON.parse(JSON.stringify({
    tick: s.tick,
    installations: s.installations,
    munitions: s.munitions.filter(m => m.active),
    known: known(s).filter(Boolean),
    impacts: s.impacts,
    engagements: s.engagements,
  }));
}

describe('theater projection: what the player is allowed to see', () => {
  it('holds stored enemy intelligence stale while own records stay live', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const watched = sim.installations.find(i => i.ownerId === 2 && i.type === 'FACTORY')!;
    const secret = sim.installations.find(i => i.ownerId === 3 && i.type === 'FACTORY')!;
    // Both sit beyond every friendly sensor, so reconnaissance is the only way to learn anything.
    watched.cell = cellAt(campaign, 300, 40);
    secret.cell = cellAt(campaign, 700, -60);
    // createCampaign opens with a reconnaissance sweep, which already copied this site where it
    // originally stood. This fixture is about a site the player has never laid eyes on, so the
    // record that predates the move is dropped rather than left to contradict that premise.
    delete known(sim)[secret.id];

    observe(sim, watched.cell);
    const record = known(sim)[watched.id];
    expect(record).toBeDefined();
    const observedHp = record!.hp;
    const observedCell = record!.cell;

    // The truth moves on where nobody is watching.
    blind(sim);
    watched.hp = 3;
    watched.cell = cellAt(campaign, 320, 45);
    rebuildDetection(sim);

    const sam = sim.installations.find(i => i.ownerId === 1 && i.type === 'SAM_SITE')!;
    sam.interceptors = 7;
    sam.hp = sam.maxHp - 9;
    const factory = sim.installations.find(i => i.ownerId === 1 && i.type === 'FACTORY')!;

    const frame = projectTheater(campaign, known(sim), null, 0);

    const stale = frame.sites.find(s => s.id === watched.id)!;
    expect(stale.hp).toBe(observedHp);
    expect(stale.hp).not.toBe(3);
    expect(stale.state).toBe('last-known');
    expect(stale.x).toBeCloseTo(sceneOf(campaign, observedCell).x, 6);
    expect(stale.z).toBeCloseTo(sceneOf(campaign, observedCell).z, 6);
    expect(Math.abs(stale.x - sceneOf(campaign, watched.cell).x)).toBeGreaterThan(1);

    // Never observed, so it does not exist as far as the theater is concerned.
    expect(frame.sites.some(s => s.id === secret.id)).toBe(false);

    const mine = frame.sites.find(s => s.id === sam.id)!;
    expect(mine).toMatchObject({
      owner: 1, kind: 'SAM_SITE', state: 'current', rounds: 7,
      hp: sam.maxHp - 9, maxHp: sam.maxHp,
      label: sim.arsenal.get(sam.weaponId)!.displayName,
    });
    expect(frame.sites.find(s => s.id === factory.id)!.rounds).toBeNull();
    expect(frame.sites.map(s => s.id)).toEqual([...frame.sites.map(s => s.id)].sort((l, r) => l - r));

    const command = frame.sites.find(s => s.owner === 1 && s.kind === 'COMMAND')!;
    expect(frame.focus).toEqual({ x: command.x, z: command.z });
    expect(projectTheater(campaign, known(sim), 999999, 0).selectedId).toBeNull();
    const picked = projectTheater(campaign, known(sim), watched.id, 0);
    expect(picked.selectedId).toBe(watched.id);
    expect(picked.focus).toEqual({ x: stale.x, z: stale.z });
  });

  it('draws own flights and detected contacts without ever reading a hostile destination', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const contactCell = cellAt(campaign, 300, 0);
    const secretCell = cellAt(campaign, 700, 60);
    const hiddenSite = sim.installations.find(i => i.ownerId === 3 && i.type === 'FACTORY')!;
    hiddenSite.cell = cellAt(campaign, 720, 62);

    launchMunition(sim, 1, 'tomahawk_blk_v', campaign.homeCell, cellAt(campaign, 20, 0));
    launchMunition(sim, 2, 'tomahawk_blk_v', contactCell, campaign.homeCell);
    launchMunition(sim, 3, 'tomahawk_blk_v', secretCell, campaign.homeCell);
    const mine = sim.munitions.find(m => m.active && m.ownerId === 1)!;
    const contact = sim.munitions.find(m => m.active && m.ownerId === 2)!;
    const unseen = sim.munitions.find(m => m.active && m.ownerId === 3)!;
    observe(sim, contactCell);

    const before = projectTheater(campaign, known(sim), null, 0.25);
    expect(before.tracks.map(t => t.key)).toContain(`${mine.id}:${mine.launchTick}`);
    expect(before.tracks.some(t => t.owner === 2 && t.key === `${contact.id}:${contact.launchTick}`)).toBe(true);
    expect(before.tracks.some(t => t.owner === 3)).toBe(false);

    // Where a detected contact is headed is hidden knowledge and cannot reach the scene.
    contact.targetCell = cellAt(campaign, -400, -30);
    // Neither can anything at all about what is not detected.
    unseen.xFp += 4 * FP_ONE;
    unseen.yFp += 3 * FP_ONE;
    unseen.targetCell = campaign.homeCell;
    hiddenSite.hp = 1;
    hiddenSite.cell = cellAt(campaign, 740, 64);

    expect(projectTheater(campaign, known(sim), null, 0.25)).toEqual(before);
  });

  it('drops a contact the moment detection lapses and keeps own flights regardless', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const contactCell = cellAt(campaign, 300, 0);
    launchMunition(sim, 1, 'tomahawk_blk_v', campaign.homeCell, cellAt(campaign, 20, 0));
    launchMunition(sim, 2, 'tomahawk_blk_v', contactCell, campaign.homeCell);
    const mine = sim.munitions.find(m => m.active && m.ownerId === 1)!;
    observe(sim, contactCell);
    expect(projectTheater(campaign, known(sim), null, 0).tracks.some(t => t.owner === 2)).toBe(true);

    blind(sim);
    const after = projectTheater(campaign, known(sim), null, 0);
    expect(after.tracks.some(t => t.owner === 2)).toBe(false);
    expect(after.tracks.some(t => t.key === `${mine.id}:${mine.launchTick}`)).toBe(true);
  });

  it('hands out a copy the renderer cannot write back through', () => {
    const campaign = setup();
    const sim = campaign.sim;
    launchMunition(sim, 1, 'tomahawk_blk_v', campaign.homeCell, cellAt(campaign, 20, 0));
    sim.impacts.push({ id: 7, tick: sim.tick, cell: campaign.homeCell, ownerId: 1,
      weaponId: 'tomahawk_blk_v', damageHp: 5, hit: true });
    observe(sim, campaign.homeCell);

    const source = snapshot(sim);
    const frame = projectTheater(campaign, known(sim), null, 0);
    const baseline = JSON.parse(JSON.stringify(frame));
    expect(frame.sites.length).toBeGreaterThan(0);
    expect(frame.tracks.length).toBeGreaterThan(0);
    expect(frame.events.length).toBeGreaterThan(0);

    for (const s of frame.sites) { s.hp = -1; s.x = 1e6; s.rounds = 99; s.label = 'tampered'; s.state = 'current'; }
    for (const t of frame.tracks) { t.x = 0; t.y = 0; t.powered = false; t.kind = 'DRONE'; }
    for (const e of frame.events) { e.age = 99; e.hit = false; e.y = -5; }
    frame.focus.x = 12345;
    frame.sites.length = 0;
    frame.tracks.length = 0;
    frame.events.length = 0;

    expect(snapshot(sim)).toEqual(source);
    expect(projectTheater(campaign, known(sim), null, 0)).toEqual(baseline);
  });

  it('keys a flight by its launch, so a reused pool slot inherits nothing', () => {
    const campaign = setup();
    const sim = campaign.sim;
    launchMunition(sim, 1, 'tomahawk_blk_v', campaign.homeCell, cellAt(campaign, 20, 0));
    const m = sim.munitions.find(x => x.active && x.ownerId === 1)!;
    const firstLaunchTick = m.launchTick;
    const firstKey = projectTheater(campaign, known(sim), null, 0).tracks.find(t => t.owner === 1)!.key;

    // The engagement that ended the first flight, carrying its own immutable trajectory record.
    sim.engagements.push({
      tick: sim.tick, siteInstallationId: 11, munitionId: m.id, hit: true, interceptorsLeft: 3,
      xFp: m.xFp, yFp: m.yFp,
      trajectory: {
        ownerId: 1, munitionClass: 'BALLISTIC', altitudeBand: 'EXO', stealthFp: 0,
        launchTick: firstLaunchTick, targetCell: m.targetCell,
        speedCellsPerTickFp: m.speedCellsPerTickFp, stepXFp: m.stepXFp, stepYFp: m.stepYFp,
      },
    });

    // The pool hands the same slot to a later, lower, slower launch.
    m.launchTick = sim.tick + 40;
    m.altitudeBand = 'LOW';
    m.munitionClass = 'CRUISE';

    const frame = projectTheater(campaign, known(sim), null, 0);
    const secondKey = frame.tracks.find(t => t.owner === 1)!.key;
    expect(secondKey).not.toBe(firstKey);
    expect(secondKey).toBe(`${m.id}:${sim.tick + 40}`);

    const flash = frame.events.find(e => e.kind === 'interception')!;
    expect(flash.y).toBe(135); // EXO, off the recorded trajectory — not the LOW flight now in the slot
    expect(flash.key).toBe(`engagement:${sim.tick}:11:${m.id}:${firstLaunchTick}:0`);
  });

  it('shows only the explosions the player could have witnessed', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const deep = cellAt(campaign, 500, 40);
    const battery = sim.installations.find(i => i.ownerId === 2 && i.type === 'SAM_SITE')!;
    battery.cell = deep;

    observe(sim, deep);
    expect(known(sim)[battery.id]).toBeDefined();
    blind(sim);

    // Our own missile detonating far away, and a battery we know about firing: neither is witnessed.
    sim.impacts.push({ id: 1, tick: sim.tick, cell: deep, ownerId: 1, weaponId: 'tomahawk_blk_v',
      damageHp: 50, hit: true });
    sim.engagements.push({ tick: sim.tick, siteInstallationId: battery.id, munitionId: 4, hit: false,
      interceptorsLeft: 2, xFp: (deep % GRID_W) * FP_ONE, yFp: ((deep / GRID_W) | 0) * FP_ONE });
    expect(projectTheater(campaign, known(sim), null, 0).events).toHaveLength(0);

    // Ground the player holds is a different matter, blind or not.
    sim.impacts.push({ id: 2, tick: sim.tick, cell: campaign.homeCell, ownerId: 2,
      weaponId: 'tomahawk_blk_v', damageHp: 50, hit: true });
    const held = projectTheater(campaign, known(sim), null, 0);
    expect(held.events.map(e => e.key)).toEqual(['impact:2']);
    expect(held.events[0]).toMatchObject({ kind: 'impact', y: 0, hit: true });
    expect(held.events[0]!.x).toBeCloseTo(sceneOf(campaign, campaign.homeCell).x, 6);

    // Put eyes back on the far cell and both effects there become legitimate.
    observe(sim, deep);
    const watching = projectTheater(campaign, known(sim), null, 0);
    expect(watching.events).toHaveLength(3);
    expect(watching.events.filter(e => e.kind === 'interception')).toHaveLength(1);
    expect(watching.events.find(e => e.kind === 'interception')!.y).toBe(18);
  });

  it('renders a real detonation the engine reports on the player\'s own ground', () => {
    const campaign = setup();
    const sim = campaign.sim;
    for (const i of sim.installations) if (i.type === 'SAM_SITE') i.interceptors = 0;
    const target = sim.installations.find(i => i.ownerId === 1 && i.type === 'FACTORY')!;
    const base = sim.arsenal.get('tomahawk_blk_v') as ProjectileSystem;
    sim.designs.set('theater_fixture', { ...base, id: 'theater_fixture', accuracy: 65536, damageHp: 10 });
    launchMunition(sim, 2, 'theater_fixture', target.cell - 1, target.cell);
    run(sim, 10);

    expect(sim.impacts.length).toBeGreaterThan(0);
    const frame = projectTheater(campaign, known(sim), null, 0);
    const blast = frame.events.find(e => e.kind === 'impact')!;
    expect(blast).toBeDefined();
    expect(blast.y).toBe(0);
    expect(blast.x).toBeCloseTo(sceneOf(campaign, target.cell).x, 6);
    expect(blast.z).toBeCloseTo(sceneOf(campaign, target.cell).z, 6);
    expect(blast.age).toBeGreaterThanOrEqual(0);
    expect(blast.age).toBeLessThanOrEqual(3);
  });

  it('ages effects on the simulation clock and drops the expired and the not-yet-happened', async () => {
    const campaign = setup();
    const sim = campaign.sim;
    sim.tick = 100;
    const push = (id: number, tick: number): void => {
      sim.impacts.push({ id, tick, cell: campaign.homeCell, ownerId: 1, weaponId: 'tomahawk_blk_v',
        damageHp: 1, hit: true });
    };
    push(1, 100); // now
    push(2, 90);  // one second old
    push(3, 69);  // 3.1 s old, past the window
    push(4, 101); // has not happened yet

    const frame = projectTheater(campaign, known(sim), null, 0);
    expect(frame.events.map(e => e.key)).toEqual(['impact:1', 'impact:2']);
    expect(frame.events[0]!.age).toBeCloseTo(0, 6);
    expect(frame.events[1]!.age).toBeCloseTo(1, 6);

    // alpha is sub-tick simulated time, not wall time.
    expect(projectTheater(campaign, known(sim), null, 0.5).events[1]!.age).toBeCloseTo(1.05, 6);
    expect(projectTheater(campaign, known(sim), null, 4).events[1]!.age).toBeCloseTo(1.1, 6);

    await new Promise(resolve => setTimeout(resolve, 25));
    expect(projectTheater(campaign, known(sim), null, 0).events[1]!.age).toBeCloseTo(1, 6);

    sim.tick = 110;
    expect(projectTheater(campaign, known(sim), null, 0).events.map(e => e.key))
      .toEqual(['impact:1', 'impact:2', 'impact:4']);
    sim.tick = 200;
    expect(projectTheater(campaign, known(sim), null, 0).events).toHaveLength(0);
  });

  it('keeps a site and a flight together across the world seam', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const row = 500;
    campaign.homeCell = row * GRID_W + 2047;
    const site = sim.installations.find(i => i.ownerId === 1 && i.type === 'RADAR')!;
    site.cell = row * GRID_W + 2;
    launchMunition(sim, 1, 'tomahawk_blk_v', row * GRID_W + 2046, row * GRID_W + 3);
    const m = sim.munitions.find(x => x.active && x.ownerId === 1)!;

    const frame = projectTheater(campaign, known(sim), null, 0);
    const projected = frame.sites.find(s => s.id === site.id)!;
    expect(projected.x).toBeCloseTo(3.5 * CELL_UNITS, 6);
    expect(projected.z).toBeCloseTo(0.5 * CELL_UNITS, 6);

    const track = frame.tracks.find(t => t.key.startsWith(`${m.id}:`))!;
    expect(Math.abs(track.x - projected.x)).toBeLessThan(120);
  });

  it('trusts the supplied record and shows the player their own losses', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const battery = sim.installations.find(i => i.ownerId === 2 && i.type === 'SAM_SITE')!;
    battery.cell = cellAt(campaign, 600, 30);
    blind(sim);
    rebuildDetection(sim);

    // What the player was told: burnt out and dry. Nothing is watching it now, so the repair and the
    // rearm that followed are not theirs to know, and a zero is a reading like any other.
    const supplied: Installation[] = [];
    supplied[battery.id] = { ...battery, hp: 0, interceptors: 0 };
    battery.hp = 100;
    battery.interceptors = 40;

    const hq = sim.installations.find(i => i.ownerId === 1 && i.type === 'COMMAND')!;
    hq.hp = 0;
    expect(supplied[hq.id]).toBeUndefined();

    const frame = projectTheater(campaign, supplied, null, 0);

    const wreck = frame.sites.find(s => s.id === battery.id)!;
    expect(wreck.hp).toBe(0);
    expect(wreck.rounds).toBe(0);
    expect(wreck.state).toBe('last-known');
    expect(wreck.hp).not.toBe(battery.hp);
    expect(wreck.rounds).not.toBe(battery.interceptors);

    // The player files no intelligence on their own installations; they simply have them, wrecked or
    // otherwise, and a destroyed headquarters is precisely the thing they must still be shown.
    const own = frame.sites.find(s => s.id === hq.id);
    expect(own).toBeDefined();
    expect(own).toMatchObject({ owner: 1, kind: 'COMMAND', hp: 0, state: 'current' });
  });

  it('gives every track a scene bearing: zero along +Z, a quarter turn toward +X', () => {
    const campaign = setup();
    const sim = campaign.sim;
    const contactCell = cellAt(campaign, 300, 0);
    launchMunition(sim, 1, 'tomahawk_blk_v', campaign.homeCell, cellAt(campaign, 20, 0));
    launchMunition(sim, 2, 'tomahawk_blk_v', contactCell, campaign.homeCell);
    const mine = sim.munitions.find(m => m.active && m.ownerId === 1)!;
    const contact = sim.munitions.find(m => m.active && m.ownerId === 2)!;
    observe(sim, contactCell);

    // Travelling along +Z alone. Own flights and hostile contacts answer to one convention.
    for (const m of [mine, contact]) { m.stepXFp = 0; m.stepYFp = FP_ONE / 4; }
    const alongZ = projectTheater(campaign, known(sim), null, 0);
    expect(alongZ.tracks.find(t => t.owner === 1)!.heading).toBeCloseTo(0, 6);
    expect(alongZ.tracks.find(t => t.owner === 2)!.heading).toBeCloseTo(0, 6);

    // Travelling along +X alone: a quarter turn from there, and the same quarter turn for both.
    for (const m of [mine, contact]) { m.stepXFp = FP_ONE / 4; m.stepYFp = 0; }
    const alongX = projectTheater(campaign, known(sim), null, 0);
    expect(alongX.tracks.find(t => t.owner === 1)!.heading).toBeCloseTo(Math.PI / 2, 6);
    expect(alongX.tracks.find(t => t.owner === 2)!.heading).toBeCloseTo(Math.PI / 2, 6);
  });
});
