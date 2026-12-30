// Offscreen renderer that turns a group of Minecraft Java block/item assets into
// a transparent, square PNG data URL for the Atlas.
//
// Importing this module has no side effects: the single hidden WebGLRenderer and
// every canvas are created lazily inside the serialized render queue. Assets are
// only touched through BlockIconSource callbacks, and model resolution/meshing is
// shared with the interactive preview so icons stay consistent with it.

import * as THREE from 'three';
import { blockEntityTexture } from '@shared/atlasNames';
import { vanillaEntityIconCandidates } from './vanillaEntityIconKeys';
import { renderVanillaEntityIcon } from './vanillaEntityIcons';
import { textureRefToPath } from '@shared/model/modelFormat';
import type { PreviewAssetIndex } from '../../editors/preview/previewModelChoices';
import { sceneMeshes } from '../../editors/preview/sceneMeshes';
import { usedTextureRefs } from '../../editors/preview/sceneModels';
import {
  blockIconAssetKind,
  blockIconAssetPath,
  blockIconMaterial,
  blockIconModelHint,
  buildBlockIconIndex,
  deriveBlockIconCacheKey,
  hasBlockIconGeometry,
  selectBlockIconChoice,
} from './blockModelIconData';

export type {
  BlockIconChoiceSpec,
  BlockIconIndexOptions,
  BlockIconKeySpec,
  BlockIconTextSource,
} from './blockModelIconData';
export {
  blockIconAssetKind,
  blockIconAssetPath,
  blockIconMaterial,
  blockIconModelHint,
  buildBlockIconIndex,
  deriveBlockIconCacheKey,
  hasBlockIconGeometry,
  selectBlockIconChoice,
} from './blockModelIconData';

export interface BlockIconSource {
  /** Read a pack-relative asset JSON as UTF-8; return null when it does not exist. */
  readText(path: string): Promise<string | null>;
  /**
   * Read/decode a pack-relative PNG; return null when missing. The engine never
   * closes returned bitmaps: the source owns their lifecycle.
   */
  readImage(path: string): Promise<ImageBitmap | null>;
}

export interface BlockIconSpec {
  /** e.g. 'minecraft:block:oak_door' (used for labels/fallback/tint; not a file path). */
  groupId: string;
  /** All known files for this group/candidate: model/blockstate JSON and PNG relative paths. */
  files: readonly string[];
  /** Representative blockstate path (preferred when present), or null. */
  blockStatePath?: string | null;
  /** Representative block model path when no blockstate, or null. */
  modelPath?: string | null;
  /** Main/cover texture used as a hint for choice selection, or null. */
  coverPath?: string | null;
}

const ICON_SIZE = 192;
const ICON_FOV = 30;
/** Extra distance so the projected bounds leave a quiet margin on every side. */
const FRAME_MARGIN = 1.22;
const ICON_CACHE_LIMIT = 1024;
/** Isometric-like view from the +X/+Y/-Z octant (elevation ~30, azimuth 45). */
const VIEW_DIRECTION: readonly [number, number, number] = [1, 0.82, -1];
const UP: readonly [number, number, number] = [0, 1, 0];

interface IconRenderer {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement | OffscreenCanvas;
}

// Everything below is created lazily by the first render job.
const iconCache = new Map<string, Promise<string | null>>();
let queueTail: Promise<void> = Promise.resolve();
let sharedRenderer: IconRenderer | null = null;
let rendererUnavailable = false;

