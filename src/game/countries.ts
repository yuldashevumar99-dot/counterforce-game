import type { MapManifest, MapNation } from '@/data/map/types';
import { GRID_W, OWNER_MASK, TERRAIN_LAND_BIT, TERRAIN_MAGNITUDE_MASK } from '@/sim/constants';
import { distanceSqCells } from '@/sim/detection';
import type { SimState, WorldMapData } from '@/sim/types';
import { setOwner } from '@/sim/world';

const OPPONENTS: Readonly<Record<string, readonly string[]>> = {
  FRA: ['DEU', 'ESP'], USA: ['CAN', 'MEX'], GBR: ['IRL', 'FRA'],
  RUS: ['UKR', 'FIN'], CHN: ['MNG', 'PRK'], IND: ['PAK', 'CHN'], TUR: ['GRC', 'SYR'],
};
const CAPITALS: Readonly<Record<string, readonly [number, number]>> = {
  FRA: [2.35, 48.86], USA: [-77.04, 38.91], GBR: [-0.12, 51.51], RUS: [37.62, 55.75],
  CHN: [116.41, 39.9], IND: [77.21, 28.61], TUR: [32.86, 39.93], DEU: [13.4, 52.52],
  ESP: [-3.7, 40.42], CAN: [-75.7, 45.42], MEX: [-99.13, 19.43], IRL: [-6.26, 53.35],
  UKR: [30.52, 50.45], FIN: [24.94, 60.17], MNG: [106.9, 47.92], PRK: [125.75, 39.04],
  PAK: [73.06, 33.69], GRC: [23.73, 37.98], SYR: [36.28, 33.51],
};

export function chooseCountries(iso: string, manifest: MapManifest): MapNation[] {
  return [iso, ...(OPPONENTS[iso] ?? [])].map(code => {
    const nation = manifest.nations.find(n => n.iso === code && n.cells > 0);
    if (!nation) throw new Error(`Map is missing country ${code}.`);
    return nation;
  });
}

export function countryHome(map: WorldMapData, nation: MapNation, nearCell?: number): number {
  const capital = CAPITALS[nation.iso];
  const target = nearCell ?? (capital ? Math.round((90 - capital[1]) / 180 * 1024) * GRID_W +
    Math.round((capital[0] + 180) / 360 * GRID_W) : nation.spawnCell);
  let best = -1;
  let score = Infinity;
  for (let cell = 0; cell < map.nations.length; cell++) {
    if (map.nations[cell] !== nation.id) continue;
    const t = map.terrain[cell] ?? 0;
    if (!(t & TERRAIN_LAND_BIT) || (t & TERRAIN_MAGNITUDE_MASK) === 31) continue;
    const d = distanceSqCells(cell, target);
    if (d >= score) continue;
    // Prefer interior placement with enough room for a base cluster, avoiding a one-cell border tip.
    const radius = 3;
    if ([cell - radius, cell + radius, cell - GRID_W * radius, cell + GRID_W * radius]
      .some(n => map.nations[n] !== nation.id)) continue;
    score = d; best = cell;
  }
  return best >= 0 ? best : nation.spawnCell;
}

/** Exact national geometry: ownership derives from nations.bin, never a painted starting disk. */
export function seedCountries(s: SimState, countries: readonly MapNation[]): void {
  const owners = new Map(countries.map((n, index) => [n.id, index + 1]));
  for (let cell = 0; cell < s.world.nations.length; cell++) {
    const owner = owners.get(s.world.nations[cell] ?? -1);
    if (!owner) continue;
    const t = s.world.terrain[cell] ?? 0;
    if (!(t & TERRAIN_LAND_BIT)) continue;
    setOwner(s.world, s.players, cell, owner);
    // Sovereignty includes mountains, even though armies and buildings cannot enter them.
    s.world.troopDensity[cell] = (t & TERRAIN_MAGNITUDE_MASK) === 31 ? 0 : 100;
  }
}

export function nearestOwnedCell(s: SimState, ownerId: number, targetCell: number): number {
  let best = -1;
  let score = Infinity;
  s.players[ownerId]?.cells.forEach(cell => {
    const distance = distanceSqCells(cell, targetCell);
    if (distance < score || (distance === score && cell < best)) { score = distance; best = cell; }
  });
  return best;
}

export function countryOwnerAt(s: SimState, cell: number): number {
  return (s.world.ownership[cell] ?? OWNER_MASK) & OWNER_MASK;
}
