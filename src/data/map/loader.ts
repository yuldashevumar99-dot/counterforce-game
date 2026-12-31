import {
  GRID_CELLS,
  MAGNITUDE_FOREST_MAX,
  MAGNITUDE_HIGHLAND_MAX,
  MAGNITUDE_PLAINS_MAX,
  NAV_CELLS,
  TERRAIN_LAND_BIT,
  TERRAIN_MAGNITUDE_IMPASSABLE,
  TERRAIN_MAGNITUDE_MASK,
  TERRAIN_OCEAN_BIT,
  TERRAIN_SHORELINE_BIT,
} from "@/sim/constants";
import { TerrainClass } from "@/sim/types";
import type { LoadedMap, MapManifest } from "./types";

/**
 * Runtime map loading. The binaries are produced offline by `scripts/build-map.mjs`; nothing is
 * rasterized here. Rasterizing on load would cost seconds of startup and, worse, would put a
 * geometry library on the path that decides what the world looks like — a nondeterminism source
 * sitting underneath a simulation whose whole value is being reproducible from a seed.
 *
 * Buffers are wrapped, never copied: `new Uint8Array(buffer)` is a view. The four binaries total
 * 6.3 MB and a copy would double peak memory during load for nothing.
 */

/**
 * `nations.bin` and `ocean.bin` are little-endian `Uint16`, and `new Uint16Array(buffer)` reads in
 * *platform* order. Every browser and Node target in practice is little-endian, so rather than pay
 * a byte-swap on 2.1M entries for a case that does not occur, detect it and fail loudly.
 */
function assertLittleEndian(): void {
  const probe = new Uint16Array([0x0102]);
  const bytes = new Uint8Array(probe.buffer);
  if (bytes[0] !== 0x02) {
    throw new Error(
      "counterforce: big-endian platform detected. The map binaries are little-endian Uint16 and " +
        "are read as raw views; loading them here would silently byte-swap every nation id.",
    );
  }
}

