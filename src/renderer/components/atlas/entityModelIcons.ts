/**
 * Offscreen 3D icon renderer for entity models available in resource packs.
 *
 * Turns OptiFine CEM (.jem + .jpm) and GeckoLib/Bedrock (.geo.json) model data into small transparent
 * PNG icons (160-192 px) for the Atlas. Model data is read exclusively through the caller's
 * `EntityIconSource`; no app store, preview editor loader or project API is involved, and importing this
 * module has no side effects. If no usable model data exists (or parsing/WebGL fails) the call resolves
 * to null and the caller falls back to a flat texture/name.
 *
 * Pure parsing, discovery and UV helpers live in `entityModelParse.ts` and are re-exported from here.
 */

import * as THREE from 'three';
import type { LayerMesh } from './javaModelLayers';
import { parseJsonText as parseModelJson } from '@shared/jsonText';
import {
  cemEntityNameFromPath,
  discoverEntityModel,
  geckoEntityNameFromPath,
  inferEntityTextures,
  kindFromModelPath,
  normalizeEntityPath,
  parseCemModel,
  parseGeckoLibModel,
  resolveCemAssetReference,
} from './entityModelParse';
import type { EntityModelHint, EntityModelKind, ParsedEntityModel } from './entityModelParse';

export * from './entityModelParse';

export interface EntityIconSource {
  readText(path: string): Promise<string | null>;
  readImage(path: string): Promise<ImageBitmap | null>;
}

export interface EntityIconSpec {
  groupId: string;
  /** All known files for this group/candidate, relative paths. */
  files: readonly string[];
  /** Optional explicit model file (a .geo.json, .jem or .jpm) and kind. */
  modelPath?: string | null;
  modelKind?: 'cem' | 'geckolib' | null;
  geometryName?: string;
  baked?: LayerMesh;
  companion?: { path: string; mesh: LayerMesh };
  /** Optional texture file(s) to map onto the model; prefer the first usable one. */
  texturePaths?: readonly string[];
  coverPath?: string | null;
  /** Optional UV normalization size for GeckoLib/Bedrock geometry. */
  textureSize?: { width: number; height: number } | null;
}

const ICON_SIZE = 192;
const ICON_FOV = 26;
const CACHE_LIMIT = 128;
const IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;

let sharedRenderer: THREE.WebGLRenderer | null = null;
let renderQueue: Promise<void> = Promise.resolve();
const truthyCache = new Map<string, string>();
const pendingByKey = new Map<string, Promise<string | null>>();

