/**
 * Shape of `public/maps/world/manifest.json`, written by `scripts/build-map.mjs`.
 *
 * These types describe a file on disk, so they are the one place in the codebase where a shape is
 * dictated from outside rather than chosen. Changing anything here means regenerating the map.
 */

export interface MapNation {
  /** Index into `nations.bin`. Stable for the life of a generated map, not across regenerations. */
  readonly id: number;
  readonly name: string;
  /** ISO 3166-1 alpha-3 where Natural Earth provides one; `"-99"` for disputed entries. */
  readonly iso: string;
  /**
   * Land cells this nation owns. Zero is legitimate: five island states (Bahamas, Puerto Rico,
   * Solomon Is., Trinidad and Tobago, Vanuatu) are smaller than one cell at 110m resolution and
   * survive the island cleanup with nothing left. They are listed rather than dropped so a caller
   * that indexes by nation id never hits a hole.
   */
  readonly cells: number;
  /**
   * Cell nearest this nation's territorial centroid that is both land and owned by it. `-1` when
   * `cells` is 0. A naive centroid puts Indonesia's spawn in the sea, so the builder walks outward
   * to a real owned cell instead.
   */
  readonly spawnCell: number;
}

export interface MapManifest {
  readonly width: number;
  readonly height: number;
  /** Total land cells across the grid. Equals the sum of every nation's `cells`. */
  readonly landCells: number;
  /** Distinct sea bodies on the 8x nav grid. The world ocean is one; the Caspian is another. */
  readonly oceanComponents: number;
  readonly nations: readonly MapNation[];
}

/**
 * A loaded map: five binaries wrapped as typed array views over their fetched buffers, with no
 * copying, plus the parsed manifest.
 */
export interface LoadedMap {
  /** `GRID_CELLS` bytes. Bit 7 land, bit 6 shoreline, bit 5 ocean, bits 0-4 magnitude. */
  readonly terrain: Uint8Array;
  /** `GRID_CELLS` entries. Static nation id; `NATION_NONE` for ocean and unassigned land. */
  readonly nations: Uint16Array;
  /** `NAV_CELLS` bytes on the 8x grid: 1 land, 0 water. */
  readonly nav: Uint8Array;
  /** `NAV_CELLS` entries on the 8x grid. Ocean component id; `0xFFFF` for land. */
  readonly oceanComponent: Uint16Array;
  readonly manifest: MapManifest;
}
