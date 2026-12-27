// Player-mode block grouping analysis.
//
// Real block content is grouped by blockstate/block identity: a blockstate plus
// every model reachable through its variant references and parent chains, the
// textures those models reference, and block textures/models whose base id
// matches the same block. Non-block content stays on the flat atlas grouping.
//
// This module is pure and asynchronous on purpose: it keeps file reads out of
// synchronous catalog hot paths and lets tests feed an in-memory reader. It
// must stay free of Node.js, Electron and DOM imports.

import { atlasCategoryForPath, atlasFallbackLabel, atlasIndex } from './atlas';
import type { AtlasEntry } from './atlas';
import { isRecord, parseJsonText } from './jsonText';
import { modelPathFromRef, resolveFaceTexture, textureRefToPath } from './model/modelFormat';
import type { FileEntry } from './types';

export interface PlayerBlockPackInput {
  info: { id: string; name: string };
  files: readonly FileEntry[];
}

export type PlayerBlockTextReader = (
  packId: string,
  filePath: string,
) => Promise<string | null | undefined> | string | null | undefined;

export interface PlayerBlockPackDraft {
  packId: string;
  files: string[];
}

export interface PlayerBlockGroupDraft {
  /** Catalog group key: `${namespace}:block:${blockId}` for blocks, otherwise the existing atlas group key. */
  group: string;
  namespace: string;
  blockId: string;
  label: string;
  category: string;
  /** Packs contributing at least one file to this group. */
  packs: PlayerBlockPackDraft[];
  /** `entity` for entity texture groups that received CEM/GeckoLib models; block drafts omit it. */
  kind?: 'block' | 'entity';
  /** Catalog id override; entity groups keep the existing atlas anchor id. */
  id?: string;
}

export interface PlayerBlockAnalysis {
  groups: PlayerBlockGroupDraft[];
  /** Old flat group key → candidate block group keys, for stale selections. */
  aliases: Record<string, string[]>;
}

export interface PlayerSelectionGroup {
  group: string;
  candidates: ReadonlyArray<{ packId: string }>;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Removes Minecraft `§` formatting codes (including `§x` hex sequences). */
export function stripMinecraftFormatting(value: string): string {
  return value
    .replace(/\u00A7x(?:\u00A7[0-9A-Fa-f]){6}/g, '')
    .replace(/\u00A7[0-9A-FK-ORa-fk-or]/g, '');
}

/** Translation keys tried for a block, most specific/modern first. */
export function playerBlockLabelKeys(namespace: string, blockId: string): string[] {
  const keys = [
    `block.${namespace}.${blockId}`,
    `item.${namespace}.${blockId}`,
    `tile.${namespace}.${blockId}.name`,
    `item.${namespace}.${blockId}.name`,
  ];
  if (namespace === 'minecraft') {
    // Legacy vanilla keys have no namespace segment.
    keys.push(`tile.${blockId}.name`, `item.${blockId}.name`);
  }
  return keys;
}

/** Parses a `.json` or legacy `.lang` language file into a key/value map. */
export function parsePlayerLangFile(filePath: string, text: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!text) return result;
  if (/\.json$/i.test(filePath)) {
    let parsed: unknown;
    try {
      parsed = parseJsonText(text);
    } catch {
      return result;
    }
    if (!isRecord(parsed)) return result;
    for (const [key, value] of Object.entries(parsed)) {
      if (key.length > 0 && typeof value === 'string') result[key] = value;
    }
    return result;
  }
  const normalized = text.replace(/^\uFEFF/, '');
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (key.length === 0) continue;
    result[key] = line
      .slice(separator + 1)
      .trim()
      .replace(/\\n/g, '\n');
  }
  return result;
}

/**
 * Game-language label for a block. `langMaps` is ordered by preference, so the
 * caller passes zh_cn first and en_us second. Missing/blank translations fall
 * back to the atlas common-name logic.
 */
export function playerBlockLabel(
  namespace: string,
  blockId: string,
  langMaps: ReadonlyArray<Readonly<Record<string, string>>>,
): string {
  const keys = playerBlockLabelKeys(namespace, blockId);
  for (const lang of langMaps) {
    for (const key of keys) {
      const raw = lang[key];
      if (typeof raw !== 'string') continue;
      const cleaned = stripMinecraftFormatting(raw).trim();
      if (cleaned.length > 0) return cleaned;
    }
  }
  return atlasFallbackLabel(blockId);
}

/** Translation keys tried for an entity model name. Chest models also fall back to their block/item names. */
export function playerEntityLabelKeys(namespace: string, modelName: string): string[] {
  const keys = [`entity.${namespace}.${modelName}`];
  if (/chest/i.test(modelName)) {
    keys.push(`block.${namespace}.${modelName}`, `item.${namespace}.${modelName}`);
  }
  return keys;
}

/**
 * Game-language label for an entity model name, or null when no translation
 * exists. `langMaps` is ordered by preference (zh_cn first, en_us second).
 */