function enqueueIconJob(job: () => Promise<string | null>): Promise<string | null> {
  const run = queueTail.then(job, job);
  queueTail = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * Renders the icon for `spec`, caching the result promise by `cacheKey` (or a
 * deterministic key derived from the spec). Concurrent calls are serialized
 * through one queue and share a single hidden WebGLRenderer. Never rejects:
 * failures and unrenderable groups resolve to null.
 */
export function renderBlockModelIcon(
  source: BlockIconSource,
  spec: BlockIconSpec,
  cacheKey?: string,
): Promise<string | null> {
  let key: string;
  try {
    key = typeof cacheKey === 'string' ? 'key:' + cacheKey : 'spec:' + deriveBlockIconCacheKey(spec);
  } catch {
    return Promise.resolve(null);
  }
  const cached = iconCache.get(key);
  if (cached) {
    // Refresh recency for the bounded LRU.
    iconCache.delete(key);
    iconCache.set(key, cached);
    return cached;
  }
  const pending = enqueueIconJob(async () => {
    try {
      return await drawBlockModelIcon(source, spec, key);
    } catch {
      return null;
    }
  });
  iconCache.set(key, pending);
  for (const oldest of iconCache.keys()) {
    if (iconCache.size <= ICON_CACHE_LIMIT) break;
    if (oldest !== key) iconCache.delete(oldest);
  }
  return pending;
}

/** Drops every cached icon result and lets a previously failed renderer be retried. */
export function clearBlockModelIconCache(): void {
  iconCache.clear();
  rendererUnavailable = false;
}

// ---------------------------------------------------------------------------
// Renderer (one hidden context for the whole module)
// ---------------------------------------------------------------------------

function createIconRenderer(): IconRenderer | null {
  let canvas: HTMLCanvasElement | OffscreenCanvas;
  if (typeof document !== 'undefined') {
    // Detached canvas: it is never appended to the DOM and has no visible surface.
    const element = document.createElement('canvas');
    element.width = ICON_SIZE;
    element.height = ICON_SIZE;
    canvas = element;
  } else if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(ICON_SIZE, ICON_SIZE);
  } else {
    return null;
  }
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(1);
  renderer.setSize(ICON_SIZE, ICON_SIZE, false);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  const entry: IconRenderer = { renderer, canvas };
  (canvas as EventTarget).addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    if (sharedRenderer === entry) sharedRenderer = null;
  }, false);
  return entry;
}

function getIconRenderer(): IconRenderer | null {
  if (sharedRenderer) {
    if (!sharedRenderer.renderer.getContext().isContextLost()) return sharedRenderer;
    disposeIconRenderer();
  }
  if (rendererUnavailable) return null;
  let created: IconRenderer | null = null;
  try {
    created = createIconRenderer();
  } catch {
    created = null;
  }
  if (!created) {
    rendererUnavailable = true;
    return null;
  }
  sharedRenderer = created;
  return created;
}

function disposeIconRenderer(): void {
  const current = sharedRenderer;
  sharedRenderer = null;
  if (!current) return;
  try { current.renderer.dispose(); } catch { /* context already gone */ }
  try { current.renderer.forceContextLoss(); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Textures
// ---------------------------------------------------------------------------

interface AnimationFrame {
  /** 0-based frame in the vertical strip. */
  index: number;
  /** Frame height in texture pixels. */
  height: number;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
}

/**
 * Animated Java textures are vertical strips; an icon should show one frame. A
 * `.png.mcmeta` sibling declaring `animation` supplies the frame size and the
 * first frame index. Without that metadata the whole image is used, so custom
 * non-square textures stay intact.
 */
async function readAnimationFrame(
  source: BlockIconSource,
  index: PreviewAssetIndex,
  canonical: string,
  width: number,
  height: number,
): Promise<AnimationFrame | null> {
  if (!(height > width) || height % width !== 0) return null;
  let text: string | null = null;
  try {
    text = await source.readText((index.paths.get(canonical) ?? canonical) + '.mcmeta');
  } catch {
    text = null;
  }
  if (typeof text !== 'string' || text.length === 0 || text.length > 64_000) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const animation = (raw as { animation?: unknown }).animation;
  if (!animation || typeof animation !== 'object' || Array.isArray(animation)) return null;
  const meta = animation as { width?: unknown; height?: unknown; frames?: unknown };
  const frameWidth = positiveInteger(meta.width) ?? width;
  const frameHeight = positiveInteger(meta.height) ?? frameWidth;
  if (frameHeight > height) return null;
  const count = Math.floor(height / frameHeight);
  if (count <= 0) return null;
  let frameIndex = 0;
  if (Array.isArray(meta.frames) && meta.frames.length > 0) {
    const first: unknown = meta.frames[0];
    const candidate = typeof first === 'number'
      ? first
      : first && typeof first === 'object' ? (first as { index?: unknown }).index : undefined;
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
      frameIndex = Math.floor(candidate);
    }
  }
  return { index: Math.min(frameIndex, count - 1), height: frameHeight };
}

/** Draws the (first) frame into a texture canvas; the source bitmap is never closed or mutated. */
function createTextureFromBitmap(bitmap: ImageBitmap, frame: AnimationFrame | null): THREE.Texture | null {
  const width = bitmap.width;
  const frameHeight = frame ? Math.min(frame.height, bitmap.height) : bitmap.height;
  const frameY = frame ? Math.min(Math.max(frame.index, 0) * frame.height, bitmap.height - frameHeight) : 0;
  let canvas: HTMLCanvasElement | OffscreenCanvas;
  let context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  try {
    if (typeof document !== 'undefined') {
      const element = document.createElement('canvas');
      element.width = width;
      element.height = frameHeight;
      canvas = element;
      context = element.getContext('2d');
    } else if (typeof OffscreenCanvas !== 'undefined') {
      const offscreen = new OffscreenCanvas(width, frameHeight);
      canvas = offscreen;
      context = offscreen.getContext('2d');
    } else {
      return null;
    }
    if (!context) return null;
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, 0, frameY, width, frameHeight, 0, 0, width, frameHeight);
  } catch {
    return null;
  }
  // CanvasTexture uploads through the 2D canvas, so three's default flipY gives the
  // V-up face UVs from faceGeometry the image's top row at V = 1.
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

async function loadIconTexture(
  source: BlockIconSource,
  index: PreviewAssetIndex,
  canonical: string,
): Promise<THREE.Texture | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await source.readImage(index.paths.get(canonical) ?? canonical);
  } catch {
    bitmap = null;
  }
  if (!bitmap || !(bitmap.width > 0) || !(bitmap.height > 0)) return null;
  try {
    const frame = await readAnimationFrame(source, index, canonical, bitmap.width, bitmap.height);
    return createTextureFromBitmap(bitmap, frame);
  } catch {
    return null;
  }
}

