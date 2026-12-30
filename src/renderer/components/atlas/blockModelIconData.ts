// Pure (DOM-free) data helpers for the offscreen block icon engine.
//
// This module builds a local PreviewAssetIndex from a group's files and the parent
// models they reference, then picks the representative PreviewModelChoice that
// should be rendered. three.js/WebGL stays in blockModelIcons.ts so these helpers
// can be unit tested in Node.

import {
  FACE_NAMES,
  collectBlockstateVariants,
  modelPathFromRef,
  parseBlockstateText,
  parseModelText,
  resolveFaceTexture,
  textureRefToPath,
  type BlockstateFile,
  type FlatModel,
  type JavaModel,
} from '@shared/model/modelFormat';
import { canonicalAssetPath } from '@shared/packmeta';
import { javaAsset } from '@shared/resourceTools';
import { faceQuadArea } from '../../editors/model/faceGeometry';
import {
  findPreviewModels,
  flattenPreviewModels,
  type PreviewAssetIndex,
  type PreviewModelChoice,
} from '../../editors/preview/previewModelChoices';
import { resolveSceneModel } from '../../editors/preview/sceneModels';

export interface BlockIconTextSource {
  /** Read a pack-relative asset JSON as UTF-8; return null when it does not exist. */
  readText(path: string): Promise<string | null>;
}

/** Path hints shared by the renderer and the pure selection helpers. */
export interface BlockIconChoiceSpec {
  groupId: string;
  /** Representative blockstate path (preferred when present), or null. */
  blockStatePath?: string | null;
  /** Representative block model path when no blockstate, or null. */
  modelPath?: string | null;
  /** Main/cover texture used as a hint for choice selection, or null. */
  coverPath?: string | null;
}

/** Spec fields that identify a cached icon. */
export interface BlockIconKeySpec extends BlockIconChoiceSpec {
  files: readonly string[];
}

export interface BlockIconIndexOptions {
  blockStatePath?: string | null;
  modelPath?: string | null;
}

type BlockIconAssetKind = 'texture' | 'model' | 'blockstate';

const ICON_ASSET = /^assets\/([^/]+)\/(textures|models|blockstates)\/(.+)\.(png|json)$/i;
/** Guard rails against pathological pack files; real models and states are far smaller. */
const MAX_JSON_CHARS = 4_000_000;
const MAX_JSON_READS = 768;
const MAX_STATES = 256;
const MAX_MODELS = 512;

function blockIconAssetKindOfFolder(folder: string): BlockIconAssetKind | null {
  switch (folder.toLowerCase()) {
    case 'textures': return 'texture';
    case 'models': return 'model';
    case 'blockstates': return 'blockstate';
    default: return null;
  }
}

/** Asset kind of a canonical `assets/...` path, or null for anything else. */
export function blockIconAssetKind(path: string): BlockIconAssetKind | null {
  const match = ICON_ASSET.exec(path);
  if (!match) return null;
  const kind = blockIconAssetKindOfFolder(match[2]!);
  if (!kind) return null;
  const extension = match[4]!.toLowerCase();
  // Textures are PNGs; models and blockstates are JSONs.
  return kind === 'texture' ? (extension === 'png' ? kind : null) : extension === 'json' ? kind : null;
}

/**
 * Canonical `assets/<ns>/...` path for a pack file (overlay prefixes included),
 * or null when the file cannot be a Java texture, model or blockstate.
 */
export function blockIconAssetPath(filePath: unknown): string | null {
  if (typeof filePath !== 'string') return null;
  const normalized = filePath.trim().replace(/\\/g, '/');
  if (!normalized) return null;
  const canonical = canonicalAssetPath(normalized);
  if (canonical.includes('\\')) return null;
  const segments = canonical.split('/');
  if (segments.slice(1).some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return blockIconAssetKind(canonical) ? canonical : null;
}

/** Canonical model path for a model reference (`block/stone`, `minecraft:block/stone`). */
export function blockIconModelPath(ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref.trim()) return null;
  const path = blockIconAssetPath(modelPathFromRef(ref));
  return path && blockIconAssetKind(path) === 'model' ? path : null;
}

/**
 * Canonical model path for a spec hint that may be either a pack path
 * (`assets/.../models/x.json`) or a model reference (`block/x`).
 */
export function blockIconModelHint(value: unknown): string | null {
  const path = blockIconAssetPath(value);
  if (path) return blockIconAssetKind(path) === 'model' ? path : null;
  return blockIconModelPath(value);
}

