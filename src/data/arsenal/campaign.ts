import { PROTOTYPE_ARSENAL } from './prototype';
import type { ProjectileSystem, StructureSystem, WeaponSystem } from '@/sim/types';

// Scenario values are deliberately fictional gameplay units, not real-world performance claims.
function altered(id: string, values: Partial<WeaponSystem>): WeaponSystem {
  const row = PROTOTYPE_ARSENAL.get(id);
  if (!row) throw new Error(`Missing scenario template: ${id}`);
  return { ...row, ...values } as WeaponSystem;
}
function structure(id: string, displayName: string, installationType: StructureSystem['installationType'],
  costInd: number, hp: number, detectionKm = 0): StructureSystem {
  return {
    id, displayName, installationType, costInd, hp, archetype: 'STRUCTURE', origin: '',
    buildTicks: 50, stealth: 0, speedCellsPerTick: 0, detectionKm,
    detectionDomains: detectionKm ? ['AIR', 'SURFACE', 'EXO'] : [], minAltitude: 'LOW', maxAltitude: 'EXO',
    hostedSystems: [], requiresShoreline: false, isCountervalue: installationType === 'CITY',
    rangeKm: 0, magazine: 0, reloadRadiusKm: 0, reloadIntervalTicks: 0, maxConcurrentSites: 0,
    sortieSlots: installationType === 'AIRBASE' ? 2 : 0,
    buildThroughputPermille: installationType === 'COMMAND' ? 1000 : 0,
  };
}
const cruise = PROTOTYPE_ARSENAL.get('tomahawk_blk_v') as ProjectileSystem;
export const CAMPAIGN_SYSTEMS: readonly WeaponSystem[] = [
  { id: 'sam_interceptor', displayName: 'SAM interceptor', archetype: 'AMMUNITION', ammunitionType: 'SAM_INTERCEPTOR',
    origin: '', costInd: 4, buildTicks: 6, hp: 0, stealth: 0, speedCellsPerTick: 0,
    detectionKm: 0, detectionDomains: [], minAltitude: 'LOW', maxAltitude: 'EXO', hostedSystems: [] },
  altered('shahed_136', { displayName: 'Wisp / saturation drone', costInd: 12, rangeKm: 1600,
    buildTicks: 6, damageHp: 14, warheadEffect: 'blast', speedCellsPerTick: 9830, stealth: 0, accuracy: 49152 }),
  altered('tomahawk_blk_v', { displayName: 'Spear / cruise missile', costInd: 180, buildTicks: 45,
    rangeKm: 2200, damageHp: 180, warheadEffect: 'penetrator', speedCellsPerTick: 16384, stealth: 6554 }),
  altered('iskander_m', { displayName: 'Anvil / ballistic missile', costInd: 340, buildTicks: 70,
    rangeKm: 1400, damageHp: 210, warheadEffect: 'penetrator', speedCellsPerTick: 32768, stealth: 0, decoyCount: 0 }),
  altered('kinzhal', { displayName: 'Vector / high-speed missile', costInd: 1150, buildTicks: 150,
    rangeKm: 2000, damageHp: 260, warheadEffect: 'penetrator', speedCellsPerTick: 72090, stealth: 0 }),
  { ...cruise, id: 'ghost', displayName: 'Ghost / stealth cruise', costInd: 420, buildTicks: 80,
    damageHp: 150, warheadEffect: 'blast', stealth: 39322, speedCellsPerTick: 13107, rangeKm: 2400 },
  { ...cruise, id: 'decoy', displayName: 'Echo / decoy carrier', munitionClass: 'DRONE', costInd: 45,
    buildTicks: 12, damageHp: 1, warheadEffect: 'decoy', stealth: 0, speedCellsPerTick: 9830, decoyCount: 2, rangeKm: 1600 },
  { ...cruise, id: 'air_support', displayName: 'Falcon / tactical air support', munitionClass: 'AIRCRAFT',
    costInd: 240, buildTicks: 50, damageHp: 65, warheadEffect: 'blast', speedCellsPerTick: 22938, stealth: 6554,
    blastRadiusCells: 7, accuracy: 65536, rangeKm: 1600 },
  altered('s400_triumf', { displayName: 'Sentinel / area defense', costInd: 420, buildTicks: 70,
    interceptors: 24, engagementsPerTick: 2, rangeCells: 17, detectionKm: 520, hp: 340 }),
  altered('pantsir_s1', { displayName: 'Bastion / point defense', costInd: 240, buildTicks: 45,
    interceptors: 16, engagementsPerTick: 2, rangeCells: 6, detectionKm: 180, hp: 240 }),
  altered('reload_depot', { displayName: 'Reload depot', costInd: 220, buildTicks: 55,
    reloadRadiusKm: 340, reloadIntervalTicks: 90, maxConcurrentSites: 2, hp: 230 }),
  altered('silo', { displayName: 'Launch battery', costInd: 180, buildTicks: 45, hp: 320, magazine: 48 }),
  altered('factory', { displayName: 'Industry works', costInd: 350, buildTicks: 80, hp: 360 }),
  structure('radar', 'Early-warning radar', 'RADAR', 180, 200, 700),
  structure('airbase', 'Tactical airbase', 'AIRBASE', 400, 360, 260),
  structure('command', 'Hardened command headquarters', 'COMMAND', 800, 620, 100),
  structure('city', 'Logistics center', 'CITY', 300, 320),
];
export const CAMPAIGN_ARSENAL: ReadonlyMap<string, WeaponSystem> = new Map(CAMPAIGN_SYSTEMS.map(row => [row.id, row]));