/** Neutral checker used whenever a texture cannot be loaded, so geometry stays readable. */
function makeCheckerTexture(): THREE.DataTexture {
  const size = 16;
  const light = [184, 187, 195] as const;
  const dark = [139, 143, 152] as const;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const color = ((x >> 2) + (y >> 2)) % 2 === 0 ? light : dark;
      const offset = (y * size + x) * 4;
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
      data[offset + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

// ---------------------------------------------------------------------------
// Scene, camera and output
// ---------------------------------------------------------------------------

/** Lambert materials from sceneMeshes need lights; these keep top/side faces distinct. */
function addIconLights(scene: THREE.Scene): void {
  scene.add(new THREE.AmbientLight(0xffffff, 0.65));
  scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa0aa, 1.15));
  const key = new THREE.DirectionalLight(0xfff8ec, 2.0);
  key.position.set(0.75, 1.1, 0.95);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xdfe7ff, 0.45);
  fill.position.set(-0.9, 0.35, -0.6);
  scene.add(fill);
}

/** Fits the camera to the (instanced, multi-part) bounds so every corner stays visible with margin. */
function frameIconCamera(camera: THREE.PerspectiveCamera, box: THREE.Box3): boolean {
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(center.x + center.y + center.z)) return false;
  const direction = new THREE.Vector3(...VIEW_DIRECTION).normalize();
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(...UP), direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right).normalize();
  const tan = Math.tan(THREE.MathUtils.degToRad(ICON_FOV) / 2);
  let distance = 0;
  const corner = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
    const toward = corner.dot(direction);
    const spread = Math.max(Math.abs(corner.dot(right)), Math.abs(corner.dot(up)));
    // depth = distance - toward, and |spread| <= depth * tan(fov / 2) for both axes.
    distance = Math.max(distance, toward + spread / tan);
  }
  if (!(distance > 0) || !Number.isFinite(distance)) return false;
  distance *= FRAME_MARGIN;
  camera.fov = ICON_FOV;
  camera.aspect = 1;
  camera.near = Math.max(distance - radius * 2, distance * 0.01);
  camera.far = distance + radius * 3;
  camera.position.copy(center).addScaledVector(direction, distance);
  camera.up.set(...UP);
  camera.lookAt(center);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return true;
}

async function blobToDataUrl(blob: Blob): Promise<string | null> {
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  }
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return 'data:image/png;base64,' + btoa(binary);
  } catch {
    return null;
  }
}