/** Resource name at the end of an atlas group id (`minecraft:block:oak_door` -> `oak_door`). */
export function blockIconGroupName(groupId: unknown): string {
  if (typeof groupId !== 'string') return '';
  const tail = groupId.slice(groupId.lastIndexOf(':') + 1).trim();
  return tail.replace(/^(?:block|item):/i, '');
}

function blockIconAssetName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.replace(/\.(?:png|json)$/i, '');
}

/**
 * Material name for sceneMeshes. sceneMeshes tints faces by material (`moss` for
 * grass, `leaves`, `glass` translucency), so translate the well-known block names
 * and otherwise pass the group id through unchanged.
 */
export function blockIconMaterial(groupId: unknown): string {
  const id = typeof groupId === 'string' ? groupId : '';
  const name = blockIconGroupName(id).toLowerCase();
  if (name === 'glass' || /(^|_)glass(_|$)/.test(name)) return 'glass';
  if (/(^|_)leaves$/.test(name)) return 'leaves';
  if (name === 'grass_block' || name === 'grass') return 'moss';
  return id;
}

/**
 * Builds the local preview index for one asset group. Blockstates and models
 * listed in `files` are parsed, then model parents and blockstate-referenced
 * models are read through `source` even when they are not in `files`. Missing
 * parents are recovered by flattenPreviewModels (builtin/shape fallbacks), and
 * malformed or oversized JSON is skipped instead of failing the whole group.
 */
export async function buildBlockIconIndex(
  source: BlockIconTextSource,
  files: readonly string[],
  options: BlockIconIndexOptions = {},
): Promise<PreviewAssetIndex> {
  const paths = new Map<string, string>();
  const assets = new Set<string>();
  const statePaths = new Set<string>();
  const modelPaths = new Set<string>();

  const remember = (file: unknown): void => {
    const canonical = blockIconAssetPath(file);
    if (!canonical) return;
    const kind = blockIconAssetKind(canonical);
    if (!kind) return;
    // Prefer the canonical `assets/...` file over overlay copies; otherwise keep the first.
    const existing = paths.get(canonical);
    if (!existing || (existing !== canonical && file === canonical)) paths.set(canonical, file as string);
    if (kind === 'texture') assets.add(canonical);
    else if (kind === 'model') modelPaths.add(canonical);
    else statePaths.add(canonical);
  };
  if (Array.isArray(files)) for (const file of files) remember(file);

  const explicitState = blockIconAssetPath(options.blockStatePath);
  if (explicitState && blockIconAssetKind(explicitState) === 'blockstate') {
    statePaths.add(explicitState);
    if (!paths.has(explicitState)) {
      paths.set(explicitState, (options.blockStatePath as string).trim().replace(/\\/g, '/'));
    }
  }
  const explicitModel = blockIconModelHint(options.modelPath);
  if (explicitModel) {
    modelPaths.add(explicitModel);
    if (!paths.has(explicitModel)) paths.set(explicitModel, blockIconAssetPath(options.modelPath) ?? explicitModel);
  }

  // One read attempt per canonical path, bounded so a hostile parent chain cannot run away.
  const reads = new Map<string, Promise<string | null>>();
  const readJson = (canonical: string): Promise<string | null> => {
    const existing = reads.get(canonical);
    if (existing) return existing;
    if (reads.size >= MAX_JSON_READS) return Promise.resolve(null);
    const actual = paths.get(canonical) ?? canonical;
    const pending = (async () => {
      try {
        const text = await source.readText(actual);
        return typeof text === 'string' && text.length > 0 && text.length <= MAX_JSON_CHARS ? text : null;
      } catch {
        return null;
      }
    })();
    reads.set(canonical, pending);
    return pending;
  };

  const rawStates = new Map<string, BlockstateFile>();
  for (const path of [...statePaths].sort().slice(0, MAX_STATES)) {
    const text = await readJson(path);
    if (!text) continue;
    try {
      rawStates.set(path, parseBlockstateText(text));
    } catch {
      // Malformed blockstates must not hide other files of the same group.
    }
  }

  const rawModels = new Map<string, JavaModel>();
  const attemptedModels = new Set<string>();
  const modelQueue: string[] = [];
  const enqueueModel = (path: string | null): void => {
    if (!path || attemptedModels.has(path)) return;
    if (attemptedModels.size >= MAX_MODELS) return;
    attemptedModels.add(path);
    modelQueue.push(path);
  };
  for (const path of [...modelPaths].sort()) enqueueModel(path);
  for (const path of [...rawStates.keys()].sort()) {
    for (const { variant } of collectBlockstateVariants(rawStates.get(path)!)) {
      enqueueModel(blockIconModelPath(variant.model));
    }
  }
  // Breadth-first so direct models resolve before far-away parents when the cap is reached.
  while (modelQueue.length) {
    const path = modelQueue.shift()!;
    const text = await readJson(path);
    if (!text) continue;
    let model: JavaModel;
    try {
      model = parseModelText(text);
    } catch {
      continue;
    }
    rawModels.set(path, model);
    if (model.parent) enqueueModel(blockIconModelPath(model.parent));
  }

  const models = flattenPreviewModels(rawModels);
  // Textures named by resolved faces are candidates for cover selection and
  // resolveSceneModel lookups, even when the group's file list omitted them.
  for (const flat of models.values()) {
    for (const element of flat.elements) {
      for (const name of FACE_NAMES) {
        const face = element.faces[name];
        if (!face) continue;
        const ref = resolveFaceTexture(face.texture, flat.textures);
        const texture = ref ? textureRefToPath(ref) : null;
        const canonical = texture ? blockIconAssetPath(texture) : null;
        if (canonical && blockIconAssetKind(canonical) === 'texture') assets.add(canonical);
      }
    }
  }
  return { models, states: rawStates, paths, assets };
}