/** Drops every cached icon. The hidden WebGL renderer itself is kept for reuse. */
export function clearEntityModelIconCache(): void {
  truthyCache.clear();
  pendingByKey.clear();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = renderQueue.then(task, task);
  renderQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function rememberIcon(key: string, url: string): void {
  truthyCache.delete(key);
  truthyCache.set(key, url);
  while (truthyCache.size > CACHE_LIMIT) {
    const oldest = truthyCache.keys().next();
    if (oldest.done) break;
    truthyCache.delete(oldest.value);
  }
}

/**
 * Renders one 192 px PNG data URL for an entity model, or resolves to null when there is no usable model
 * data, texture, or WebGL context. Never rejects. Requests are serialized through one hidden renderer.
 * When `cacheKey` is supplied, successful icons are memoized (bounded LRU); concurrent calls with the
 * same key share one render.
 */
export async function renderEntityModelIcon(
  source: EntityIconSource,
  spec: EntityIconSpec,
  cacheKey?: string,
): Promise<string | null> {
  if (!source || !spec) return null;
  const key = typeof cacheKey === 'string' && cacheKey.length > 0 ? cacheKey : null;
  if (key !== null) {
    const hit = truthyCache.get(key);
    if (hit !== undefined) {
      truthyCache.delete(key);
      truthyCache.set(key, hit);
      return hit;
    }
    const inFlight = pendingByKey.get(key);
    if (inFlight) return inFlight;
  }
  const task: Promise<string | null> = enqueue(() => buildIconSafely(source, spec)).then((url) => {
    if (key !== null && url) rememberIcon(key, url);
    return url;
  });
  if (key !== null) {
    pendingByKey.set(key, task);
    void task.then(() => {
      if (pendingByKey.get(key) === task) pendingByKey.delete(key);
    });
  }
  return task;
}

async function buildIconSafely(source: EntityIconSource, spec: EntityIconSpec): Promise<string | null> {
  try {
    if (spec.baked) {
      const path = spec.texturePaths?.[0];
      const image = path && await readImageSafe(source, path);
      const other = spec.companion && await readImageSafe(source, spec.companion.path);
      return image ? renderParsedModel(spec.baked,image,other && spec.companion ? {image:other,mesh:spec.companion.mesh,offset:spec.companion.path.endsWith('_eyes.png') ? -1 : 1} : undefined) : null;
    }
    return await buildIcon(source, spec);
  } catch {
    return null;
  }
}

async function readTextSafe(source: EntityIconSource, path: string): Promise<string | null> {
  try {
    const text = await source.readText(path);
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

async function readImageSafe(source: EntityIconSource, path: string): Promise<ImageBitmap | null> {
  try {
    const image = await source.readImage(path);
    return image ?? null;
  } catch {
    return null;
  }
}

function parseJsonText(text: string): unknown | null {
  try {
    return parseModelJson(text);
  } catch {
    return null;
  }
}

async function readCemParts(
  source: EntityIconSource,
  files: readonly string[],
  modelPath: string,
  jem: unknown,
): Promise<Map<string, unknown>> {
  const parts = new Map<string, unknown>();
  if (!isRecord(jem) || !Array.isArray(jem.models)) return parts;
  const refs = new Set<string>();
  for (const entry of jem.models) {
    if (isRecord(entry) && typeof entry.model === 'string' && entry.model.trim().length > 0) refs.add(entry.model.trim());
  }
  for (const ref of refs) {
    for (const candidate of resolveCemAssetReference(ref, modelPath, '.jpm')) {
      const listed = files.find((file) => file.toLowerCase() === candidate.toLowerCase());
      const attempts = listed ? [listed, candidate] : [candidate];
      let parsed: unknown = null;
      for (const attempt of attempts) {
        const text = await readTextSafe(source, attempt);
        if (text === null) continue;
        parsed = parseJsonText(text);
        if (parsed !== null) break;
      }
      if (parsed !== null) {
        parts.set(ref, parsed);
        break;
      }
    }
  }
  return parts;
}

function collectTextures(
  spec: EntityIconSpec,
  files: readonly string[],
  kind: EntityModelKind,
  modelPath: string,
  parsed: ParsedEntityModel,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const path = normalizeEntityPath(value.trim());
    if (!path) return;
    const key = path.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(path);
  };
  // A model's explicit texture is more specific than the group's cover.
  for (const hint of parsed.textureHints) {
    for (const path of resolveCemAssetReference(hint, modelPath, '.png')) add(path);
  }
  if (Array.isArray(spec.texturePaths)) for (const path of spec.texturePaths) add(path);
  // Name-matched textures (chest variants first for chest CEM models).
  for (const path of inferEntityTextures(files, {
    kind,
    modelPath,
    entityName: parsed.identifier,
    hint: spec.groupId,
  })) {
    add(path);
  }
  if (spec.coverPath) add(spec.coverPath);
  for (const path of files) if (IMAGE_RE.test(path)) add(path);
  return out;
}

async function buildIcon(source: EntityIconSource, spec: EntityIconSpec): Promise<string | null> {
  const files: string[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(spec.files) ? spec.files : []) {
    if (typeof raw !== 'string') continue;
    const path = normalizeEntityPath(raw);
    if (!path || seen.has(path.toLowerCase())) continue;
    seen.add(path.toLowerCase());
    files.push(path);
  }
  const hint: EntityModelHint = {
    name: typeof spec.groupId === 'string' ? spec.groupId : null,
    kind: spec.modelKind ?? null,
    modelPath: typeof spec.modelPath === 'string' && spec.modelPath.trim() ? spec.modelPath : null,
  };
  let discovery = discoverEntityModel(files, hint);
  let modelPath = discovery?.path ?? null;
  let kind = discovery?.kind ?? null;
  if (!modelPath || !kind) {
    if (typeof spec.modelPath === 'string' && spec.modelPath.trim()) {
      modelPath = normalizeEntityPath(spec.modelPath.trim());
      kind = spec.modelKind ?? kindFromModelPath(modelPath);
    }
  }
  if (!modelPath || !kind) return null;
  const listed = files.find((file) => file.toLowerCase() === modelPath!.toLowerCase()) ?? null;
  let text = await readTextSafe(source, listed ?? modelPath);
  if (text === null && listed !== null) text = await readTextSafe(source, modelPath);
  if (text === null) return null;
  const json = parseJsonText(text);
  if (json === null) return null;
  let parsed: ParsedEntityModel | null = null;
  if (kind === 'geckolib') {
    const preferred = spec.geometryName || geckoEntityNameFromPath(modelPath) || hintTokensFallback(spec.groupId);
    parsed = parseGeckoLibModel(json, { preferredName: preferred, textureSize: spec.textureSize ?? null });
  } else {
    const parts = await readCemParts(source, files, modelPath, json);
    const standalonePart = /\.jpm$/i.test(modelPath);
    let jem: unknown = json;
    if (standalonePart && isRecord(json)) {
      const partName = typeof json.part === 'string' && json.part.length > 0 ? json.part : '__part__';
      jem = { ...json, models: [{ ...json, part: partName }] };
    }
    parsed = parseCemModel(jem, {
      entity: cemEntityNameFromPath(modelPath),
      readJpm: (reference) => parts.get(reference) ?? null,
    });
  }
  if (!parsed || parsed.quads.length === 0) return null;
  const textures = collectTextures(spec, files, kind, modelPath, parsed);
  let bitmap: ImageBitmap | null = null;
  for (const path of textures) {
    bitmap = await readImageSafe(source, path);
    if (bitmap) break;
  }
  return bitmap ? renderParsedModel(parsed, bitmap) : null;
}

function hintTokensFallback(groupId: string): string {
  const tokens = groupId.split(/[:/]+/).filter((token) => token.length > 0);
  return tokens.length > 0 ? tokens[tokens.length - 1].replace(/\.(geo\.json|png|json)$/i, '') : '';
}

function ensureRenderer(): THREE.WebGLRenderer | null {
  if (sharedRenderer !== null) return sharedRenderer;
  if (typeof document === 'undefined') return null;
  try {
    const created = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    created.setPixelRatio(1);
    created.setSize(ICON_SIZE, ICON_SIZE, false);
    created.outputColorSpace = THREE.SRGBColorSpace;
    created.toneMapping = THREE.NoToneMapping;
    created.setClearColor(0x000000, 0);
    created.domElement.addEventListener(
      'webglcontextlost',
      (event) => {
        event.preventDefault();
        if (sharedRenderer === created) sharedRenderer = null;
        try {
          created.dispose();
        } catch {
          // The context is already gone; nothing else to release.
        }
      },
      false,
    );
    sharedRenderer = created;
    return created;
  } catch {
    sharedRenderer = null;
    return null;
  }
}

function createSourceTexture(bitmap: ImageBitmap): THREE.Texture | null {
  try {
    const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement);
    // Our UVs count V down from the top edge, so never flip uploaded rows.
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.anisotropy = 1;
    texture.needsUpdate = true;
    return texture;
  } catch {
    return null;
  }
}

function createCheckerTexture(): THREE.DataTexture {
  const cells = 8;
  const size = 64;
  const cell = size / cells;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const light = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      const value = light ? 214 : 170;
      const offset = (y * size + x) * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value + 4;
      data[offset + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export function entityGeometry(parsed: LayerMesh, flipV = false): THREE.BufferGeometry {
  const quads = parsed.quads;
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(quads.length * 12);
  const uvs = new Float32Array(quads.length * 8);
  const indices = new Uint32Array(quads.length * 6);
  for (let i = 0; i < quads.length; i++) {
    const quad = quads[i];
    positions.set(quad.positions, i * 12);
    uvs.set(quad.uvs, i * 8);
    if (flipV) for (let n = i * 8 + 1; n < i * 8 + 8; n += 2) uvs[n] = 1 - uvs[n];
    const base = i * 4;
    indices[i * 6] = base;
    indices[i * 6 + 1] = base + 1;
    indices[i * 6 + 2] = base + 2;
    indices[i * 6 + 3] = base;
    indices[i * 6 + 4] = base + 2;
    indices[i * 6 + 5] = base + 3;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function renderParsedModel(parsed: LayerMesh, bitmap: ImageBitmap | null,
  companion?: {image:ImageBitmap; mesh:LayerMesh; offset:number}): string | null {
  const renderer = ensureRenderer();
  if (!renderer || !parsed.quads.length) return null;
  const geometry = entityGeometry(parsed);
  let sourceTexture = bitmap ? createSourceTexture(bitmap) : null;
  let fallbackTexture: THREE.DataTexture | null = null;
  if (!sourceTexture) fallbackTexture = createCheckerTexture();
  const material = new THREE.MeshLambertMaterial({
    map: sourceTexture ?? fallbackTexture,
    transparent: !!parsed.translucent,
    alphaTest: parsed.translucent ? 0.01 : 0.5,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  const extraTexture = companion && createSourceTexture(companion.image);
  const extra = companion && extraTexture ? new THREE.Mesh(entityGeometry(companion.mesh),
    new THREE.MeshLambertMaterial({map:extraTexture,alphaTest:.1,polygonOffset:true,polygonOffsetFactor:companion.offset,polygonOffsetUnits:companion.offset})) : null;
  if (extra) {
    geometry.computeBoundingBox();
    extra.geometry.computeBoundingBox();
    const box = geometry.boundingBox!.clone().union(extra.geometry.boundingBox!);
    const { min,max } = box;
    parsed = { ...parsed,bounds:{minX:min.x,minY:min.y,minZ:min.z,maxX:max.x,maxY:max.y,maxZ:max.z} };
  }
  const bounds = parsed.bounds;
  const center = new THREE.Vector3(
    (bounds.minX + bounds.maxX) / 2,
    (bounds.minY + bounds.maxY) / 2,
    (bounds.minZ + bounds.maxZ) / 2,
  );
  const extent = new THREE.Vector3(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ);
  const radius = Math.max(extent.length() * 0.5, 0.02);
  const fovRad = (ICON_FOV * Math.PI) / 180;
  const distance = (radius / Math.sin(fovRad * 0.5)) * 1.04;
  const direction = new THREE.Vector3(0.8, 0.6, -1).normalize();
  const camera = new THREE.PerspectiveCamera(ICON_FOV, 1, 0.01, 100);
  camera.position.copy(center).addScaledVector(direction, distance);
  camera.lookAt(center);
  camera.near = Math.max(distance - radius * 2.2, distance * 0.01, 0.01);
  camera.far = distance + radius * 2.2 + 1;
  camera.updateProjectionMatrix();

  const worldUp = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(worldUp, direction).normalize();
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight(0xffffff, 0x7c8594, 1.25);
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position
    .copy(center)
    .addScaledVector(direction, radius * 0.8)
    .addScaledVector(right, radius * 0.7)
    .addScaledVector(worldUp, radius * 1.0);
  key.target.position.copy(center);
  const fill = new THREE.DirectionalLight(0xdfe6ff, 0.55);
  fill.position
    .copy(center)
    .addScaledVector(direction, radius * 0.6)
    .addScaledVector(right, -radius * 0.9)
    .addScaledVector(worldUp, -radius * 0.1);
  fill.target.position.copy(center);
  scene.add(hemi, key, key.target, fill, fill.target, mesh);
  if (extra) scene.add(extra);

  try {
    renderer.setSize(ICON_SIZE, ICON_SIZE, false);
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    return typeof url === 'string' && url.startsWith('data:image/png') ? url : null;
  } catch {
    return null;
  } finally {
    extra?.geometry.dispose();
    extra?.material.dispose();
    extraTexture?.dispose();
    mesh.removeFromParent();
    geometry.dispose();
    material.dispose();
    sourceTexture?.dispose();
    fallbackTexture?.dispose();
  }
}
