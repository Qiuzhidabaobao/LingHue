import { decodePng } from '../../utils/image';
// Builds three.js geometry for a Java block model (M7-③).
//
// Model space uses Minecraft's 1/16-block units with Y up; the editable range is
// 3×3 blocks (-16..32, center 0..16 is the block body). World space is
// normalised so one block = 1 unit: `world = model / 16`. Face UVs follow
// Minecraft's `[u1, v1, u2, v2]` (0–16, V down); three.js texture V points up,
// hence `vThree = 1 - vMc / 16`.

import * as THREE from 'three';
import {
  type FaceName,
  type JavaModel,
  type ModelElement,
  type ModelFace,
  FACE_NAMES,
  resolveFaceTexture,
  textureRefToPath,
} from '@shared/model/modelFormat';
import { api, toBytes } from '../../api';
import { animationMetaPath, parseAnimationMeta } from '@shared/animation';
import { useProjectStore } from '../../store/projectStore';
import { modelTexturePath } from './textureToModelPaths';
import { attachAnimation } from './modelAnimation';
import { modelAnimation } from '../preview/previewMath';
import { buildFaceQuad, faceQuadArea, quadIndices } from './faceGeometry';

const textureCache = new Map<string, Promise<THREE.Texture | null>>();
let checkerTexture: THREE.Texture | null = null;

/** 小于该面积（模型单位²）的面视为退化面，不创建 mesh。 */
const MIN_FACE_AREA = 1e-9;

function getCheckerTexture(): THREE.Texture {
  if (checkerTexture) return checkerTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  const colors = ['#a855d8', '#2a3040'];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      ctx.fillStyle = colors[(x + y) % 2];
      ctx.fillRect(x * 8, y * 8, 8, 8);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  checkerTexture = texture;
  return texture;
}

/** Drops decoded textures so a save + reopen shows fresh pixels. */
export function clearModelTextureCache(): void {
  for (const pending of textureCache.values()) {
    void pending.then((texture) => texture?.dispose()).catch(() => undefined);
  }
  textureCache.clear();
  checkerTexture?.dispose();
  checkerTexture = null;
}

async function readAnimation(path: string, reference: boolean) {
  const metaPath = animationMetaPath(path);
  const state = useProjectStore.getState();
  const files = reference ? state.referenceFiles : state.info?.files;
  if (!files?.some(file => file.path === metaPath)) return null;
  try {
    const bytes = await (reference ? api.reference : api.project).readFile(metaPath);
    const raw = JSON.parse(new TextDecoder().decode(toBytes(bytes)));
    if (!raw?.animation || typeof raw.animation !== 'object' || Array.isArray(raw.animation)) return null;
    return parseAnimationMeta(raw);
  } catch {
    return null;
  }
}

/** Loads a project texture through `createImageBitmap` + `CanvasTexture`. */
export function loadModelTexture(ref: string, projectPath?: string, useCache = true): Promise<THREE.Texture | null> {
  const path = textureRefToPath(ref);
  if (!path) return Promise.resolve(null);
  const cacheKey = projectPath ?? path;
  const cached = useCache ? textureCache.get(cacheKey) : undefined;
  if (cached) return cached;
  const task = (async () => {
    try {
      let bytes: Uint8Array;
      let reference = false;
      try {
        bytes = toBytes(await api.project.readFile(cacheKey));
      } catch {
        // Reference (vanilla) textures make parent-only models preview correctly.
        bytes = toBytes(await api.reference.readFile(path));
        reference = true;
      }
      const [bitmap, meta] = await Promise.all([decodePng(bytes), readAnimation(reference ? path : cacheKey, reference)]);
      const animation = modelAnimation(bitmap.width, bitmap.height, meta);
      const canvas = document.createElement('canvas');
      canvas.width = animation?.w ?? bitmap.width;
      canvas.height = animation?.h ?? bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bitmap.close();
        return null;
      }
      ctx.imageSmoothingEnabled = false;
      const texture = new THREE.CanvasTexture(canvas);
      if (animation) attachAnimation(texture, ctx, bitmap, animation);
      else {
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      return texture;
    } catch {
      return null;
    }
  })();
  if (useCache) textureCache.set(cacheKey, task);
  return task;
}

/** Every texture reference the model can display (for preloading). */
export function collectTextureRefs(model: JavaModel, textures: Record<string, string>): string[] {
  const refs = new Set<string>();
  for (const value of Object.values(textures)) {
    const resolved = resolveFaceTexture(value, textures);
    if (resolved) refs.add(resolved);
  }
  for (const element of model.elements ?? []) {
    for (const face of Object.values(element.faces)) {
      if (!face) continue;
      const resolved = resolveFaceTexture(face.texture, textures);
      if (resolved) refs.add(resolved);
    }
  }
  return [...refs];
}

export async function preloadModelTextures(
  model: JavaModel,
  textures: Record<string, string>,
): Promise<Map<string, THREE.Texture | null>> {
  const refs = collectTextureRefs(model, textures);
  const entries = await Promise.all(
    refs.map(async (ref) => [ref, await loadModelTexture(ref, modelTexturePath(ref) ?? undefined)] as const),
  );
  return new Map(entries);
}

