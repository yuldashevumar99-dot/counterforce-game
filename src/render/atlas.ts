import { feature, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import type { Geometry, MultiLineString, Position } from "geojson";
import worldAtlas from "world-atlas/countries-50m.json?raw";
import type { MapManifest } from "@/data/map/types";
import { GRID_H, GRID_W, OWNER_MASK, TERRAIN_LAND_BIT } from "@/sim/constants";
import { isTracked } from "@/sim/detection";
import { sampleFlightEnvelope } from '@/sim/flight-profile';
import { flightGeometry } from './flight-geometry';
import { drawFlightBody, FLIGHT_DIMENSIONS } from './flight-sprites';
import type { Installation, MunitionClass, ProjectileSystem, ReadonlySimState } from "@/sim/types";

/** A cartographic view only. The simulation owns every decision and every mutable game buffer. */
export interface AtlasOptions {
  readonly selectedId: number | null;
  readonly hoverCell: number;
  readonly selectedWeapon: ProjectileSystem | null;
  readonly knownInstallations: readonly Installation[];
  readonly mapLayer: "political" | "defense" | "radar";
  readonly placement: string;
  readonly alpha: number;
}

export interface Atlas {
  readonly camera: { x: number; y: number; zoom: number };
  resize(width: number, height: number, dpr?: number): void;
  setCamera(x: number, y: number, zoom: number): void;
  home(x: number, y: number, zoom: number): void;
  zoom(factor: number, screenX?: number, screenY?: number): void;
  pan(dx: number, dy: number): void;
  screenToCell(x: number, y: number): number;
  cellToScreen(cell: number): { x: number; y: number };
  render(sim: ReadonlySimState | null, options: AtlasOptions): void;
  applyDeltas(deltas: Uint32Array): void;
  destroy(): void;
}

type Point = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Trail = { launchTick: number; x: number; y: number };
type LaunchBurst = { id: number; launchTick: number; x: number; y: number; owner: number; kind: MunitionClass; born: number };
type InterceptorFlight = {
  tick: number; born: number; cellX: number; cellY: number; hit: boolean;
  from: Point | null; owner: number; duration: number;
  targetClass: MunitionClass | null; targetAngle: number; targetHeight: number; targetDistance: number; targetPowered: boolean;
};
type GroundBlast = { id: number; tick: number; cell: number; damage: number; hit: boolean; born: number; count: number };
type RGB = readonly [number, number, number];
type LineSegment = { path: Path2D; minX: number; maxX: number; minY: number; maxY: number };
type CountryShape = LineSegment & { color: string };
const TAU = Math.PI * 2;
const KM_PER_CELL = 40075 / GRID_W;
const OCEAN = "#19282f";
const FRIEND = "#e0e4bd";
const HOSTILE = "#efa286";
const MONO = '"JetBrains Mono", monospace';
const SANS = '"IBM Plex Sans", sans-serif';
const OWNERS: readonly RGB[] = [
  [0, 0, 0], [161, 180, 125], [188, 113, 90], [155, 131, 175],
  [112, 167, 180], [183, 160, 98], [143, 160, 174], [170, 134, 145],
];
const TYPE_LABEL: Readonly<Record<string, string>> = {
  COMMAND: "COMMAND", AIRBASE: "AIR WING", SAM_SITE: "AIR DEFENSE", RADAR: "RADAR",
  FACTORY: "INDUSTRY", SILO: "STRIKE BASE", RELOAD_DEPOT: "SUPPLY", CITY: "CITY",
  PORT: "PORT", SHIPYARD: "SHIPYARD",
};
const LABEL_POSITIONS: Readonly<Record<string, readonly [number, number]>> = {
  France: [2, 46.5], Germany: [10.6, 51.4], Poland: [19.6, 52.3],
  "United Kingdom": [-3.2, 55], Norway: [9, 63], Sweden: [16, 64], Finland: [27, 65],
  Italy: [12.8, 42.8], Greece: [23, 38.7], Spain: [-4, 40], Portugal: [-8, 39.8],
  Russia: [71, 61], "United States of America": [-103, 39], Canada: [-105, 60],
  Indonesia: [116, -3], "New Zealand": [172.5, -42], Ukraine: [31.8, 49],
};
const SEA_LABELS: readonly (readonly [string, number, number, number])[] = [
  ["NORTH ATLANTIC OCEAN", -35, 35, 0.3], ["SOUTH ATLANTIC OCEAN", -23, -20, 0.3],
  ["PACIFIC OCEAN", -139, 12, 0.3], ["INDIAN OCEAN", 75, -20, 0.3],
  ["NORTH SEA", 3, 57.5, 1.5], ["BALTIC SEA", 19.2, 57.5, 2],
  ["MEDITERRANEAN SEA", 16, 35.3, 1.2], ["BLACK SEA", 34.5, 43, 2],
];

function lonLat(lon: number, lat: number): Point {
  return { x: ((lon + 180) / 360) * GRID_W, y: ((90 - lat) / 180) * GRID_H };
}

function shapePath(geometry: Geometry): Path2D {
  const path = new Path2D();
  const rings: Position[][] = geometry.type === "Polygon"
    ? geometry.coordinates
    : geometry.type === "MultiPolygon" ? geometry.coordinates.flat()
      : geometry.type === "MultiLineString" ? geometry.coordinates : [];
  const closed = geometry.type === "Polygon" || geometry.type === "MultiPolygon";
  for (const ring of rings) {
    let previousX = 0;
    for (let i = 0; i < ring.length; i++) {
      const position = ring[i];
      if (!position) continue;
      const p = lonLat(position[0] ?? 0, position[1] ?? 0);
      if (i > 0) {
        while (p.x - previousX > GRID_W / 2) p.x -= GRID_W;
        while (p.x - previousX < -GRID_W / 2) p.x += GRID_W;
      }
      if (i === 0) path.moveTo(p.x, p.y);
      else path.lineTo(p.x, p.y);
      previousX = p.x;
    }
    if (closed) path.closePath();
  }
  return path;
}

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("A 2D canvas is required to display the strategic atlas.");
  return ctx;
}

/** Top-down vehicles, nose to the right. Long fuselages and separated wings/fins avoid cursor shapes. */
function flightVehicle(ctx: CanvasRenderingContext2D, kind: MunitionClass | "INTERCEPTOR", p: Point,
  angle: number, scale: number, color: string, smoke: number, phase: number, reducedMotion: boolean, powered = true): void {
  ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(angle); ctx.scale(scale, scale);
  const drone = kind === "DRONE", aircraft = kind === "AIRCRAFT";
  const hypersonic = kind === "HYPERSONIC";
  const heavy = kind === "BALLISTIC" || hypersonic;
  const rear = FLIGHT_DIMENSIONS[kind].rear;
  // A short dissipating wake follows the vehicle; no beam from launcher to target.
  if (smoke > 1) {
    const tail = Math.min(112, smoke / scale), bands = reducedMotion ? 4 : 9;
    for (let i = bands; i >= 1; i--) {
      const t = i / bands;
      ctx.fillStyle = `rgba(192,207,204,${(1 - t * 0.8) * (drone ? 0.12 : 0.19)})`;
      const drift = reducedMotion ? 0 : Math.sin(phase * 0.35 + i * 1.8) * t * 2;
      circle(ctx, rear - t * tail, drift, (aircraft ? 1.1 : 1.5) + t * 2.8); ctx.fill();
    }
    const wake = ctx.createLinearGradient(rear - tail, 0, rear, 0);
    wake.addColorStop(0, "rgba(200,218,216,0)"); wake.addColorStop(1, "rgba(212,225,216,.26)");
    ctx.strokeStyle = wake; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(rear - tail, 0); ctx.lineTo(rear - 2, 0); ctx.stroke();
  }
  if (!drone && powered) {
    const plume = reducedMotion ? 9 : 11 + Math.sin(phase * 2.4) * 2.5;
    const exhaust = ctx.createLinearGradient(rear - plume - 5, 0, rear, 0);
    exhaust.addColorStop(0, "rgba(245,142,68,0)"); exhaust.addColorStop(.6, "rgba(255,163,73,.6)");
    exhaust.addColorStop(1, "rgba(255,246,181,.95)");
    ctx.fillStyle = exhaust;
    for (const engineY of aircraft ? [-3, 3] : [0]) {
      ctx.beginPath(); ctx.ellipse(rear - plume / 2, engineY, plume / 2 + 3, heavy ? 2.8 : 1.8, 0, 0, TAU); ctx.fill();
    }
  }
  drawFlightBody(ctx, kind, color);
  ctx.restore();
}

/** Short geographic segments make view culling possible even for Russia's enormous coastline. */
function lineSegments(geometry: MultiLineString): LineSegment[] {
  const result: LineSegment[] = [];
  for (const line of geometry.coordinates) {
    let segment: LineSegment | null = null;
    let previous: Point | null = null;
    let count = 0;
    for (const coordinate of line) {
      const p = lonLat(coordinate[0] ?? 0, coordinate[1] ?? 0);
      if (previous) {
        while (p.x - previous.x > GRID_W / 2) p.x -= GRID_W;
        while (p.x - previous.x < -GRID_W / 2) p.x += GRID_W;
      }
      if (!segment || count >= 48) {
        const first = previous ?? p;
        segment = { path: new Path2D(), minX: first.x, maxX: first.x, minY: first.y, maxY: first.y };
        segment.path.moveTo(first.x, first.y);
        result.push(segment); count = 0;
      }
      segment.path.lineTo(p.x, p.y);
      segment.minX = Math.min(segment.minX, p.x); segment.maxX = Math.max(segment.maxX, p.x);
      segment.minY = Math.min(segment.minY, p.y); segment.maxY = Math.max(segment.maxY, p.y);
      previous = p; count++;
    }
  }
  return result;
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
}