function singleModelChoice(path: string, model: FlatModel): PreviewModelChoice {
  return { id: path, label: javaAsset(path)?.id ?? path, parts: [{ path, model, x: 0, y: 0 }] };
}

function flatModelHasGeometry(model: FlatModel | null | undefined): boolean {
  const elements = model?.elements;
  if (!Array.isArray(elements)) return false;
  for (const element of elements) {
    for (const name of FACE_NAMES) {
      if (element.faces[name] && faceQuadArea(name, element) > 1e-9) return true;
    }
  }
  return false;
}

/** True when the choice has at least one non-degenerate face that sceneMeshes can draw. */
export function hasBlockIconGeometry(choice: PreviewModelChoice | null | undefined): boolean {
  return !!choice && Array.isArray(choice.parts) && choice.parts.some((part) => flatModelHasGeometry(part.model));
}

/** Prefer complete assemblies. For crops show a mature stage instead of a nearly invisible sprout. */
function bestBlockIconChoice(choices: readonly PreviewModelChoice[]): PreviewModelChoice | null {
  let best: PreviewModelChoice | null = null;
  let bestParts = 0;
  let bestAge = -1;
  for (const choice of choices) {
    let parts = 0;
    for (const part of choice.parts) if (flatModelHasGeometry(part.model)) parts += 1;
    const age = Number(/[:,]age=(\d+)(?:[:,]|$)/.exec(choice.id)?.[1] ?? -1);
    if (parts > bestParts || (parts > 0 && parts === bestParts && age > bestAge)) {
      bestAge = age;
      best = choice;
      bestParts = parts;
    }
  }
  return best;
}

/** Blockstate whose variants reference this model; prefers the state named like the group. */
function matchingStateForModel(index: PreviewAssetIndex, modelPath: string, groupId: string): string | null {
  const base = blockIconGroupName(groupId);
  let best: { path: string; score: number } | null = null;
  for (const [path, state] of index.states) {
    let references = false;
    for (const { variant } of collectBlockstateVariants(state)) {
      if (blockIconModelPath(variant.model) === modelPath) {
        references = true;
        break;
      }
    }
    if (!references) continue;
    const name = blockIconAssetName(path);
    const score = base && name === base ? 2 : base && name.startsWith(base + '_') ? 1 : 0;
    if (!best || score > best.score || (score === best.score && path < best.path)) best = { path, score };
  }
  return best?.path ?? null;
}

/** Texture file used as the approximate-shape cover when the spec has no cover hint. */
export function pickBlockIconCover(index: PreviewAssetIndex, groupId: unknown): string | null {
  const base = blockIconGroupName(groupId);
  const pool = new Set<string>();
  for (const path of index.assets ?? []) if (blockIconAssetKind(path) === 'texture') pool.add(path);
  if (pool.size === 0) {
    for (const path of index.paths.keys()) if (blockIconAssetKind(path) === 'texture') pool.add(path);
  }
  let best: { path: string; score: number } | null = null;
  for (const path of pool) {
    const name = blockIconAssetName(path);
    const score = base && name === base ? 2 : base && (name.startsWith(base + '_') || name.endsWith('_' + base)) ? 1 : 0;
    if (!best || score > best.score || (score === best.score && path < best.path)) best = { path, score };
  }
  return best?.path ?? null;
}