// ---------------------------------------------------------------------------
// Face geometry
// ---------------------------------------------------------------------------

function buildFaceGeometry(
  faceName: FaceName,
  element: ModelElement,
  face: ModelFace,
  offset: THREE.Vector3,
): THREE.BufferGeometry {
  const quad = buildFaceQuad(faceName, element, face);
  const positions = new Float32Array(12);
  const uvs = new Float32Array(8);

  for (let i = 0; i < 4; i++) {
    const point = quad.corners[i];
    positions[i * 3] = point[0] / 16 - offset.x;
    positions[i * 3 + 1] = point[1] / 16 - offset.y;
    positions[i * 3 + 2] = point[2] / 16 - offset.z;
    uvs[i * 2] = quad.uvs[i][0];
    uvs[i * 2 + 1] = quad.uvs[i][1];
  }

  // Winding chosen so the face normal points outwards.
  const indices = new Uint16Array(quadIndices(faceName, quad.corners));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

// ---------------------------------------------------------------------------
// Model assembly
// ---------------------------------------------------------------------------

export interface BuiltModel {
  root: THREE.Group;
  elementGroups: THREE.Group[];
  /** Bounds in world units (one block = 1). */
  bounds: THREE.Box3;
}

function axisVector(axis: 'x' | 'y' | 'z'): THREE.Vector3 {
  if (axis === 'x') return new THREE.Vector3(1, 0, 0);
  if (axis === 'z') return new THREE.Vector3(0, 0, 1);
  return new THREE.Vector3(0, 1, 0);
}

export function buildModelGroup(
  elements: ModelElement[],
  textures: Record<string, string>,
  loaded: Map<string, THREE.Texture | null>,
): BuiltModel {
  const root = new THREE.Group();
  root.name = 'model-root';
  const elementGroups: THREE.Group[] = [];
  const bounds = new THREE.Box3();

  elements.forEach((element, index) => {
    const group = new THREE.Group();
    group.name = `element-${index}`;
    group.userData.elementIndex = index;

    const rotation = element.rotation;
    const originOffset = rotation
      ? new THREE.Vector3(rotation.origin[0] / 16, rotation.origin[1] / 16, rotation.origin[2] / 16)
      : new THREE.Vector3();
    group.position.copy(originOffset);
    group.userData.basePosition = originOffset.clone();
    group.userData.originOffset = originOffset.clone();
    if (rotation) {
      group.quaternion.setFromAxisAngle(axisVector(rotation.axis), THREE.MathUtils.degToRad(rotation.angle));
    }

    for (const faceName of FACE_NAMES) {
      const face = element.faces[faceName];
      if (!face) continue;
      // 零厚度元素（某一轴 from == to）会生成零面积面；跳过它们，
      // 避免 three.js 为退化三角形计算 NaN 法线并与共面面产生深度冲突。
      if (faceQuadArea(faceName, element) <= MIN_FACE_AREA) continue;
      const geometry = buildFaceGeometry(faceName, element, face, originOffset);
      const resolved = resolveFaceTexture(face.texture, textures);
      const texture = resolved ? loaded.get(resolved) ?? null : null;
      const material = new THREE.MeshLambertMaterial({
        map: texture ?? getCheckerTexture(),
        // 只渲染正面：quadIndices() 已按外法线决定绕序，背面交给 GPU 剔除，
        // 避免零厚度元素的两个共面反向面同时渲染而闪烁。
        side: THREE.FrontSide,
        alphaTest: 0.5,
      });
      if (!texture) material.color.setRGB(0.78, 0.64, 0.92);
      // 1.21.4+ element light_emission: give the preview a visible glow.
      const emission = element.light_emission ?? 0;
      if (emission > 0) {
        const glow = emission / 15;
        material.emissive.setRGB(glow, glow, glow);
        if (texture) material.emissiveMap = texture;
      }
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.elementIndex = index;
      mesh.userData.face = faceName;
      group.add(mesh);
    }

    root.add(group);
    elementGroups.push(group);

    for (const point of [element.from, element.to]) {
      bounds.expandByPoint(new THREE.Vector3(point[0] / 16, point[1] / 16, point[2] / 16));
    }
  });

  if (bounds.isEmpty()) {
    bounds.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1));
  }
  return { root, elementGroups, bounds };
}

/** Local-space box of one element (relative to its element group). */
export function elementLocalBox(element: ModelElement): THREE.Box3 {
  const origin = element.rotation ? element.rotation.origin : [0, 0, 0];
  const min = new THREE.Vector3(
    (Math.min(element.from[0], element.to[0]) - origin[0]) / 16,
    (Math.min(element.from[1], element.to[1]) - origin[1]) / 16,
    (Math.min(element.from[2], element.to[2]) - origin[2]) / 16,
  );
  const max = new THREE.Vector3(
    (Math.max(element.from[0], element.to[0]) - origin[0]) / 16,
    (Math.max(element.from[1], element.to[1]) - origin[1]) / 16,
    (Math.max(element.from[2], element.to[2]) - origin[2]) / 16,
  );
  return new THREE.Box3(min, max);
}

/** Disposes geometry + materials below `object` (textures are shared/cached). */
export function disposeGroup(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose();
  });
}
