import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { TheaterSite, TheaterTrack } from './types';

/** Authored, representative starter geometry. Dimensions are scene units, not equipment claims. */
export interface TheaterPalette {
  concrete: StandardMaterial; wall: StandardMaterial; roof: StandardMaterial;
  steel: StandardMaterial; olive: StandardMaterial; dark: StandardMaterial;
  glass: StandardMaterial; white: StandardMaterial; rust: StandardMaterial;
  rubble: StandardMaterial; soil: StandardMaterial; exhaust: StandardMaterial;
}

export function makeMaterial(scene: Scene, name: string, hex: string, specular = 0.08): StandardMaterial {
  const material = new StandardMaterial(name, scene);
  material.diffuseColor = Color3.FromHexString(hex);
  material.specularColor = new Color3(specular, specular, specular);
  material.specularPower = 36;
  return material;
}

export function createPalette(scene: Scene): TheaterPalette {
  const palette = {
    concrete: makeMaterial(scene, 'weathered concrete', '#8b8c82'),
    wall: makeMaterial(scene, 'lime render', '#b8b7a3'),
    roof: makeMaterial(scene, 'galvanized roof', '#6c7975', 0.24),
    steel: makeMaterial(scene, 'edge steel', '#828985', 0.3),
    olive: makeMaterial(scene, 'matte vehicle olive', '#515b43', 0.14),
    dark: makeMaterial(scene, 'rubber and asphalt', '#282e2c', 0.04),
    glass: makeMaterial(scene, 'recessed dark glass', '#304548', 0.5),
    white: makeMaterial(scene, 'warm white paint', '#d5d5c7', 0.17),
    rust: makeMaterial(scene, 'oxide paint', '#866b50'),
    rubble: makeMaterial(scene, 'fractured concrete', '#55554b'),
    soil: makeMaterial(scene, 'compacted earth', '#777262'),
    exhaust: makeMaterial(scene, 'engine glow', '#dda06b', 0),
  };
  palette.exhaust.emissiveColor = new Color3(0.9, 0.43, 0.12);
  palette.exhaust.alpha = 0.72;
  return palette;
}

/** Merge each material batch before placing a model: typically 5–9 draws per installation. */
export function mergeMaterialBatches(root: TransformNode, meshes: Mesh[]): Mesh[] {
  const batches = new Map<StandardMaterial, Mesh[]>();
  for (const mesh of meshes) {
    const material = mesh.material as StandardMaterial;
    const batch = batches.get(material) ?? [];
    batch.push(mesh);
    batches.set(material, batch);
  }
  const result: Mesh[] = [];
  for (const batch of batches.values()) {
    const combined = batch.length === 1 ? batch[0] : Mesh.MergeMeshes(batch, true, true);
    if (!combined) continue;
    combined.parent = root;
    combined.receiveShadows = true;
    result.push(combined);
  }
  return result;
}

class ModelBuilder {
  readonly meshes: Mesh[] = [];
  constructor(readonly scene: Scene, readonly root: TransformNode) {}
  add(mesh: Mesh, material: StandardMaterial, x: number, y: number, z: number): Mesh {
    mesh.material = material;
    mesh.position.set(x, y, z);
    mesh.parent = this.root;
    this.meshes.push(mesh);
    return mesh;
  }
  box(name: string, size: [number, number, number], position: [number, number, number], mat: StandardMaterial): Mesh {
    return this.add(MeshBuilder.CreateBox(name, { width: size[0], height: size[1], depth: size[2] }, this.scene), mat, ...position);
  }
  cylinder(name: string, diameter: number, height: number, position: [number, number, number], mat: StandardMaterial, top = diameter): Mesh {
    return this.add(MeshBuilder.CreateCylinder(name, { diameterBottom: diameter, diameterTop: top, height, tessellation: 16 }, this.scene), mat, ...position);
  }
  sphere(name: string, diameter: number, position: [number, number, number], mat: StandardMaterial): Mesh {
    return this.add(MeshBuilder.CreateSphere(name, { diameter, segments: 12 }, this.scene), mat, ...position);
  }
  /** A convex planform extruded a little in Y, suitable for fins and wings. */
  plate(name: string, outline: readonly [number, number][], y: number, thickness: number, mat: StandardMaterial): Mesh {
    const positions: number[] = [];
    const indices: number[] = [];
    const uvs: number[] = [];
    for (const height of [y - thickness / 2, y + thickness / 2]) {
      for (const [x, z] of outline) { positions.push(x, height, z); uvs.push(x * 0.1 + 0.5, z * 0.1 + 0.5); }
    }
    const n = outline.length;
    for (let i = 1; i < n - 1; i++) indices.push(0, i + 1, i, n, n + i, n + i + 1);
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      indices.push(i, next, n + i, next, n + next, n + i);
    }
    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals);
    const mesh = new Mesh(name, this.scene);
    const data = new VertexData();
    data.positions = positions; data.indices = indices; data.normals = normals; data.uvs = uvs;
    data.applyToMesh(mesh);
    return this.add(mesh, mat, 0, 0, 0);
  }
  finish(): Mesh[] { return mergeMaterialBatches(this.root, this.meshes); }
}

