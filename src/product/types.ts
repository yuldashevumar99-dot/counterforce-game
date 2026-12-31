import type { ComponentBuild, Installation, ProjectileSystem, ReadonlySimState } from '@/sim/types';

export interface OrderPreview {
  valid: boolean;
  reason: string;
  launcherId: number;
  launcherCell: number;
  distanceKm: number;
  flightSeconds: number;
  launchers: { id: number; cell: number; quantity: number; ready: number; distanceKm: number }[];
  defenses: { name: string; rounds: number; capacity: number }[];
}
export interface Notice { id: number; text: string; tone: 'info' | 'warning' | 'success'; }
export interface ObjectiveView { title: string; detail: string; progress: number; checklist: { text: string; done: boolean }[]; }
export interface ProductView {
  mode: 'operation' | 'sovereignty';
  screen: 'menu' | 'game' | 'result';
  loading: boolean;
  sim: ReadonlySimState | null;
  nationId: string;
  nationName: string;
  difficulty: string;
  speed: number;
  paused: boolean;
  sound: boolean;
  selected: Installation | null;
  selectedWeapon: ProjectileSystem | null;
  quantity: number;
  preview: OrderPreview | null;
  activeTab: 'strike' | 'build' | 'intel' | 'ground';
  showDesigner: boolean;
  showHelp: boolean;
  blueprint: ComponentBuild;
  placement: string;
  objective: ObjectiveView;
  notices: Notice[];
  knownInstallations: readonly Installation[];
  reconSeconds: number;
  airSupportSeconds: number;
  mapLayer: 'political' | 'defense' | 'radar';
  groundTargeting: boolean;
  ground: { active: boolean; targetCell: number; remainingSeconds: number; captured: number; label: string; reason: string };
  sam: { reserve: number; queued: number; capacity: number; loaded: number; coveredSites: number; totalSites: number };
  result: { won: boolean; title: string; detail: string } | null;
}
export interface ProductActions {
  action: (name: string, value?: string | number | ComponentBuild) => void;
}
export interface ProductUI {
  mapHost: HTMLElement;
  render: (view: ProductView) => void;
  destroy: () => void;
}
