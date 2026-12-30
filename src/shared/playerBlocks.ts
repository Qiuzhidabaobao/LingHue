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
  candidates: ReadonlyArray<{ packId: string; files?: readonly { path: string }[] }>;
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
    baseId: name.replace(/^blocks?\//i, ''),
    id: `${namespace}:${name}`,
    isBlockDir: /^blocks?\//i.test(name),
  };
}

function textureInfo(filePath: string): (BlockAssetPath & { isBlockDir: boolean }) | null {
  const match = TEXTURE_PATTERN.exec(filePath);
  if (!match) return null;
  const namespace = match[1]!;
  const subPath = match[2]!;
  return { namespace, baseId: subPath.replace(/^blocks?\//i, ''), isBlockDir: /^blocks?\//i.test(subPath) };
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
  if (blockId.endsWith('rail') && /^(raised|ne|nw|se|sw|corner)$/.test(token)) return true;
  if (blockId.endsWith('_slab') && token === 'double') return true;
  if (blockId.endsWith('_wall') && token === 'tall') return true;
  // `_wall` is a fence-gate model variant, but it is also part of wall block ids
  // themselves (stone_wall). Only accept it for gate blocks so stone_wall.png
  // is not swallowed by a plain stone group.
  if (token.toLowerCase() === 'wall') return blockId.endsWith('_gate') || blockId === 'gate';
  return isVariantToken(token);
}

/** True when `baseId` names `blockId` itself or one of its state/part variants. */
export function isBlockAssetBase(baseId: string, blockId: string): boolean {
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

/** A candidate may also contain files referenced from other blocks or items. */
export function isDirectPlayerBlockFile(group: string, filePath: string): boolean {
  const identity = parseBlockGroupKey(group);
  if (!identity) return false;
  const state = blockstateInfo(filePath);
  if (state) return state.key === group;
  const asset = modelInfo(filePath) ?? textureInfo(filePath.replace(/\.mcmeta$/i, ''));
  return !!asset && asset.isBlockDir && asset.namespace === identity.namespace &&
    isBlockAssetBase(asset.baseId, identity.blockId);
}

/** Normalises a texture/model basename to a block id by dropping state suffixes. */
function inferBlockId(baseId: string): string {
  const rail = /^(.*rail)(?:_on)?_(?:raised_(?:ne|nw|se|sw)|corner)$/.exec(baseId);
  if (rail) return rail[1];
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
  textures: Record<string, string>;
  faces: string[] | null;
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
  const faces = new Set<string>();
  // Face textures may be direct paths or `#slot` references resolved through the
  // shared modelFormat helper (including chains like all -> side -> block/x).
  if (Array.isArray(json.elements)) {
    for (const element of json.elements) {
      if (!isRecord(element) || !isRecord(element.faces)) continue;
      for (const face of Object.values(element.faces)) {
        if (isRecord(face) && typeof face.texture === 'string') faces.add(face.texture);
      }
    }
  }
  return {
    parent: typeof json.parent === 'string' ? modelKeyFromRef(json.parent) : null,
    textures,
    faces: Array.isArray(json.elements) ? [...faces] : null,
  };
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

interface PackSummary {
  info: { id: string; name: string };
  entries: Map<string, AtlasEntry>;
  blocks: Map<string, Set<string>>;
  blockTextures: BlockDirAsset[];
  langFiles: Array<{ locale: 'zh_cn' | 'en_us'; path: string }>;
}

interface BlockDirAsset {
  namespace: string;
  baseId: string;
  /** Model id (`ns:name`) or texture path. */
  assetId: string;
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

function addPackTexture(summary: PackSummary, files: Set<string>, texturePath: string): void {
  if (!summary.entries.has(texturePath)) return;
  files.add(texturePath);
  const metadata = texturePath + '.mcmeta';
  if (summary.entries.has(metadata)) files.add(metadata);
}

/** Resolve references before merging packs. A missing parent is never borrowed from another pack. */
async function collectPackBlocks(
  summary: PackSummary,
  readText: (packId: string, path: string) => Promise<string | null>,
): Promise<void> {
  const { info, blocks } = summary;
  const states = new Map<string, string>();
  const modelPaths = new Map<string, string>();
  const blockModels: BlockDirAsset[] = [];
  for (const filePath of summary.entries.keys()) {
    const state = blockstateInfo(filePath);
    if (state) {
      states.set(state.key, filePath);
      continue;
    }
    const model = modelInfo(filePath);
    if (model) {
      modelPaths.set(model.id, filePath);
      if (model.isBlockDir) {
        blockModels.push({ namespace: model.namespace, baseId: model.baseId, assetId: model.id });
      }
      continue;
    }
    const texture = textureInfo(filePath);
    if (texture?.isBlockDir) {
      summary.blockTextures.push({ namespace: texture.namespace, baseId: texture.baseId, assetId: filePath });
    }
  }

  const models = new Map<string, ParsedModelData | null>();
  const roots = new Map<Set<string>, Set<string>>();
  const addModel = async (files: Set<string>, id: string): Promise<void> => {
    let visited = roots.get(files);
    if (!visited) roots.set(files, visited = new Set());
    if (visited.has(id)) return;
    visited.add(id);
    // Each child gets its own effective bindings, even when siblings share a parent.
    const chain = new Set<string>();
    const textures: Record<string, string> = Object.create(null);
    let faces: string[] | null = null;
    let current: string | null = id;
    while (current && !chain.has(current) && chain.size < 64) {
      chain.add(current);
      const filePath = modelPaths.get(current);
      if (!filePath) break;
      files.add(filePath);
      let data = models.get(current);
      if (data === undefined) {
        data = parseModelData(await readText(info.id, filePath));
        models.set(current, data);
      }
      if (!data) break;
      for (const [slot, value] of Object.entries(data.textures)) textures[slot] ??= value;
      faces ??= data.faces;
      current = data.parent;
    }
    const refs = faces?.length ? [...faces, '#particle'] : Object.keys(textures).map(key => '#' + key);
    for (const ref of refs) {
      const texture = texturePathFromRef(resolveFaceTexture(ref, textures));
      if (texture) addPackTexture(summary, files, texture);
    }
  };

  for (const [key, filePath] of states) {
    const files = new Set([filePath]);
    blocks.set(key, files);
    for (const id of blockstateModelRefs(await readText(info.id, filePath))) await addModel(files, id);
  }

  // Named variants also belong to their own block, even when another block uses
  // them as a parent. Claim these before inferring standalone model groups.
  const keys = new Set(blocks.keys());
  const addNamedModels = async (): Promise<void> => {
    for (const asset of blockModels) {
      const key = matchBlockKey(asset.namespace, asset.baseId, keys);
      if (key) await addModel(blocks.get(key)!, asset.assetId);
    }
  };
  await addNamedModels();
  blockModels.sort((a, b) => a.baseId < b.baseId ? -1 : a.baseId > b.baseId ? 1 : 0);
  for (const asset of blockModels) {
    // The cache contains exactly the models visited through this pack's groups.
    if (models.has(asset.assetId) || asset.baseId.includes('/')) continue;
    const key = matchBlockKey(asset.namespace, asset.baseId, keys)
      ?? playerBlockGroupKey(asset.namespace, inferBlockId(asset.baseId));
    if (!blocks.has(key)) {
      blocks.set(key, new Set());
      keys.add(key);
    }
    await addModel(blocks.get(key)!, asset.assetId);
  }
  if (keys.size > states.size) await addNamedModels();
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
  const entityTextureGroups = new Map<string, EntityTextureGroupInfo>();
  const cemModels: EntityModelFile[] = [];
  const geoModels: EntityModelFile[] = [];
  const jpmPathsByPack = new Map<string, Set<string>>();

  for (const pack of packs) {
    const packId = pack.info.id;
    const entries = atlasIndex([...pack.files], [], {});
    const summary: PackSummary = {
      info: pack.info, entries, blocks: new Map(), blockTextures: [], langFiles: [],
    };
    summaries.push(summary);

    // Entity models and the entity-texture atlas groups in this pack. The
    // atlas group keys are reused verbatim so old texture selections survive.
    const entriesByGroup = new Map<string, string[]>();
    const entityPngPathsByGroup = new Map<string, string[]>();
    for (const entry of entries.values()) {
      const existing = entriesByGroup.get(entry.group);
      if (existing) existing.push(entry.path);
      else entriesByGroup.set(entry.group, [entry.path]);
      const filePath = entry.path;
      const lang = LANG_PATTERN.exec(filePath);
      if (lang) {
        const locale = lang[2]!.toLowerCase();
        if (locale === 'zh_cn' || locale === 'en_us') {
          summary.langFiles.push({ locale, path: filePath });
        }
        continue;
      }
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

  // Only names are shared: an otherwise flat texture can override a block
  // defined elsewhere, but cannot inherit its model or referenced textures.
  const universe = new Set<string>();
  for (const summary of summaries) {
    await collectPackBlocks(summary, readText);
    for (const key of summary.blocks.keys()) universe.add(key);
  }
  const candidates = new Map<string, PlayerBlockPackDraft[]>();
  for (const summary of summaries) {
    const localKeys = new Set(summary.blocks.keys());
    for (const asset of summary.blockTextures) {
      const key = matchBlockKey(asset.namespace, asset.baseId, localKeys)
        ?? matchBlockKey(asset.namespace, asset.baseId, universe);
      if (!key) continue;
      if (!summary.blocks.has(key)) summary.blocks.set(key, new Set());
      addPackTexture(summary, summary.blocks.get(key)!, asset.assetId);
    }
    for (const [key, files] of summary.blocks) {
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key)!.push({ packId: summary.info.id, files: [...files].sort() });
    }
  }

  // Language files, zh_cn then en_us, later packs overriding earlier ones.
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

  // Attach CEM/GeckoLib models to matching entity-texture atlas groups in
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

  // Materialise one draft per block key with per-pack file lists.
  const groups: PlayerBlockGroupDraft[] = [];
  for (const key of [...universe].sort()) {
    const identity = parseBlockGroupKey(key);
    if (!identity) continue;
    const packDrafts = candidates.get(key)!;
    const paths = packDrafts.flatMap((draft) => draft.files).sort();
    const representative = paths.find((path) => BLOCKSTATE_PATTERN.test(path))
      ?? paths.find((path) => MODEL_PATTERN.test(path))
      ?? paths[0] ?? '';
    groups.push({
      group: key,
      namespace: identity.namespace,
      blockId: identity.blockId,
      label: playerBlockLabel(identity.namespace, identity.blockId, langMaps),
      category: atlasCategoryForPath(representative),
      packs: packDrafts,
    });
  }

  // Materialise one draft per entity-texture group that received a model.
  // The draft keeps the atlas group key, anchor id and anchor category so
  // existing texture selections and labels remain stable.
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

  // Old flat group → new block/entity groups, used to remap/drop stale selections.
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
  return reconcilePlayerSelections(catalog, aliases, selections, {}).selections;
}

/** Move all versions together when a flat texture becomes part of a block or
 * a block splits back into flat textures. Only follow files in the same pack. */
export function reconcilePlayerSelections(
  catalog: { groups: readonly PlayerSelectionGroup[] },
  aliases: Readonly<Record<string, readonly string[]>>,
  selections: Readonly<Record<string, string>>,
  duplicates: Readonly<Record<string, readonly string[]>>,
  previous?: { groups: readonly PlayerSelectionGroup[] },
): { selections: Record<string, string>; duplicateSelections: Record<string, string[]> } {
  const next: Record<string, string> = {};
  const extras: Record<string, string[]> = {};
  const groups = new Map(catalog.groups.map(group => [group.group, group.candidates]));
  const old = new Map(previous?.groups.map(group => [group.group, group.candidates]));
  const source = (key: string, id: string) => groups.get(key)?.find(c => c.packId === id);
  const remember = (key: string, id: string): void => {
    if (!next[key]) next[key] = id;
    else if (next[key] !== id && !extras[key]?.includes(id)) (extras[key] ??= []).push(id);
  };

  // Retain the existing primary when two formerly separate groups merge.
  const moved: { key: string; id: string; paths: string[] }[] = [];
  for (const [groupKey, packId] of Object.entries(selections)) {
    for (const id of [packId, ...(duplicates[groupKey] ?? [])]) {
      const retained = source(groupKey, id);
      if (retained) remember(groupKey, id);
      if (!previous) {
        if (!retained) moved.push({ key: groupKey, id, paths: [] });
        continue;
      }
      // A split may retain the old name for only one of the resulting groups.
      const files = old.get(groupKey)?.find(c => c.packId === id)?.files;
      if (!files?.length) continue;
      const kept = new Set(retained?.files?.map(file => file.path));
      const paths = files.map(file => file.path).filter(path => !kept.has(path));
      if (paths.length) moved.push({ key: groupKey, id, paths });
    }
  }
  if (moved.length && previous) {
    // A path shared by several new groups is insufficient evidence on its own.
    const owners = new Map<string, string | null>();
    const affected = new Set(moved.map(source => source.id));
    for (const group of catalog.groups) {
      for (const candidate of group.candidates) {
        if (!affected.has(candidate.packId)) continue;
        for (const file of candidate.files ?? []) {
          const identity = candidate.packId + '\u0000' + file.path;
          const owner = owners.get(identity);
          owners.set(identity, owner === undefined || owner === group.group ? group.group : null);
        }
      }
    }
    for (const { paths, id } of moved) {
      for (const path of paths) {
        const target = owners.get(id + '\u0000' + path);
        if (target) remember(target, id);
      }
    }
  } else {
    // On startup only the persisted group keys and the new aliases are known.
    for (const { key, id } of moved) {
      const targets = (aliases[key] ?? []).filter(target => source(target, id));
      if (targets.length === 1) remember(targets[0]!, id);
    }
  }
  return { selections: next, duplicateSelections: extras };
}