/** Recognizable equipment silhouettes replace labels as the primary map language. */
function glyph(ctx: CanvasRenderingContext2D, type: string, x: number, y: number, r = 5): void {
  ctx.save(); ctx.translate(x, y); ctx.scale(r / 10, r / 10);
  ctx.lineWidth = 1.45 * 10 / r;
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  const ink = ctx.strokeStyle;
  ctx.beginPath();
  if (type === "SAM_SITE") {
    // Side view: wheeled launcher, raised missile rails and a separate driver cabin.
    ctx.moveTo(-10, 2); ctx.lineTo(4, 2); ctx.lineTo(4, -2); ctx.lineTo(8, -2);
    ctx.lineTo(11, 2); ctx.lineTo(11, 6); ctx.lineTo(-10, 6); ctx.closePath(); ctx.stroke();
    ctx.beginPath();
    for (let k = 0; k < 3; k++) {
      ctx.moveTo(-8 + k * 4, 0); ctx.lineTo(-2 + k * 4, -9);
      ctx.lineTo(k * 4, -8); ctx.lineTo(-6 + k * 4, 1);
    }
    ctx.stroke();
    ctx.fillStyle = ink;
    for (const wheel of [-6, 3, 8]) { circle(ctx, wheel, 7.5, 1.8); ctx.fill(); }
  } else if (type === "RADAR") {
    ctx.moveTo(-9, -5); ctx.quadraticCurveTo(-1, 11, 8, -5);
    ctx.quadraticCurveTo(-1, 2, -9, -5); ctx.closePath(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-1, 0); ctx.lineTo(3, -8);
    ctx.moveTo(-1, 3); ctx.lineTo(-1, 10); ctx.moveTo(-6, 10); ctx.lineTo(5, 10);
    ctx.moveTo(6, -9); ctx.quadraticCurveTo(9, -8, 9, -5); ctx.stroke();
  } else if (type === "AIRBASE") {
    ctx.rect(-10, -10, 6, 20); ctx.stroke();
    ctx.beginPath();
    for (let yLine = -7; yLine <= 7; yLine += 6) { ctx.moveTo(-7, yLine); ctx.lineTo(-7, yLine + 2); }
    ctx.stroke(); glyph(ctx, "AIRCRAFT", 4, 1, 9);
  } else if (type === "AIRCRAFT") {
    ctx.moveTo(0, -10); ctx.lineTo(2, -3); ctx.lineTo(10, 3); ctx.lineTo(10, 5);
    ctx.lineTo(2, 2); ctx.lineTo(2, 7); ctx.lineTo(5, 10); ctx.lineTo(0, 8);
    ctx.lineTo(-5, 10); ctx.lineTo(-2, 7); ctx.lineTo(-2, 2); ctx.lineTo(-10, 5);
    ctx.lineTo(-10, 3); ctx.lineTo(-2, -3); ctx.closePath();
    ctx.fillStyle = ink; ctx.fill();
  } else if (type === "SILO") {
    ctx.moveTo(-3, 7); ctx.lineTo(-3, -6); ctx.lineTo(0, -11); ctx.lineTo(3, -6);
    ctx.lineTo(3, 7); ctx.closePath(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-3, 1); ctx.lineTo(-7, 7); ctx.lineTo(-7, 9);
    ctx.moveTo(3, 1); ctx.lineTo(7, 7); ctx.lineTo(7, 9);
    ctx.moveTo(-10, 11); ctx.lineTo(10, 11); ctx.moveTo(-3, -4); ctx.lineTo(3, -4); ctx.stroke();
  } else if (type === "COMMAND") {
    ctx.rect(-9, -1, 18, 11); ctx.moveTo(-11, 10); ctx.lineTo(11, 10);
    ctx.moveTo(0, -1); ctx.lineTo(0, -12); ctx.lineTo(8, -9); ctx.lineTo(0, -6); ctx.stroke();
    ctx.fillStyle = ink; ctx.fillRect(-6, 2, 3, 3); ctx.fillRect(3, 2, 3, 3); ctx.fillRect(-1.5, 6, 3, 4);
  } else if (type === "FACTORY" || type === "SHIPYARD") {
    ctx.moveTo(-10, 10); ctx.lineTo(-10, -1); ctx.lineTo(-3, -5); ctx.lineTo(-3, -1);
    ctx.lineTo(4, -5); ctx.lineTo(4, -1); ctx.lineTo(10, -3); ctx.lineTo(10, 10); ctx.closePath();
    ctx.moveTo(6, -3); ctx.lineTo(6, -11); ctx.lineTo(9, -11); ctx.lineTo(9, -3); ctx.stroke();
    ctx.fillStyle = ink; for (const wx of [-7, -1, 5]) ctx.fillRect(wx, 4, 3, 3);
  } else if (type === "RELOAD_DEPOT") {
    for (const [cx, cy] of [[-5.5, 5], [5.5, 5], [0, -5]]) {
      ctx.beginPath(); ctx.rect((cx ?? 0) - 4.5, (cy ?? 0) - 4.5, 9, 9);
      ctx.moveTo((cx ?? 0) - 2, (cy ?? 0) - 4.5); ctx.lineTo((cx ?? 0) - 2, (cy ?? 0) + 4.5);
      ctx.moveTo((cx ?? 0) + 2, (cy ?? 0) - 4.5); ctx.lineTo((cx ?? 0) + 2, (cy ?? 0) + 4.5); ctx.stroke();
    }
  } else if (type === "PORT") {
    ctx.moveTo(0, -8); ctx.lineTo(0, 9); ctx.moveTo(-9, 0);
    ctx.quadraticCurveTo(-9, 8, 0, 9); ctx.quadraticCurveTo(9, 8, 9, 0);
    ctx.moveTo(-5, -3); ctx.lineTo(5, -3); ctx.stroke(); circle(ctx, 0, -10, 2); ctx.stroke();
  } else {
    ctx.rect(-9, -3, 7, 13); ctx.rect(1, -9, 8, 19); ctx.stroke();
    ctx.fillStyle = ink; ctx.fillRect(-7, 0, 2, 2); ctx.fillRect(4, -5, 2, 2); ctx.fillRect(4, 1, 2, 2);
  }
  ctx.restore();
}

