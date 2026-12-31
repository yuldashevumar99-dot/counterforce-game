import type { ComponentBuild } from '@/sim/types';

/** Shared by command acceptance and read-only pending production projections. */
export function designIdForBuild(b: ComponentBuild): string {
  return `dsg_${b.airframe}_${b.propulsion}_${b.warhead}_${b.guidance}_${b.signature}`;
}
