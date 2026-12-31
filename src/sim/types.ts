import type { Rng } from "./rng";

// The shared contract, so it is deliberately generous. Units live in the
// name (STANDARDS.md §2). Q16.16 is marked in a comment on authored catalogue rows so a 262-row
// balance table reads without a suffix on every column; runtime buffers carry `Fp` instead, because
// there the same quantity often exists in both forms.
// --- Tag unions. Const objects plus a derived union, never a TS enum. ------------------------------
export const Archetype = {
  PROJECTILE: "PROJECTILE",
  SORTIE: "SORTIE",
  INTERCEPTOR_SITE: "INTERCEPTOR_SITE",
  PLATFORM: "PLATFORM",
  EMITTER: "EMITTER",
  STRUCTURE: "STRUCTURE",
  AMMUNITION: "AMMUNITION",
} as const;
export type Archetype = (typeof Archetype)[keyof typeof Archetype];
export const MunitionClass = {
  CRUISE: "CRUISE",
  BALLISTIC: "BALLISTIC",
  HYPERSONIC: "HYPERSONIC",
  AIRCRAFT: "AIRCRAFT",
  DRONE: "DRONE",
} as const;
// The key of every SAM pkTable: a member added here obliges all 25 defence rows to cover it.
export type MunitionClass = (typeof MunitionClass)[keyof typeof MunitionClass];
export const AltitudeBand = { LOW: "LOW", MEDIUM: "MEDIUM", HIGH: "HIGH", EXO: "EXO" } as const;
// Gates which interceptor can physically reach a munition at all.
export type AltitudeBand = (typeof AltitudeBand)[keyof typeof AltitudeBand];
export const InstallationType = {
  AIRBASE: "AIRBASE",
  SAM_SITE: "SAM_SITE",
  RADAR: "RADAR",
  FACTORY: "FACTORY",
  CITY: "CITY",
  PORT: "PORT",
  SILO: "SILO",
  COMMAND: "COMMAND",
  RELOAD_DEPOT: "RELOAD_DEPOT",
  SHIPYARD: "SHIPYARD",
} as const;
export type InstallationType = (typeof InstallationType)[keyof typeof InstallationType];
export const Doctrine = {
  BLITZ: "BLITZ",
  TURTLE: "TURTLE",
  STRIKE: "STRIKE",
  AIR_DOMINANCE: "AIR_DOMINANCE",
  OPPORTUNIST: "OPPORTUNIST",
  SATURATION: "SATURATION",
} as const;
export type Doctrine = (typeof Doctrine)[keyof typeof Doctrine];
export const TerrainClass = {
  PLAINS: "PLAINS",
  FOREST: "FOREST",
  HIGHLAND: "HIGHLAND",
  MOUNTAIN: "MOUNTAIN",
  IMPASSABLE: "IMPASSABLE",
} as const;
export type TerrainClass = (typeof TerrainClass)[keyof typeof TerrainClass];
export const MissionType = { CAP: 0, STRIKE: 1, SEAD: 2, AWACS: 3, TANKER: 4 } as const;
// MissionType and SortieState are numeric, so a sortie pool can store both in typed arrays.
export type MissionType = (typeof MissionType)[keyof typeof MissionType];
export const SortieState = {
  FREE: 0,
  OUTBOUND: 1,
  ON_STATION: 2,
  ATTACKING: 3,
  RETURNING: 4,
  TURNAROUND: 5,
} as const;
export type SortieState = (typeof SortieState)[keyof typeof SortieState];
export type DetectionDomain = "AIR" | "SURFACE" | "SUBSURFACE" | "EXO"; // only sonar carries SUBSURFACE
export type VictoryKind = "DOMINATION" | "ELIMINATION" | "TIMEOUT";
// The designer's five slots, frozen so every part of the game builds the same missile from the same words.
export type SlotId = "AIRFRAME" | "PROPULSION" | "WARHEAD" | "GUIDANCE" | "SIGNATURE";
export type AirframeId = "compact" | "standard" | "heavy" | "stealth_shaped";
export type PropulsionId = "turbofan" | "turbojet" | "solid_rocket" | "ramjet" | "scramjet" | "boost_glide";
export type WarheadId = "he_unitary" | "penetrator" | "submunition" | "thermobaric" | "nuclear";
export type GuidanceId = "inertial" | "gps_ins" | "tercom" | "active_radar" | "ir_imaging" | "anti_radiation";
export type SignatureId = "none" | "rcs_coating" | "decoys_penaids" | "terrain_following" | "mirv_bus";
export type GuidanceKind = GuidanceId; // aliased so the two cannot drift
export interface ComponentBuild {
  readonly airframe: AirframeId;
  readonly propulsion: PropulsionId;
  readonly warhead: WarheadId;
  readonly guidance: GuidanceId;
  readonly signature: SignatureId;
}
// --- The arsenal row. Nothing may `switch` on a weapon id: behaviour derives from the row. ----
export type HostedLoadout = { readonly systemId: string; readonly count: number };
interface WeaponSystemBase {
  readonly id: string;
  readonly displayName: string;
  readonly archetype: Archetype;
  readonly origin: string; // operating nation as ISO3, for the arsenal browser filter. "" if generic
  readonly costInd: number;
  readonly buildTicks: number;
  readonly hp: number; // 0 for rows that are not a physical object in the world
  readonly stealth: number; // Q16.16 fraction, hard-capped at 0.90
  readonly speedCellsPerTick: number; // Q16.16; 0 for anything that does not move
  readonly detectionKm: number; // sensor reach; 0 for a row that projects no detection
  readonly detectionDomains: readonly DetectionDomain[];
  readonly minAltitude: AltitudeBand; // band this row's sensor or weapon works in
  readonly maxAltitude: AltitudeBand;
  readonly hostedSystems: readonly HostedLoadout[]; // empty for rows that host nothing
}
export interface ProjectileSystem extends WeaponSystemBase {
  readonly archetype: "PROJECTILE";
  readonly munitionClass: MunitionClass;
  readonly altitudeBand: AltitudeBand;
  readonly rangeKm: number;
  readonly accuracy: number; // Q16.16 chance of striking the aimed cell, before jamming
  readonly cepCells: number; // Q16.16 miss-scatter radius; a jamming penalty would add to it
  readonly damageHp: number;
  /** Gameplay payload capability, independent of speed/flight class. Omitted legacy rows are blast. */
  readonly warheadEffect?: 'blast' | 'penetrator' | 'fragmentation' | 'decoy';
  readonly blastRadiusCells: number; // 0 = single cell. Above 0 is a MIRV footprint, not a fireball
  readonly guidance: GuidanceId;
  readonly salvoCount: number; // warheads per launch: a MIRV bus carries 4, everything else 1
  readonly decoyCount: number; // extra tracks a SAM must engage — drain without a second missile
  readonly isNuclear: boolean;
  readonly escalationScore: number; // countervalue points one detonation adds
  readonly denialRadiusCells: number;
  readonly denialTicks: number;
}
export interface InterceptorSiteSystem extends WeaponSystemBase {
  readonly archetype: "INTERCEPTOR_SITE";
  readonly interceptors: number; // THE magazine. One spent per engagement, hit or miss
  readonly engagementsPerTick: number; // separate targets per tick. Reach trades against rate
  readonly rangeCells: number;
  readonly pkTable: Readonly<Record<MunitionClass, number>>; // Q16.16; a missing key throws at load
}
export interface SortieSystem extends WeaponSystemBase {
  readonly archetype: "SORTIE";
  readonly airToAir: number; // dimensionless 0-100 weight into regional superiority
  readonly hardpoints: number;
  readonly sortieTicks: number;
  readonly turnaroundTicks: number;
  readonly combatRadiusKm: number;
  readonly payloadWeaponId: string; // released at the target. "" for CAP, AWACS and tanker rows
}
export interface PlatformSystem extends WeaponSystemBase {
  readonly archetype: "PLATFORM";
  readonly vlsCells: number; // hosted PROJECTILE + INTERCEPTOR_SITE counts must sum to exactly this
}
export interface EmitterSystem extends WeaponSystemBase {
  readonly archetype: "EMITTER";
  readonly jamRadiusKm: number; // a jammer is an emitter with a negative contribution: it screens
  readonly jamStrength: number; // Q16.16 cut to hostile detection inside. Never blinds fully
  readonly gpsDenialRadiusKm: number; // degrades GPS/INS accuracy only; never touches detection
}
// RELOAD_DEPOT turns magazine depletion into a supply war: a SAM site with no depot in range never
// refills. That is the design, not an oversight, and it must never become trickle regeneration.
export interface StructureSystem extends WeaponSystemBase {
  readonly archetype: "STRUCTURE";
  readonly installationType: InstallationType;
  readonly requiresShoreline: boolean; // ports, shipyards and coastal batteries need terrain bit 6
  readonly isCountervalue: boolean; // FACTORY, CITY, PORT, SHIPYARD
  readonly rangeKm: number; // reach of a hosted PROJECTILE (coastal battery); 0 otherwise
  readonly magazine: number; // rounds of the hosted system. Refilled only by a RELOAD_DEPOT
  readonly reloadRadiusKm: number;
  readonly reloadIntervalTicks: number;
  readonly maxConcurrentSites: number;
  readonly sortieSlots: number; // AIRBASE only: concurrent sorties held aloft
  readonly buildThroughputPermille: number; // COMMAND only
}
export interface AmmunitionSystem extends WeaponSystemBase {
  readonly archetype: 'AMMUNITION';
  readonly ammunitionType: 'SAM_INTERCEPTOR';
}
export type WeaponSystem =
  ProjectileSystem | InterceptorSiteSystem | SortieSystem | PlatformSystem | EmitterSystem | StructureSystem | AmmunitionSystem;
