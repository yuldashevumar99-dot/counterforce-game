import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import { createPalette, createSiteModel, createTrackModel, makeGroundMarker, makeMaterial, mergeMaterialBatches } from './models';
import type { SiteModel, TrackModel } from './models';
import type { TheaterFrame, TheaterEvent, TheaterSite } from './types';

export interface TheaterScene {
  update(frame: TheaterFrame): void;
  render(): void;
  resize(): void;
  focusSelected(): void;
  overview(): void;
  setQuality(low: boolean): void;
  stats(): { fps: number; frameMs: number; meshes: number; drawCalls: number; engine: string };
  dispose(): void;
}

function hash(value: number): number {
  let x = Math.imul(value ^ 0x7a5f39b1, 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** The same representative farmland tile for every location; it contains no deployment knowledge. */
function landscape(scene: Scene, groundTexture: Texture, groundNormal: Texture): { root: TransformNode; clearKnownSites(sites: TheaterSite[]): void } {
  const root = new TransformNode('representative landscape tile', scene);
  const meshes: Mesh[] = [];
  const colors = ['#747953', '#82815b', '#666e4e', '#777459', '#8d8262', '#687151'];
  const fields = colors.map((color, i) => makeMaterial(scene, `farmland ${i}`, color, 0.01));
  const fieldTexture = groundTexture.clone();
  fieldTexture.uScale = 6; fieldTexture.vScale = 8;
  const fieldNormal = groundNormal.clone();
  fieldNormal.uScale = 6; fieldNormal.vScale = 8; fieldNormal.level = 0.3;
  for (const material of fields) { material.diffuseTexture = fieldTexture; material.bumpTexture = fieldNormal; }
  const dirt = makeMaterial(scene, 'dirt lanes', '#908774', 0.01);
  dirt.diffuseTexture = weatheredConcrete(scene, false);
  const bark = makeMaterial(scene, 'tree trunks', '#585044', 0.02);
  const leaves = ['#3f513c', '#4d5c3e', '#586342'].map((color, i) => makeMaterial(scene, `tree canopy ${i}`, color, 0.03));
  for (let i = 0; i < 40; i++) {
    const x = (i % 8 - 3.5) * 135;
    const z = (Math.floor(i / 8) - 2) * 180;
    const field = MeshBuilder.CreateGround('cultivated parcel', { width: 121, height: 156 }, scene);
    field.position.set(x, 0.012 + i * 0.0001, z);
    field.material = fields[i % fields.length]!; field.parent = root;
    field.isPickable = false; meshes.push(field);
  }
  for (const offset of [-280, 0, 280]) {
    const lane = MeshBuilder.CreateGround('farm access lane', { width: 8, height: 1350 }, scene);
    lane.position.set(offset + 30, 0.09, 0); lane.material = dirt; lane.parent = root;
    lane.isPickable = false; meshes.push(lane);
    const crossing = MeshBuilder.CreateGround('connecting lane', { width: 1350, height: 7 }, scene);
    crossing.position.set(0, 0.095, offset + 52); crossing.material = dirt; crossing.parent = root;
    crossing.isPickable = false; meshes.push(crossing);
  }
  const trees: { x: number; z: number; height: number }[] = [];
  for (let i = 0; i < 120; i++) {
    const row = i % 3;
    const x = (row - 1) * 280 + 42 + hash(i + 12) * 7;
    const z = (Math.floor(i / 3) - 20) * 28 + hash(i + 77) * 8;
    const height = 6 + hash(i + 199) * 5;
    trees.push({ x, z, height });
  }
  const vegetation: { mesh: Mesh; matrices: Matrix[] }[] = [];
  for (let part = 0; part < 4; part++) {
      const canopy = part === 0
        ? MeshBuilder.CreateCylinder('instanced tree trunks', { height: 1, diameterBottom: 0.65, diameterTop: 0.24, tessellation: 6 }, scene)
        : MeshBuilder.CreateIcoSphere('instanced broadleaf crowns', { radius: 1, subdivisions: 2, flat: false }, scene);
      const positions = canopy.getVerticesData('position');
      if (positions && part > 0) {
        for (let vertex = 0; vertex < positions.length; vertex += 3) {
          // Continuous deformation keeps duplicated edge vertices coincident.
          const variation = 0.94 + 0.065 * Math.sin(positions[vertex]! * 5 + part) + 0.06 * Math.sin(positions[vertex + 1]! * 7) + 0.05 * Math.sin(positions[vertex + 2]! * 6);
          positions[vertex] = positions[vertex]! * variation;
          positions[vertex + 1] = positions[vertex + 1]! * variation;
          positions[vertex + 2] = positions[vertex + 2]! * variation;
        }
        canopy.updateVerticesData('position', positions);
      }
      canopy.material = part === 0 ? bark : leaves[part - 1]!; canopy.parent = root;
      canopy.isPickable = false;
      const matrices = trees.map((tree) => {
        const radius = tree.height * (part === 1 ? 0.35 : 0.25);
        const scale = part === 0 ? new Vector3(1, tree.height, 1) : new Vector3(radius, radius * 1.13, radius);
        const position = part === 0 ? new Vector3(tree.x, tree.height / 2, tree.z) : new Vector3(tree.x + (part < 2 ? 0 : (part === 2 ? -1 : 1) * tree.height * 0.2), tree.height * (part === 1 ? 0.95 : 0.77), tree.z + (part - 2) * tree.height * 0.12);
        return Matrix.Compose(scale, Quaternion.Identity(), position);
      });
      const buffer = new Float32Array(matrices.length * 16);
      matrices.forEach((matrix, index) => matrix.copyToArray(buffer, index * 16));
      canopy.thinInstanceSetBuffer('matrix', buffer, 16, false);
      vegetation.push({ mesh: canopy, matrices });
  }
  for (const mesh of mergeMaterialBatches(root, meshes)) { mesh.isPickable = false; mesh.receiveShadows = true; }
  let signature = '';
  return {
    root,
    clearKnownSites(sites) {
      const next = `${root.position.x}:${root.position.z}:` + sites.map(site => `${site.id}:${site.x}:${site.z}:${site.kind}`).join('|');
      if (next === signature) return;
      signature = next;
      const cleared = trees.map(tree => sites.some(site => Math.hypot(site.x - tree.x - root.position.x, site.z - tree.z - root.position.z) < (site.kind === 'AIRBASE' ? 44 : 25)));
      for (const part of vegetation) {
        part.matrices.forEach((matrix, index) => {
          const transform = matrix.clone();
          if (cleared[index]) transform.setTranslation(new Vector3(0, -5000, 0));
          part.mesh.thinInstanceSetMatrixAt(index, transform, false);
        });
        part.mesh.thinInstanceBufferUpdated('matrix');
        part.mesh.thinInstanceRefreshBoundingInfo(true);
      }
    },
  };
}

function smokeMaterial(scene: Scene): StandardMaterial {
  const texture = new DynamicTexture('soft volumetric dust sprite', { width: 128, height: 128 }, scene, false);
  const context = texture.getContext();
  context.clearRect(0, 0, 128, 128);
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 63);
  gradient.addColorStop(0, 'rgba(232,228,215,0.7)');
  gradient.addColorStop(0.32, 'rgba(198,194,179,0.55)');
  gradient.addColorStop(0.68, 'rgba(162,160,148,0.2)');
  gradient.addColorStop(1, 'rgba(135,134,124,0)');
  context.fillStyle = gradient; context.fillRect(0, 0, 128, 128); texture.update();
  texture.hasAlpha = true;
  const material = makeMaterial(scene, 'event dust', '#8c887c', 0);
  material.diffuseTexture = texture; material.opacityTexture = texture;
  material.disableLighting = true;
  material.emissiveColor = new Color3(0.62, 0.59, 0.51);
  material.backFaceCulling = false;
  material.disableDepthWrite = true;
  return material;
}

function weatheredConcrete(scene: Scene, joints = true): DynamicTexture {
  const texture = new DynamicTexture('authored concrete aggregate', { width: 256, height: 256 }, scene, false);
  const context = texture.getContext();
  context.fillStyle = '#a9aaa1'; context.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6500; i++) {
    const shade = Math.floor(105 + hash(i * 7 + 23) * 90);
    context.fillStyle = `rgba(${shade},${shade},${shade - 7},0.23)`;
    context.fillRect(hash(i + 3201) * 256, hash(i + 8881) * 256, 1 + hash(i + 91) * 2, 1 + hash(i + 193) * 2);
  }
  context.strokeStyle = 'rgba(78,80,73,0.35)'; context.lineWidth = 0.8;
  for (const offset of joints ? [0, 64, 128, 192] : []) {
    context.beginPath(); context.moveTo(offset, 0); context.lineTo(offset, 256); context.stroke();
    context.beginPath(); context.moveTo(0, offset); context.lineTo(256, offset); context.stroke();
  }
  texture.update();
  return texture;
}