export interface SiteModel {
  root: TransformNode;
  meshes: Mesh[];
  update(site: TheaterSite): void;
  dispose(): void;
}

function warehouse(b: ModelBuilder, p: TheaterPalette, x: number, z: number, width = 15, depth = 10): void {
  b.box('warehouse shell', [width, 5.2, depth], [x, 2.6, z], p.wall);
  for (const side of [-1, 1]) {
    const roof = b.box('pitched steel roof', [width / 2 + 0.35, 0.22, depth + 0.6], [x + side * width / 4, 5.6, z], p.roof);
    roof.rotation.z = -side * 0.14;
    b.box('loading door', [3.3, 3.6, 0.12], [x + side * width / 4, 1.8, z + depth / 2 + 0.07], p.dark);
    for (let rib = 0; rib < 4; rib++) {
      b.box('door rib', [3.3, 0.08, 0.08], [x + side * width / 4, 0.8 + rib * 0.7, z + depth / 2 + 0.15], p.steel);
    }
  }
  b.box('roof ridge', [0.24, 0.18, depth + 0.65], [x, 6.17, z], p.steel);
}

function truck(b: ModelBuilder, p: TheaterPalette, z = 0): void {
  b.box('truck chassis', [2.25, 0.45, 7], [0, 1.04, z], p.dark);
  b.box('armored cab', [2.35, 1.65, 2.05], [0, 2.0, z + 2.35], p.olive);
  b.box('windshield recess', [1.95, 0.63, 0.1], [0, 2.32, z + 3.4], p.glass);
  b.box('cab bonnet', [2.26, 0.55, 0.72], [0, 1.55, z + 3.45], p.olive);
  b.box('front bumper', [2.55, 0.2, 0.17], [0, 1.2, z + 3.82], p.steel);
  for (const side of [-1, 1]) {
    b.box('cab side glass', [0.05, 0.6, 1.18], [side * 1.2, 2.33, z + 2.35], p.glass);
    b.box('headlight', [0.34, 0.23, 0.1], [side * 0.85, 1.57, z + 3.84], p.white);
    for (const axle of [-2.3, -0.8, 2.25]) {
      const tire = b.cylinder('heavy tire', 1.35, 0.48, [side * 1.18, 0.73, z + axle], p.dark);
      tire.rotation.z = Math.PI / 2;
      const hub = b.cylinder('wheel hub', 0.65, 0.5, [side * 1.2, 0.73, z + axle], p.olive);
      hub.rotation.z = Math.PI / 2;
    }
  }
}