/** Model that best matches the group name (exact, then prefix), else the first sorted model. */
function modelForGroup(index: PreviewAssetIndex, groupId: string): string | null {
  const base = blockIconGroupName(groupId);
  let best: { path: string; score: number } | null = null;
  for (const path of index.models.keys()) {
    const name = blockIconAssetName(path);
    const score = !base ? 0 : name === base ? 2 : name.startsWith(base + '_') ? 1 : 0;
    if (!best || score > best.score || (score === best.score && path < best.path)) best = { path, score };
  }
  return best?.path ?? null;
}

/**
 * Picks the choice to render: the explicit blockstate first (multi-part assemblies
 * such as doors win over single parts), then the explicit model (preferring a
 * blockstate that references it), then a name-matched state/model, then the
 * shared approximate-shape fallback for texture-only groups. Returns null when
 * the group offers neither usable geometry nor a texture.
 */
export function selectBlockIconChoice(index: PreviewAssetIndex, spec: BlockIconChoiceSpec): PreviewModelChoice | null {
  const groupId = typeof spec.groupId === 'string' ? spec.groupId : '';
  const cover = blockIconAssetPath(spec.coverPath);
  const statePath = blockIconAssetPath(spec.blockStatePath);
  const fromState = (path: string | null): PreviewModelChoice | null => {
    if (!path || !index.states.has(path)) return null;
    return bestBlockIconChoice(findPreviewModels(index, cover ?? '', path));
  };

  let choice = fromState(statePath);
  if (choice) return choice;

  const explicitModel = blockIconModelHint(spec.modelPath);
  if (explicitModel) {
    choice = fromState(matchingStateForModel(index, explicitModel, groupId));
    if (choice) return choice;
    const model = index.models.get(explicitModel);
    if (model) return singleModelChoice(explicitModel, model);
  }

  const base = blockIconGroupName(groupId);
  if (base) {
    const namedState = [...index.states.keys()].filter((path) => blockIconAssetName(path) === base).sort()[0] ?? null;
    choice = fromState(namedState);
    if (choice) return choice;
  }

  const namedModel = modelForGroup(index, groupId);
  if (namedModel) {
    const model = index.models.get(namedModel);
    if (model) return singleModelChoice(namedModel, model);
  }

  const fallbackCover = cover ?? pickBlockIconCover(index, groupId);
  if (!fallbackCover) return null;
  // Texture-only packs often override a block's shared texture (e.g. oak_planks for
  // oak_stairs) without carrying its blockstate/model. Shape the fallback from the
  // block identity, not from the texture name, or stairs/slabs/doors become cubes.
  const shapeId = blockIconGroupName(groupId);
  const namespace = /^([A-Za-z0-9_.-]+):/.exec(groupId)?.[1] ?? 'minecraft';
  if (shapeId && !shapeId.includes('..') && /^[A-Za-z0-9_./-]+$/.test(shapeId)) {
    const shapeTexture = `assets/${namespace}/textures/block/${shapeId}.png`;
    if (!index.paths.has(shapeTexture)) {
      index.paths.set(shapeTexture, index.paths.get(fallbackCover) ?? fallbackCover);
      index.assets?.add(shapeTexture);
    }
    const shaped = resolveSceneModel(shapeTexture, index);
    if (hasBlockIconGeometry(shaped)) return shaped;
  }
  const fallback = resolveSceneModel(fallbackCover, index);
  return hasBlockIconGeometry(fallback) ? fallback : null;
}

/** Deterministic identity for a spec when the caller supplies no cacheKey. */
export function deriveBlockIconCacheKey(spec: BlockIconKeySpec): string {
  const files = Array.isArray(spec.files) ? spec.files.filter((file): file is string => typeof file === 'string') : [];
  return JSON.stringify([
    typeof spec.groupId === 'string' ? spec.groupId : '',
    typeof spec.blockStatePath === 'string' ? spec.blockStatePath : null,
    typeof spec.modelPath === 'string' ? spec.modelPath : null,
    typeof spec.coverPath === 'string' ? spec.coverPath : null,
    [...new Set(files)].sort(),
  ]);
}