interface Effect { root: TransformNode; clouds: Mesh[]; flash: Mesh; ring: Mesh; }

function createEffect(scene: Scene, event: TheaterEvent, smoke: StandardMaterial, flashMaterial: StandardMaterial, ringMaterial: StandardMaterial): Effect {
  const root = new TransformNode(`observed event ${event.key}`, scene);
  const clouds: Mesh[] = [];
  for (let i = 0; i < 7; i++) {
    const cloud = MeshBuilder.CreatePlane('dust volume layer', { size: 1 }, scene);
    cloud.parent = root; cloud.material = smoke; cloud.billboardMode = Mesh.BILLBOARDMODE_ALL;
    cloud.isPickable = false; clouds.push(cloud);
  }
  const flash = MeshBuilder.CreateSphere('brief observed flash', { diameter: 1, segments: 8 }, scene);
  flash.material = flashMaterial; flash.parent = root; flash.isPickable = false;
  const ring = MeshBuilder.CreateTorus('expanding ground dust', { diameter: 2, thickness: 0.08, tessellation: 36 }, scene);
  ring.material = ringMaterial; ring.parent = root; ring.isPickable = false;
  return { root, clouds, flash, ring };
}

function updateEffect(effect: Effect, event: TheaterEvent): void {
  const age = Math.max(0, event.age);
  effect.root.position.set(event.x, Math.max(0.32, event.y), event.z);
  const airburst = event.kind === 'interception';
  effect.flash.setEnabled(event.hit && age < 0.25);
  effect.flash.scaling.setAll(Math.max(0.1, 3 * (1 - age / 0.25)));
  effect.ring.setEnabled(!airburst && age < 1.9);
  effect.ring.scaling.setAll(1 + age * 9);
  effect.ring.visibility = Math.max(0, 0.45 * (1 - age / 1.9));
  for (let i = 0; i < effect.clouds.length; i++) {
    const cloud = effect.clouds[i]!;
    const angle = i * 2.39996;
    const distance = Math.sqrt(age) * (1 + i * 0.6);
    cloud.position.set(Math.cos(angle) * distance, (airburst ? 0 : 1) + age * (1.4 + i * 0.35), Math.sin(angle) * distance);
    cloud.scaling.setAll(2.2 + age * (2.3 + i * 0.15));
    cloud.visibility = Math.max(0, (1 - age / 3.2) * (event.hit ? 0.65 : 0.36));
  }
}