export function createSiteModel(scene: Scene, p: TheaterPalette, site: TheaterSite): SiteModel {
  const root = new TransformNode(`site-${site.id}`, scene);
  root.metadata = { siteId: site.id };
  const intact = new TransformNode('intact structure', scene); intact.parent = root;
  const b = new ModelBuilder(scene, intact);
  const apronSize = site.kind === 'AIRBASE' ? 52 : 26;
  b.box('concrete apron', [apronSize, 0.18, apronSize], [0, 0.1, 0], p.concrete);
  switch (site.kind) {
    case 'SAM_SITE': {
      truck(b, p);
      b.box('launcher turntable', [2.4, 0.45, 3.3], [0, 1.6, -1.3], p.steel);
      const elevation = Math.PI * 0.23;
      for (const x of [-0.64, 0.64]) for (const y of [0, 0.9]) {
        const tube = b.cylinder('sealed launch canister', 0.82, 5.5, [x, 3.8 + y, -0.85], p.olive);
        tube.rotation.x = elevation;
        const cap = b.cylinder('canister cover', 0.87, 0.11, [x, 3.8 + y + Math.cos(elevation) * 2.8, -0.85 + Math.sin(elevation) * 2.8], p.dark);
        cap.rotation.x = elevation;
      }
      for (const side of [-1, 1]) b.box('stabilizer foot', [3.6, 0.2, 0.28], [side * 0.5, 0.3, -2.5], p.steel);
      break;
    }
    case 'RADAR': {
      truck(b, p, 2.7);
      b.box('radar electronics shelter', [2.4, 2.4, 3.4], [0, 2.4, 0.8], p.olive);
      b.cylinder('antenna mast', 0.5, 7.3, [0, 5.8, -2], p.steel);
      b.box('antenna support', [0.32, 0.35, 2.2], [0, 8.5, -1.2], p.steel);
      const dish = MeshBuilder.CreateSphere('curved radar reflector', { diameter: 5.8, segments: 20, slice: 0.32, sideOrientation: Mesh.DOUBLESIDE }, scene);
      b.add(dish, p.white, 0, 9, -2);
      dish.rotation.x = Math.PI * 0.36; dish.scaling.y = 0.45;
      b.cylinder('feed antenna', 0.14, 2.2, [0, 9.7, -0.6], p.dark).rotation.x = Math.PI * 0.36;
      break;
    }
    case 'FACTORY': case 'SHIPYARD': case 'PORT':
      warehouse(b, p, -1, -2, 19, 12);
      b.cylinder('industrial chimney', 1.15, 11, [9, 5.6, -8], p.rust);
      b.cylinder('chimney cap', 1.4, 0.35, [9, 11.2, -8], p.dark);
      for (let i = 0; i < 3; i++) b.box('roof vent', [1.6, 0.8, 1.6], [-6 + i * 5, 6.0, -3], p.steel);
      for (let i = 0; i < 3; i++) b.box('freight container', [3.2, 2.4, 5.5], [-7 + i * 4, 1.3, 8], i === 1 ? p.roof : p.rust);
      break;
    case 'RELOAD_DEPOT':
      warehouse(b, p, 0, -4, 17, 10);
      for (let i = 0; i < 4; i++) {
        b.box('reinforced storage container', [3.4, 2.2, 5], [-7 + i * 4.5, 1.2, 7], i % 2 ? p.olive : p.roof);
        for (let rib = 0; rib < 5; rib++) b.box('container rib', [0.07, 2.0, 5.05], [-8.2 + i * 4.5 + rib * 0.6, 1.2, 7], p.steel);
      }
      break;
    case 'AIRBASE':
      b.box('short representative runway', [11, 0.07, 49], [15, 0.23, 0], p.dark);
      for (let i = -3; i <= 3; i++) b.box('runway centerline', [0.3, 0.02, 3], [15, 0.28, i * 6], p.white);
      for (const end of [-1, 1]) for (let i = -3; i <= 3; i++) b.box('threshold stripe', [0.4, 0.02, 3], [15 + i, 0.28, end * 20], p.white);
      warehouse(b, p, -10, -11, 18, 14);
      b.box('tower core', [3, 9, 3], [-15, 4.6, 12], p.wall);
      b.box('control cab', [5.5, 2.5, 5.5], [-15, 10.1, 12], p.glass);
      b.box('control roof', [6, 0.3, 6], [-15, 11.5, 12], p.concrete);
      break;
    case 'SILO':
      b.cylinder('reinforced silo collar', 11, 0.7, [0, 0.53, 0], p.wall);
      b.cylinder('launch hatch', 8.5, 0.24, [0, 1.0, 0], p.steel);
      b.box('hatch seam', [0.1, 0.06, 8.4], [0, 1.15, 0], p.dark);
      b.box('hatch drive', [2.2, 1.4, 3], [5.2, 1.0, 0], p.olive);
      b.box('bunker access', [5, 2.1, 3], [-7, 1.1, -7], p.concrete);
      break;
    case 'CITY':
      for (let i = 0; i < 4; i++) {
        const x = i % 2 ? 6 : -6;
        const z = i < 2 ? -6 : 6;
        const height = 4.8 + (i % 3) * 2.5;
        b.box('district building', [8, height, 8], [x, height / 2 + 0.2, z], i % 2 ? p.wall : p.concrete);
        b.box('district roof', [8.3, 0.3, 8.3], [x, height + 0.3, z], p.roof);
        for (let floor = 0; floor < height - 1; floor += 2) b.box('district window band', [6.7, 0.7, 0.05], [x, 1.4 + floor, z + 4.03], p.glass);
      }
      break;
    default:
      b.box('command building', [17, 5.7, 12], [0, 3, -2], p.wall);
      b.box('flat roof coping', [17.6, 0.3, 12.6], [0, 5.95, -2], p.concrete);
      for (const floor of [2.1, 4.4]) {
        b.box('front windows', [14.7, 1.1, 0.09], [0, floor, 4.06], p.glass);
        b.box('side windows', [0.09, 1.1, 9.2], [-8.56, floor, -2], p.glass);
        for (let i = -6; i <= 6; i += 2) b.box('window mullion', [0.14, 1.15, 0.13], [i, floor, 4.13], p.wall);
      }
      b.box('entry portico', [5.4, 0.3, 3.5], [0, 3.1, 5.6], p.concrete);
      for (const side of [-1, 1]) b.box('entry column', [0.32, 3, 0.32], [side * 2.4, 1.6, 6.9], p.wall);
      b.box('roof air handler', [3.4, 1.3, 2.5], [-4.5, 6.75, -4], p.steel);
      b.cylinder('communications mast', 0.16, 8, [5, 10, -4], p.steel);
      for (let i = 0; i < 3; i++) b.box('antenna element', [2.2 - i * 0.4, 0.1, 0.1], [5, 12 + i * 0.7, -4], p.dark);
  }
  // Small retaining blocks make the installations sit in the terrain without a toy-colored border.
  for (const x of [-apronSize / 2, apronSize / 2]) b.box('apron curb', [0.25, 0.3, apronSize], [x, 0.25, 0], p.wall);
  const intactMeshes = b.finish();
  const wreck = new TransformNode('observed damage', scene); wreck.parent = root;
  const w = new ModelBuilder(scene, wreck);
  w.cylinder('scorch', apronSize * 0.65, 0.08, [0, 0.25, 0], p.dark);
  for (let i = 0; i < 12; i++) {
    const angle = i * 2.39996;
    const radius = 2 + (i % 4) * 1.7;
    const piece = w.box('fractured structure', [1.3 + i % 3, 0.6 + i % 2, 1.6], [Math.cos(angle) * radius, 0.7, Math.sin(angle) * radius], p.rubble);
    piece.rotation.set(0.12 * (i % 3), angle, 0.15 * (i % 2));
  }
  const wreckMeshes = w.finish();
  const meshes = [...intactMeshes, ...wreckMeshes];
  for (const mesh of meshes) mesh.metadata = { siteId: site.id };
  let lastCondition = '';
  const model: SiteModel = {
    root, meshes,
    update(next) {
      root.position.set(next.x, 0, next.z);
      const condition = `${next.hp <= 0}:${next.hp < next.maxHp * 0.6}:${next.state}`;
      if (condition === lastCondition) return;
      lastCondition = condition;
      intact.setEnabled(next.hp > 0);
      wreck.setEnabled(next.hp < next.maxHp * 0.6);
      // Stored condition remains exactly as observed; translucency marks the record as stale.
      for (const mesh of meshes) mesh.visibility = next.state === 'last-known' ? 0.58 : 1;
    },
    dispose() { root.dispose(false); },
  };
  model.update(site);
  return model;
}