// --- The world -------------------------------------------------------------------------------
// The insertion-ordered typed-array cell set, named structurally so this file need not import
// `src/sim/cellset.ts`. Not `Set<number>`: V8 costs ~30 bytes an element against ~12, and
// every owned cell of every player lives in one of these.
export interface CellSetLike {
  add(v: number): boolean;
  delete(v: number): boolean;
  has(v: number): boolean;
  readonly size: number;
  forEach(fn: (v: number) => void): void; // insertion order, allocation-free, never an iterator
  toSortedArray(): Uint32Array; // allocates — for deterministic iteration, never per tick
  clear(): void;
}
export interface World {
  readonly terrain: Uint8Array; // GRID_CELLS bytes, immutable after load; bit layout in constants.ts
  readonly ownership: Uint16Array; // bit layout in constants.ts; the single source of truth for ownership
  readonly troopDensity: Uint16Array;
  readonly nations: Uint16Array; // static nation id, NATION_NONE for ocean and unassigned
  readonly rowStart: Int32Array; // `rowStart[y] + x` is the cell handle; no reverse table exists
  readonly navLand: Uint8Array; // NAV_CELLS land/water mask on the 8x grid
  readonly oceanComponent: Uint16Array; // static all match, so reachability is one comparison
  // Interleaved (cell, state) pairs for the renderer, drained per tick. Two entries per change,
  // not one packed word: a cell handle needs 21 bits, so `cell | (state << 16)` cannot hold
  // one.
  readonly cellDeltas: number[];
}
// --- Entities -------------------------------------------------------------------------------------
export interface Installation {
  readonly id: number;
  readonly type: InstallationType;
  readonly weaponId: string; // hp, magazine size and any hosted system all come off this row
  ownerId: number;
  cell: number; // mutable: a hosted installation rides its platform
  hp: number;
  maxHp: number;
  interceptors: number; // the number the player watches fall. The whole game is in it
  magazine: number; // rounds of a hosted PROJECTILE (silo, coastal battery)
  /** Ready-to-fire rounds by weapon. Present on campaign launch batteries; omitted by legacy fixtures. */
  readyRounds?: Map<string, number>;
  /** Replacement rounds waiting on the battery's loading cycle, in launch order. */
  reloadQueue?: string[];
  /** Ticks before the next queued replacement can move from reserve into a ready cell. */
  reloadTicksRemaining?: number;
  lastDamagedTick: number;
  hostPlatformUnitId: number; // -1 when this stands on land rather than on a hull
}
export interface Munition {
  readonly id: number;
  weaponId: string;
  ownerId: number;
  active: boolean;
  xFp: number; // Q16.16 fine-grid coordinates, and the per-tick step baked once at launch
  yFp: number;
  stepXFp: number;
  stepYFp: number;
  targetCell: number;
  launchTick: number;
  altitudeBand: AltitudeBand; // ballistic and hypersonic climb and descend; cruise stays LOW
  munitionClass: MunitionClass;
  stealthFp: number; // copied at launch, so a catalogue change cannot alter a shot in flight
  speedCellsPerTickFp: number;
  decoysLeft: number;
  engagedCount: number; // engagements survived, so the HUD can show a leaker
}
export interface Sortie {
  readonly slot: number; // one aircraft as the HUD and renderer read it; the sim keeps the pool below
  readonly ownerId: number;
  readonly weaponId: string;
  readonly state: SortieState;
  readonly missionType: MissionType;
  readonly xFp: number;
  readonly yFp: number;
  readonly targetCell: number;
}
export interface SortiePool {
  readonly state: Uint8Array; // structure of arrays, allocated once and never grown (STANDARDS.md §3)
  readonly missionType: Uint8Array;
  readonly ownerId: Uint8Array;
  readonly weaponIndex: Uint16Array;
  readonly baseSlot: Uint16Array;
  readonly targetCell: Int32Array;
  readonly posXFp: Int32Array;
  readonly posYFp: Int32Array;
  readonly wayXFp: Int32Array;
  readonly wayYFp: Int32Array;
  readonly homeXFp: Int32Array;
  readonly homeYFp: Int32Array;
  readonly speedCellsPerTickFp: Int32Array;
  readonly fuelCellsFp: Int32Array;
  readonly fuelCapacityCellsFp: Int32Array;
  readonly hpFp: Int32Array;
  readonly airToAirFp: Int32Array;
  readonly stealthFp: Int32Array;
  readonly detectionRadiusCells: Int32Array; // AWACS only, else 0
  readonly hardpointsLeft: Uint8Array;
  readonly onStationTicksLeft: Uint16Array;
  readonly turnaroundTicksLeft: Uint16Array;
  readonly regionIndex: Int16Array; // -1 unless ON_STATION or ATTACKING
  readonly rngSalt: Uint32Array;
  readonly freeSlots: Int32Array;
  readonly sortiesPerBase: Uint16Array; // indexed by installation slot, capping an AIRBASE
  freeCount: number;
  emitterVersion: number; // bumped only on launch, station arrival and slot release
}
export interface NavalUnit {
  readonly id: number;
  readonly weaponId: string;
  ownerId: number;
  xFp: number; // Q16.16 fine-grid coordinates; movement reads a shared cached flow field
  yFp: number;
  destinationCell: number; // -1 holds station. Set by the command drain; tickNaval only consumes it
  hp: number;
  speedCellsPerTickFp: number;
  stealthFp: number;
  readonly hostedInstallationIds: Int32Array; // a floating SAM site, an air wing, a boomer's tubes
}
export interface AirRegion {
  readonly regionIndex: number; // one region of the 64x32 supergrid; the sim keeps flat arrays
  readonly ownerId: number;
  readonly superiorityMilli: number; // [-1000, +1000]; uncontested is exactly +1000, even is 0
  readonly capWeightFp: number;
}
// --- Players and commands -------------------------------------------------------------------------
export type BuildOrder = {
  readonly weaponId: string;
  quantity: number;
  ticksRemaining: number;
  /** Quote-locked work for every original unit. Absent in legacy/base simulation orders. */
  readonly unitTicks?: readonly number[];
  /** Index of the current unit in unitTicks; quantities decrease without copying the schedule. */
  unitIndex?: number;
};
export interface Player {
  readonly id: number;
  readonly nationId: string;
  readonly doctrine: Doctrine;
  readonly isHuman: boolean;
  readonly difficulty: number; // 0 EASY to 4 IMPOSSIBLE — latency and gating only, never a stat edge
  industry: number;
  manpower: number;
  manpowerCap: number;
  industryPerTick: number;
  manpowerPerTick: number;
  forceRatioPermille: number;
  countervalueScore: number; // from cities, factories, ports, shipyards. Counterforce scores zero
  readonly cells: CellSetLike;
  readonly borders: CellSetLike; // owned cells adjacent to a differing owner, maintained incrementally
  weightedCellTotal: number; // running total for economy accrual — never re-summed per tick
  installationsStanding: number;
  readonly inventory: Map<string, number>; // iterate sorted by id, never in Map order
  readonly buildQueue: BuildOrder[];
  alive: boolean;
}
export type CommandBase = { readonly playerId: number; readonly seq: number };
// The only way anything — human, bot or UI — changes the simulation. `drainCommands` applies them
// sorted by player id then `seq`, which is why a replay reproduces. `PLACE_INSTALLATION` names a
// delivered catalogue row, not an `InstallationType`: type, hp and magazine all come off that row.
export type Command = CommandBase &
  (
    | { readonly kind: "SET_FORCE_RATIO"; readonly forceRatioPermille: number }
    | { readonly kind: "BUILD"; readonly weaponId: string; readonly quantity: number }
    | { readonly kind: "PLACE_INSTALLATION"; readonly weaponId: string; readonly cell: number }
    | {
        readonly kind: "LAUNCH_MUNITION";
        readonly weaponId: string;
        readonly targetCell: number;
        readonly launcherInstallationId: number;
      }
    | {
        readonly kind: "LAUNCH_SORTIE";
        readonly weaponId: string;
        readonly baseInstallationId: number;
        readonly targetCell: number;
        readonly missionType: MissionType;
      }
    | { readonly kind: "MOVE_NAVAL"; readonly unitId: number; readonly destinationCell: number }
    | { readonly kind: "SET_TARGET"; readonly munitionId: number; readonly targetCell: number }
    | { readonly kind: "COMMIT_DESIGN"; readonly build: ComponentBuild; readonly quantity: number }
    | { readonly kind: "TACTICAL_ACTION"; readonly action: "recon" | "air"; readonly targetCell: number }
    | { readonly kind: "GROUND_OFFENSIVE"; readonly targetCell: number }
    | { readonly kind: "STOP_GROUND" }
  );