export function playerEntityLabel(
  namespace: string,
  modelName: string,
  langMaps: ReadonlyArray<Readonly<Record<string, string>>>,
): string | null {
  const keys = playerEntityLabelKeys(namespace, modelName);
  for (const lang of langMaps) {
    for (const key of keys) {
      const raw = lang[key];
      if (typeof raw !== 'string') continue;
      const cleaned = stripMinecraftFormatting(raw).trim();
      if (cleaned.length > 0) return cleaned;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Path classification
// ---------------------------------------------------------------------------

/** Item definitions/models/textures stay flat and visible even when a block uses them. */
export function isPlayerItemDomainPath(filePath: string): boolean {
  return (
    /^assets\/[^/]+\/(?:models|textures)\/items?\//i.test(filePath) ||
    /^assets\/[^/]+\/items\//i.test(filePath)
  );
}

export function playerBlockGroupKey(namespace: string, blockId: string): string {
  return `${namespace}:block:${blockId}`;
}

interface BlockAssetPath {
  namespace: string;
  baseId: string;
}

function basename(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash === -1 ? value : value.slice(slash + 1);
}

const BLOCKSTATE_PATTERN = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/i;
const MODEL_PATTERN = /^assets\/([^/]+)\/models\/(.+)\.json$/i;
const TEXTURE_PATTERN = /^assets\/([^/]+)\/textures\/(.+)\.png$/i;
const LANG_PATTERN = /^assets\/([^/]+)\/lang\/([^/]+)\.(json|lang)$/i;

function blockstateInfo(filePath: string): (BlockAssetPath & { key: string }) | null {
  const match = BLOCKSTATE_PATTERN.exec(filePath);
  if (!match) return null;
  const namespace = match[1]!;
  const blockId = match[2]!;
  return { namespace, baseId: blockId, key: playerBlockGroupKey(namespace, blockId) };
}

function modelInfo(filePath: string): (BlockAssetPath & { id: string; isBlockDir: boolean }) | null {
  const match = MODEL_PATTERN.exec(filePath);
  if (!match) return null;
  const namespace = match[1]!;
  const name = match[2]!;
  return {
    namespace,
    baseId: basename(name),
    id: `${namespace}:${name}`,
    isBlockDir: /^blocks?\//i.test(name),
  };
}

function textureInfo(filePath: string): (BlockAssetPath & { isBlockDir: boolean }) | null {
  const match = TEXTURE_PATTERN.exec(filePath);
  if (!match) return null;
  const namespace = match[1]!;
  const subPath = match[2]!;
  return { namespace, baseId: basename(subPath), isBlockDir: /^blocks?\//i.test(subPath) };
}

function parseBlockGroupKey(key: string): { namespace: string; blockId: string } | null {
  const marker = ':block:';
  const index = key.indexOf(marker);
  if (index <= 0 || index + marker.length >= key.length) return null;
  return { namespace: key.slice(0, index), blockId: key.slice(index + marker.length) };
}

// Entity models are attached to the existing entity-texture atlas groups. The
// matching below is deliberately path-based: a broken .jem may still own parts,
// and a missing/unreadable model file must never break catalog building.
const ENTITY_TEXTURE_PNG_PATTERN = /^assets\/([^/]+)\/textures\/(entity|chest)\/(.+)\.png$/i;
const CEM_MODEL_PATTERN = /^assets\/([^/]+)\/(.+)\.jem$/i;
const GEO_MODEL_PATTERN = /^assets\/([^/]+)\/(.+)\.geo\.json$/i;
const JPM_PART_PATTERN = /^assets\/([^/]+)\/(.+)\.jpm$/i;

interface EntityTexturePathInfo {
  namespace: string;
  root: 'entity' | 'chest';
  directories: string[];
  stem: string;
}

function assetNamespaceFromPath(filePath: string): string {
  return /^assets\/([^/]+)\//.exec(filePath)?.[1] ?? 'minecraft';
}

function entityTexturePathInfo(filePath: string): EntityTexturePathInfo | null {
  const match = ENTITY_TEXTURE_PNG_PATTERN.exec(filePath);
  if (!match) return null;
  const segments = match[3]!.split('/');
  return {
    namespace: match[1]!,
    root: match[2]!.toLowerCase() === 'chest' ? 'chest' : 'entity',
    directories: segments.slice(0, -1),
    stem: segments[segments.length - 1]!,
  };
}

/** Chest models feed their own texture family (`chest.jem` → `normal*`). */
function chestTextureTarget(modelName: string): string | null {
  const name = modelName.toLowerCase();
  if (name === 'chest') return 'normal';
  if (name.endsWith('_chest')) return name.slice(0, -'_chest'.length);
  return null;
}

/** True when `modelName` names one of the entity textures in `pngPaths`. */
function modelMatchesEntityTextures(modelName: string, pngPaths: readonly string[]): boolean {
  const name = modelName.toLowerCase();
  if (name.length === 0) return false;
  for (const pngPath of pngPaths) {
    const info = entityTexturePathInfo(pngPath);
    if (!info) continue;
    const stem = info.stem.toLowerCase();
    const lowerDirectories = info.directories.map((segment) => segment.toLowerCase());
    const isChestFolder =
      info.root === 'chest' || lowerDirectories.includes('chest');
    if (isChestFolder) {
      const target = chestTextureTarget(name);
      if (target !== null) {
        if (stem.startsWith(target)) return true;
        continue;
      }
      // Non-chest model names in a chest folder still use the generic rules
      // below (for example an exact `christmas.jem` ↔ `christmas.png` pair).
    }
    if (stem === name || stem.startsWith(`${name}_`)) return true;
    if (lowerDirectories.includes(name)) return true;
    const relative = [...lowerDirectories, stem].join('/');
    if (relative === name || relative.startsWith(`${name}/`)) return true;
  }
  return false;
}

/** `.jpm` references declared by a CEM `.jem`, without requiring valid JSON. */
function cemPartReferences(text: string | null): string[] {
  if (!text) return [];
  let json: unknown;
  try {
    json = parseJsonText(text);
  } catch {
    return [];
  }
  const refs = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 24) return;
    if (typeof value === 'string') {
      const clean = value.trim().replace(/\\/g, '/');
      if (clean.length > 0 && !clean.includes('..') && /\.jpm$/i.test(clean)) refs.add(clean);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (isRecord(value)) {
      for (const child of Object.values(value)) visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return [...refs];
}

// State/part tokens that may follow a block id in a model or texture name.
const MODEL_VARIANT_TOKENS = new Set([
  'top', 'bottom', 'side', 'front', 'back', 'end', 'inner', 'outer',
  'inventory', 'open', 'closed', 'left', 'right', 'upper', 'lower', 'on', 'off',
  'lit', 'powered', 'post', 'overlay', 'snow', 'emissive', 'stage',
  'head', 'foot', 'tall', 'alt',
]);
const INFER_VARIANT_TOKENS = new Set(MODEL_VARIANT_TOKENS);

function isVariantToken(token: string): boolean {
  return /^\d+$/.test(token) || /^stage\d*$/i.test(token) || MODEL_VARIANT_TOKENS.has(token.toLowerCase());
}

function isInferVariantToken(token: string): boolean {
  return /^\d+$/.test(token) || /^stage\d*$/i.test(token) || INFER_VARIANT_TOKENS.has(token.toLowerCase());
}

function isBlockVariantPart(token: string, blockId: string): boolean {
  // `_wall` is a fence-gate model variant, but it is also part of wall block ids
  // themselves (stone_wall). Only accept it for gate blocks so stone_wall.png
  // is not swallowed by a plain stone group.
  if (token.toLowerCase() === 'wall') return blockId.endsWith('_gate') || blockId === 'gate';
  return isVariantToken(token);
}

/** True when `baseId` names `blockId` itself or one of its state/part variants. */
function isBlockAssetBase(baseId: string, blockId: string): boolean {
  if (baseId === blockId) return true;
  if (!baseId.startsWith(blockId)) return false;
  const remainder = baseId.slice(blockId.length);
  if (/^\d/.test(remainder)) {
    const parts = remainder.split('_');
    if (!/^\d+$/.test(parts[0] ?? '')) return false;
    return parts.slice(1).every((part) => part.length > 0 && isBlockVariantPart(part, blockId));
  }
  if (!remainder.startsWith('_')) return false;
  return remainder
    .slice(1)
    .split('_')
    .every((part) => part.length > 0 && isBlockVariantPart(part, blockId));
}

/** Normalises a texture/model basename to a block id by dropping state suffixes. */
function inferBlockId(baseId: string): string {
  let current = baseId;
  for (let guard = 0; guard < 8; guard += 1) {
    const directDigits = /^(.*[^\d_])(\d+)$/.exec(current);
    let next = directDigits ? directDigits[1]! : current;
    if (next === current) {
      const underscore = current.lastIndexOf('_');
      if (underscore > 0) {
        const token = current.slice(underscore + 1);
        if (isInferVariantToken(token)) next = current.slice(0, underscore);
      }
    }
    if (next === current || next.length === 0) break;
    current = next;
  }
  return current.length > 0 ? current : baseId;
}

/** Longest block key (namespace + id) whose id is a prefix/variant of `baseId`. */
function matchBlockKey(namespace: string, baseId: string, universe: ReadonlySet<string>): string | null {
  for (let length = baseId.length; length >= 1; length -= 1) {
    const blockId = baseId.slice(0, length);
    const key = playerBlockGroupKey(namespace, blockId);
    if (!universe.has(key)) continue;
    if (isBlockAssetBase(baseId, blockId)) return key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// JSON reference extraction
// ---------------------------------------------------------------------------

function modelKeyFromRef(ref: unknown): string | null {
  if (typeof ref !== 'string') return null;
  const clean = ref.trim();
  if (clean.length === 0 || clean.includes('..')) return null;
  const path = modelPathFromRef(clean);
  const match = MODEL_PATTERN.exec(path);
  if (!match) return null;
  return `${match[1]}:${match[2]}`;
}

function texturePathFromRef(ref: unknown): string | null {
  if (typeof ref !== 'string') return null;
  const clean = ref.trim();
  if (clean.length === 0 || clean.startsWith('#') || clean.includes('..')) return null;
  const path = textureRefToPath(clean);
  if (!path) return null;
  return TEXTURE_PATTERN.test(path) ? path : null;
}

/** Model references used by blockstate variants and multipart entries. */
function blockstateModelRefs(text: string | null): string[] {
  if (!text) return [];
  let json: unknown;
  try {
    json = parseJsonText(text);
  } catch {
    return [];
  }
  if (!isRecord(json)) return [];
  const refs = new Set<string>();
  const addVariants = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) addVariants(item);
      return;
    }
    if (!isRecord(value)) return;
    const key = modelKeyFromRef(value.model);
    if (key) refs.add(key);
  };
  if (isRecord(json.variants)) {
    for (const value of Object.values(json.variants)) addVariants(value);
  }
  if (Array.isArray(json.multipart)) {
    for (const part of json.multipart) {
      if (isRecord(part)) addVariants(part.apply);
    }
  }
  return [...refs];
}

interface ParsedModelData {
  parent: string | null;
  texturePaths: string[];
}

function parseModelData(text: string | null): ParsedModelData | null {
  if (!text) return null;
  let json: unknown;
  try {
    json = parseJsonText(text);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const textures: Record<string, string> = {};
  if (isRecord(json.textures)) {
    for (const [slot, value] of Object.entries(json.textures)) {
      if (typeof value === 'string') textures[slot] = value;
    }
  }
  const texturePaths = new Set<string>();
  const addTexture = (ref: string | null): void => {
    if (!ref) return;
    const resolved = resolveFaceTexture(ref, textures);
    if (!resolved) return;
    const path = texturePathFromRef(resolved);
    if (path) texturePaths.add(path);
  };
  for (const slot of Object.keys(textures)) addTexture(`#${slot}`);
  // Face textures may be direct paths or `#slot` references resolved through the
  // shared modelFormat helper (including chains like all -> side -> block/x).
  if (Array.isArray(json.elements)) {
    for (const element of json.elements) {
      if (!isRecord(element) || !isRecord(element.faces)) continue;
      for (const face of Object.values(element.faces)) {
        if (isRecord(face) && typeof face.texture === 'string') addTexture(face.texture);
      }
    }
  }
  return {
    parent: typeof json.parent === 'string' ? modelKeyFromRef(json.parent) : null,
    texturePaths: [...texturePaths],
  };
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

interface ModelFileRef {
  packId: string;
  path: string;
}

interface PackSummary {
  info: { id: string; name: string };
  entries: Map<string, AtlasEntry>;
  blockstates: Array<{ key: string; path: string }>;
  langFiles: Array<{ locale: 'zh_cn' | 'en_us'; path: string }>;
}

interface BlockstateAsset {
  namespace: string;
  blockId: string;
  filesByPack: Map<string, string>;
}

interface BlockDirAsset {
  kind: 'model' | 'texture';
  namespace: string;
  baseId: string;
  /** Model id (`ns:name`) or texture path. */
  assetId: string;
}

interface BlockOwnerSeeds {
  modelIds: Set<string>;
  texturePaths: Set<string>;
}

interface ModelClosure {
  modelIds: Set<string>;
  texturePaths: Set<string>;
}

interface EntityModelFile {
  packId: string;
  namespace: string;
  name: string;
  path: string;
}

interface EntityTexturePackFiles {
  files: Set<string>;
  pngPaths: string[];
}

interface EntityTextureGroupInfo {
  namespace: string;
  packs: Map<string, EntityTexturePackFiles>;
  models: Array<{ namespace: string; name: string }>;
}

function addItem<T>(set: Set<T>, value: T): void {
  set.add(value);
}

/**
 * Builds one draft per block group across all packs. The reader must resolve
 * pack-relative paths to text; missing files, rejected reads and malformed JSON
 * are tolerated so a broken pack never breaks catalog building.
 */
export async function analyzePlayerBlocks(
  packs: readonly PlayerBlockPackInput[],
  reader: PlayerBlockTextReader,
): Promise<PlayerBlockAnalysis> {
  const summaries: PackSummary[] = [];
  const blockstatesByKey = new Map<string, BlockstateAsset>();
  const modelFilesById = new Map<string, ModelFileRef[]>();
  const textureFilesByPath = new Map<string, Map<string, string>>();
  const mcmetaFilesByPath = new Map<string, Map<string, string>>();
  const blockDirAssets = new Map<string, BlockDirAsset>();
  const entityTextureGroups = new Map<string, EntityTextureGroupInfo>();
  const cemModels: EntityModelFile[] = [];
  const geoModels: EntityModelFile[] = [];
  const jpmPathsByPack = new Map<string, Set<string>>();

  const addModelFile = (modelId: string, packId: string, filePath: string): void => {
    const list = modelFilesById.get(modelId);
    if (list) list.push({ packId, path: filePath });
    else modelFilesById.set(modelId, [{ packId, path: filePath }]);
  };
  const addPackFile = (map: Map<string, Map<string, string>>, key: string, packId: string, filePath: string): void => {
    let byPack = map.get(key);
    if (!byPack) {
      byPack = new Map<string, string>();
      map.set(key, byPack);
    }
    byPack.set(packId, filePath);
  };
  const addBlockDirAsset = (asset: BlockDirAsset): void => {
    const key = `${asset.kind}:${asset.assetId}`;
    if (!blockDirAssets.has(key)) blockDirAssets.set(key, asset);
  };

  for (const pack of packs) {
    const packId = pack.info.id;
    const entries = atlasIndex([...pack.files], [], {});
    const summary: PackSummary = { info: pack.info, entries, blockstates: [], langFiles: [] };
    summaries.push(summary);
    for (const file of pack.files) {
      const filePath = file.path;
      const state = blockstateInfo(filePath);
      if (state) {
        summary.blockstates.push({ key: state.key, path: filePath });
        let asset = blockstatesByKey.get(state.key);
        if (!asset) {
          asset = { namespace: state.namespace, blockId: state.baseId, filesByPack: new Map() };
          blockstatesByKey.set(state.key, asset);
        }
        asset.filesByPack.set(packId, filePath);
        continue;
      }
      const model = modelInfo(filePath);
      if (model) {
        addModelFile(model.id, packId, filePath);
        if (model.isBlockDir) {
          addBlockDirAsset({ kind: 'model', namespace: model.namespace, baseId: model.baseId, assetId: model.id });
        }
        continue;
      }
      const texture = textureInfo(filePath);
      if (texture) {
        addPackFile(textureFilesByPath, filePath, packId, filePath);
        if (texture.isBlockDir) {
          addBlockDirAsset({ kind: 'texture', namespace: texture.namespace, baseId: texture.baseId, assetId: filePath });
        }
        continue;
      }
      if (/\.png\.mcmeta$/i.test(filePath)) {
        addPackFile(mcmetaFilesByPath, filePath.slice(0, -'.mcmeta'.length), packId, filePath);
      }
      const lang = LANG_PATTERN.exec(filePath);
      if (lang) {
        const locale = lang[2]!.toLowerCase();
        if (locale === 'zh_cn' || locale === 'en_us') {
          summary.langFiles.push({ locale, path: filePath });
        }
      }
    }

    // Entity models and the entity-texture atlas groups in this pack. The
    // atlas group keys are reused verbatim so old texture selections survive.
    const entriesByGroup = new Map<string, string[]>();
    const entityPngPathsByGroup = new Map<string, string[]>();
    for (const entry of entries.values()) {
      const existing = entriesByGroup.get(entry.group);
      if (existing) existing.push(entry.path);
      else entriesByGroup.set(entry.group, [entry.path]);
      const filePath = entry.path;
      if (CEM_MODEL_PATTERN.test(filePath)) {
        const match = CEM_MODEL_PATTERN.exec(filePath)!;
        cemModels.push({ packId, namespace: match[1]!, name: basename(match[2]!), path: filePath });
        continue;
      }
      if (GEO_MODEL_PATTERN.test(filePath)) {
        const match = GEO_MODEL_PATTERN.exec(filePath)!;
        geoModels.push({ packId, namespace: match[1]!, name: basename(match[2]!), path: filePath });
        continue;
      }
      if (JPM_PART_PATTERN.test(filePath)) {
        let jpmPaths = jpmPathsByPack.get(packId);
        if (!jpmPaths) {
          jpmPaths = new Set<string>();
          jpmPathsByPack.set(packId, jpmPaths);
        }
        jpmPaths.add(filePath);
        continue;
      }
      if (!ENTITY_TEXTURE_PNG_PATTERN.test(filePath)) continue;
      const pngPaths = entityPngPathsByGroup.get(entry.group);
      if (pngPaths) pngPaths.push(filePath);
      else entityPngPathsByGroup.set(entry.group, [filePath]);
    }
    for (const [groupKey, pngPaths] of entityPngPathsByGroup) {
      pngPaths.sort();
      let info = entityTextureGroups.get(groupKey);
      if (!info) {
        info = {
          namespace: assetNamespaceFromPath(pngPaths[0]!),
          packs: new Map(),
          models: [],
        };
        entityTextureGroups.set(groupKey, info);
      }
      info.packs.set(packId, {
        files: new Set(entriesByGroup.get(groupKey) ?? pngPaths),
        pngPaths,
      });
    }
  }

  const textCache = new Map<string, Promise<string | null>>();
  const readText = (packId: string, filePath: string): Promise<string | null> => {
    const cacheKey = `${packId}\u0000${filePath}`;
    let pending = textCache.get(cacheKey);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => reader(packId, filePath))
        .then((value) => (typeof value === 'string' ? value : null))
        .catch(() => null);
      textCache.set(cacheKey, pending);
    }
    return pending;
  };

  const modelDataCache = new Map<string, ParsedModelData | null>();
  const readModelData = async (packId: string, filePath: string): Promise<ParsedModelData | null> => {
    const cacheKey = `${packId}\u0000${filePath}`;
    if (modelDataCache.has(cacheKey)) return modelDataCache.get(cacheKey) ?? null;
    const data = parseModelData(await readText(packId, filePath));
    modelDataCache.set(cacheKey, data);
    return data;
  };

  const modelClosureCache = new Map<string, ModelClosure>();
  const modelClosureStack = new Set<string>();
  const modelClosure = async (modelId: string): Promise<ModelClosure> => {
    const cached = modelClosureCache.get(modelId);
    if (cached) return cached;
    if (modelClosureStack.has(modelId)) {
      return { modelIds: new Set([modelId]), texturePaths: new Set() };
    }
    modelClosureStack.add(modelId);
    try {
      const result: ModelClosure = { modelIds: new Set([modelId]), texturePaths: new Set() };
      for (const file of modelFilesById.get(modelId) ?? []) {
        const data = await readModelData(file.packId, file.path);
        if (!data) continue;
        for (const texturePath of data.texturePaths) result.texturePaths.add(texturePath);
        if (data.parent && data.parent !== modelId) {
          const parent = await modelClosure(data.parent);
          for (const id of parent.modelIds) result.modelIds.add(id);
          for (const texturePath of parent.texturePaths) result.texturePaths.add(texturePath);
        }
      }
      modelClosureCache.set(modelId, result);
      return result;
    } finally {
      modelClosureStack.delete(modelId);
    }
  };

  const owners = new Map<string, BlockOwnerSeeds>();
  const ensureOwner = (key: string): BlockOwnerSeeds => {
    let owner = owners.get(key);
    if (!owner) {
      owner = { modelIds: new Set(), texturePaths: new Set() };
      owners.set(key, owner);
    }
    return owner;
  };
  const addAssetSeed = (owner: BlockOwnerSeeds, asset: BlockDirAsset): void => {
    if (asset.kind === 'model') owner.modelIds.add(asset.assetId);
    else owner.texturePaths.add(asset.assetId);
  };
  const ownerClosure = async (owner: BlockOwnerSeeds): Promise<ModelClosure> => {
    const closure: ModelClosure = { modelIds: new Set(), texturePaths: new Set(owner.texturePaths) };
    for (const modelId of owner.modelIds) {
      const result = await modelClosure(modelId);
      for (const id of result.modelIds) closure.modelIds.add(id);
      for (const texturePath of result.texturePaths) closure.texturePaths.add(texturePath);
    }
    return closure;
  };

  // 1. Blockstate-defined blocks and the models they directly reference.
  const universe = new Set<string>();
  for (const summary of summaries) {
    for (const state of summary.blockstates) {
      universe.add(state.key);
      const owner = ensureOwner(state.key);
      const refs = blockstateModelRefs(await readText(summary.info.id, state.path));
      for (const ref of refs) addItem(owner.modelIds, ref);
    }
  }

  // 2. Block-dir models/textures whose base id already names a blockstate block.
  const orderedAssets = [...blockDirAssets.values()].sort((a, b) => {
    if (a.namespace !== b.namespace) return a.namespace < b.namespace ? -1 : 1;
    if (a.baseId !== b.baseId) return a.baseId < b.baseId ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === 'model' ? -1 : 1;
    return a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0;
  });
  for (const asset of orderedAssets) {
    const key = matchBlockKey(asset.namespace, asset.baseId, universe);
    if (key) addAssetSeed(ensureOwner(key), asset);
  }

  const claimedModels = new Set<string>();
  const claimedTextures = new Set<string>();
  const markClosureClaimed = (closure: ModelClosure): void => {
    for (const modelId of closure.modelIds) claimedModels.add(modelId);
    for (const texturePath of closure.texturePaths) claimedTextures.add(texturePath);
  };
  const isAssetClaimed = (asset: BlockDirAsset): boolean =>
    asset.kind === 'model' ? claimedModels.has(asset.assetId) : claimedTextures.has(asset.assetId);

  for (const owner of owners.values()) markClosureClaimed(await ownerClosure(owner));

  // 3. Unreferenced block MODEL files may still establish a block group (for packs
  //    that ship models without blockstates). Bare textures never create a block:
  //    legacy textures/blocks often contain mob/item art, and the user asked only
  //    real blocks to be shown as blocks. Once a group exists, its parent chain and
  //    textures are claimed too, so templates never spawn their own duplicate groups.
  const unclaimedSeeds = orderedAssets.filter((candidate) => candidate.kind === 'model');
  for (;;) {
    const asset = unclaimedSeeds.find((candidate) => !isAssetClaimed(candidate));
    if (!asset) break;
    const blockId = inferBlockId(asset.baseId);
    const key = playerBlockGroupKey(asset.namespace, blockId);
    universe.add(key);
    const owner = ensureOwner(key);
    for (const candidate of orderedAssets) {
      if (candidate.namespace !== asset.namespace) continue;
      if (!candidate.baseId.startsWith(blockId)) continue;
      if (matchBlockKey(candidate.namespace, candidate.baseId, universe) !== key) continue;
      addAssetSeed(owner, candidate);
    }
    if (!isAssetClaimed(asset) && matchBlockKey(asset.namespace, asset.baseId, universe) !== key) {
      addAssetSeed(owner, asset);
    }
    markClosureClaimed(await ownerClosure(owner));
  }

  // 4. Final settle: share every base-id match with its block group, including
  //    assets already claimed by another group's reference closure.
  for (const asset of orderedAssets) {
    const key = matchBlockKey(asset.namespace, asset.baseId, universe);
    if (key) addAssetSeed(ensureOwner(key), asset);
  }
  const finalOwners = new Map<string, ModelClosure>();
  for (const [key, owner] of owners) finalOwners.set(key, await ownerClosure(owner));

  // 5. Language files, zh_cn then en_us, later packs overriding earlier ones.
  const zhLang: Record<string, string> = {};
  const enLang: Record<string, string> = {};
  for (const summary of summaries) {
    const langFiles = summary.langFiles
      .slice()
      .sort((a, b) => {
        const extA = /\.json$/i.test(a.path) ? 1 : 0;
        const extB = /\.json$/i.test(b.path) ? 1 : 0;
        if (extA !== extB) return extA - extB;
        return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
      });
    for (const langFile of langFiles) {
      const parsed = parsePlayerLangFile(langFile.path, (await readText(summary.info.id, langFile.path)) ?? '');
      const target = langFile.locale === 'zh_cn' ? zhLang : enLang;
      for (const [key, value] of Object.entries(parsed)) target[key] = value;
    }
  }
  const langMaps = [zhLang, enLang];

  // 5b. Attach CEM/GeckoLib models to matching entity-texture atlas groups in
  //     the same pack. Groups without a model stay on the flat grouping.
  const compareEntityModels = (a: EntityModelFile, b: EntityModelFile): number => {
    if (a.namespace !== b.namespace) return a.namespace < b.namespace ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    if (a.packId !== b.packId) return a.packId < b.packId ? -1 : 1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  };
  const matchingEntityGroups = (model: EntityModelFile): string[] => {
    const keys: string[] = [];
    for (const [groupKey, info] of entityTextureGroups) {
      if (info.namespace !== model.namespace) continue;
      const packFiles = info.packs.get(model.packId);
      if (!packFiles) continue;
      if (modelMatchesEntityTextures(model.name, packFiles.pngPaths)) keys.push(groupKey);
    }
    return keys.sort();
  };
  const addEntityModel = (
    model: EntityModelFile,
    groupKeys: readonly string[],
    modelPaths: readonly string[],
  ): void => {
    for (const groupKey of groupKeys) {
      const info = entityTextureGroups.get(groupKey);
      const packFiles = info?.packs.get(model.packId);
      if (!info || !packFiles) continue;
      for (const filePath of modelPaths) packFiles.files.add(filePath);
      info.models.push({ namespace: model.namespace, name: model.name });
    }
  };
  const resolveCemParts = async (model: EntityModelFile): Promise<string[]> => {
    const jpmPaths = jpmPathsByPack.get(model.packId);
    if (!jpmPaths || jpmPaths.size === 0) return [];
    const orderedJpmPaths = [...jpmPaths].sort();
    const references = cemPartReferences(await readText(model.packId, model.path));
    const modelDirectory = model.path.slice(0, model.path.lastIndexOf('/'));
    const resolved = new Set<string>();
    for (const reference of references) {
      const normalized = reference.replace(/^\.?\//, '');
      const referenceBase = basename(normalized);
      const candidates = [
        normalized.startsWith('assets/') ? normalized : null,
        `assets/${model.namespace}/${normalized}`,
        `${modelDirectory}/${normalized}`,
        `${modelDirectory}/${referenceBase}`,
      ];
      const direct = candidates.find(
        (candidate) => candidate !== null && jpmPaths.has(candidate),
      );
      if (direct) {
        resolved.add(direct);
        continue;
      }
      // Referenced parts may live elsewhere in the namespace; a unique basename
      // match keeps the association deterministic when paths differ.
      const byBasename = orderedJpmPaths.find(
        (jpmPath) =>
          jpmPath.startsWith(`assets/${model.namespace}/`) &&
          basename(jpmPath) === referenceBase,
      );
      if (byBasename) resolved.add(byBasename);
    }
    if (resolved.size > 0) return [...resolved].sort();
    // Inline .jem models (and unreadable/malformed files) fall back to sibling
    // parts that share the model's stem/prefix.
    const stem = model.name.toLowerCase();
    return orderedJpmPaths.filter((jpmPath) => {
      if (jpmPath.slice(0, jpmPath.lastIndexOf('/')) !== modelDirectory) return false;
      const partStem = basename(jpmPath).replace(/\.jpm$/i, '').toLowerCase();
      return partStem === stem || partStem.startsWith(`${stem}_`);
    });
  };
  for (const model of cemModels.slice().sort(compareEntityModels)) {
    const groupKeys = matchingEntityGroups(model);
    if (groupKeys.length === 0) continue;
    const parts = await resolveCemParts(model);
    addEntityModel(model, groupKeys, [model.path, ...parts]);
  }
  for (const model of geoModels.slice().sort(compareEntityModels)) {
    const groupKeys = matchingEntityGroups(model);
    if (groupKeys.length === 0) continue;
    addEntityModel(model, groupKeys, [model.path]);
  }

  // 6. Materialise one draft per block key with per-pack file lists.
  const groups: PlayerBlockGroupDraft[] = [];
  for (const key of [...universe].sort()) {
    const identity = parseBlockGroupKey(key);
    if (!identity) continue;
    const filesByPack = new Map<string, Set<string>>();
    const addFile = (packId: string, filePath: string): void => {
      let files = filesByPack.get(packId);
      if (!files) {
        files = new Set<string>();
        filesByPack.set(packId, files);
      }
      files.add(filePath);
    };
    const blockstatePaths: string[] = [];
    const modelPaths: string[] = [];
    const texturePaths: string[] = [];
    const stateAsset = blockstatesByKey.get(key);
    if (stateAsset) {
      for (const [packId, filePath] of stateAsset.filesByPack) {
        addFile(packId, filePath);
        blockstatePaths.push(filePath);
      }
    }
    const closure = finalOwners.get(key);
    if (closure) {
      for (const modelId of closure.modelIds) {
        for (const file of modelFilesById.get(modelId) ?? []) {
          addFile(file.packId, file.path);
          modelPaths.push(file.path);
        }
      }
      for (const texturePath of closure.texturePaths) {
        const pngFiles = textureFilesByPath.get(texturePath);
        if (pngFiles) {
          for (const [packId, filePath] of pngFiles) {
            addFile(packId, filePath);
            texturePaths.push(filePath);
          }
        }
        const metaFiles = mcmetaFilesByPath.get(texturePath);
        if (metaFiles) {
          for (const [packId, filePath] of metaFiles) addFile(packId, filePath);
        }
      }
    }
    const hasBlockStructure = (paths: readonly string[]): boolean =>
      paths.some((filePath) => /\/blockstates\/.+\.json$/i.test(filePath) || /\/models\/block\/.+\.json$/i.test(filePath));
    const isDirectBlockTexture = (filePath: string): boolean => {
      const texturePath = /\.png\.mcmeta$/i.test(filePath) ? filePath.slice(0, -'.mcmeta'.length) : filePath;
      const info = textureInfo(texturePath);
      return !!info && info.isBlockDir && isBlockAssetBase(info.baseId, identity.blockId);
    };
    const packDrafts: PlayerBlockPackDraft[] = [];
    for (const summary of summaries) {
      const files = filesByPack.get(summary.info.id);
      if (!files || files.size === 0) continue;
      let paths = [...files].sort();
      // A pack that only carries shared dependency textures (oak_planks for
      // oak_stairs, for example) is not an oak_stairs override. Only packs with
      // an actual blockstate/block model, or a texture named after this block,
      // become candidates; this keeps duplicate reminders and source picks honest.
      if (!hasBlockStructure(paths)) paths = paths.filter(isDirectBlockTexture);
      if (paths.length === 0) continue;
      packDrafts.push({ packId: summary.info.id, files: paths });
    }
    if (packDrafts.length === 0) continue;
    blockstatePaths.sort();
    modelPaths.sort();
    texturePaths.sort();
    const representative = blockstatePaths[0] ?? modelPaths[0] ?? texturePaths[0] ?? '';
    groups.push({
      group: key,
      namespace: identity.namespace,
      blockId: identity.blockId,
      label: playerBlockLabel(identity.namespace, identity.blockId, langMaps),
      category: atlasCategoryForPath(representative),
      packs: packDrafts,
    });
  }

  // 6b. Materialise one draft per entity-texture group that received a model.
  //     The draft keeps the atlas group key, anchor id and anchor category so
  //     existing texture selections and labels remain stable.
  const entityGroupKeys = [...entityTextureGroups.keys()]
    .filter((key) => (entityTextureGroups.get(key)?.models.length ?? 0) > 0)
    .sort();
  for (const key of entityGroupKeys) {
    const info = entityTextureGroups.get(key)!;
    let anchor: AtlasEntry | null = null;
    for (const summary of summaries) {
      const packFiles = info.packs.get(summary.info.id);
      if (!packFiles) continue;
      for (const pngPath of packFiles.pngPaths) {
        const entry = summary.entries.get(pngPath);
        if (entry) {
          anchor = entry;
          break;
        }
      }
      if (anchor) break;
    }
    if (!anchor) continue;
    const packDrafts: PlayerBlockPackDraft[] = [];
    for (const summary of summaries) {
      const packFiles = info.packs.get(summary.info.id);
      if (!packFiles || packFiles.files.size === 0) continue;
      packDrafts.push({ packId: summary.info.id, files: [...packFiles.files].sort() });
    }
    if (packDrafts.length === 0) continue;
    const translatedLabels = new Set<string>();
    let everyModelNamed = info.models.length > 0;
    for (const model of info.models) {
      const label = playerEntityLabel(model.namespace, model.name, langMaps);
      if (label === null) everyModelNamed = false;
      else translatedLabels.add(label);
    }
    // Only use a game-language name when every attached model agrees on one
    // entity name; otherwise the group is ambiguous and keeps its anchor name.
    const label =
      everyModelNamed && translatedLabels.size === 1 ? [...translatedLabels][0]! : anchor.label;
    const separator = anchor.id.indexOf(':');
    groups.push({
      group: key,
      namespace: info.namespace,
      blockId: separator === -1 ? anchor.id : anchor.id.slice(separator + 1),
      label,
      category: anchor.category,
      packs: packDrafts,
      kind: 'entity',
      id: anchor.id,
    });
  }

  // 7. Old flat group → new block/entity groups, used to remap/drop stale selections.
  const summaryById = new Map(summaries.map((summary) => [summary.info.id, summary] as const));
  const aliasSets = new Map<string, Set<string>>();
  for (const draft of groups) {
    for (const packDraft of draft.packs) {
      const summary = summaryById.get(packDraft.packId);
      if (!summary) continue;
      for (const filePath of packDraft.files) {
        const entry = summary.entries.get(filePath);
        if (!entry) continue;
        let targets = aliasSets.get(entry.group);
        if (!targets) {
          targets = new Set<string>();
          aliasSets.set(entry.group, targets);
        }
        targets.add(draft.group);
      }
    }
  }
  const aliases: Record<string, string[]> = {};
  for (const oldGroup of [...aliasSets.keys()].sort()) {
    aliases[oldGroup] = [...aliasSets.get(oldGroup)!].sort();
  }

  return { groups, aliases };
}

/**
 * Keeps valid selections, remaps stale flat-group keys to their unambiguous
 * consumed block group, and drops stale keys that cannot be mapped safely.
 */
export function reconcilePlayerBlockSelections(
  catalog: { groups: readonly PlayerSelectionGroup[] },
  aliases: Readonly<Record<string, readonly string[]>>,
  selections: Readonly<Record<string, string>>,
): Record<string, string> {
  const groups = new Map<string, Set<string>>();
  for (const group of catalog.groups) {
    groups.set(group.group, new Set(group.candidates.map((candidate) => candidate.packId)));
  }
  const next: Record<string, string> = {};
  for (const [groupKey, packId] of Object.entries(selections)) {
    if (typeof packId !== 'string' || packId.length === 0) continue;
    if (groups.has(groupKey)) {
      next[groupKey] = packId;
      continue;
    }
    const targets = (aliases[groupKey] ?? []).filter((target) => groups.has(target));
    const candidateTargets = targets.filter((target) => groups.get(target)?.has(packId));
    if (candidateTargets.length !== 1) continue;
    const target = candidateTargets[0]!;
    // A newer explicit selection for the target wins; never overwrite it.
    if (Object.prototype.hasOwnProperty.call(next, target)) continue;
    next[target] = packId;
  }
  return next;
}