export interface TrackModel {
  root: TransformNode;
  update(track: TheaterTrack): void;
  dispose(): void;
}

export function createTrackModel(scene: Scene, p: TheaterPalette, track: TheaterTrack): TrackModel {
  const root = new TransformNode(`flight-${track.key}`, scene);
  const b = new ModelBuilder(scene, root);
  const drone = track.kind === 'DRONE';
  const aircraft = track.kind === 'AIRCRAFT';
  const ballistic = track.kind === 'BALLISTIC';
  const hypersonic = track.kind === 'HYPERSONIC';
  const length = aircraft ? 7.2 : ballistic ? 6.3 : drone ? 4.7 : 5.8;
  const diameter = aircraft ? 0.9 : ballistic ? 0.8 : drone ? 0.5 : 0.58;
  const body = b.cylinder('airframe body', diameter, length * 0.7, [0, 0, -length * 0.025], p.white);
  body.rotation.x = Math.PI / 2;
  const nose = b.cylinder('tapered nose', diameter, length * 0.3, [0, 0, length * 0.475], hypersonic ? p.dark : p.white, 0.035);
  nose.rotation.x = Math.PI / 2;
  const span = aircraft ? 4.0 : drone ? 4.2 : hypersonic ? 1.4 : ballistic ? 0.9 : 2.4;
  for (const side of [-1, 1]) {
    b.plate('main wing', [[side * diameter / 3, 0.7], [side * span, drone ? -0.2 : -1.8], [side * span, drone ? -0.9 : -2.2], [side * diameter / 3, -1.2]], 0, 0.09, p.white);
    b.plate('tail plane', [[side * diameter / 3, -length * 0.22], [side * (ballistic ? 1.1 : 1.3), -length * 0.43], [side * diameter / 3, -length * 0.43]], 0, 0.09, p.roof);
  }
  const fin = b.plate('vertical stabilizer', [[0, -length * 0.2], [1.2, -length * 0.41], [0, -length * 0.43]], 0, 0.09, p.roof);
  fin.rotation.z = Math.PI / 2;
  const nozzle = b.cylinder('engine nozzle', diameter * 0.78, 0.3, [0, 0, -length * 0.41], p.dark);
  nozzle.rotation.x = Math.PI / 2;
  if (aircraft || drone) {
    const canopy = b.sphere('cockpit / sensor fairing', diameter * 0.92, [0, diameter * 0.37, length * 0.16], aircraft ? p.glass : p.dark);
    canopy.scaling.z = 1.7;
  }
  if (drone) b.box('pusher propeller', [2, 0.11, 0.07], [0, 0, -length * 0.46], p.dark);
  if (ballistic) {
    const band = b.cylinder('airframe joint band', diameter * 1.025, 0.18, [0, 0, 1.0], p.roof);
    band.rotation.x = Math.PI / 2;
  }
  for (const mesh of b.finish()) { mesh.isPickable = false; mesh.receiveShadows = false; }
  if (hypersonic) root.scaling.y = 0.55;
  const exhaust = MeshBuilder.CreateCylinder('short propulsion plume', { diameterTop: diameter * 0.6, diameterBottom: 0.04, height: 1.45, tessellation: 12 }, scene);
  exhaust.rotation.x = Math.PI / 2;
  exhaust.position.z = -length * 0.41 - 0.8;
  exhaust.material = p.exhaust; exhaust.parent = root; exhaust.isPickable = false;
  const model: TrackModel = {
    root,
    update(next) {
      root.position.set(next.x, next.y, next.z);
      root.rotation.y = next.heading;
      exhaust.setEnabled(next.powered && !drone && !aircraft);
    },
    dispose() { root.dispose(false); },
  };
  model.update(track);
  return model;
}

export function makeGroundMarker(scene: Scene, color: string): Mesh {
  const points = [new Vector3(-16, 0.35, -16), new Vector3(16, 0.35, -16), new Vector3(16, 0.35, 16), new Vector3(-16, 0.35, 16), new Vector3(-16, 0.35, -16)];
  const marker = MeshBuilder.CreateLines('selected installation footprint', { points }, scene);
  marker.color = Color3.FromHexString(color);
  marker.isPickable = false;
  return marker;
}