export async function createTheaterScene(canvas: HTMLCanvasElement, onSelect: (id: number) => void): Promise<TheaterScene> {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true, powerPreference: 'high-performance' }, false);
  const scene = new Scene(engine);
  try {
    scene.clearColor = new Color4(0.64, 0.71, 0.74, 1);
    scene.fogMode = Scene.FOGMODE_EXP2;
    scene.fogDensity = 0.00072;
    scene.fogColor = new Color3(0.68, 0.73, 0.72);
    scene.ambientColor = new Color3(0.035, 0.038, 0.035);
    const camera = new ArcRotateCamera('headquarters local orbit', Math.PI * 0.65, Math.PI * 0.31, 145, Vector3.Zero(), scene);
    camera.attachControl(canvas, true);
    camera.lowerRadiusLimit = 28; camera.upperRadiusLimit = 1500;
    camera.lowerBetaLimit = 0.16; camera.upperBetaLimit = Math.PI * 0.47;
    camera.minZ = 0.2; camera.maxZ = 30000;
    camera.wheelDeltaPercentage = 0.015; camera.panningSensibility = 65;
    camera.inertia = 0.72;
    const sky = new HemisphericLight('diffuse sky light', new Vector3(0, 1, 0), scene);
    sky.intensity = 0.55; sky.diffuse = new Color3(0.88, 0.93, 1);
    sky.groundColor = new Color3(0.32, 0.3, 0.23);
    const sun = new DirectionalLight('late afternoon sun', new Vector3(-0.58, -0.82, 0.45), scene);
    sun.position.set(160, 230, -150);
    sun.diffuse = new Color3(1, 0.94, 0.81); sun.intensity = 0.95;
    sun.shadowMinZ = 1; sun.shadowMaxZ = 2400;
    const shadows = new ShadowGenerator(1024, sun);
    shadows.usePercentageCloserFiltering = true;
    shadows.filteringQuality = ShadowGenerator.QUALITY_LOW;
    shadows.bias = 0.001; shadows.normalBias = 0.035;
    shadows.setDarkness(0.24);
    const palette = createPalette(scene);
    palette.concrete.diffuseTexture = weatheredConcrete(scene);
    const ground = MeshBuilder.CreateGround('continuous neutral terrain', { width: 60000, height: 60000 }, scene);
    const groundMaterial = makeMaterial(scene, 'ground photogrammetry material', '#8c8b73', 0.025);
    const diffuse = new Texture(`${import.meta.env.BASE_URL}assets/theater/ground-diffuse.jpg`, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE, undefined, () => { if (!scene.isDisposed) groundMaterial.diffuseTexture = null; });
    const normal = new Texture(`${import.meta.env.BASE_URL}assets/theater/ground-normal.jpg`, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE, undefined, () => { if (!scene.isDisposed) groundMaterial.bumpTexture = null; });
    diffuse.uScale = diffuse.vScale = 3000;
    normal.uScale = normal.vScale = 3000; normal.level = 0.4;
    groundMaterial.diffuseTexture = diffuse; groundMaterial.bumpTexture = normal;
    ground.material = groundMaterial; ground.receiveShadows = true; ground.isPickable = false;
    const terrain = landscape(scene, diffuse, normal);
    const selection = makeGroundMarker(scene, '#d5b87a'); selection.setEnabled(false);
    const smoke = smokeMaterial(scene);
    const flashMaterial = makeMaterial(scene, 'impact flash', '#ffedbf', 0);
    flashMaterial.emissiveColor = new Color3(1, 0.61, 0.24);
    const ringMaterial = makeMaterial(scene, 'dust front', '#b8aa8b', 0);
    ringMaterial.alpha = 0.3;
    const sites = new Map<number, { kind: string; model: SiteModel }>();
    const tracks = new Map<string, { kind: string; model: TrackModel }>();
    const effects = new Map<string, Effect>();
    const instrumentation = new SceneInstrumentation(scene);
    instrumentation.captureFrameTime = true;
    let disposed = false;
    let frame: TheaterFrame | null = null;
    let initial = true;
    let lowQuality = false;
    let lastShadowSignature = '';
    const pointer = scene.onPointerObservable.add((info) => {
      if (info.type !== PointerEventTypes.POINTERTAP) return;
      const id: unknown = info.pickInfo?.pickedMesh?.metadata?.siteId;
      if (typeof id === 'number') onSelect(id);
    });
    function target(x: number, z: number, radius: number): void {
      camera.setTarget(new Vector3(x, 0, z)); camera.radius = radius;
      camera.inertialAlphaOffset = 0; camera.inertialBetaOffset = 0; camera.inertialRadiusOffset = 0;
      // Only the illustrative tile moves; neither its pattern nor its vegetation uses hidden sites.
      terrain.root.position.set(Math.round(x / 280) * 280, 0, Math.round(z / 280) * 280);
    }
    function quality(low: boolean): void {
      lowQuality = low;
      scene.shadowsEnabled = !low;
      engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, low ? 1 : 1.5));
      groundMaterial.bumpTexture = low ? null : normal;
      engine.resize();
    }
    quality(false);
    const api: TheaterScene = {
      update(next) {
        if (disposed) return;
        frame = next;
        if (initial) { target(next.focus.x, next.focus.z, 145); initial = false; }
        terrain.clearKnownSites(next.sites);
        const siteKeys = new Set<number>();
        for (const site of next.sites) {
          siteKeys.add(site.id);
          let entry = sites.get(site.id);
          if (entry && entry.kind !== site.kind) { entry.model.dispose(); sites.delete(site.id); entry = undefined; }
          if (!entry) { entry = { kind: site.kind, model: createSiteModel(scene, palette, site) }; sites.set(site.id, entry); }
          entry.model.update(site);
        }
        for (const [id, entry] of sites) if (!siteKeys.has(id)) { entry.model.dispose(); sites.delete(id); }
        // Only nearby installations cast shadows. Rebuild the bounded list when its membership changes.
        const shadowSites = next.sites.filter(site => Math.hypot(site.x - camera.target.x, site.z - camera.target.z) < 300).slice(0, 24);
        const signature = shadowSites.map(site => `${site.id}:${site.hp <= 0}`).join(',');
        if (signature !== lastShadowSignature) {
          lastShadowSignature = signature;
          const map = shadows.getShadowMap();
          if (map) map.renderList = shadowSites.flatMap(site => sites.get(site.id)?.model.meshes ?? []);
        }
        sun.position.set(camera.target.x + 180, 260, camera.target.z - 170);
        const selected = next.sites.find(site => site.id === next.selectedId);
        selection.setEnabled(Boolean(selected));
        if (selected) {
          selection.position.set(selected.x, 0, selected.z);
          selection.scaling.setAll(selected.kind === 'AIRBASE' ? 1.75 : 1);
        }
        const trackKeys = new Set<string>();
        for (const flight of next.tracks) {
          trackKeys.add(flight.key);
          let entry = tracks.get(flight.key);
          if (entry && entry.kind !== flight.kind) { entry.model.dispose(); tracks.delete(flight.key); entry = undefined; }
          if (!entry) { entry = { kind: flight.kind, model: createTrackModel(scene, palette, flight) }; tracks.set(flight.key, entry); }
          entry.model.update(flight);
        }
        for (const [key, entry] of tracks) if (!trackKeys.has(key)) { entry.model.dispose(); tracks.delete(key); }
        const eventKeys = new Set<string>();
        for (const event of next.events.slice(-32)) {
          if (event.age > 3.2 || event.age < 0) continue;
          eventKeys.add(event.key);
          let effect = effects.get(event.key);
          if (!effect) { effect = createEffect(scene, event, smoke, flashMaterial, ringMaterial); effects.set(event.key, effect); }
          updateEffect(effect, event);
        }
        for (const [key, effect] of effects) if (!eventKeys.has(key)) { effect.root.dispose(false); effects.delete(key); }
      },
      render() { if (!disposed) scene.render(); },
      resize() { if (!disposed) engine.resize(); },
      focusSelected() { if (!disposed && frame) target(frame.focus.x, frame.focus.z, 100); },
      overview() {
        if (disposed || !frame) return;
        const local = frame.sites.filter(site => Math.hypot(site.x - frame!.focus.x, site.z - frame!.focus.z) < 1050);
        if (!local.length) { target(frame.focus.x, frame.focus.z, 400); return; }
        const minX = Math.min(...local.map(site => site.x)); const maxX = Math.max(...local.map(site => site.x));
        const minZ = Math.min(...local.map(site => site.z)); const maxZ = Math.max(...local.map(site => site.z));
        target((minX + maxX) / 2, (minZ + maxZ) / 2, Math.min(1450, Math.max(180, Math.hypot(maxX - minX, maxZ - minZ) * 0.9)));
      },
      setQuality(low) { if (!disposed && low !== lowQuality) quality(low); },
      stats() {
        return { fps: disposed ? 0 : engine.getFps(), frameMs: disposed ? 0 : instrumentation.frameTimeCounter.current, meshes: disposed ? 0 : scene.getActiveMeshes().length, drawCalls: disposed ? 0 : instrumentation.drawCallsCounter.current, engine: `WebGL ${engine.webGLVersion}` };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        scene.onPointerObservable.remove(pointer);
        camera.detachControl();
        instrumentation.dispose();
        sites.clear(); tracks.clear(); effects.clear();
        scene.dispose(); engine.dispose();
      },
    };
    return api;
  } catch (error) {
    scene.dispose(); engine.dispose();
    throw error;
  }
}