async function fetchBuffer(url: string): Promise<ArrayBuffer> {
  const res = await fetch(`${url}.gz`);
  if (!res.ok) {
    throw new Error(`counterforce: failed to fetch ${url}.gz — HTTP ${res.status} ${res.statusText}`);
  }
  const raw = await res.arrayBuffer();
  // Some hosts unpack .gz files on the way, so look at the bytes instead of trusting the name.
  const head = new Uint8Array(raw, 0, Math.min(2, raw.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return raw;
  return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/**
 * A truncated or stale binary otherwise produces a map that is subtly wrong rather than absent —
 * shifted by one row, or missing Australia — and that is very hard to trace back from the symptom.
 * So every length is checked against what the grid constants demand, and the message names the file
 * and both numbers.
 */
function assertByteLength(url: string, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Error(
      `counterforce: ${url} is ${actual} bytes, expected ${expected}. ` +
        `The file is stale or cut short, and a mismatched map loads as a silently wrong world.`,
    );
  }
}

function assertManifest(url: string, m: MapManifest): void {
  if (m.width * m.height !== GRID_CELLS) {
    throw new Error(
      `counterforce: ${url} declares ${m.width}x${m.height} = ${m.width * m.height} cells, ` +
        `but the build is compiled for ${GRID_CELLS}.`,
    );
  }
  if (!Array.isArray(m.nations) || m.nations.length === 0) {
    throw new Error(`counterforce: ${url} has no nations array.`);
  }
}

/**
 * Load the five map files under `baseUrl` (e.g. `"/maps/world"`). Fetches run concurrently; the
 * binaries are independent and the manifest is small. The binaries ship gzipped: 6.4 MB of mostly
 * repeated cells is 126 KB on the wire.
 */
export async function loadWorldMap(baseUrl: string): Promise<LoadedMap> {
  assertLittleEndian();
  const base = baseUrl.replace(/\/+$/, "");
  const url = {
    terrain: `${base}/map.bin`,
    nations: `${base}/nations.bin`,
    nav: `${base}/map8x.bin`,
    ocean: `${base}/ocean.bin`,
    manifest: `${base}/manifest.json`,
  };

  const [terrainBuf, nationsBuf, navBuf, oceanBuf, manifestRes] = await Promise.all([
    fetchBuffer(url.terrain),
    fetchBuffer(url.nations),
    fetchBuffer(url.nav),
    fetchBuffer(url.ocean),
    fetch(url.manifest),
  ]);

  // Lengths are checked before the manifest is parsed, and the order matters. A dev server with an
  // SPA fallback answers an unknown path with index.html and a 200, so `res.ok` is no protection
  // against a wrong `baseUrl`. Parsing first turns that into `Unexpected token '<'`, which names
  // nothing; checking lengths first turns it into "map.bin is 644 bytes, expected 2097152".
  assertByteLength(url.terrain, terrainBuf.byteLength, GRID_CELLS);
  assertByteLength(url.nations, nationsBuf.byteLength, GRID_CELLS * 2);
  assertByteLength(url.nav, navBuf.byteLength, NAV_CELLS);
  assertByteLength(url.ocean, oceanBuf.byteLength, NAV_CELLS * 2);

  if (!manifestRes.ok) {
    throw new Error(
      `counterforce: failed to fetch ${url.manifest} — HTTP ${manifestRes.status} ${manifestRes.statusText}`,
    );
  }
  let manifest: MapManifest;
  try {
    manifest = (await manifestRes.json()) as MapManifest;
  } catch (cause) {
    throw new Error(
      `counterforce: ${url.manifest} is not valid JSON. A dev server answering unknown paths with ` +
        `index.html is the usual cause — check that baseUrl points at the map directory.`,
      { cause },
    );
  }
  assertManifest(url.manifest, manifest);

  return {
    terrain: new Uint8Array(terrainBuf),
    nations: new Uint16Array(nationsBuf),
    nav: new Uint8Array(navBuf),
    oceanComponent: new Uint16Array(oceanBuf),
    manifest,
  };
}

// --- Terrain accessors ------------------------------------------------------------------------
//
// Pure, allocation-free, and called per cell in the hot expansion loop. `noUncheckedIndexedAccess`
// makes a typed-array read `number | undefined`, so each one coalesces to 0 — an out-of-range cell
// then reads as ocean with magnitude 0, which is the safe direction: expansion refuses it rather
// than walking off the grid.

export function isLand(terrain: Uint8Array, cell: number): boolean {
  return ((terrain[cell] ?? 0) & TERRAIN_LAND_BIT) !== 0;
}

export function isShoreline(terrain: Uint8Array, cell: number): boolean {
  return ((terrain[cell] ?? 0) & TERRAIN_SHORELINE_BIT) !== 0;
}

export function isOcean(terrain: Uint8Array, cell: number): boolean {
  return ((terrain[cell] ?? 0) & TERRAIN_OCEAN_BIT) !== 0;
}

/** Terrain magnitude, 0-30. 31 is the impassable sentinel — see `terrainClass`. */
export function magnitude(terrain: Uint8Array, cell: number): number {
  return (terrain[cell] ?? 0) & TERRAIN_MAGNITUDE_MASK;
}

/**
 * Magnitude banded into the class the rules reason about. Water returns `IMPASSABLE` alongside
 * genuine void: ground expansion is land-contiguous, so both answer "you cannot walk here", and
 * callers that need to tell a lake from a mountain ask `isLand` — which is the honest question.
 */
export function terrainClass(terrain: Uint8Array, cell: number): TerrainClass {
  const t = terrain[cell] ?? 0;
  if ((t & TERRAIN_LAND_BIT) === 0) return TerrainClass.IMPASSABLE;
  const m = t & TERRAIN_MAGNITUDE_MASK;
  if (m >= TERRAIN_MAGNITUDE_IMPASSABLE) return TerrainClass.IMPASSABLE;
  if (m <= MAGNITUDE_PLAINS_MAX) return TerrainClass.PLAINS;
  if (m <= MAGNITUDE_FOREST_MAX) return TerrainClass.FOREST;
  if (m <= MAGNITUDE_HIGHLAND_MAX) return TerrainClass.HIGHLAND;
  return TerrainClass.MOUNTAIN;
}