async function encodeCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<string | null> {
  const dom = canvas as HTMLCanvasElement;
  if (typeof dom.toDataURL === 'function') {
    try {
      const url = dom.toDataURL('image/png');
      return url.startsWith('data:image/png') ? url : null;
    } catch {
      return null;
    }
  }
  const offscreen = canvas as OffscreenCanvas;
  if (typeof offscreen.convertToBlob !== 'function') return null;
  try {
    return await blobToDataUrl(await offscreen.convertToBlob({ type: 'image/png' }));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Render job
// ---------------------------------------------------------------------------

async function drawBlockModelIcon(source: BlockIconSource, spec: BlockIconSpec, key: string): Promise<string | null> {
  if (!source || typeof source.readText !== 'function' || typeof source.readImage !== 'function') return null;
  if (!spec || typeof spec !== 'object') return null;
  // Fail fast when WebGL is unavailable, before reading the group's assets.
  const firstRenderer = getIconRenderer();
  if (!firstRenderer) return null;

  const index = await buildBlockIconIndex(source, Array.isArray(spec.files) ? spec.files : [], {
    blockStatePath: spec.blockStatePath,
    modelPath: spec.modelPath,
  });
  const entity = blockEntityTexture(spec.groupId);
  if (entity && ![...index.models.values()].some(model => model.elements.length > 0)) {
    const icon = await renderVanillaEntityIcon(source, {
      scope: key.includes('player-atlas') ? 'player' : 'creator',
      identityKey: key,
      candidates: vanillaEntityIconCandidates([entity]),
      spec: { groupId: spec.groupId, files: [entity], texturePaths: [entity] },
    });
    if (icon) return icon;
  }
  const choice = selectBlockIconChoice(index, spec);
  if (!choice || !hasBlockIconGeometry(choice)) return null;

  const textures: THREE.Texture[] = [];
  let meshes: ReturnType<typeof sceneMeshes> = [];
  try {
    let checker: THREE.Texture | null = null;
    const missingTexture = (): THREE.Texture => {
      if (!checker) {
        checker = makeCheckerTexture();
        textures.push(checker);
      }
      return checker;
    };

    // One texture per canonical PNG, shared by every ref/part/face that resolves to it.
    const loaded = new Map<string, THREE.Texture | null>();
    for (const ref of usedTextureRefs(choice)) {
      const texturePath = textureRefToPath(ref);
      const canonical = texturePath ? blockIconAssetPath(texturePath) : null;
      if (!canonical || blockIconAssetKind(canonical) !== 'texture' || loaded.has(canonical)) continue;
      const texture = await loadIconTexture(source, index, canonical);
      if (texture) textures.push(texture);
      loaded.set(canonical, texture);
    }
    const textureFor = (ref: string): THREE.Texture => {
      const texturePath = textureRefToPath(ref);
      const canonical = texturePath ? blockIconAssetPath(texturePath) : null;
      return (canonical ? loaded.get(canonical) : null) ?? missingTexture();
    };

    let renderer = firstRenderer;
    if (renderer.renderer.getContext().isContextLost()) {
      disposeIconRenderer();
      const replacement = getIconRenderer();
      if (!replacement) return null;
      renderer = replacement;
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(ICON_FOV, 1, 0.05, 100);
    addIconLights(scene);
    // Cells sit at the origin; the group id-derived material enables sceneMeshes'
    // glass/grass/leaves handling. Part offsets (e.g. a door's upper half) still apply.
    meshes = sceneMeshes(choice, [{ x: 0, y: 0, z: 0, material: blockIconMaterial(spec.groupId) }], textureFor);
    if (!meshes.length) return null;
    const group = new THREE.Group();
    for (const mesh of meshes) group.add(mesh);
    scene.add(group);
    scene.updateMatrixWorld(true);
    // InstancedMesh bounds include every cell/part offset.
    if (!frameIconCamera(camera, new THREE.Box3().setFromObject(group))) return null;

    renderer.renderer.render(scene, camera);
    if (renderer.renderer.getContext().isContextLost()) {
      disposeIconRenderer();
      return null;
    }
    return await encodeCanvas(renderer.canvas);
  } catch {
    return null;
  } finally {
    // Textures stay alive only for this icon; source-owned bitmaps are not closed.
    for (const mesh of meshes) {
      try {
        mesh.geometry.dispose();
        mesh.material.dispose();
        mesh.dispose();
      } catch { /* keep releasing the remaining meshes */ }
    }
    for (const texture of textures) {
      try { texture.dispose(); } catch { /* ignore */ }
    }
  }
}