// --- Simulation state -----------------------------------------------------------------------------
export interface TrackedEntity {
  readonly xFp: number; // anything detection can be asked about. Untracked cannot be engaged
  readonly yFp: number;
  readonly stealthFp: number;
  readonly ownerId: number;
  readonly domain: DetectionDomain;
  readonly altitudeBand: AltitudeBand;
}
export interface EngagementEvent {
  readonly tick: number; // emitted per engagement so the player can watch the magazine drain
  readonly siteInstallationId: number;
  readonly munitionId: number;
  readonly hit: boolean;
  readonly interceptorsLeft: number;
  readonly xFp: number; // Q16.16 intercept point. The flash belongs here, not at the site
  readonly yFp: number;
  /** Immutable flight identity: a later launch may reuse this munition's pool slot before rendering. */
  readonly trajectory?: Readonly<Pick<Munition, 'ownerId' | 'munitionClass' | 'altitudeBand' | 'stealthFp' |
    'launchTick' | 'targetCell' | 'speedCellsPerTickFp' | 'stepXFp' | 'stepYFp'>>;
}
export interface VictoryResult {
  readonly kind: VictoryKind;
  readonly winnerPlayerId: number;
  readonly tick: number;
}
/** Authoritative ground detonations; unlike a despawn, this cannot confuse an interception with impact. */
export interface ImpactEvent {
  readonly id: number;
  readonly tick: number;
  readonly cell: number;
  readonly ownerId: number;
  readonly weaponId: string;
  readonly damageHp: number;
  /** Actual installation HP removed; damageHp remains raw explosive yield for impact presentation. */
  readonly structuralDamageHp?: number;
  readonly hit: boolean;
}
export type SimStats = { cellFlipsThisTick: number; cellFlipsTotal: number }; // read by the performance checks
export interface WorldMapData {
  readonly terrain: Uint8Array; // the map loader's LoadedMap, named structurally so this file need not import it
  readonly nations: Uint16Array;
  readonly nav: Uint8Array;
  readonly oceanComponent: Uint16Array;
}
// Derived from Player rather than restated, so a seat cannot drift from the thing it seats.
export type PlayerSeat = Pick<Player, "nationId" | "doctrine" | "isHuman" | "difficulty">;
export interface SimConfig {
  readonly seed: number;
  readonly map: WorldMapData;
  readonly seats: readonly PlayerSeat[]; // seat 0 becomes player id 1; at most MAX_PLAYERS of them
  readonly arsenal: ReadonlyMap<string, WeaponSystem>;
  readonly matchTickCap: number;
}
export interface SimState {
  readonly config: SimConfig;
  readonly world: World;
  readonly rng: Rng; // the only source of randomness. Never a module-level generator
  tick: number;
  commandSeq: number; // monotonic, assigned at pushCommand. The drain sorts by player id then seq
  readonly pendingCommands: Command[];
  readonly players: readonly Player[]; // index 0 is a placeholder; ids run 1..MAX_PLAYERS
  readonly installations: Installation[]; // dense by id. Iterate ascending everywhere, no exceptions
  readonly installationIdByCell: Map<number, number>;
  readonly munitions: Munition[]; // dense pool with a free list — never a Map, never a per-launch alloc
  readonly munitionFreeSlots: Int32Array;
  munitionFreeCount: number;
  readonly sorties: SortiePool;
  readonly navalUnits: NavalUnit[];
  readonly engagements: EngagementEvent[]; // drained by the renderer alongside the cell deltas
  readonly impacts: ImpactEvent[];
  impactSeq: number;
  readonly arsenal: ReadonlyMap<string, WeaponSystem>;
  readonly designs: Map<string, WeaponSystem>; // COMMIT_DESIGN rows. Nothing downstream knows
  readonly stats: SimStats;
  victory: VictoryResult | null;
  sourcesDirty: boolean; // set when an installation is built, destroyed or suppressed
  tactical?: TacticalState;
}
/** Explicit per-match state: commands, reconnaissance and support remain reproducible. */
export interface TacticalState {
  readonly mode: 'operation' | 'sovereignty';
  readonly groundOrders: (GroundOffensive | null)[];
  readonly nextBotGround: Int32Array;
  readonly countryIds: number[];
  readonly reconCells: Int32Array;
  readonly reconUntil: Int32Array;
  readonly reconReadyAt: Int32Array;
  readonly airReadyAt: Int32Array;
  readonly airZones: { ownerId: number; cell: number; untilTick: number; radius: number }[];
  readonly known: Installation[][];
  readonly commandIds: number[];
  readonly initialCells: number[];
  readonly homeCells: number[];
  readonly nextBotStrike: Int32Array;
  readonly pendingBotFollowup: Int32Array;
  readonly botTargets: Int32Array;
  reconUsed: boolean;
  magazineDrained: boolean;
  supportUsed: boolean;
  blueprintsSaved: number;
  playerLaunches: number;
}
export interface GroundOffensive {
  active: boolean;
  readonly originCell: number;
  frontCell: number;
  readonly targetCell: number;
  readonly targetNationId: number;
  readonly startedTick: number;
  readonly endsTick: number;
  captured: number;
  manpowerSpent: number;
  industrySpent: number;
  readonly path: number[];
  cursor: number;
  reason: string;
}
// What src/render and src/ui consume. Every member holding a buffer or collection is already
// readonly, so this locks the scalars that remain; the real teeth are the layering lint rules.
export type ReadonlySimState = Readonly<SimState>;