export function createAtlas(
  canvas: HTMLCanvasElement,
  terrain: Uint8Array,
  nations: Uint16Array,
  manifest: MapManifest,
): Atlas {
  const ctx = context(canvas);
  const camera = { x: 1090, y: 232, zoom: 3.8 };
  let width = 1;
  let height = 1;
  let dpr = 1;
  let destroyed = false;
  let stateRef: ReadonlySimState | null = null;
  let ownershipRevision = 0;
  let backdropKey = "";
  let geographyKey = "";
  const backdrop = document.createElement("canvas");
  const backdropCtx = context(backdrop);
  const geographicViewport = document.createElement("canvas");
  const geographicViewportCtx = context(geographicViewport);
  const trails = new Map<number, Trail>();
  const launches: LaunchBurst[] = [];
  const interceptions: InterceptorFlight[] = [];
  let engagementCursor = 0;
  const blasts: GroundBlast[] = [];
  let lastImpactId = -1;
  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reducedMotion = motionPreference.matches;
  const onMotionChange = (event: MediaQueryListEvent): void => { reducedMotion = event.matches; };
  motionPreference.addEventListener("change", onMotionChange);
  const owners = new Uint16Array(GRID_W * GRID_H);
  const ownerCanvas = document.createElement("canvas");
  ownerCanvas.width = GRID_W; ownerCanvas.height = GRID_H;
  const ownerCtx = context(ownerCanvas);
  const ownerImage = ownerCtx.createImageData(GRID_W, GRID_H);
  const dirtyTiles = new Set<number>();
  const topo = JSON.parse(worldAtlas) as Topology<{ countries: GeometryCollection }>;
  const countries = feature(topo, topo.objects.countries);
  const borderGeometry = mesh(topo, topo.objects.countries, (a, b) => a !== b);
  const coastGeometry = mesh(topo, topo.objects.countries, (a, b) => a === b);
  const borders = shapePath(borderGeometry);
  const coasts = shapePath(coastGeometry);
  const borderSegments = lineSegments(borderGeometry);
  const coastSegments = lineSegments(coastGeometry);
  const countryShapes: CountryShape[] = [];
  const base = document.createElement("canvas");
  base.width = GRID_W * 2; base.height = GRID_H * 2;
  const baseCtx = context(base);
  baseCtx.scale(2, 2);
  baseCtx.fillStyle = OCEAN;
  baseCtx.fillRect(0, 0, GRID_W, GRID_H);

  for (let i = 0; i < countries.features.length; i++) {
    const country = countries.features[i];
    if (!country) continue;
    const path = shapePath(country.geometry);
    const variation = ((i * 17) % 9) - 4;
    const color = `rgb(${58 + variation},${68 + variation},${65 + variation})`;
    baseCtx.fillStyle = color;
    const polygons = country.geometry.type === "Polygon" ? [country.geometry.coordinates]
      : country.geometry.type === "MultiPolygon" ? country.geometry.coordinates : [];
    for (const polygon of polygons) {
      const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      let previousX: number | null = null;
      for (const coordinate of polygon[0] ?? []) {
        const p = lonLat(coordinate[0] ?? 0, coordinate[1] ?? 0);
        if (previousX !== null) {
          while (p.x - previousX > GRID_W / 2) p.x -= GRID_W;
          while (p.x - previousX < -GRID_W / 2) p.x += GRID_W;
        }
        bounds.minX = Math.min(bounds.minX, p.x); bounds.maxX = Math.max(bounds.maxX, p.x);
        bounds.minY = Math.min(bounds.minY, p.y); bounds.maxY = Math.max(bounds.maxY, p.y);
        previousX = p.x;
      }
      countryShapes.push({ ...bounds, path: shapePath({ type: "Polygon", coordinates: polygon }), color });
    }
    for (const offset of [-GRID_W, 0, GRID_W]) {
      baseCtx.save(); baseCtx.translate(offset, 0); baseCtx.fill(path, "evenodd"); baseCtx.restore();
    }
  }

  // Subdued terrain relief is derived from the same ground data used by expansion.
  const relief = document.createElement("canvas");
  relief.width = GRID_W; relief.height = GRID_H;
  const reliefCtx = context(relief);
  const reliefImage = reliefCtx.createImageData(GRID_W, GRID_H);
  for (let cell = 0; cell < terrain.length; cell++) {
    const value = terrain[cell] ?? 0;
    if (!(value & TERRAIN_LAND_BIT)) continue;
    const elevation = value & 31;
    const slope = ((terrain[cell - GRID_W - 1] ?? value) & 31) - elevation;
    const tone = Math.max(55, Math.min(210, 124 + slope * 6 + (elevation > 21 ? 15 : 0)));
    const p = cell * 4;
    reliefImage.data[p] = tone; reliefImage.data[p + 1] = tone;
    reliefImage.data[p + 2] = tone; reliefImage.data[p + 3] = 115;
  }
  reliefCtx.putImageData(reliefImage, 0, 0);
  baseCtx.globalCompositeOperation = "soft-light";
  baseCtx.drawImage(relief, 0, 0);
  baseCtx.globalCompositeOperation = "source-over";
  // Vector paths are rasterized once, not submitted every animation frame. On a software-backed
  // canvas the detailed coastline alone otherwise costs over 100 ms per frame at Europe zoom.
  for (const offset of [-GRID_W, 0, GRID_W]) {
    baseCtx.save(); baseCtx.translate(offset, 0);
    baseCtx.strokeStyle = "rgba(8,18,19,.75)"; baseCtx.lineWidth = 0.4; baseCtx.stroke(coasts);
    baseCtx.strokeStyle = "rgba(162,179,170,.19)"; baseCtx.lineWidth = 0.16; baseCtx.stroke(coasts);
    baseCtx.strokeStyle = "rgba(181,194,176,.22)"; baseCtx.lineWidth = 0.16; baseCtx.stroke(borders);
    baseCtx.restore();
  }

  function clampCamera(): void {
    camera.zoom = Math.max(0.35, Math.min(12, camera.zoom));
    camera.x = ((camera.x % GRID_W) + GRID_W) % GRID_W;
    const halfH = Math.min(GRID_H / 2, height / camera.zoom / 2);
    camera.y = Math.min(GRID_H - halfH, Math.max(halfH, camera.y));
  }

  function project(x: number, y: number): Point {
    let dx = x - camera.x;
    if (dx > GRID_W / 2) dx -= GRID_W;
    if (dx < -GRID_W / 2) dx += GRID_W;
    return { x: width / 2 + dx * camera.zoom, y: height / 2 + (y - camera.y) * camera.zoom };
  }

  function cellToScreen(cell: number): Point {
    return project((cell % GRID_W) + 0.5, Math.floor(cell / GRID_W) + 0.5);
  }

  function screenToCell(x: number, y: number): number {
    const wx = Math.floor(camera.x + (x - width / 2) / camera.zoom);
    const wy = Math.floor(camera.y + (y - height / 2) / camera.zoom);
    if (wy < 0 || wy >= GRID_H) return -1;
    return wy * GRID_W + ((wx % GRID_W) + GRID_W) % GRID_W;
  }

  function paintOwner(cell: number): void {
    if (cell < 0 || cell >= owners.length) return;
    const owner = (owners[cell] ?? 0) & OWNER_MASK;
    const color = OWNERS[owner];
    const p = cell * 4;
    if (!color || owner === 0 || !((terrain[cell] ?? 0) & TERRAIN_LAND_BIT)) {
      ownerImage.data[p + 3] = 0;
      return;
    }
    const border = ((owners[cell - 1] ?? 0) & OWNER_MASK) !== owner
      || ((owners[cell + 1] ?? 0) & OWNER_MASK) !== owner
      || ((owners[cell - GRID_W] ?? 0) & OWNER_MASK) !== owner
      || ((owners[cell + GRID_W] ?? 0) & OWNER_MASK) !== owner;
    const elevation = (terrain[cell] ?? 0) & 31;
    const shade = 1 - elevation * 0.003;
    ownerImage.data[p] = color[0] * shade;
    ownerImage.data[p + 1] = color[1] * shade;
    ownerImage.data[p + 2] = color[2] * shade;
    ownerImage.data[p + 3] = border ? 151 : 102;
  }

  function mark(cell: number): void {
    if (cell < 0 || cell >= owners.length) return;
    paintOwner(cell);
    dirtyTiles.add(Math.floor(cell / GRID_W / 64) * 32 + Math.floor((cell % GRID_W) / 64));
  }

  function flush(): void {
    if (dirtyTiles.size === 0) return;
    if (dirtyTiles.size > 96) ownerCtx.putImageData(ownerImage, 0, 0);
    else for (const tile of dirtyTiles) {
      ownerCtx.putImageData(ownerImage, 0, 0, (tile % 32) * 64, Math.floor(tile / 32) * 64, 64, 64);
    }
    dirtyTiles.clear();
    ownershipRevision++;
  }

  function applyDeltas(deltas: Uint32Array): void {
    for (let i = 0; i + 1 < deltas.length; i += 2) {
      const cell = deltas[i] ?? -1;
      if (cell >= 0 && cell < owners.length) owners[cell] = deltas[i + 1] ?? 0;
    }
    for (let i = 0; i + 1 < deltas.length; i += 2) {
      const cell = deltas[i] ?? -1;
      mark(cell); mark(cell - 1); mark(cell + 1); mark(cell - GRID_W); mark(cell + GRID_W);
    }
  }

  function initState(sim: ReadonlySimState | null): void {
    if (sim === stateRef) return;
    stateRef = sim;
    owners.fill(0); ownerImage.data.fill(0);
    trails.clear(); launches.length = 0; interceptions.length = 0; engagementCursor = 0; blasts.length = 0; lastImpactId = -1;
    if (sim) {
      owners.set(sim.world.ownership);
      for (let cell = 0; cell < owners.length; cell++) if ((owners[cell] ?? 0) & OWNER_MASK) paintOwner(cell);
    }
    ownerCtx.putImageData(ownerImage, 0, 0);
    dirtyTiles.clear();
    ownershipRevision++;
  }

  function geography(): void {
    ctx.fillStyle = OCEAN;
    ctx.fillRect(0, 0, width, height);
    const first = Math.floor((camera.x - width / camera.zoom / 2) / GRID_W);
    const last = Math.floor((camera.x + width / camera.zoom / 2) / GRID_W);
    ctx.imageSmoothingEnabled = true;
    // Bilinear sampling keeps pan/zoom interactive; high-quality resampling is a CPU filter in
    // several browser configurations and costs more than the entire simulation frame budget.
    ctx.imageSmoothingQuality = "low";
    for (let world = first; world <= last; world++) {
      const x = width / 2 + (world * GRID_W - camera.x) * camera.zoom;
      const y = height / 2 - camera.y * camera.zoom;
      if (camera.zoom < 1.5) ctx.drawImage(base, x, y, GRID_W * camera.zoom, GRID_H * camera.zoom);
      // Coastline detail is redrawn at viewport resolution on camera changes. Each segment is
      // culled before submission, so a European view never rasterizes distant Pacific islands.
      if (camera.zoom >= 1.5) {
        const minX = camera.x - width / (2 * camera.zoom) - world * GRID_W;
        const maxX = camera.x + width / (2 * camera.zoom) - world * GRID_W;
        const minY = camera.y - height / (2 * camera.zoom);
        const maxY = camera.y + height / (2 * camera.zoom);
        ctx.save(); ctx.translate(x, y); ctx.scale(camera.zoom, camera.zoom);
        for (const country of countryShapes) {
          if (country.maxX < minX || country.minX > maxX || country.maxY < minY || country.minY > maxY) continue;
          ctx.fillStyle = country.color; ctx.fill(country.path, "evenodd");
        }
        ctx.globalCompositeOperation = "soft-light"; ctx.drawImage(relief, 0, 0);
        ctx.globalCompositeOperation = "source-over";
        const visibleCoasts = new Path2D();
        const visibleBorders = new Path2D();
        for (const segment of coastSegments) {
          if (segment.maxX < minX || segment.minX > maxX || segment.maxY < minY || segment.minY > maxY) continue;
          visibleCoasts.addPath(segment.path);
        }
        for (const segment of borderSegments) {
          if (segment.maxX < minX || segment.minX > maxX || segment.maxY < minY || segment.minY > maxY) continue;
          visibleBorders.addPath(segment.path);
        }
        ctx.strokeStyle = "rgba(8,18,19,.75)"; ctx.lineWidth = 1.2 / camera.zoom; ctx.stroke(visibleCoasts);
        ctx.strokeStyle = "rgba(169,185,175,.24)"; ctx.lineWidth = 0.5 / camera.zoom; ctx.stroke(visibleCoasts);
        ctx.strokeStyle = "rgba(179,193,177,.25)"; ctx.lineWidth = 0.65 / camera.zoom; ctx.stroke(visibleBorders);
        ctx.restore();
      }
    }

    // Geographic graticule stays anchored to the world, rather than sliding like a screen texture.
    ctx.strokeStyle = "rgba(133,162,166,.065)";
    ctx.lineWidth = 1;
    const gap = camera.zoom < 1.2 ? 30 : 10;
    ctx.beginPath();
    for (let lon = -180; lon < 180; lon += gap) {
      const p = project(lonLat(lon, 0).x, 0);
      ctx.moveTo(Math.round(p.x) + 0.5, 0); ctx.lineTo(Math.round(p.x) + 0.5, height);
    }
    for (let lat = -90; lat <= 90; lat += gap) {
      const p = project(0, lonLat(0, lat).y);
      ctx.moveTo(0, Math.round(p.y) + 0.5); ctx.lineTo(width, Math.round(p.y) + 0.5);
    }
    ctx.stroke();
    const shade = ctx.createRadialGradient(width * 0.5, height * 0.45, height * 0.1, width * 0.5, height * 0.5, width * 0.75);
    shade.addColorStop(0, "rgba(7,17,23,0)"); shade.addColorStop(1, "rgba(7,17,23,.28)");
    ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
  }

  function ownership(): void {
    const first = Math.floor((camera.x - width / camera.zoom / 2) / GRID_W);
    const last = Math.floor((camera.x + width / camera.zoom / 2) / GRID_W);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "low";
    for (let world = first; world <= last; world++) {
      const x = width / 2 + (world * GRID_W - camera.x) * camera.zoom;
      const y = height / 2 - camera.y * camera.zoom;
      ctx.drawImage(ownerCanvas, x, y, GRID_W * camera.zoom, GRID_H * camera.zoom);
    }
  }

  function labels(): void {
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const occupied: Rect[] = [];
    const sorted = [...manifest.nations].sort((a, b) => b.cells - a.cells);
    for (const nation of sorted) {
      if (nation.spawnCell < 0 || nation.iso === "ATA") continue;
      const areaPx = nation.cells * camera.zoom * camera.zoom;
      if (areaPx < 3300) continue;
      const override = LABEL_POSITIONS[nation.name];
      const p = override ? project(lonLat(override[0], override[1]).x, lonLat(override[0], override[1]).y)
        : cellToScreen(nation.spawnCell);
      if (p.x < 32 || p.x > width - 32 || p.y < 22 || p.y > height - 42) continue;
      const text = nation.name === "United States of America" ? "UNITED STATES" : nation.name.toUpperCase();
      const fontSize = areaPx > 90000 ? 12 : areaPx > 16000 ? 11 : 9;
      ctx.font = `500 ${fontSize}px ${SANS}`;
      const textWidth = ctx.measureText(text).width + (text.length - 1) * 1.8;
      const rect = { x: p.x - textWidth / 2 - 5, y: p.y - 11, w: textWidth + 10, h: 22 };
      if (occupied.some((r) => rect.x < r.x + r.w && rect.x + rect.w > r.x && rect.y < r.y + r.h && rect.y + rect.h > r.y)) continue;
      occupied.push(rect);
      ctx.fillStyle = "rgba(220,228,213,.57)";
      ctx.shadowColor = "#182622"; ctx.shadowBlur = 5;
      spacedText(text, p.x, p.y, 1.8);
      ctx.shadowBlur = 0;
    }
    for (const [text, lon, lat, minZoom] of SEA_LABELS) {
      if (camera.zoom < minZoom) continue;
      const world = lonLat(lon, lat);
      const p = project(world.x, world.y);
      if (p.x < 65 || p.x > width - 65 || p.y < 30 || p.y > height - 40) continue;
      ctx.font = `italic ${camera.zoom > 2 ? 12 : 10}px Georgia, serif`;
      ctx.fillStyle = "rgba(137,167,179,.36)";
      spacedText(text, p.x, p.y, 2.4);
    }
  }

  function spacedText(text: string, x: number, y: number, spacing: number): void {
    const previousAlign = ctx.textAlign;
    ctx.textAlign = "left";
    let cursor = x - (ctx.measureText(text).width + (text.length - 1) * spacing) / 2;
    for (const character of text) {
      ctx.fillText(character, cursor, y);
      cursor += ctx.measureText(character).width + spacing;
    }
    ctx.textAlign = previousAlign;
  }

  function envelopes(sim: ReadonlySimState, opts: AtlasOptions): void {
    for (const inst of opts.knownInstallations) {
      if (inst.hp <= 0) continue;
      const row = sim.arsenal.get(inst.weaponId);
      if (!row) continue;
      const selected = inst.id === opts.selectedId;
      let r = 0;
      let radar = false;
      let reach = false;
      if ((opts.mapLayer === "defense" || selected) && row.archetype === "INTERCEPTOR_SITE") r = row.rangeCells;
      if (opts.mapLayer === "radar" && row.detectionKm > 0) { r = row.detectionKm / KM_PER_CELL; radar = true; }
      if (selected && opts.selectedWeapon && inst.ownerId === 1 && inst.type === "SILO") {
        r = opts.selectedWeapon.rangeKm / KM_PER_CELL; reach = true;
      }
      if (r <= 0) continue;
      const p = cellToScreen(inst.cell);
      r *= camera.zoom;
      const friendly = inst.ownerId === 1;
      const rgb = reach ? "184,200,154" : radar ? "121,185,199" : friendly ? "180,203,154" : "221,143,113";
      circle(ctx, p.x, p.y, r);
      ctx.fillStyle = `rgba(${rgb},.035)`; ctx.fill();
      ctx.strokeStyle = `rgba(${rgb},${selected ? ".56" : ".30"})`;
      ctx.lineWidth = selected ? 1.2 : 0.8;
      ctx.setLineDash(radar ? [2, 6] : reach ? [7, 5] : [3, 4]); ctx.stroke(); ctx.setLineDash([]);
      if (radar) {
        const angle = reducedMotion ? 0 : ((sim.tick + opts.alpha) / 28 + inst.id) % TAU;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + Math.cos(angle) * r, p.y + Math.sin(angle) * r);
        ctx.strokeStyle = `rgba(${rgb},.11)`; ctx.stroke();
      }
    }
  }

  function tacticalZones(sim: ReadonlySimState, opts: AtlasOptions): void {
    const tactical = sim.tactical;
    if (!tactical) return;
    const reconEnd = tactical.reconUntil[1] ?? 0;
    if (reconEnd > sim.tick) {
      const cell = tactical.reconCells[1] ?? -1;
      const p = cellToScreen(cell);
      const radius = 45 * camera.zoom;
      ctx.fillStyle = "rgba(118,176,193,.025)";
      circle(ctx, p.x, p.y, radius); ctx.fill();
      ctx.strokeStyle = "rgba(149,210,220,.3)"; ctx.lineWidth = 1;
      ctx.setLineDash([2, 7]); ctx.stroke(); ctx.setLineDash([]);
      const sweep = reducedMotion ? 0 : (sim.tick + opts.alpha) / 38;
      ctx.beginPath(); ctx.moveTo(p.x, p.y);
      ctx.arc(p.x, p.y, radius, sweep - 0.2, sweep); ctx.closePath();
      ctx.fillStyle = "rgba(133,211,219,.04)"; ctx.fill();
      ctx.strokeStyle = "rgba(133,211,219,.16)";
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + Math.cos(sweep) * radius, p.y + Math.sin(sweep) * radius); ctx.stroke();
      ctx.font = `9px ${MONO}`; ctx.textAlign = "center"; ctx.fillStyle = "rgba(166,211,217,.7)";
      ctx.fillText(`RECON ACTIVE  ${Math.ceil((reconEnd - sim.tick) / 10)}S`, p.x, p.y - radius - 9);
    }
    for (const zone of tactical.airZones) {
      if (zone.untilTick <= sim.tick) continue;
      const p = cellToScreen(zone.cell);
      const radius = zone.radius * camera.zoom;
      const friendly = zone.ownerId === 1;
      const rgb = friendly ? "134,193,207" : "222,158,125";
      circle(ctx, p.x, p.y, radius);
      ctx.fillStyle = `rgba(${rgb},.07)`; ctx.fill();
      ctx.strokeStyle = `rgba(${rgb},.46)`; ctx.setLineDash([8, 5]); ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
      ctx.textAlign = "center"; ctx.font = `9px ${MONO}`; ctx.fillStyle = `rgba(${rgb},.8)`;
      ctx.fillText(`AIR COVER  ${Math.ceil((zone.untilTick - sim.tick) / 10)}S`, p.x, p.y - radius - 9);
    }
  }

  function installations(sim: ReadonlySimState, opts: AtlasOptions): void {
    const living = opts.knownInstallations.filter((inst) => inst.hp > 0);
    const labelBoxes: Rect[] = [];
    const sorted = [...living].sort((a, b) => Number(b.id === opts.selectedId) - Number(a.id === opts.selectedId));
    for (const inst of sorted) {
      if (camera.zoom < 1.4 && inst.id !== opts.selectedId && inst.type !== "COMMAND") continue;
      const p = cellToScreen(inst.cell);
      if (p.x < -20 || p.x > width + 20 || p.y < -20 || p.y > height + 20) continue;
      const selected = inst.id === opts.selectedId;
      const hover = opts.hoverCell >= 0 && Math.hypot(p.x - cellToScreen(opts.hoverCell).x, p.y - cellToScreen(opts.hoverCell).y) < 14;
      const friendly = inst.ownerId === 1;
      const color = friendly ? FRIEND : HOSTILE;
      const iconR = camera.zoom < 1.4 && !selected ? 6 : camera.zoom < 3 ? 8 : 10;
      if (selected || hover) {
        ctx.fillStyle = selected ? "rgba(221,228,187,.10)" : "rgba(235,230,208,.06)";
        circle(ctx, p.x, p.y, selected ? 23 : 21); ctx.fill();
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.globalAlpha = selected ? 0.7 : 0.35;
        circle(ctx, p.x, p.y, selected ? 23 : 21); ctx.stroke(); ctx.globalAlpha = 1;
        if (selected) {
          ctx.beginPath();
          for (let k = 0; k < 4; k++) {
            const a = k * Math.PI / 2;
            ctx.moveTo(p.x + Math.cos(a) * 26, p.y + Math.sin(a) * 26);
            ctx.lineTo(p.x + Math.cos(a) * 30, p.y + Math.sin(a) * 30);
          }
          ctx.stroke();
        }
      }
      ctx.fillStyle = "rgba(16,27,26,.93)";
      ctx.beginPath(); ctx.roundRect(p.x - iconR - 5, p.y - iconR - 5, iconR * 2 + 10, iconR * 2 + 10, 6); ctx.fill();
      ctx.strokeStyle = friendly ? "rgba(209,222,175,.3)" : "rgba(231,161,129,.3)";
      ctx.lineWidth = 0.75; ctx.stroke();
      ctx.strokeStyle = color; ctx.lineWidth = 1.35;
      glyph(ctx, inst.type, p.x, p.y, iconR);
      if (inst.hp < inst.maxHp) {
        ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(240,161,128,.3)";
        circle(ctx, p.x, p.y, iconR + 9); ctx.stroke();
        ctx.beginPath(); ctx.arc(p.x, p.y, iconR + 9, -Math.PI / 2, -Math.PI / 2 + TAU * inst.hp / inst.maxHp);
        ctx.strokeStyle = color; ctx.stroke();
      }
      if (inst.type === "SAM_SITE" && camera.zoom > 2) {
        const row = sim.arsenal.get(inst.weaponId);
        const max = row?.archetype === "INTERCEPTOR_SITE" ? row.interceptors : 8;
        const segments = Math.min(6, max);
        const lit = Math.ceil(inst.interceptors / Math.max(1, max) * segments);
        for (let i = 0; i < segments; i++) {
          ctx.fillStyle = i < lit ? (inst.interceptors <= 2 ? "#e8b675" : color) : "rgba(229,227,204,.15)";
          ctx.fillRect(p.x - segments * 2.5 + i * 5 + 0.5, p.y + iconR + 8, 4, 3);
        }
      }
      if (!selected && !hover) continue;
      const name = TYPE_LABEL[inst.type] ?? inst.type;
      const suffix = inst.type === "SAM_SITE" ? `  ${inst.interceptors}` : "";
      const text = name + suffix;
      ctx.font = `500 10px ${MONO}`;
      const tw = ctx.measureText(text).width;
      const tx = p.x + 35;
      const ty = p.y - 1;
      const box = { x: tx - 6, y: ty - 12, w: tw + 12, h: 24 };
      if (!selected && labelBoxes.some((r) => box.x < r.x + r.w && box.x + box.w > r.x && box.y < r.y + r.h && box.y + box.h > r.y)) continue;
      labelBoxes.push(box);
      ctx.fillStyle = "rgba(21,32,31,.78)"; ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillStyle = selected ? color : friendly ? "#cbd1b7" : "#cdab98";
      ctx.fillText(text, tx, ty);
    }
  }

  function targets(opts: AtlasOptions): void {
    if (opts.hoverCell < 0) return;
    const p = cellToScreen(opts.hoverCell);
    const selected = opts.knownInstallations.find((inst) => inst.id === opts.selectedId && inst.hp > 0);
    if (opts.placement) {
      const valid = ((owners[opts.hoverCell] ?? 0) & OWNER_MASK) === 1 && !!((terrain[opts.hoverCell] ?? 0) & TERRAIN_LAND_BIT);
      ctx.strokeStyle = valid ? FRIEND : HOSTILE; ctx.fillStyle = valid ? "rgba(214,225,176,.07)" : "rgba(233,139,110,.07)";
      circle(ctx, p.x, p.y, 18); ctx.fill(); ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(p.x - 24, p.y); ctx.lineTo(p.x + 24, p.y);
      ctx.moveTo(p.x, p.y - 24); ctx.lineTo(p.x, p.y + 24); ctx.stroke();
      return;
    }
    if (!selected || !opts.selectedWeapon || selected.ownerId !== 1 || selected.type !== "SILO") return;
    const origin = cellToScreen(selected.cell);
    const km = Math.hypot(p.x - origin.x, p.y - origin.y) / camera.zoom * KM_PER_CELL;
    const inRange = km <= opts.selectedWeapon.rangeKm;
    const color = inRange ? FRIEND : HOSTILE;
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.globalAlpha = 0.6;
    ctx.beginPath(); ctx.setLineDash([5, 5]); ctx.moveTo(origin.x, origin.y); ctx.lineTo(p.x, p.y); ctx.stroke(); ctx.setLineDash([]);
    circle(ctx, p.x, p.y, 9); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.moveTo(p.x - 14, p.y); ctx.lineTo(p.x - 5, p.y); ctx.moveTo(p.x + 5, p.y); ctx.lineTo(p.x + 14, p.y);
    ctx.moveTo(p.x, p.y - 14); ctx.lineTo(p.x, p.y - 5); ctx.moveTo(p.x, p.y + 5); ctx.lineTo(p.x, p.y + 14); ctx.stroke();
    const seconds = Math.ceil((km / KM_PER_CELL) / (opts.selectedWeapon.speedCellsPerTick / 65536) / 10);
    ctx.font = `10px ${MONO}`; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    const detail = `${Math.round(km)} KM  /  ${inRange ? `${seconds}S FLIGHT` : "OUT OF RANGE"}`;
    const tw = ctx.measureText(detail).width;
    ctx.fillStyle = "rgba(18,29,27,.95)"; ctx.fillRect(p.x + 17, p.y + 12, tw + 14, 22);
    ctx.fillStyle = color; ctx.fillText(detail, p.x + 24, p.y + 23);
  }

  function groundOffensives(sim: ReadonlySimState): void {
    if (sim.tactical?.mode !== "sovereignty") return;
    for (let owner = 1; owner < sim.tactical.groundOrders.length; owner++) {
      const order = sim.tactical.groundOrders[owner];
      if (!order?.active || order.endsTick <= sim.tick) continue;
      const friendly = owner === 1;
      if (!friendly && !isTracked(sim, 1, { xFp: (order.frontCell % GRID_W) * 65536,
        yFp: Math.floor(order.frontCell / GRID_W) * 65536, ownerId: owner, stealthFp: 0,
        domain: "SURFACE", altitudeBand: "LOW" })) continue;
      const rgb = OWNERS[owner] ?? OWNERS[1] ?? [161, 180, 125];
      const color = friendly ? FRIEND : `rgb(${rgb.join(",")})`;
      const front = cellToScreen(order.frontCell);
      ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";
      if (friendly) {
        const path = order.path.map(cellToScreen);
        ctx.beginPath();
        for (let i = 0; i < path.length; i++) {
          const p = path[i]; if (!p) continue;
          if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = "rgba(225,229,188,.45)"; ctx.setLineDash([5, 6]); ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
        ctx.beginPath();
        for (let i = 0; i < Math.min(path.length, order.cursor); i++) {
          const p = path[i]; if (!p) continue;
          if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = "rgba(223,230,181,.7)"; ctx.lineWidth = 3.5; ctx.stroke();
        const target = cellToScreen(order.targetCell);
        const approach = path[Math.max(0, path.length - 4)] ?? front;
        const angle = Math.atan2(target.y - approach.y, target.x - approach.x);
        ctx.strokeStyle = color; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(target.x - Math.cos(angle - 0.6) * 12, target.y - Math.sin(angle - 0.6) * 12);
        ctx.lineTo(target.x, target.y); ctx.lineTo(target.x - Math.cos(angle + 0.6) * 12, target.y - Math.sin(angle + 0.6) * 12); ctx.stroke();
      }
      // A troop marker at the actual leading cell; five bars encode the selected commitment.
      ctx.fillStyle = "rgba(14,25,23,.95)";
      ctx.beginPath(); ctx.roundRect(front.x - 15, front.y - 12, 30, 24, 5); ctx.fill();
      ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.beginPath(); ctx.roundRect(front.x - 8, front.y - 3, 16, 7, 3); ctx.stroke();
      ctx.fillStyle = color; ctx.fillRect(front.x - 3, front.y - 6, 7, 5);
      ctx.beginPath(); ctx.moveTo(front.x + 3, front.y - 4); ctx.lineTo(front.x + 11, front.y - 7); ctx.stroke();
      const commitment = Math.ceil((sim.players[owner]?.forceRatioPermille ?? 0) / 200);
      for (let k = 0; k < 5; k++) {
        ctx.fillStyle = k < commitment ? color : "rgba(224,229,190,.15)";
        ctx.fillRect(front.x - 12 + k * 5, front.y + 16, 4, 3);
      }
      ctx.restore();
    }
  }

  function groundImpacts(sim: ReadonlySimState, opts: AtlasOptions): void {
    // Presentation time lets the final explosion finish after a victory freezes the simulation.
    // Tick age still expires effects correctly when deterministic test/replay time advances.
    const now = performance.now();
    for (const event of sim.impacts) {
      if (event.id <= lastImpactId) continue;
      lastImpactId = event.id;
      const age = Math.max(0, (sim.tick - event.tick) * 100);
      if (age > 2800) continue;
      const ownedGround = ((sim.world.ownership[event.cell] ?? 0) & OWNER_MASK) === 1;
      const visible = !sim.tactical || event.ownerId === 1 || ownedGround || isTracked(sim, 1, {
        xFp: (event.cell % GRID_W) * 65536, yFp: Math.floor(event.cell / GRID_W) * 65536,
        ownerId: event.ownerId, stealthFp: 0, domain: "SURFACE", altitudeBand: "LOW",
      });
      if (!visible) continue;
      // Simultaneous warheads at one cell share a larger detonation instead of allocating an
      // unbounded number of particles. Every authoritative event is consumed exactly once.
      const combined = blasts.find((blast) => blast.cell === event.cell && Math.abs(blast.tick - event.tick) <= 1);
      if (combined) {
        combined.count++; combined.damage = Math.max(combined.damage, event.damageHp);
        combined.hit ||= event.hit;
      } else {
        blasts.push({ id: event.id, tick: event.tick, cell: event.cell, damage: event.damageHp,
          hit: event.hit, born: now - age, count: 1 });
        if (blasts.length > 32) blasts.shift();
      }
    }
    for (let index = blasts.length - 1; index >= 0; index--) {
      const blast = blasts[index];
      if (!blast) continue;
      const ageMs = Math.max(now - blast.born, (sim.tick + opts.alpha - blast.tick) * 100);
      if (ageMs >= 2800) { blasts.splice(index, 1); continue; }
      const p = cellToScreen(blast.cell);
      if (p.x < -120 || p.y < -120 || p.x > width + 120 || p.y > height + 120) continue;
      const t = Math.max(0, ageMs / 1000);
      const radius = (16 + Math.min(26, Math.sqrt(Math.max(0, blast.damage))))
        * (blast.hit ? 1 : 0.64) * Math.min(1.7, 1 + (blast.count - 1) * 0.08)
        * (camera.zoom < 1.4 ? 0.65 : 1);
      ctx.save();
      if (reducedMotion) {
        // A steady ember mark and fading halo, with no flash, expanding rings or flying debris.
        ctx.globalAlpha = (1 - t / 2.8) * 0.8;
        ctx.fillStyle = "rgba(223,129,66,.28)"; circle(ctx, p.x, p.y, radius); ctx.fill();
        ctx.strokeStyle = "#dfa564"; ctx.lineWidth = 1.5; circle(ctx, p.x, p.y, radius * 0.75); ctx.stroke();
        ctx.fillStyle = "#e7b776"; circle(ctx, p.x, p.y, 4); ctx.fill();
        ctx.restore(); continue;
      }

      // Scorched ground anchors the smoke to the impact cell throughout the effect.
      ctx.fillStyle = `rgba(20,22,20,${Math.max(0, 0.48 * (1 - t / 2.8))})`;
      ctx.beginPath(); ctx.ellipse(p.x, p.y + 3, radius * 0.72, radius * 0.28, 0, 0, TAU); ctx.fill();
      if (t < 0.9) {
        const flashFade = Math.max(0, 1 - t / 0.9);
        const shock = radius * (0.5 + t * 3.7);
        ctx.strokeStyle = `rgba(245,218,162,${flashFade * 0.65})`;
        ctx.lineWidth = 2.6 * flashFade + 0.5;
        ctx.beginPath(); ctx.ellipse(p.x, p.y + 2, shock, shock * 0.62, 0, 0, TAU); ctx.stroke();
        const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius * (2 + t));
        glow.addColorStop(0, `rgba(255,222,130,${flashFade * 0.7})`);
        glow.addColorStop(0.3, `rgba(244,122,38,${flashFade * 0.48})`);
        glow.addColorStop(1, "rgba(240,102,24,0)");
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = glow; circle(ctx, p.x, p.y, radius * (2 + t)); ctx.fill();
        ctx.globalCompositeOperation = "source-over";
      }

      // Five slow smoke lobes, seeded by impact id, never a simulation RNG call.
      const smokeAge = Math.max(0, t - 0.17);
      const smokeOpacity = Math.min(0.66, smokeAge * 1.7) * Math.min(1, (2.8 - t) / 0.85);
      for (let k = 0; k < 5; k++) {
        const seed = ((Math.imul(blast.id + 13, 73 + k * 29) >>> 0) % 997) / 997;
        const direction = k * TAU / 5 + seed;
        const px = p.x + Math.cos(direction) * radius * smokeAge * 0.3 + smokeAge * 4;
        const py = p.y - smokeAge * (12 + seed * 7) + Math.sin(direction) * radius * 0.22;
        const smokeRadius = Math.max(1, radius * (0.27 + smokeAge * 0.34 + seed * 0.12));
        const smoke = ctx.createRadialGradient(px, py, smokeRadius * 0.1, px, py, smokeRadius);
        smoke.addColorStop(0, `rgba(48,48,40,${smokeOpacity})`);
        smoke.addColorStop(0.68, `rgba(56,56,45,${smokeOpacity * 0.8})`);
        smoke.addColorStop(1, "rgba(38,43,35,0)");
        ctx.fillStyle = smoke; circle(ctx, px, py, smokeRadius); ctx.fill();
      }
      if (t < 0.92) {
        const fireFade = Math.max(0, 1 - t / 0.92);
        const fireRadius = radius * (0.35 + Math.sin(Math.min(1, t / 0.6) * Math.PI / 2));
        const fire = ctx.createRadialGradient(p.x, p.y - fireRadius * 0.22, 0, p.x, p.y, fireRadius * 1.5);
        fire.addColorStop(0, `rgba(255,254,209,${fireFade})`);
        fire.addColorStop(0.24, `rgba(255,218,104,${fireFade})`);
        fire.addColorStop(0.52, `rgba(248,126,34,${fireFade * 0.95})`);
        fire.addColorStop(0.85, `rgba(176,63,20,${fireFade * 0.4})`);
        fire.addColorStop(1, "rgba(125,50,18,0)");
        ctx.fillStyle = fire;
        for (let k = 0; k < 7; k++) {
          const direction = k * TAU / 7 + blast.id;
          circle(ctx, p.x + Math.cos(direction) * fireRadius * 0.38,
            p.y + Math.sin(direction) * fireRadius * 0.3 - fireRadius * 0.2, fireRadius * 0.66);
          ctx.fill();
        }
      }
      if (t < 1.35) {
        const debrisFade = Math.max(0, 1 - t / 1.35);
        ctx.lineWidth = 1.5;
        for (let k = 0; k < 10; k++) {
          const seed = ((Math.imul(blast.id + 3, k * 53 + 139) >>> 0) % 991) / 991;
          const angle = k * TAU / 10 + seed * 0.5;
          const travel = (12 + seed * 32) * t;
          const px = p.x + Math.cos(angle) * travel;
          const py = p.y + Math.sin(angle) * travel * 0.6 - Math.sin(t / 1.35 * Math.PI) * (5 + seed * 13);
          ctx.strokeStyle = `rgba(255,${Math.floor(163 + seed * 65)},89,${debrisFade})`;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - Math.cos(angle) * (2 + debrisFade * 3), py - Math.sin(angle) * 2); ctx.stroke();
        }
      }
      if (t > 0.5) {
        ctx.fillStyle = `rgba(225,108,30,${Math.max(0, (1 - t / 2.8) * 0.65)})`;
        circle(ctx, p.x + 3, p.y + 2, 2.1); ctx.fill(); circle(ctx, p.x - 4, p.y - 1, 1.5); ctx.fill();
      }
      ctx.restore();
    }
  }

  /** Presentation-only launch signatures anchored to the true flight origin. */
  function launchSignatures(sim: ReadonlySimState, opts: AtlasOptions): void {
    const now = performance.now();
    for (let index = launches.length - 1; index >= 0; index--) {
      const launch = launches[index];
      if (!launch) continue;
      const ageMs = Math.max(now - launch.born, (sim.tick + opts.alpha - launch.launchTick) * 100);
      if (ageMs > 4600) { launches.splice(index, 1); continue; }
      const p = project(launch.x, launch.y);
      if (p.x < -140 || p.y < -140 || p.x > width + 140 || p.y > height + 140) continue;
      const t = Math.max(0, ageMs / 1000);
      const ownerColor = launch.owner === 1 ? '218,225,180' : '245,155,112';
      const scale = Math.min(1.35, .72 + camera.zoom * .1);
      ctx.save();
      if (reducedMotion) {
        ctx.fillStyle = `rgba(${ownerColor},${Math.max(0, .34 - t * .11)})`;
        circle(ctx, p.x, p.y, (7 + t * 6) * scale); ctx.fill();
        ctx.restore(); continue;
      }
      // The exhaust flare is brief; broad dust and smoke remain attached to the battery after departure.
      if (t < .72) {
        const flare = Math.max(0, 1 - t / .72);
        const glowRadius = (8 + t * 15) * scale;
        const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowRadius);
        glow.addColorStop(0, `rgba(255,249,202,${flare})`);
        glow.addColorStop(.22, `rgba(255,188,91,${flare * .92})`);
        glow.addColorStop(.58, `rgba(235,105,42,${flare * .38})`);
        glow.addColorStop(1, 'rgba(225,88,28,0)');
        ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = glow;
        circle(ctx, p.x, p.y, glowRadius); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      }
      const dustFade = Math.max(0, 1 - t / 2.2);
      ctx.fillStyle = `rgba(103,96,77,${dustFade * .42})`;
      ctx.beginPath(); ctx.ellipse(p.x, p.y + 3 * scale, (7 + t * 15) * scale, (2.5 + t * 5) * scale, 0, 0, TAU); ctx.fill();
      const smokeT = Math.max(0, t - .12);
      const smokeFade = Math.max(0, 1 - smokeT / 4.4);
      for (let lobe = 0; lobe < 6; lobe++) {
        const drift = (lobe - 2.5) * (2.7 + smokeT * 1.9);
        const sx = p.x + drift * scale;
        const sy = p.y - (13 + lobe * 5 + smokeT * (17 + lobe * 3)) * scale;
        const radius = (4 + lobe * 1.6 + smokeT * 4.1) * scale;
        const smoke = ctx.createRadialGradient(sx, sy, radius * .12, sx, sy, radius);
        smoke.addColorStop(0, `rgba(68,66,58,${smokeFade * .44})`);
        smoke.addColorStop(.66, `rgba(84,82,70,${smokeFade * .25})`);
        smoke.addColorStop(1, 'rgba(65,64,56,0)');
        ctx.fillStyle = smoke; circle(ctx, sx, sy, radius); ctx.fill();
      }
      ctx.restore();
    }
  }

  function effects(sim: ReadonlySimState, opts: AtlasOptions): void {
    const active = new Set<number>();
    for (const m of sim.munitions) {
      if (!m.active) continue;
      if (sim.tactical && !isTracked(sim, 1, {
        xFp: m.xFp, yFp: m.yFp, ownerId: m.ownerId, stealthFp: m.stealthFp,
        domain: "AIR", altitudeBand: m.altitudeBand,
      })) continue;
      active.add(m.id);
      const pose = flightGeometry(m, sim.tick, opts.alpha, camera.zoom);
      const x = pose.x, y = pose.y;
      let trail = trails.get(m.id);
      if (!trail || trail.launchTick !== m.launchTick) {
        trail = { launchTick: m.launchTick, x: m.xFp / 65536, y: m.yFp / 65536 };
        trails.set(m.id, trail);
        launches.push({ id: m.id, launchTick: m.launchTick, x: trail.x, y: trail.y, owner: m.ownerId,
          kind: m.munitionClass, born: performance.now() });
        if (launches.length > 48) launches.shift();
      }
      const ground = project(x, y);
      const p = { x: ground.x, y: ground.y - pose.height };
      const origin = project(trail.x, trail.y);
      const target = cellToScreen(m.targetCell);
      const color = m.ownerId === 1 ? "#e6ebc7" : "#f3b294";
      if (pose.height > 9) {
        // Ground registration stays visible: the raised body is a height diagram, not a detour north.
        ctx.save(); ctx.strokeStyle = 'rgba(213,226,213,.35)'; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
        ctx.beginPath(); ctx.moveTo(ground.x, ground.y - 2); ctx.lineTo(p.x, p.y + 6); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = 'rgba(7,18,23,.65)';
        ctx.beginPath(); ctx.ellipse(ground.x, ground.y, 6, 2.5, pose.heading, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(222,232,209,.58)';
        ctx.beginPath(); ctx.moveTo(ground.x - 3, ground.y); ctx.lineTo(ground.x + 3, ground.y);
        ctx.moveTo(ground.x, ground.y - 3); ctx.lineTo(ground.x, ground.y + 3); ctx.stroke();
        if (m.munitionClass === 'BALLISTIC' || m.munitionClass === 'HYPERSONIC') {
          // A short dashed altitude trace, not smoke through empty space or an invented ground route.
          ctx.strokeStyle = m.ownerId === 1 ? 'rgba(228,237,192,.35)' : 'rgba(243,178,148,.4)';
          ctx.setLineDash([3, 5]); ctx.beginPath();
          for (let n = 0; n <= 12; n++) {
            const q = Math.max(0, pose.progress - .27) + Math.min(.27, pose.progress) * n / 12;
            const px = ground.x - pose.dx * (pose.progress - q);
            const py = ground.y - pose.dy * (pose.progress - q) - sampleFlightEnvelope(m.munitionClass, q).height * pose.altitudeScale;
            if (n === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
      flightVehicle(ctx, m.munitionClass, p, pose.angle, Math.min(1.16, .78 + camera.zoom * .045), color,
        pose.powered ? Math.min(110, Math.hypot(ground.x - origin.x, ground.y - origin.y)) : 0,
        sim.tick + opts.alpha + m.id, reducedMotion, pose.powered);
      if (m.ownerId !== 1) {
        ctx.strokeStyle = "rgba(244,152,112,.35)"; ctx.lineWidth = 1;
        circle(ctx, target.x, target.y, reducedMotion ? 6 : 5 + ((sim.tick + opts.alpha) % 10) * 0.5); ctx.stroke();
      }
    }
    for (const id of trails.keys()) if (!active.has(id)) trails.delete(id);
    launchSignatures(sim, opts);
    const now = performance.now();
    // Consume append-only authoritative events once. Old events never restart after an effect cap.
    if (engagementCursor > sim.engagements.length) engagementCursor = 0;
    for (let i = engagementCursor; i < sim.engagements.length; i++) {
      const event = sim.engagements[i];
      if (!event || sim.tick - event.tick > 12) continue;
      const knownSite = opts.knownInstallations.find((inst) => inst.id === event.siteInstallationId);
      const actualSite = sim.installations[event.siteInstallationId];
      const site = knownSite ?? (actualSite?.ownerId === 1 ? actualSite : null);
      const target = sim.munitions[event.munitionId];
      // Pool slots may have been reused in a batched tick. Never borrow a later launch's identity.
      const originalTrack = event.trajectory ?? (target && target.launchTick <= event.tick ? target : null);
      const ownTrack = originalTrack?.ownerId === 1;
      if (sim.tactical && !knownSite && !ownTrack && !isTracked(sim, 1, {
        xFp: event.xFp, yFp: event.yFp, ownerId: originalTrack?.ownerId ?? 0, stealthFp: originalTrack?.stealthFp ?? 0,
        domain: "AIR", altitudeBand: originalTrack?.altitudeBand ?? "LOW",
      })) continue;
      const from = site ? { x: site.cell % GRID_W + .5, y: Math.floor(site.cell / GRID_W) + .5 } : null;
      const cellX = event.xFp / 65536, cellY = event.yFp / 65536;
      let dx = from ? cellX - from.x : 0;
      if (dx > GRID_W / 2) dx -= GRID_W; if (dx < -GRID_W / 2) dx += GRID_W;
      const distance = from ? Math.hypot(dx, cellY - from.y) : 0;
      const eventPose = originalTrack ? flightGeometry({ ...originalTrack, xFp: event.xFp, yFp: event.yFp }, event.tick + 1, 0, camera.zoom) : null;
      interceptions.push({ tick: event.tick, born: now, cellX, cellY, hit: event.hit, from,
        owner: site?.ownerId ?? 0, duration: site && !reducedMotion ? Math.min(.64, .34 + distance * .014) : 0,
        targetClass: event.hit && originalTrack ? originalTrack.munitionClass : null,
        targetAngle: eventPose?.angle ?? 0, targetHeight: eventPose ? eventPose.height / eventPose.altitudeScale : 0,
        targetDistance: eventPose ? eventPose.totalPixels / camera.zoom : 0, targetPowered: eventPose?.powered ?? true });
    }
    engagementCursor = sim.engagements.length;
    if (interceptions.length > 96) interceptions.splice(0, interceptions.length - 96);
    for (let i = interceptions.length - 1; i >= 0; i--) {
      const flight = interceptions[i];
      if (!flight) continue;
      const age = Math.max((sim.tick + opts.alpha - flight.tick) / 10, (now - flight.born) / 1000);
      if (age > flight.duration + .7) { interceptions.splice(i, 1); continue; }
      const p = project(flight.cellX, flight.cellY);
      p.y -= flight.targetHeight * Math.min(108, Math.max(28, Math.sqrt(flight.targetDistance * camera.zoom) * 4));
      if (flight.from && age < flight.duration && !reducedMotion) {
        const from = project(flight.from.x, flight.from.y);
        // Follow the short side of the map seam, even if one endpoint is outside the viewport.
        const worldScreen = GRID_W * camera.zoom;
        if (p.x - from.x > worldScreen / 2) from.x += worldScreen;
        if (p.x - from.x < -worldScreen / 2) from.x -= worldScreen;
        const dx = p.x - from.x, dy = p.y - from.y;
        const t = Math.max(0, age / flight.duration), progress = t * (.7 + .3 * t);
        const arc = Math.sin(progress * Math.PI) * Math.min(11, Math.hypot(dx, dy) * .13);
        const angle = Math.atan2(dy, dx), nx = -Math.sin(angle), ny = Math.cos(angle);
        const rocket = { x: from.x + dx * progress + nx * arc, y: from.y + dy * progress + ny * arc };
        // Briefly retain a killed target at its recorded intercept point; no simulation entity is revived.
        if (flight.targetClass) flightVehicle(ctx, flight.targetClass, p, flight.targetAngle,
          Math.min(1.16, .78 + camera.zoom * .045), flight.owner === 1 ? HOSTILE : FRIEND, 0, 0, true, flight.targetPowered);
        flightVehicle(ctx, "INTERCEPTOR", rocket, angle, Math.min(1.05, .78 + camera.zoom * .04),
          flight.owner === 1 ? "#c8f0f3" : "#e9c6aa", Math.min(70, Math.hypot(dx, dy) * progress), age * 24, false);
        // Compact launch plume at the battery, never a line extending to the target.
        if (t < .35) {
          ctx.fillStyle = `rgba(244,214,155,${(.35 - t) * .65})`;
          circle(ctx, from.x, from.y, 4 + t * 12); ctx.fill();
        }
        continue;
      }
      const burstAge = Math.max(0, age - flight.duration);
      const fade = Math.max(0, 1 - burstAge / .7);
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.strokeStyle = flight.hit ? "#d2f4f4" : "#dca56f"; ctx.lineWidth = 1.2;
      circle(ctx, p.x, p.y, reducedMotion ? 6 : 3 + burstAge * (flight.hit ? 26 : 12)); ctx.stroke();
      if (flight.hit) {
        ctx.shadowColor = "#c9f3ff"; ctx.shadowBlur = reducedMotion ? 0 : 13 * fade;
        ctx.fillStyle = "#f2fcdd"; circle(ctx, p.x, p.y, Math.max(1, 5 - burstAge * 7)); ctx.fill();
        ctx.shadowBlur = 0;
        for (let k = 0; k < (reducedMotion ? 0 : 6); k++) {
          const a = k * TAU / 6 + flight.cellX, radius = burstAge * 20;
          ctx.beginPath(); ctx.moveTo(p.x + Math.cos(a) * radius, p.y + Math.sin(a) * radius);
          ctx.lineTo(p.x + Math.cos(a) * (radius + 4), p.y + Math.sin(a) * (radius + 4)); ctx.stroke();
        }
      }
      ctx.restore();
    }
    groundImpacts(sim, opts);
    const pool = sim.sorties;
    for (let slot = 0; slot < pool.state.length; slot++) {
      const state = pool.state[slot] ?? 0;
      if (!state || state === 5) continue;
      const p = project((pool.posXFp[slot] ?? 0) / 65536, (pool.posYFp[slot] ?? 0) / 65536);
      const angle = Math.atan2((pool.wayYFp[slot] ?? 0) - (pool.posYFp[slot] ?? 0), (pool.wayXFp[slot] ?? 0) - (pool.posXFp[slot] ?? 0));
      flightVehicle(ctx, "AIRCRAFT", p, angle, Math.min(1.16, .78 + camera.zoom * .045),
        (pool.ownerId[slot] ?? 0) === 1 ? "#b8d7db" : HOSTILE, 40, sim.tick + opts.alpha, reducedMotion);
    }
  }

  function scaleAndPosition(hoverCell: number): void {
    const targetKm = 100 * KM_PER_CELL / camera.zoom;
    const km = targetKm >= 1000 ? 1000 : targetKm >= 500 ? 500 : targetKm >= 200 ? 200 : targetKm >= 100 ? 100 : 50;
    const px = km / KM_PER_CELL * camera.zoom;
    ctx.strokeStyle = "rgba(183,205,191,.5)"; ctx.fillStyle = "rgba(192,211,199,.6)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(24, height - 27); ctx.lineTo(24 + px, height - 27);
    ctx.moveTo(24, height - 30); ctx.lineTo(24, height - 24);
    ctx.moveTo(24 + px, height - 30); ctx.lineTo(24 + px, height - 24); ctx.stroke();
    ctx.font = `9px ${MONO}`; ctx.textAlign = "left"; ctx.textBaseline = "bottom";
    ctx.fillText(`${km} KM`, 24, height - 34);
    if (hoverCell >= 0) {
      const lon = ((hoverCell % GRID_W) / GRID_W) * 360 - 180;
      const lat = 90 - (Math.floor(hoverCell / GRID_W) / GRID_H) * 180;
      ctx.fillStyle = "rgba(174,194,182,.44)";
      ctx.fillText(`${Math.abs(lat).toFixed(1)}°${lat >= 0 ? "N" : "S"}  ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`, 24, height - 8);
    }
    ctx.textAlign = "center"; ctx.font = `9px ${MONO}`; ctx.fillStyle = "rgba(201,212,191,.55)";
    ctx.fillText("N", width - 33, height - 46);
    ctx.strokeStyle = "rgba(201,212,191,.45)";
    ctx.beginPath(); ctx.moveTo(width - 33, height - 19); ctx.lineTo(width - 33, height - 41);
    ctx.moveTo(width - 37, height - 34); ctx.lineTo(width - 33, height - 41); ctx.lineTo(width - 29, height - 34); ctx.stroke();
  }

  const atlas: Atlas = {
    camera,
    resize(w, h, density = window.devicePixelRatio || 1) {
      width = Math.max(1, w); height = Math.max(1, h); dpr = Math.min(2, Math.max(1, density));
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      backdrop.width = canvas.width; backdrop.height = canvas.height; backdropKey = "";
      geographicViewport.width = canvas.width; geographicViewport.height = canvas.height; geographyKey = "";
      canvas.style.width = `${width}px`; canvas.style.height = `${height}px`; clampCamera();
    },
    setCamera(x, y, zoom) { camera.x = x; camera.y = y; camera.zoom = zoom; clampCamera(); },
    home(x, y, zoom) { atlas.setCamera(x, y, zoom); },
    zoom(factor, sx = width / 2, sy = height / 2) {
      const beforeX = camera.x + (sx - width / 2) / camera.zoom;
      const beforeY = camera.y + (sy - height / 2) / camera.zoom;
      camera.zoom = Math.max(0.35, Math.min(12, camera.zoom * factor));
      camera.x = beforeX - (sx - width / 2) / camera.zoom;
      camera.y = beforeY - (sy - height / 2) / camera.zoom; clampCamera();
    },
    pan(dx, dy) { camera.x -= dx / camera.zoom; camera.y -= dy / camera.zoom; clampCamera(); },
    screenToCell,
    cellToScreen,
    applyDeltas,
    render(sim, opts) {
      if (destroyed) return;
      initState(sim); flush();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1; ctx.setLineDash([]);
      const key = `${camera.x}/${camera.y}/${camera.zoom}/${ownershipRevision}/${sim ? 1 : 0}`;
      if (key !== backdropKey) {
        const geoKey = `${camera.x}/${camera.y}/${camera.zoom}`;
        if (geoKey !== geographyKey) {
          geography();
          geographicViewportCtx.clearRect(0, 0, geographicViewport.width, geographicViewport.height);
          geographicViewportCtx.drawImage(canvas, 0, 0);
          geographyKey = geoKey;
        } else ctx.drawImage(geographicViewport, 0, 0, width, height);
        if (sim) ownership();
        labels();
        backdropCtx.clearRect(0, 0, backdrop.width, backdrop.height);
        backdropCtx.drawImage(canvas, 0, 0);
        backdropKey = key;
      } else ctx.drawImage(backdrop, 0, 0, width, height);
      if (sim) {
        envelopes(sim, opts); tacticalZones(sim, opts); groundOffensives(sim); targets(opts); installations(sim, opts); effects(sim, opts);
      }
      scaleAndPosition(opts.hoverCell);
    },
    destroy() {
      destroyed = true; trails.clear(); interceptions.length = 0; blasts.length = 0;
      motionPreference.removeEventListener("change", onMotionChange);
      base.width = 1; base.height = 1; ownerCanvas.width = 1; ownerCanvas.height = 1;
      backdrop.width = 1; backdrop.height = 1;
      geographicViewport.width = 1; geographicViewport.height = 1;
    },
  };
  // `nations` is an explicit constructor input so callers need not retain the loaded map object.
  // Its exact ids remain the simulation's domain; labels use the manifest's stable positions.
  void nations;
  return atlas;
}
