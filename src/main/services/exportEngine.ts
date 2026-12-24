import type {
  BatchExportRequest,
  BatchExportResult,
  BedrockVersionEntry,
  ChangeReportBaseline,
  Edition,
  ExportMode,
  ExportRequest,
  ExportResult,
  ExportTarget,
  ExportValidation,
  FileEntry,
  JavaVersionEntry,
  ProjectConfig,
  ValidationIssue,
  VersionData,
  WorkModeConversionFile,
} from '@shared/types';
import { parseJsonText } from '@shared/jsonText';
import { traceJavaAsset, withVibrantVisuals, type FormatVersion } from '@shared/resourceTools';
import {
  BEDROCK_VANILLA_ITEM_KEYS,
  BEDROCK_VANILLA_TERRAIN_KEYS,
  BEDROCK_VANILLA_TEXTURE_PATHS,
} from '@shared/data/bedrockVanillaKeys';
import type { BedrockVanillaIndex, BedrockVanillaIndexDiff } from '@shared/bedrock/vanillaIndex';
import { resolveVanillaTexture } from '@shared/bedrock/vanillaIndex';
import { isLegacyJavaVersion, mapExportPath, type PathMapContext } from '@shared/export/pathMap';
import {
  buildChangeReport,
  buildChangeReportFileName,
  compareProjectFiles,
  isChangeReportPath,
  withReportNameSuffix,
} from '@shared/export/changeReport';
import {
  resolveItemModelFormat,
  resolvePackMetaFormatStyle,
} from '@shared/export/versionCapabilities';
import {
  legacyBlockstateModelRef,
  legacyParentRef,
  legacyTextureRef,
} from '@shared/export/legacyNames';
import { overlayDirectories, packMetaForTarget, parsePackMeta, splitOverlayPath } from '@shared/packmeta';
import { parseAnimationMeta, toFlipbookEntry, type ParsedAnimation } from '@shared/animation';
import {
  blockstateNameFromPath,
  modelNameFromPath,
  parseBlockstateJson,
  parseModelJson,
  textureRefToPath,
  validateModelReferences,
  type BlockstateFile,
  type JavaModel,
} from '@shared/model/modelFormat';
import type { ProjectStore } from './projectStore';
import { assertSafeRelativePath, ensureDir, resolveWithin, writeFileAtomic } from '../utils/fsx';
import { jsonToBytes, packZip } from '../utils/zip';
import { convertLangBytes, isLangAssetPath } from './langFile';
import { resolveChangeReportNames } from './changeReportNames';
import { isPowerOfTwo, readPngSize, readPngSizeFromFile } from './pngInfo';
import { strFromU8 } from 'fflate';
import path from 'node:path';
import { promises as fs } from 'node:fs';

export interface ExportProgress {
  done: number;
  total: number;
  message: string;
}

/**
 * 基岩版导出的“动态原版索引”上下文。索引由主进程的
 * `bedrockVanillaService` 在导出前获取/刷新；缺省时导出退回内置命名表，
 * 行为与旧版本完全一致（测试与离线场景）。
 */
export interface BedrockVanillaExportContext {
  index: BedrockVanillaIndex | null;
  source?: string;
  updated?: boolean;
  previousVersion?: string | null;
  diff?: BedrockVanillaIndexDiff | null;
  error?: string;
}

export interface ExportContext {
  bedrockVanilla?: BedrockVanillaExportContext;
}

// ---------------------------------------------------------------------------
// Internal planning model
// ---------------------------------------------------------------------------

interface Candidate {
  file: FileEntry;
  outputPath: string;
}

interface PlannedFile extends Candidate {
  data?: Uint8Array;
}

interface GeneratedEntry {
  path: string;
  data: Uint8Array;
}

interface ExportPlan {
  target: ExportTarget;
  mode: ExportMode;
  issues: ValidationIssue[];
  dropped: string[];
  skipped: string[];
  autoIncluded: string[];
  selected: PlannedFile[];
  generated: GeneratedEntry[];
  counts: { included: number; total: number };
}

interface PlanOptions {
  snapshotBaselineId?: string | null;
  /** Load file contents (true for a real export, false for validation only). */
  includeData: boolean;
  onProgress?: (progress: ExportProgress) => void;
  /** 基岩版动态原版索引（可选，缺省退回内置命名表）。 */
  exportContext?: ExportContext;
}

type AddIssue = (issue: ValidationIssue) => void;

/**
 * 一张 Java 贴图在基岩包里的最终落点。
 *
 * `matched` 表示该路径/短名出现在 Mojang 原版索引里：此时 PNG 只需覆盖原版
 * 路径，**不能**再往 `terrain_texture.json` 写同名键——原版同一个键可能用
 * 数组承载多个变体贴图（例如 `stone` 同时覆盖花岗岩/闪长岩/安山岩），
 * 单路径覆盖会把这些变体一起抹掉。
 */
interface BedrockTextureResolution {
  outputPath: string;
  /** 经过动态索引修正前的映射路径（用于报告“路径已修正”）。 */
  originalOutputPath: string;
  /** 不带 `.png` 的基岩包内路径。 */
  texturePath: string;
  /** 原版索引中引用该路径的图集键，可能为空。 */
  keys: string[];
  matched: boolean;
}

const BEDROCK_TEXTURE_PNG = /^textures\/(blocks|items)\/(.+)\.png$/i;

/**
 * 离线兜底：用官方索引生成的原版键/路径集合判断某个短名是否原版资源。
 * 只对“确实是原版”的短名跳过图集键；自定义方块/物品（如 `demo_block`）仍然
 * 会生成键，保证离线也能给行为包引用。
 */
function isKnownVanillaTexture(
  category: 'blocks' | 'items',
  key: string,
  texturePath: string,
): boolean {
  if (BEDROCK_VANILLA_TEXTURE_PATHS.has(texturePath)) return true;
  return category === 'blocks'
    ? BEDROCK_VANILLA_TERRAIN_KEYS.has(key)
    : BEDROCK_VANILLA_ITEM_KEYS.has(key);
}

/**
 * 一个贴图路径可能被多个图集键引用（例如 stone_granite 同时属于 `stone` 的
 * 变体数组和 `granite`）。翻页动画的 `atlas_tile` 应优先选“第一个路径就是
 * 该贴图”的键，否则会去动画化同键的另一个变体。
 */
function pickAtlasKeyForTexture(
  index: BedrockVanillaIndex | null,
  texturePath: string,
  keys: string[],
  fallback: string,
): string {
  if (index) {
    const direct = keys.find((key) => index.terrainKeys[key]?.[0] === texturePath);
    if (direct) return direct;
  }
  return keys[0] ?? fallback;
}

/** 从 Java 源路径提取 `textures/block|item` 后面的相对名（含子目录）。 */
function javaTextureNames(sourcePath: string): string[] {
  const match = /^assets\/[^/]+\/textures\/(?:block|blocks|item|items)\/(.+)\.png$/i.exec(
    sourcePath.replace(/\\/g, '/'),
  );
  if (!match?.[1]) return [];
  // 只返回完整相对路径（含子目录）；不要把 basename 当作独立候选，
  // 否则 `furniture/stone.png` 会再次被 `stone` 命中。
  return [match[1]];
}

/**
 * 用原版索引把 `mapExportPath` 的结果修正到 Mojang 真实使用的路径/键。
 *
 * 例：Java `granite.png` 在基岩版里是 `textures/blocks/stone_granite`，
 * 而 `granite` 只是图集键——内置改名表不知道这层关系，索引可以。
 */
export function resolveBedrockTexture(
  sourcePath: string,
  mappedPath: string,
  index: BedrockVanillaIndex | null,
): BedrockTextureResolution {
  const originalOutputPath = mappedPath.replace(/\\/g, '/');
  const fallback: BedrockTextureResolution = {
    outputPath: originalOutputPath,
    originalOutputPath,
    texturePath: originalOutputPath.replace(/\.png$/i, ''),
    keys: [],
    matched: false,
  };
  const parsed = BEDROCK_TEXTURE_PNG.exec(originalOutputPath);
  if (!index || !parsed) return fallback;

  const category = parsed[1]!.toLowerCase() === 'blocks' ? 'blocks' : 'items';
  const relative = parsed[2]!;
  const prefix = `textures/${category}`;
  // 带子目录的贴图只按完整路径查找。否则 `furniture/stone.png` 会被
  // `textures/blocks/stone` 命中，静默改写原版石头贴图（甚至与真正的
  // stone.png 撞成重复路径）。
  const candidates: string[] = [`${prefix}/${relative}`];
  if (!relative.includes('/')) {
    candidates.push(relative);
  }
  for (const javaName of javaTextureNames(sourcePath)) {
    candidates.push(`${prefix}/${javaName}`);
    if (!javaName.includes('/')) candidates.push(javaName);
  }
  const uniqueCandidates = [...new Set(candidates.filter(Boolean))];
  const match = resolveVanillaTexture(index, category, uniqueCandidates);
  if (!match) return fallback;
  return {
    outputPath: `${match.path}.png`,
    originalOutputPath,
    texturePath: match.path,
    keys: match.keys,
    matched: true,
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function numericParts(versionId: string): number[] {
  return versionId
    .split(/[^0-9]+/)
    .filter((part) => part.length > 0)
    .map(Number);
}

function compareVersionIds(a: string, b: string): number {
  const pa = numericParts(a);
  const pb = numericParts(b);
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i++) {
    const va = pa[i] ?? -1;
    const vb = pb[i] ?? -1;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function nearestJavaVersion(versions: VersionData, versionId: string): JavaVersionEntry | undefined {
  const sorted = [...versions.java].sort((a, b) => a.order - b.order);
  const lower = sorted.filter((entry) => compareVersionIds(entry.id, versionId) <= 0);
  return lower[lower.length - 1] ?? sorted[0];
}

function nearestBedrockVersion(versions: VersionData, versionId: string): BedrockVersionEntry | undefined {
  const sorted = [...versions.bedrock].sort((a, b) => a.order - b.order);
  const lower = sorted.filter((entry) => compareVersionIds(entry.id, versionId) <= 0);
  return lower[lower.length - 1] ?? sorted[0];
}

function packDescription(store: ProjectStore): string {
  return store.config.java.description?.trim() || store.config.name || 'LingHue Pack';
}

function isLegacyJavaTarget(versions: VersionData, versionId: string): boolean {
  return isLegacyJavaVersion(versions, versionId);
}

// ---------------------------------------------------------------------------
// Java < 1.13 JSON conversion
// ---------------------------------------------------------------------------

/**
 * Rewrites a model JSON document for a 1.12.2 target:
 *   * `textures` values (`block/oak_planks` → `blocks/planks_oak`)
 *   * `parent` references (`block/white_carpet` → `block/carpet_white`)
 *
 * Unknown fields are preserved by mutating the parsed document and re-emitting
 * it with the shared pretty-JSON helper.
 */
function rewriteLegacyModelJson(data: Uint8Array): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(data));
  } catch {
    return data;
  }
  if (!isRecord(parsed)) return data;

  let changed = false;
  if (typeof parsed.parent === 'string') {
    const mapped = legacyParentRef(parsed.parent);
    if (mapped.name !== parsed.parent) {
      parsed.parent = mapped.name;
      changed = true;
    }
  }
  if (isRecord(parsed.textures)) {
    const textures = parsed.textures;
    for (const [slot, value] of Object.entries(textures)) {
      if (typeof value !== 'string' || value.startsWith('#')) continue;
      const mapped = legacyTextureRef(value);
      if (mapped.name !== value) {
        textures[slot] = mapped.name;
        changed = true;
      }
    }
  }
  return changed ? jsonToBytes(parsed) : data;
}

/**
 * Rewrites a blockstate JSON document for a 1.12.2 target. 1.12.2 blockstates
 * reference models without the modern `block/` folder
 * (`block/oak_slab` → `half_slab_oak`), including `variants` arrays and
 * `multipart[*].apply`.
 */
function rewriteLegacyBlockstateJson(data: Uint8Array): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(data));
  } catch {
    return data;
  }
  if (!isRecord(parsed)) return data;

  let changed = false;
  const rewriteVariantValue = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) rewriteVariantValue(item);
      return;
    }
    if (!isRecord(value) || typeof value.model !== 'string') return;
    const mapped = legacyBlockstateModelRef(value.model);
    if (mapped.name !== value.model) {
      value.model = mapped.name;
      changed = true;
    }
  };

  if (isRecord(parsed.variants)) {
    for (const value of Object.values(parsed.variants)) rewriteVariantValue(value);
  }
  if (Array.isArray(parsed.multipart)) {
    for (const entry of parsed.multipart) {
      if (isRecord(entry)) rewriteVariantValue(entry.apply);
    }
  }
  return changed ? jsonToBytes(parsed) : data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createIssueCollector(): { issues: ValidationIssue[]; addIssue: AddIssue } {
  const issues: ValidationIssue[] = [];
  const keys = new Set<string>();
  const addIssue: AddIssue = (issue) => {
    const key = `${issue.severity}\u0000${issue.code}\u0000${issue.path ?? ''}\u0000${issue.message}`;
    if (keys.has(key)) return;
    keys.add(key);
    issues.push(issue);
  };
  return { issues, addIssue };
}

function isSkippedBedrockResource(candidate: string): boolean {
  const lower = candidate.toLowerCase().replace(/\\/g, '/');
  if (/\.(ogg|wav|mp3|fsb)$/.test(lower)) return true;
  if (/(^|\/)sounds(\/|\.json$)/.test(lower)) return true;
  // Java 实体贴图在 `assets/<ns>/textures/entity/`；不要误伤
  // `textures/block/entity/...` 这类自定义子目录。
  if (/^assets\/[^/]+\/textures\/entity\//.test(lower)) return true;
  return false;
}

function isGeneratedSource(candidate: string, edition: Edition): boolean {
  if (candidate === 'pack.mcmeta') return true;
  if (edition !== 'bedrock') return false;
  if (candidate === 'manifest.json') return true;
  // The texture registries are generated from the packed textures (and merged
  // with the hand-written file when the project has one), so the source copy
  // must never be stored in the archive a second time.
  return /^(assets\/minecraft\/)?textures\/(terrain_texture|item_texture|flipbook_textures|textures_list)\.json$/.test(
    candidate,
  );
}

function isIconPath(candidate: string, edition: Edition): boolean {
  if (candidate === 'pack.png') return true;
  return edition === 'bedrock' && candidate === 'pack_icon.png';
}

/**
 * Reads and parses one project file. `null` means "unreadable / invalid JSON"
 * (already reported); a JSON `null` is indistinguishable but harmless.
 */
async function readJsonFile(
  store: ProjectStore,
  relativePath: string,
  addIssue: AddIssue,
  code: string,
): Promise<unknown | null> {
  try {
    return parseJsonText(strFromU8(await store.readFile(relativePath)));
  } catch (error) {
    addIssue({
      severity: 'warning',
      code,
      path: relativePath,
      message: `${relativePath} 解析失败：${errorMessage(error)}`,
    });
    return null;
  }
}

async function readJsonObject(
  store: ProjectStore,
  relativePath: string,
  addIssue: AddIssue,
  code: string,
): Promise<Record<string, unknown> | null> {
  const parsed = await readJsonFile(store, relativePath, addIssue, code);
  if (parsed === null) return null;
  if (!isRecord(parsed)) {
    addIssue({
      severity: 'warning',
      code,
      path: relativePath,
      message: `${relativePath} 顶层不是 JSON 对象，已忽略`,
    });
    return null;
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Legacy (≤1.12.2) rename coverage warnings
// ---------------------------------------------------------------------------

type LegacyUnmappedReporter = (path: string, name: string, reason?: string) => void;

/**
 * Reads model / blockstate JSON once and reports references that the 1.12.2
 * rename table cannot convert. The files themselves are still exported; the
 * warning tells the author which resource has no old-version counterpart.
 *
 * Version overlay trees are skipped here for the same reason as
 * `validateJavaReferences`: they target another asset layout.
 */
async function collectLegacyUnmappedWarnings(
  store: ProjectStore,
  files: FileEntry[],
  report: LegacyUnmappedReporter,
): Promise<void> {
  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/');
    if (!normalized.startsWith('assets/')) continue;
    const isModel = /^assets\/[^/]+\/models\/.+\.json$/i.test(normalized);
    const isBlockstate = /^assets\/[^/]+\/blockstates\/.+\.json$/i.test(normalized);
    if (!isModel && !isBlockstate) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(strFromU8(await store.readFile(file.path)));
    } catch {
      // `validateJavaReferences` already reports unreadable JSON.
      continue;
    }
    if (!isRecord(parsed)) continue;

    if (isModel) {
      if (typeof parsed.parent === 'string') {
        const mapped = legacyParentRef(parsed.parent);
        if (mapped.unmapped) report(file.path, parsed.parent, mapped.reason);
      }
      if (isRecord(parsed.textures)) {
        for (const value of Object.values(parsed.textures)) {
          if (typeof value !== 'string' || value.startsWith('#')) continue;
          const mapped = legacyTextureRef(value);
          if (mapped.unmapped) report(file.path, value, mapped.reason);
        }
      }
      continue;
    }

    const variants: unknown[] = [];
    if (isRecord(parsed.variants)) {
      for (const value of Object.values(parsed.variants)) {
        if (Array.isArray(value)) variants.push(...value);
        else variants.push(value);
      }
    }
    if (Array.isArray(parsed.multipart)) {
      for (const entry of parsed.multipart) {
        if (!isRecord(entry)) continue;
        if (Array.isArray(entry.apply)) variants.push(...entry.apply);
        else variants.push(entry.apply);
      }
    }
    for (const variant of variants) {
      if (!isRecord(variant) || typeof variant.model !== 'string') continue;
      const mapped = legacyBlockstateModelRef(variant.model);
      if (mapped.unmapped) report(file.path, variant.model, mapped.reason);
    }
  }
}

// ---------------------------------------------------------------------------
// Java model / blockstate reference validation (§4.7)
// ---------------------------------------------------------------------------

function namespaceOf(assetPath: string, category: 'models' | 'blockstates'): string {
  const match = new RegExp(`^assets/([^/]+)/${category}/`).exec(assetPath);
  return match?.[1] ?? 'minecraft';
}

function modelKeyFromPath(assetPath: string): string | null {
  const name = modelNameFromPath(assetPath);
  if (!name) return null;
  const namespace = namespaceOf(assetPath, 'models');
  return namespace === 'minecraft' ? name : `${namespace}:${name}`;
}

function blockstateKeyFromPath(assetPath: string): string | null {
  const name = blockstateNameFromPath(assetPath);
  if (!name) return null;
  const namespace = namespaceOf(assetPath, 'blockstates');
  return namespace === 'minecraft' ? name : `${namespace}:${name}`;
}

function normalizeResourceName(name: string): string {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name;
}

function resourcePathFromName(name: string, category: 'models' | 'blockstates'): string {
  const normalized = normalizeResourceName(name);
  const colon = normalized.indexOf(':');
  if (colon > 0) {
    const namespace = normalized.slice(0, colon);
    const rest = normalized.slice(colon + 1);
    return `assets/${namespace}/${category}/${rest}.json`;
  }
  return `assets/minecraft/${category}/${normalized}.json`;
}

async function validateJavaReferences(
  store: ProjectStore,
  effective: Map<string, string>,
  referencePaths: Set<string>,
  addIssue: AddIssue,
  hasReference: boolean,
): Promise<void> {
  const models = new Map<string, JavaModel>();
  const blockstates = new Map<string, BlockstateFile>();

  for (const [canonical, path] of effective) {
    const modelKey = modelKeyFromPath(canonical);
    if (modelKey) {
      try {
        const raw: unknown = JSON.parse(strFromU8(await store.readFile(path)));
        const model = parseModelJson(raw);
        if (model.parent) model.parent = normalizeResourceName(model.parent);
        models.set(modelKey, model);
      } catch (error) {
        addIssue({
          severity: 'warning',
          code: 'model.parse-error',
          path,
          message: `模型 JSON 解析失败：${errorMessage(error)}`,
        });
      }
      continue;
    }
    const blockstateKey = blockstateKeyFromPath(canonical);
    if (blockstateKey) {
      try {
        const raw: unknown = JSON.parse(strFromU8(await store.readFile(path)));
        blockstates.set(blockstateKey, parseBlockstateJson(raw));
      } catch (error) {
        addIssue({
          severity: 'warning',
          code: 'blockstate.parse-error',
          path,
          message: `blockstate JSON 解析失败：${errorMessage(error)}`,
        });
      }
    }
  }

  const modelExists = (name: string): boolean => {
    const normalized = normalizeResourceName(name);
    if (models.has(normalized)) return true;
    const path = resourcePathFromName(name, 'models');
    return effective.has(path) || referencePaths.has(path);
  };

  // Parents inherited from the vanilla/reference pack are not in `models`, but
  // their existence is still known from the reference manifest. Add empty stubs
  // so the parent-chain walker does not report a false "chain broken" error.
  const stubs = new Map<string, JavaModel>();
  for (const model of models.values()) {
    if (!model.parent) continue;
    const normalized = normalizeResourceName(model.parent);
    if (models.has(normalized) || stubs.has(normalized)) continue;
    if (modelExists(model.parent)) stubs.set(normalized, {});
  }
  const validationModels = new Map<string, JavaModel>([...models, ...stubs]);

  const modelIssues = validateModelReferences({
    models: validationModels,
    blockstates,
    textureExists: (ref) => {
      const texturePath = textureRefToPath(ref);
      if (!texturePath) return false;
      return effective.has(texturePath) || referencePaths.has(texturePath);
    },
    modelExists,
  });

  for (const issue of modelIssues) {
    // Without an imported vanilla pack we cannot tell whether a missing parent
    // model / texture is provided by the game, so never hard-fail on it (§4.7).
    const unknownWithoutReference = !hasReference && /^(model|blockstate)\./.test(issue.code);
    addIssue({
      severity: unknownWithoutReference ? 'warning' : issue.severity,
      code: issue.code,
      path: issue.path ? effective.get(issue.path) ?? issue.path : undefined,
      message: unknownWithoutReference
        ? `${issue.message}（未导入原版包，无法确认是否由游戏提供）`
        : issue.message,
    });
  }
}

async function validateJavaTargetAssets(
  store: ProjectStore, files: FileEntry[], fileSet: Set<string>, referencePaths: Set<string>,
  format: FormatVersion, addIssue: AddIssue,
): Promise<void> {
  const directories = overlayDirectories(store.packMeta);
  const assets = new Set<string>();
  const overlayExamples = new Map<string, string>();
  for (const { path } of files) {
    const { overlay, inner } = splitOverlayPath(path, directories);
    if (!inner.startsWith('assets/')) continue;
    assets.add(inner);
    if (overlay) overlayExamples.set(overlay, path);
  }
  for (const [directory, path] of overlayExamples) {
    const state = traceJavaAsset(store.packMeta, fileSet, path, format).overlays.find((entry) => entry.directory === directory);
    if (!state || !state.matches) addIssue({
      severity: state ? 'info' : 'warning', path,
      code: state ? 'overlay.inactive' : 'overlay.undeclared',
      message: state ? `「${directory}」在所选游戏版本不会生效` : `「${directory}」里有资源，但未登记为版本专用文件夹`,
    });
  }
  const effective = new Map<string, string>();
  for (const asset of assets) {
    const { effective: source } = traceJavaAsset(store.packMeta, fileSet, asset, format);
    if (source) effective.set(asset, source);
  }
  await validateJavaReferences(store, effective, referencePaths, addIssue, referencePaths.size > 0);
  for (const [asset, path] of effective) {
    if (!asset.endsWith('.png.mcmeta')) continue;
    const image = asset.slice(0, -'.mcmeta'.length);
    let animation: ParsedAnimation | null;
    try {
      animation = parseAnimationMeta(JSON.parse(strFromU8(await store.readFile(path))));
    } catch {
      addIssue({ severity: 'warning', code: 'animation.invalid-json', path, message: '无法读取贴图动画设置' });
      continue;
    }
    if (!animation) continue;
    const source = effective.get(image);
    const size = source ? await readPngSizeFromFile(resolveWithin(store.sourceRoot, source)).catch(() => null) : null;
    if (!size) {
      if (!source && !referencePaths.has(image)) addIssue({
        severity: 'warning', code: 'animation.missing-texture', path, message: '所选游戏版本找不到此动画对应的贴图',
      });
      continue;
    }
    const fallback = Math.min(size.width, size.height);
    const width = animation.frameWidth ?? (animation.frameHeight === undefined ? fallback : size.width);
    const height = animation.frameHeight ?? (animation.frameWidth === undefined ? fallback : size.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
      || size.width % width !== 0 || size.height % height !== 0) {
      addIssue({ severity: 'warning', code: 'animation.invalid-frame-size', path, message: `贴图 ${size.width}×${size.height} 无法分割成 ${width}×${height} 的完整动画帧` });
      continue;
    }
    const count = size.width / width * (size.height / height);
    const invalid = animation.frames.filter((frame) => !Number.isInteger(frame) || frame < 0 || frame >= count);
    if (invalid.length) addIssue({
      severity: 'warning', code: 'animation.frames-out-of-range', path,
      message: `动画帧编号 ${invalid.slice(0, 6).join('、')} 超出范围，有效编号为 0–${count - 1}`,
    });
  }
}

// ---------------------------------------------------------------------------
// Generated pack files
// ---------------------------------------------------------------------------

/** Returns `value` as an integer or as a `[major, 0]` pair (1.21.9+ accepts both). */
function buildJavaMcmeta(store: ProjectStore, versions: VersionData, targetVersion: string): GeneratedEntry {
  const entry = versions.java.find((version) => version.id === targetVersion);
  // project.json may pin an explicit pack_format; otherwise the target version
  // table decides (falling back to the nearest known release).
  const packFormat =
    store.config.java.packFormat ?? entry?.packFormat ?? nearestJavaVersion(versions, targetVersion)?.packFormat ?? 1;

  // Preserve the author's multi-version metadata (supported_formats + overlays)
  // instead of overwriting pack.mcmeta with just pack_format.
  const projectMeta = parsePackMeta(store.packMeta);
  const pack: Record<string, unknown> = {
    ...projectMeta.pack,
    description: projectMeta.pack.description ?? packDescription(store),
  };
  // Semantic pack version + the game version this archive targets. Keep the
  // serialized order `version` before `game_version` (requested storage order).
  delete pack.version;
  delete pack.game_version;
  pack.version = store.config.packVersion;
  pack.game_version = targetVersion;
  const style = resolvePackMetaFormatStyle(versions, targetVersion);
  const document = packMetaForTarget({ ...projectMeta, pack }, packFormat, style, entry?.packFormat === packFormat ? entry.packFormatMinor : 0);
  return { path: 'pack.mcmeta', data: jsonToBytes(document) };
}

// ---------------------------------------------------------------------------
// Java 1.21.4+ item model definitions (`assets/<ns>/items/*.json`)
// ---------------------------------------------------------------------------

/** Base/template item models that are not real items and need no definition. */
const TEMPLATE_ITEM_MODEL_NAMES = new Set([
  'generated',
  'handheld',
  'handheld_rod',
  'handheld_mace',
  'builtin_generated',
  'template',
]);

const ITEM_MODEL_DEFINITION_LIMIT = 40;

function isTemplateItemModelName(modelName: string): boolean {
  const base = (modelName.split('/').pop() ?? modelName).toLowerCase();
  if (TEMPLATE_ITEM_MODEL_NAMES.has(base)) return true;
  return base.startsWith('template_') || base.endsWith('_template') || base.includes('_template_');
}

/**
 * Splits an optional overlay prefix from an item-model source path:
 *   `assets/minecraft/models/item/apple.json`   → prefix ``, ns `minecraft`
 *   `1.21.2/assets/custom/models/item/apple.json` → prefix `1.21.2/`, ns `custom`
 */
function splitItemModelPath(filePath: string): { prefix: string; namespace: string; name: string } | null {
  const match = /^(.*?)(?:assets\/([^/]+)\/models\/item\/(.+)\.json)$/i.exec(filePath);
  if (!match) return null;
  const prefix = match[1] ?? '';
  const namespace = match[2]!;
  const name = match[3]!;
  if (!namespace || !name) return null;
  return { prefix, namespace, name };
}

function splitItemDefinitionPath(filePath: string): { prefix: string; namespace: string; name: string } | null {
  const match = /^(.*?)(?:assets\/([^/]+)\/items\/(.+)\.json)$/i.exec(filePath);
  if (!match) return null;
  const prefix = match[1] ?? '';
  const namespace = match[2]!;
  const name = match[3]!;
  if (!namespace || !name) return null;
  return { prefix, namespace, name };
}

/**
 * 1.21.4 split every item into two files: `items/<id>.json` chooses the model
 * and `models/item/<id>.json` remains the model itself. A project authored for
 * ≤1.21.3 only has the latter, so exporting to 1.21.4+ needs a generated basic
 * definition for every ordinary item:
 *
 *   { "model": { "type": "minecraft:model", "model": "<ns>:item/<id>" } }
 *
 * Models containing `overrides` (CustomModelData) cannot be converted fully
 * automatically — they still get a basic definition but a warning explains the
 * manual `select` / `range_dispatch` migration. Exporting 1.21.4+ definitions
 * to a ≤1.21.3 target produces the opposite warning instead of silently
 * shipping files the old version ignores.
 */
async function buildJavaItemModelDefinitions(
  store: ProjectStore,
  files: FileEntry[],
  selectedSourcePaths: Set<string>,
  versions: VersionData,
  targetVersion: string,
  occupiedPaths: Set<string>,
  addIssue: AddIssue,
): Promise<GeneratedEntry[]> {
  const itemModelFormat = resolveItemModelFormat(versions, targetVersion);
  const allDefinitions = files
    .map((file) => ({ file, parts: splitItemDefinitionPath(file.path) }))
    .filter((entry): entry is { file: FileEntry; parts: { prefix: string; namespace: string; name: string } } =>
      Boolean(entry.parts),
    );
  // Only files actually included in this (possibly incremental) archive trigger
  // warnings; the author-provided definitions of all files still suppress
  // generated duplicates.
  const definitions = allDefinitions.filter(({ file }) => selectedSourcePaths.has(file.path));

  if (itemModelFormat === 'legacy') {
    if (definitions.length === 0) return [];
    definitions.slice(0, ITEM_MODEL_DEFINITION_LIMIT).forEach(({ file }) => {
      addIssue({
        severity: 'warning',
        code: 'item-model.definitions-unsupported',
        path: file.path,
        message: `${file.path} 是 1.21.4+ 的 items 物品模型定义，在 ${targetVersion}（≤1.21.3）中无效；请手工转换为 models/item 的 overrides，程序不会生成错误的旧版模型。`,
      });
    });
    if (definitions.length > ITEM_MODEL_DEFINITION_LIMIT) {
      addIssue({
        severity: 'info',
        code: 'item-model.definitions-summary',
        message: `另有 ${definitions.length - ITEM_MODEL_DEFINITION_LIMIT} 个 items 定义在旧版本无效，已截断显示`,
      });
    }
    return [];
  }

  const existingDefinitions = new Set(
    allDefinitions.map(
      ({ parts }) => `${parts.prefix}assets/${parts.namespace}/items/${parts.name}.json`.toLowerCase(),
    ),
  );
  const generated: GeneratedEntry[] = [];
  let overridesWarnings = 0;

  for (const file of files) {
    if (!selectedSourcePaths.has(file.path)) continue;
    const parts = splitItemModelPath(file.path);
    if (!parts) continue;
    if (isTemplateItemModelName(parts.name)) continue;
    const outputPath = `${parts.prefix}assets/${parts.namespace}/items/${parts.name}.json`;
    const key = outputPath.toLowerCase();
    // The author already provided an items definition (or another planned file
    // claims this exact path): never overwrite it.
    if (existingDefinitions.has(key) || occupiedPaths.has(key)) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(strFromU8(await store.readFile(file.path)));
    } catch (error) {
      addIssue({
        severity: 'warning',
        code: 'item-model.parse-error',
        path: file.path,
        message: `物品模型 JSON 解析失败，无法判断是否需要 items 定义：${errorMessage(error)}`,
      });
      continue;
    }
    // 1.21.4+ keeps the vanilla/mod-provided items definition for ordinary
    // models: overriding `models/item/<id>.json` is enough. A definition is
    // only synthesized for the legacy `overrides` dispatch, which the new
    // item-model system no longer reads. Generating one for every model would
    // replace vanilla/mod item dispatch (bow, crossbow, trim, …) with a plain
    // model and break those items.
    const overrides = isRecord(parsed) && Array.isArray(parsed.overrides) ? parsed.overrides : [];
    if (overrides.length === 0) continue;

    generated.push({
      path: outputPath,
      data: jsonToBytes({
        model: { type: 'minecraft:model', model: `${parts.namespace}:item/${parts.name}` },
      }),
    });
    occupiedPaths.add(key);
    overridesWarnings += 1;
    if (overridesWarnings <= ITEM_MODEL_DEFINITION_LIMIT) {
      addIssue({
        severity: 'warning',
        code: 'item-model.overrides-manual',
        path: file.path,
        message: `${file.path} 含 overrides / CustomModelData：已生成 1.21.4+ 基础 items 定义，但 overrides 需要手工迁移到 item model 的 select / range_dispatch 等结构。`,
      });
    }
  }

  if (overridesWarnings > ITEM_MODEL_DEFINITION_LIMIT) {
    addIssue({
      severity: 'info',
      code: 'item-model.overrides-summary',
      message: `另有 ${overridesWarnings - ITEM_MODEL_DEFINITION_LIMIT} 个物品模型的 overrides 需手工迁移，已截断显示`,
    });
  }
  return generated;
}

function resolveBedrockVersions(
  versions: VersionData,
  config: ProjectConfig,
  targetVersion: string,
): { version: [number, number, number]; minEngineVersion: [number, number, number] } {
  const entry = versions.bedrock.find((version) => version.id === targetVersion);
  if (entry) return { version: entry.version, minEngineVersion: entry.minEngineVersion };
  const fallback = nearestBedrockVersion(versions, targetVersion);
  const configVersion = config.bedrock.version;
  const configMin = config.bedrock.minEngineVersion;
  return {
    version: fallback?.version ?? (configVersion.length === 3 ? configVersion : [1, 0, 0]),
    minEngineVersion: fallback?.minEngineVersion ?? (configMin.length === 3 ? configMin : [1, 20, 0]),
  };
}

function buildBedrockManifest(store: ProjectStore, versions: VersionData, targetVersion: string, pbr = false): GeneratedEntry {
  const { version, minEngineVersion } = resolveBedrockVersions(versions, store.config, targetVersion);
  const description = packDescription(store);
  const manifest = {
    format_version: 2,
    header: {
      name: store.config.name,
      description,
      uuid: store.config.bedrock.headerUuid,
      version,
      min_engine_version: minEngineVersion,
    },
    modules: [
      {
        type: 'resources',
        description,
        uuid: store.config.bedrock.moduleUuid,
        version,
      },
    ],
  };
  return { path: 'manifest.json', data: jsonToBytes(pbr ? withVibrantVisuals(manifest) : manifest) };
}

async function hasBedrockPbr(store: ProjectStore): Promise<boolean> {
  if (!store.getFileEntry('manifest.json')) return false;
  try {
    const manifest = parseJsonText(new TextDecoder().decode(await store.readFile('manifest.json'))) as { capabilities?: unknown };
    return Array.isArray(manifest?.capabilities) && manifest.capabilities.includes('pbr');
  } catch {
    return false;
  }
}

const BEDROCK_TERRAIN_ATLAS_PATH = 'textures/terrain_texture.json';
const BEDROCK_ITEM_ATLAS_PATH = 'textures/item_texture.json';
const BEDROCK_FLIPBOOK_PATH = 'textures/flipbook_textures.json';

/**
 * Atlas keys are short names, not file paths. The schema pattern is
 * `^[a-z0-9_:.\-]*$`, so `/` is invalid (which used to make the whole terrain
 * atlas unusable) and the key is derived from the file stem only.
 */
function sanitizeBedrockShortName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
}

interface BedrockAtlasTexturePath {
  namespace: string;
  category: 'blocks' | 'items';
  /** Short name used as the `texture_data` key. */
  key: string;
}

/**
 * Parses a mapped Bedrock texture path
 * (`textures/[<namespace>/](blocks|items)/<name>.png`).
 *
 * `minecraft` textures use their file stem (`grass_top`), custom namespaces keep
 * a `namespace:stem` key (`mymod:x`) so they cannot shadow a vanilla short name.
 */
function parseBedrockAtlasTexturePath(packPath: string): BedrockAtlasTexturePath | null {
  const match = /^textures\/(?:([^/]+)\/)?(blocks|items)\/(.+)\.png$/i.exec(packPath.replace(/\\/g, '/'));
  if (!match) return null;
  const namespace = sanitizeBedrockShortName(match[1] ?? 'minecraft') || 'minecraft';
  const category = match[2]!.toLowerCase() as 'blocks' | 'items';
  const fileName = match[3]!.split('/').pop() ?? '';
  const base = sanitizeBedrockShortName(fileName) || 'texture';
  return { namespace, category, key: namespace === 'minecraft' ? base : `${namespace}:${base}` };
}

/**
 * Picks the atlas key for a generated texture.
 *
 * A generated texture intentionally overrides a same-named hand-written entry
 * (re-exporting must be able to update its path). When two *different* packed
 * textures flatten to the same short name, the later one gets `_2`, `_3`, … so
 * it neither overwrites the first one nor an unrelated hand-written entry.
 */
function claimBedrockAtlasKey(base: string, claimed: Set<string>, existing: Set<string>): string {
  if (!claimed.has(base)) return base;
  for (let index = 2; index < 10000; index++) {
    const candidate = `${base}_${index}`;
    if (!claimed.has(candidate) && !existing.has(candidate)) return candidate;
  }
  return base;
}

interface BedrockAtlasSpec {
  category: 'blocks' | 'items';
  outputPath: string;
  textureName: string;
  /** Fields used only when the project has no hand-written atlas yet. */
  defaults: Record<string, unknown>;
  issueCode: string;
}

interface BedrockAtlasPlan {
  entry: GeneratedEntry | null;
  /** Pack texture path without `.png` → atlas short name. */
  keys: Map<string, string>;
}

/**
 * Builds one Bedrock texture registry (`terrain_texture.json` or
 * `item_texture.json`).
 *
 * Only files actually packed by this export are registered, so an incremental
 * archive never points at a PNG it does not contain. A hand-written atlas at
 * `assets/minecraft/textures/<name>.json` or `textures/<name>.json` is merged:
 * every other `texture_data` entry and every other field is preserved.
 */
async function buildBedrockAtlas(
  store: ProjectStore,
  selectedFiles: FileEntry[],
  fileSet: Set<string>,
  context: PathMapContext,
  addIssue: AddIssue,
  spec: BedrockAtlasSpec,
  resolutions: ReadonlyMap<string, BedrockTextureResolution>,
  vanillaIndex: BedrockVanillaIndex | null,
  strictVanillaKeys: boolean,
): Promise<BedrockAtlasPlan> {
  const existingPath = [`assets/minecraft/${spec.outputPath}`, spec.outputPath].find((candidate) =>
    fileSet.has(candidate),
  );
  const existing = existingPath ? await readJsonObject(store, existingPath, addIssue, spec.issueCode) : null;

  const textureData: Record<string, unknown> = {};
  if (existing && isRecord(existing.texture_data)) {
    // Migrate legacy/invalid hand-written keys (`blocks/foo` from older LingHue
    // exports, uppercase names, …) to schema-legal short names instead of
    // preserving a key that makes the whole atlas unusable.
    const usedExisting = new Set<string>();
    for (const [rawKey, value] of Object.entries(existing.texture_data)) {
      let key = rawKey;
      if (!/^[a-z0-9_:.\-]+$/.test(key)) {
        const base = sanitizeBedrockShortName(key.split('/').pop() ?? '') || 'texture';
        key = base;
        let suffix = 2;
        while (usedExisting.has(key)) key = `${base}_${suffix++}`;
        addIssue({
          severity: 'warning',
          code: 'atlas.key-migrated',
          path: existingPath ?? spec.outputPath,
          message: `图集键「${rawKey}」不符合基岩版短名规范，已迁移为「${key}」`,
        });
      }
      usedExisting.add(key);
      textureData[key] = value;
    }
  }
  const existingKeys = new Set(Object.keys(textureData));

  const claimed = new Set<string>();
  const keys = new Map<string, string>();
  let generatedEntries = 0;
  let skippedWithoutIndex = 0;
  const hasCategoryIndex =
    Boolean(vanillaIndex) &&
    (spec.category === 'blocks' ? vanillaIndex!.stats.terrainKeys > 0 : vanillaIndex!.stats.itemKeys > 0);
  const offlineMode = strictVanillaKeys && !hasCategoryIndex;
  for (const file of selectedFiles) {
    if (!/\.png$/i.test(file.path)) continue;
    if (isSkippedBedrockResource(file.path)) continue;
    const resolution = resolutions.get(file.path);
    const mapped = mapExportPath(file.path, context);
    if (mapped.dropped) continue;
    const mappedPath = resolution?.outputPath ?? mapped.path;
    if (!/\.png$/i.test(mappedPath)) continue;
    const parsed = parseBedrockAtlasTexturePath(mappedPath);
    if (!parsed || parsed.category !== spec.category) continue;
    const texturePath = resolution?.texturePath ?? mappedPath.replace(/\.png$/i, '');
    // Several Java names can map onto one Bedrock name (`grass_block_top` and
    // `grass_top`): the duplicate output path is already reported by the plan,
    // and one registry entry is enough.
    if (keys.has(texturePath)) continue;
    if (resolution?.matched && vanillaIndex) {
      // 原版已有这个路径/键，PNG 按路径覆盖即可。绝不能再写同名键：原版同一
      // 键可能是多路径数组（stone 覆盖花岗岩/闪长岩/安山岩等变体）。
      keys.set(
        texturePath,
        pickAtlasKeyForTexture(vanillaIndex, texturePath, resolution.keys, parsed.key),
      );
      continue;
    }
    if (
      offlineMode &&
      parsed.namespace === 'minecraft' &&
      isKnownVanillaTexture(spec.category, parsed.key, texturePath)
    ) {
      // 没有原版索引就无法判断该短名是否是多路径变体键；已知原版资源只覆盖
      // PNG，不为它写键。自定义新贴图（不在兜底集合里）仍会生成键。
      skippedWithoutIndex += 1;
      continue;
    }
    const key = claimBedrockAtlasKey(parsed.key, claimed, existingKeys);
    claimed.add(key);
    keys.set(texturePath, key);
    // Bedrock accepts a string, an object or an array for `textures`; the
    // object form leaves room for a future tint / variation UI.
    textureData[key] = { textures: { path: texturePath } };
    generatedEntries += 1;
  }

  if (skippedWithoutIndex > 0) {
    addIssue({
      severity: 'warning',
      code: 'bedrock.atlas-offline',
      message: `未获取到完整的基岩版原版索引，已跳过 ${skippedWithoutIndex} 个已知原版贴图的图集键生成（仅按路径覆盖 PNG），避免覆盖原版多路径变体；联网后重新导出可恢复`,
    });
  }

  // No generated entry and no project file: do not ship an empty atlas.
  if (generatedEntries === 0 && !existing) {
    return { entry: null, keys };
  }
  const document: Record<string, unknown> = existing
    ? { ...existing, texture_data: textureData }
    : {
        resource_pack_name: store.config.name,
        texture_name: spec.textureName,
        ...spec.defaults,
        texture_data: textureData,
      };
  return { entry: { path: spec.outputPath, data: jsonToBytes(document) }, keys };
}

/** Terrain atlas: block textures only (`textures/blocks/**`). */
async function buildBedrockTerrain(
  store: ProjectStore,
  selectedFiles: FileEntry[],
  fileSet: Set<string>,
  context: PathMapContext,
  addIssue: AddIssue,
  resolutions: ReadonlyMap<string, BedrockTextureResolution>,
  vanillaIndex: BedrockVanillaIndex | null,
  strictVanillaKeys: boolean,
): Promise<BedrockAtlasPlan> {
  return buildBedrockAtlas(
    store,
    selectedFiles,
    fileSet,
    context,
    addIssue,
    {
      category: 'blocks',
      outputPath: BEDROCK_TERRAIN_ATLAS_PATH,
      textureName: 'atlas.terrain',
      defaults: { padding: 8, num_mip_levels: 4 },
      issueCode: 'terrain.parse-error',
    },
    resolutions,
    vanillaIndex,
    strictVanillaKeys,
  );
}

/** Item atlas: item textures only (`textures/items/**`). */
async function buildBedrockItemTexture(
  store: ProjectStore,
  selectedFiles: FileEntry[],
  fileSet: Set<string>,
  context: PathMapContext,
  addIssue: AddIssue,
  resolutions: ReadonlyMap<string, BedrockTextureResolution>,
  vanillaIndex: BedrockVanillaIndex | null,
  strictVanillaKeys: boolean,
): Promise<BedrockAtlasPlan> {
  return buildBedrockAtlas(
    store,
    selectedFiles,
    fileSet,
    context,
    addIssue,
    {
      category: 'items',
      outputPath: BEDROCK_ITEM_ATLAS_PATH,
      textureName: 'atlas.items',
      defaults: {},
      issueCode: 'item-texture.parse-error',
    },
    resolutions,
    vanillaIndex,
    strictVanillaKeys,
  );
}

/**
 * 校验 Java 动画能否落到基岩 flipbook 的硬性格式：
 * 帧必须纵向堆叠、每帧为正方形（边长 = 贴图宽度）、总高 = 宽 × 帧数。
 * 非方形帧、横向排布、`width/height` 与 PNG 不符都只能降级/提示。
 */
async function validateFlipbookFrames(
  store: ProjectStore,
  sourcePath: string,
  animation: ParsedAnimation,
  addIssue: AddIssue,
): Promise<void> {
  let size: { width: number; height: number } | null = null;
  try {
    size = await readPngSizeFromFile(resolveWithin(store.sourceRoot, sourcePath));
  } catch {
    return;
  }
  if (!size) return;
  const frameWidth = animation.frameWidth ?? size.width;
  const frameHeight = animation.frameHeight ?? frameWidth;
  if (frameWidth !== size.width) {
    addIssue({
      severity: 'warning',
      code: 'flipbook.frame-size-unsupported',
      path: sourcePath,
      message: `动画声明帧宽 ${frameWidth}px，与 PNG 宽度 ${size.width}px 不一致；基岩 flipbook 要求帧宽等于贴图宽度，动画可能错位`,
    });
    return;
  }
  if (frameHeight !== frameWidth) {
    addIssue({
      severity: 'warning',
      code: 'flipbook.frame-size-unsupported',
      path: sourcePath,
      message: `动画帧为 ${frameWidth}×${frameHeight}px，不是正方形；基岩 flipbook 要求帧宽=帧高（且等于贴图宽度），动画可能错位`,
    });
  }
  if (!Number.isFinite(frameHeight) || frameHeight <= 0 || size.height % frameHeight !== 0) {
    addIssue({
      severity: 'warning',
      code: 'flipbook.frame-size-unsupported',
      path: sourcePath,
      message: `PNG 高度 ${size.height}px 不是帧高 ${frameHeight}px 的整数倍；基岩 flipbook 只支持纵向等高等宽帧`,
    });
    return;
  }
  const frameCount = Math.max(1, Math.round(size.height / frameHeight));
  const outOfRange = animation.frames.filter(
    (index) => !Number.isInteger(index) || index < 0 || index >= frameCount,
  );
  if (outOfRange.length > 0) {
    addIssue({
      severity: 'warning',
      code: 'flipbook.frames-out-of-range',
      path: sourcePath,
      message: `动画帧索引 ${outOfRange.slice(0, 6).join(', ')} 超出贴图实际帧数 ${frameCount}，超出的帧在基岩版会被忽略`,
    });
  }
}

/** 旧版 LingHue/项目手写的 flipbook 路径可能没有 `textures/` 前缀。 */
function normalizeFlipbookTexturePath(value: string): string {
  let path = value.trim().replace(/\\/g, '/').replace(/\.png$/i, '');
  if (path.startsWith('textures/')) return path;
  if (path.startsWith('blocks/') || path.startsWith('items/')) return `textures/${path}`;
  if (path.startsWith('block/')) return `textures/blocks/${path.slice('block/'.length)}`;
  if (path.startsWith('item/')) return `textures/items/${path.slice('item/'.length)}`;
  return `textures/${path}`;
}

async function validateNativeBedrockAnimations(store: ProjectStore, addIssue: AddIssue): Promise<void> {
  if (!store.getFileEntry(BEDROCK_FLIPBOOK_PATH)) return;
  const value = await readJsonFile(store, BEDROCK_FLIPBOOK_PATH, addIssue, 'flipbook.parse-error');
  const entries = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.flipbook_textures) ? value.flipbook_textures : null;
  if (!entries) return;
  const reference = await store.loadReferenceManifest();
  const references = new Set(reference?.files.map((file) => file.path));
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.flipbook_texture !== 'string') continue;
    const texture = normalizeFlipbookTexturePath(entry.flipbook_texture) + '.png';
    if (!store.getFileEntry(texture)) {
      if (!references.has(texture)) addIssue({
        severity: 'warning', code: 'animation.missing-texture', path: BEDROCK_FLIPBOOK_PATH,
        message: `项目和已导入的原版包中找不到动画贴图：${entry.flipbook_texture}`,
      });
      continue;
    }
    await validateFlipbookFrames(store, texture, {
      frametime: 1, interpolate: false, frames: Array.isArray(entry.frames) ? entry.frames as number[] : [], frameTimes: [],
    }, (issue) => addIssue({ ...issue, path: BEDROCK_FLIPBOOK_PATH, message: `${entry.flipbook_texture}：${issue.message}` }));
  }
}

/**
 * Builds `flipbook_textures.json`. Bedrock requires a **top-level array**; the
 * old `{ "flipbook_textures": [...] }` wrapper is migrated while keeping its
 * entries.
 *
 * Animation metadata is a Java-only file, so a flipbook entry is generated for
 * every packed block PNG that has a `<name>.png.mcmeta` next to it. The
 * `flipbook_texture` uses the mapped pack path without `.png`, and `atlas_tile`
 * reuses the exact terrain short name assigned by `buildBedrockTerrain`.
 */
async function buildBedrockFlipbook(
  store: ProjectStore,
  selectedFiles: FileEntry[],
  fileSet: Set<string>,
  terrainKeys: Map<string, string>,
  context: PathMapContext,
  addIssue: AddIssue,
  resolutions: ReadonlyMap<string, BedrockTextureResolution>,
  vanillaIndex: BedrockVanillaIndex | null,
  strictVanillaKeys: boolean,
): Promise<GeneratedEntry | null> {
  const existingPath = [`assets/minecraft/${BEDROCK_FLIPBOOK_PATH}`, BEDROCK_FLIPBOOK_PATH].find((candidate) =>
    fileSet.has(candidate),
  );
  const existing = existingPath ? await readJsonFile(store, existingPath, addIssue, 'flipbook.parse-error') : null;

  let existingEntries: unknown[] = [];
  if (Array.isArray(existing)) {
    existingEntries = existing;
  } else if (isRecord(existing) && Array.isArray(existing.flipbook_textures)) {
    existingEntries = existing.flipbook_textures;
  } else if (existing !== null) {
    addIssue({
      severity: 'warning',
      code: 'flipbook.format',
      path: existingPath ?? BEDROCK_FLIPBOOK_PATH,
      message: `${existingPath ?? BEDROCK_FLIPBOOK_PATH} 既不是数组，也没有 flipbook_textures 数组，已忽略原有内容`,
    });
  }

  const byTexture = new Map<string, unknown>();
  let migratedPaths = 0;
  for (const raw of existingEntries) {
    if (!isRecord(raw) || typeof raw.flipbook_texture !== 'string') continue;
    const normalizedPath = normalizeFlipbookTexturePath(raw.flipbook_texture);
    let entry: Record<string, unknown> = raw;
    if (normalizedPath !== raw.flipbook_texture) {
      entry = { ...entry, flipbook_texture: normalizedPath };
      migratedPaths += 1;
    }
    if (
      typeof raw.atlas_tile === 'string' &&
      !/^[a-z0-9_:.\-]+$/.test(raw.atlas_tile)
    ) {
      const migrated = sanitizeBedrockShortName(raw.atlas_tile.split('/').pop() ?? '') || 'texture';
      entry = { ...entry, atlas_tile: migrated };
      addIssue({
        severity: 'warning',
        code: 'flipbook.atlas-migrated',
        path: existingPath ?? BEDROCK_FLIPBOOK_PATH,
        message: `翻页动画 atlas_tile「${raw.atlas_tile}」不符合基岩版短名规范，已迁移为「${migrated}」`,
      });
    }
    byTexture.set(normalizedPath, entry);
  }
  if (migratedPaths > 0) {
    addIssue({
      severity: 'info',
      code: 'flipbook.path-migrated',
      path: existingPath ?? BEDROCK_FLIPBOOK_PATH,
      message: `已把 ${migratedPaths} 个旧 flipbook 条目补全为 textures/... 路径`,
    });
  }

  let generatedAny = false;
  let itemAnimationWarnings = 0;
  let skippedOfflineAnimations = 0;
  const offlineMode = strictVanillaKeys && (!vanillaIndex || vanillaIndex.stats.terrainKeys === 0);
  for (const file of selectedFiles) {
    if (!/\.png$/i.test(file.path)) continue;
    if (isSkippedBedrockResource(file.path)) continue;
    const resolution = resolutions.get(file.path);
    const mapped = mapExportPath(file.path, context);
    if (mapped.dropped) continue;
    const mappedPath = resolution?.outputPath ?? mapped.path;
    if (!/\.png$/i.test(mappedPath)) continue;
    const parsed = parseBedrockAtlasTexturePath(mappedPath);
    if (!parsed) continue;
    const texturePath = resolution?.texturePath ?? mappedPath.replace(/\.png$/i, '');
    // The `.mcmeta` source file itself is dropped by the path map, so it is
    // looked up next to the selected PNG to stay inside this export's file set.
    // 没有动画元数据的普通物品贴图不应触发“物品动画不支持”的提示。
    const metaPath = `${file.path}.mcmeta`;
    if (!fileSet.has(metaPath)) continue;
    if (parsed.category !== 'blocks') {
      // Bedrock 原版 flipbook 只登记方块图集；物品（时钟/指南针）是代码硬编码
      // 的逐帧贴图，资源包 flipbook 对物品无效。降级为首帧静态图并提示。
      if (itemAnimationWarnings < 20) {
        addIssue({
          severity: 'warning',
          code: 'flipbook.item-unsupported',
          path: file.path,
          message: `${file.path} 是物品贴图动画；基岩版 flipbook 只作用于方块图集，物品动画不会生效，整张帧图会作为图标显示，请手工裁剪首帧`,
        });
      }
      itemAnimationWarnings += 1;
      continue;
    }
    if (
      offlineMode &&
      parsed.namespace === 'minecraft' &&
      isKnownVanillaTexture('blocks', parsed.key, texturePath)
    ) {
      // 没有原版索引时无法知道该路径对应的原版 atlas 键（water_still →
      // still_water 等），写错 atlas_tile 会动错图块；已知原版动画跳过，
      // 自定义动画仍按自定义键生成。
      skippedOfflineAnimations += 1;
      continue;
    }
    const raw = await readJsonFile(store, metaPath, addIssue, 'animation.parse-error');
    if (raw === null) continue;
    const animation = parseAnimationMeta(raw);
    if (!animation) continue;

    const entry = toFlipbookEntry(file.path, animation);
    // `toFlipbookEntry` keeps the Java category (`block/x`); Bedrock stores the
    // full pack-relative path (`textures/blocks/x`).
    entry.flipbook_texture = texturePath;
    // 原版翻转条目优先（例如 water_still 的 atlas_tile 是 `still_water`，
    // 不是文件名），其次是本次 terrain 分配的键。
    const vanillaFlipbook = vanillaIndex?.flipbooks[texturePath];
    entry.atlas_tile =
      vanillaFlipbook?.atlasTile ??
      pickAtlasKeyForTexture(
        vanillaIndex,
        texturePath,
        vanillaIndex?.terrainKeysByPath[texturePath] ?? [],
        terrainKeys.get(texturePath) ?? parsed.key,
      );
    if (vanillaFlipbook?.replicate && vanillaFlipbook.replicate > 1) {
      // 流动水/岩浆原版用 replicate 复制像素；Java 动画改色后仍需保留。
      entry.replicate = vanillaFlipbook.replicate;
    }
    await validateFlipbookFrames(store, file.path, animation, addIssue);
    byTexture.set(texturePath, entry);
    generatedAny = true;
  }

  if (skippedOfflineAnimations > 0) {
    addIssue({
      severity: 'warning',
      code: 'bedrock.flipbook-offline',
      message: `未获取到完整的基岩版原版索引，已跳过 ${skippedOfflineAnimations} 个方块翻页动画（无法确定原版 atlas_tile）；联网后重新导出可恢复`,
    });
  }
  if (!generatedAny && byTexture.size === 0) return null;
  return { path: BEDROCK_FLIPBOOK_PATH, data: jsonToBytes([...byTexture.values()]) };
}

// ---------------------------------------------------------------------------
// Planning (shared by validateExport + runExport)
// ---------------------------------------------------------------------------

const BEDROCK_INDEX_SOURCE_LABELS: Record<string, string> = {
  'local-client': '本机官方基岩客户端原版包',
  github: 'Mojang 官方 GitHub 模板',
  cache: '本地缓存',
};

/**
 * 把动态索引的工作结果写进导出报告：用了哪个版本、Mojang 是否更新、
 * 哪些贴图路径被原版数据修正、哪些自定义贴图没有原版对应。
 */
function reportBedrockVanilla(
  addIssue: AddIssue,
  context: BedrockVanillaExportContext | undefined,
  resolutions: ReadonlyMap<string, BedrockTextureResolution>,
  selectedPaths: ReadonlySet<string>,
): void {
  if (!context) return;
  const index = context.index;
  if (!index) {
    addIssue({
      severity: 'warning',
      code: 'bedrock.vanilla-unavailable',
      message: context.error
        ? `未能获取基岩版原版索引（${context.error}），本次使用内置命名表转换；联网后重新导出即可自动更新`
        : '本次未启用基岩版原版索引（离线或无缓存），使用内置命名表转换；联网后重新导出即可自动更新',
    });
    return;
  }

  const sourceLabel = BEDROCK_INDEX_SOURCE_LABELS[context.source ?? index.source] ?? index.source;
  addIssue({
    severity: 'info',
    code: 'bedrock.vanilla-index',
    message: `基岩版原版索引 ${index.version}（${sourceLabel}）：${index.stats.terrainKeys} 个方块键 / ${index.stats.itemKeys} 个物品键 / ${index.stats.textureFiles} 个贴图`,
  });

  if (context.updated) {
    const diff = context.diff;
    const addedKeys = (diff?.addedTerrainKeys.length ?? 0) + (diff?.addedItemKeys.length ?? 0);
    const addedFiles = diff?.addedFiles.length ?? 0;
    const changedFlipbooks = (diff?.addedFlipbooks.length ?? 0) + (diff?.changedFlipbooks.length ?? 0);
    const examples = [...(diff?.addedTerrainKeys ?? []), ...(diff?.addedItemKeys ?? [])].slice(0, 6);
    const from = context.previousVersion ? `${context.previousVersion} → ${index.version}` : index.version;
    addIssue({
      severity: 'info',
      code: 'bedrock.vanilla-updated',
      message: `检测到 Mojang 基岩版原版内容更新（${from}）：新增 ${addedKeys} 个索引键${examples.length > 0 ? `（如 ${examples.join('、')}）` : ''}、${addedFiles} 个贴图、${changedFlipbooks} 个翻页条目；本次导出已按新索引转码`,
    });
  }

  const values = [...resolutions.entries()]
    .filter(([sourcePath]) => selectedPaths.has(sourcePath))
    .map(([, entry]) => entry);
  const remapped = values.filter((entry) => entry.matched && entry.outputPath !== entry.originalOutputPath);
  if (remapped.length > 0) {
    const examples = remapped.slice(0, 12).map((entry) => {
      const from = entry.originalOutputPath.replace(/^textures\//i, '').replace(/\.png$/i, '');
      return `${from} → ${entry.texturePath.replace(/^textures\//i, '')}`;
    });
    addIssue({
      severity: 'info',
      code: 'bedrock.texture-remapped',
      message: `按原版索引修正 ${remapped.length} 个贴图路径：${examples.join('、')}${remapped.length > 12 ? ' …' : ''}`,
    });
  }

  const unmatched = values.filter((entry) => !entry.matched);
  if (unmatched.length > 0) {
    const examples = unmatched.slice(0, 12).map((entry) => entry.texturePath.replace(/^textures\//i, ''));
    addIssue({
      severity: 'info',
      code: 'bedrock.texture-unmatched',
      message: `${unmatched.length} 个贴图未在原版索引的键/路径中找到（可能是自定义贴图，或原版索引尚未收录）：${examples.join('、')}${unmatched.length > 12 ? ' …' : ''}`,
    });
  }
}

async function buildPlan(
  store: ProjectStore,
  target: ExportTarget,
  mode: ExportMode,
  versions: VersionData,
  options: PlanOptions,
): Promise<ExportPlan> {
  const { issues, addIssue } = createIssueCollector();
  const files = store.listFiles();
  const fileSet = new Set(files.map((file) => file.path));
  const edition = target.edition;
  const context: PathMapContext = { edition, versionId: target.version, versions };
  const bedrockVanilla = edition === 'bedrock' ? options.exportContext?.bedrockVanilla : undefined;
  const vanillaIndex = bedrockVanilla?.index ?? null;
  // 调用方显式带了“动态索引上下文”却拿不到索引（离线/首次运行）时，对
  // minecraft 命名空间不写图集键：原版键可能是多路径变体数组，离线无法判断，
  // 写了会把 stone 的花岗岩/闪长岩/安山岩一起覆盖。
  const strictVanillaKeys = Boolean(bedrockVanilla);
  const textureResolutions = new Map<string, BedrockTextureResolution>();
  const dropped: string[] = [];
  const skipped: string[] = [];

  if (edition === 'java' && !versions.java.some((version) => version.id === target.version)) {
    addIssue({
      severity: 'error',
      code: 'version.unknown',
      message: `版本数据中没有 Java ${target.version}，pack_format 将使用近似版本`,
    });
  }
  if (edition === 'bedrock' && !versions.bedrock.some((version) => version.id === target.version)) {
    addIssue({
      severity: 'error',
      code: 'version.unknown',
      message: `版本数据中没有基岩版 ${target.version}，manifest 将使用近似版本`,
    });
  }

  const referenceManifest = await store.loadReferenceManifest();
  const referencePaths = new Set((referenceManifest?.files ?? []).map((file) => file.path));
  const referenceHashes = new Map<string, string>(
    (referenceManifest?.files ?? []).map((file) => [file.path, file.hash] as const),
  );
  const snapshotManifest = mode === 'incremental' && options.snapshotBaselineId !== null
    ? await store.loadSnapshotManifest()
    : null;
  const baselineSnapshot = options.snapshotBaselineId
    ? snapshotManifest?.snapshots.find((snapshot) => snapshot.id === options.snapshotBaselineId)
    : snapshotManifest?.snapshots.at(-1);
  if (mode === 'incremental' && options.snapshotBaselineId && !baselineSnapshot) {
    throw new Error('增量导出的基准快照已不存在，请重新导出');
  }
  const snapshotHashes = baselineSnapshot
    ? new Map(baselineSnapshot.files.map((file) => [file.path, file.hash] as const))
    : null;
  const progress = store.config.progress ?? {};

  const report = (done: number, total: number, message: string): void => {
    options.onProgress?.({ done, total, message });
  };

  // 1.12.2 coverage warnings are capped so a pack with hundreds of custom
  // textures does not flood the validation panel.
  const LEGACY_WARNING_LIMIT = 40;
  let legacyWarningCount = 0;
  const legacyTarget = edition === 'java' && isLegacyJavaTarget(versions, target.version);
  const reportLegacyUnmapped: LegacyUnmappedReporter = (filePath, name, reason) => {
    if (!legacyTarget) return;
    legacyWarningCount += 1;
    if (legacyWarningCount > LEGACY_WARNING_LIMIT) return;
    addIssue({
      severity: 'warning',
      code: 'legacy.unmapped-name',
      path: filePath,
      message: `旧版资源名未覆盖：${name}${reason ? `（${reason}）` : ''}；已按原文件名导出`,
    });
  };

  let candidates: Candidate[] = [];
  for (let index = 0; index < files.length; index++) {    const file = files[index]!;
    if (options.onProgress && (index % 8 === 0 || index === files.length - 1)) {
      report(index + 1, files.length, `正在整理 ${file.path}`);
    }

    try {
      assertSafeRelativePath(file.path);
    } catch (error) {
      addIssue({
        severity: 'error',
        code: 'path.illegal-character',
        path: file.path,
        message: `源路径非法：${errorMessage(error)}`,
      });
    }

    if (isGeneratedSource(file.path, edition)) continue;
    const mapped = mapExportPath(file.path, context);

    if (mapped.dropped) {
      // Animation metadata is converted into flipbook_textures.json, not lost;
      // only models/blockstates belong in the reported drop list (D9).
      if (!file.path.endsWith('.mcmeta')) dropped.push(file.path);
      continue;
    }
    if (edition === 'bedrock' && file.path === 'pack.png' && fileSet.has('pack_icon.png')) {
      // An explicit Bedrock icon wins over the Java pack icon.
      continue;
    }
    if (edition === 'bedrock' && isSkippedBedrockResource(file.path)) {
      skipped.push(file.path);
      continue;
    }
    if (legacyTarget && mapped.legacyUnmappedName) {
      reportLegacyUnmapped(file.path, mapped.legacyUnmappedName, mapped.legacyUnmappedReason);
    }

    try {
      assertSafeRelativePath(mapped.path);
    } catch (error) {
      addIssue({
        severity: 'error',
        code: 'path.illegal-character',
        path: file.path,
        message: `导出路径非法（${mapped.path}）：${errorMessage(error)}`,
      });
      continue;
    }

    if (edition === 'bedrock') {
      // A Bedrock pack must not carry Java-only folders (`assets/...`,
      // OptiFine) or non-image files inside `textures/` (e.g. a stray .rar).
      // Such files are ignored at best and can make the whole texture atlas
      // fail at worst, so only Bedrock-consumable paths are packed.
      const output = mapped.path.replace(/\\/g, '/');
      const supported =
        output === 'manifest.json' ||
        output === 'pack_icon.png' ||
        output.startsWith('textures/') ||
        output.startsWith('texts/');
      const imageLike =
        !output.startsWith('textures/') ||
        /\.(?:png|tga|json)$/i.test(output) ||
        output === 'textures/flipbook_textures.json';
      if (!supported || !imageLike) {
        skipped.push(file.path);
        continue;
      }
    }

    let outputPath = mapped.path;
    if (edition === 'bedrock' && /^textures\/(blocks|items)\/.+\.png$/i.test(outputPath)) {
      const resolution = resolveBedrockTexture(file.path, outputPath, vanillaIndex);
      textureResolutions.set(file.path, resolution);
      outputPath = resolution.outputPath;
      try {
        assertSafeRelativePath(outputPath);
      } catch (error) {
        addIssue({
          severity: 'error',
          code: 'path.illegal-character',
          path: file.path,
          message: `原版索引修正后的路径非法（${outputPath}）：${errorMessage(error)}`,
        });
        continue;
      }
    }
    candidates.push({ file, outputPath });
  }

  // 动态索引可能把两个 Java 名修正到同一个基岩路径（granite 与 stone_granite）。
  // 保留“原路径本来就是该基岩路径”的文件，其余降级为 warning，避免整个导出被
  // path.duplicate 硬阻断。
  if (edition === 'bedrock' && vanillaIndex) {
    const groupsByOutput = new Map<string, Candidate[]>();
    for (const candidate of candidates) {
      if (!/\.png$/i.test(candidate.outputPath)) continue;
      const key = candidate.outputPath.toLowerCase();
      const group = groupsByOutput.get(key);
      if (group) group.push(candidate);
      else groupsByOutput.set(key, [candidate]);
    }
    const removed = new Set<Candidate>();
    for (const [outputPath, group] of groupsByOutput) {
      if (group.length < 2) continue;
      const canonical =
        group.find(
          (candidate) => textureResolutions.get(candidate.file.path)?.originalOutputPath === candidate.outputPath,
        ) ??
        group.find((candidate) => textureResolutions.get(candidate.file.path)?.matched) ??
        group[0]!;
      for (const candidate of group) {
        if (candidate !== canonical) removed.add(candidate);
      }
      addIssue({
        severity: 'warning',
        code: 'bedrock.texture-collision',
        path: outputPath,
        message: `多个源贴图映射到同一基岩路径，已保留 ${canonical.file.path}：${group
          .map((candidate) => candidate.file.path)
          .join('、')}`,
      });
    }
    if (removed.size > 0) candidates = candidates.filter((candidate) => !removed.has(candidate));
  }

  // Duplicate / case-insensitive output paths.
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = candidate.outputPath.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(candidate);
    else groups.set(key, [candidate]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const distinctOutputs = new Set(group.map((candidate) => candidate.outputPath));
    const sourceList = group.map((candidate) => candidate.file.path).join('、');
    if (distinctOutputs.size > 1) {
      addIssue({
        severity: 'error',
        code: 'path.case-conflict',
        path: group[0]!.outputPath,
        message: `以下文件映射到仅大小写不同的同一路径：${sourceList}`,
      });
    } else {
      addIssue({
        severity: 'error',
        code: 'path.duplicate',
        path: group[0]!.outputPath,
        message: `多个文件映射到同一导出路径：${sourceList}`,
      });
    }
    if (legacyTarget) {
      // 1.13 flattening merged several block families (oak_log/oak_wood ⇄
      // log_oak); make the collision explicit instead of silently overwriting
      // one of the sources while packing.
      addIssue({
        severity: 'warning',
        code: 'legacy.name-collision',
        path: group[0]!.outputPath,
        message: `多个现代资源映射到同一 1.12.2 名称 ${group[0]!.outputPath}：${sourceList}`,
      });
    }
  }

  // Incremental selection: progress marks + hash comparison against the latest
  // snapshot and (when imported) the vanilla reference manifest.
  const selected: PlannedFile[] = [];
  const autoIncluded: string[] = [];
  for (const candidate of candidates) {
    const { file } = candidate;
    const marked = progress[file.path]?.state === 'modified' || progress[file.path]?.state === 'finished';
    let include = mode === 'full' || marked;
    let auto = false;

    if (!include) {
      if (snapshotHashes) {
        const previous = snapshotHashes.get(file.path);
        if (!previous || previous !== file.hash) {
          include = true;
          auto = true;
        }
      }
      if (!include) {
        const baseline = referenceHashes.get(file.path);
        if (baseline && baseline !== file.hash) {
          include = true;
          auto = true;
        }
      }
    }

    // Pack icons are metadata, not painted assets: always carry them along.
    if (isIconPath(file.path, edition)) include = true;

    if (include) selected.push(candidate);
    if (auto) autoIncluded.push(file.path);
  }

  // Load/convert language content for a real export. Validation skips this.
  if (options.includeData) {
    for (let index = 0; index < selected.length; index++) {
      const entry = selected[index]!;
      let data = await store.readFile(entry.file.path);
      if (isLangAssetPath(entry.file.path)) {
        try {
          data = convertLangBytes(entry.file.path, entry.outputPath, data);
        } catch (error) {
          addIssue({
            severity: 'error',
            code: 'lang.convert-failed',
            path: entry.file.path,
            message: `语言文件格式转换失败：${errorMessage(error)}`,
          });
        }
      } else if (edition === 'java' && isLegacyJavaTarget(versions, target.version)) {
        // 1.12.2 needs model/blockstate JSON references converted as well; the
        // file names themselves were already renamed by `mapExportPath`.
        if (/^assets\/[^/]+\/models\/.+\.json$/i.test(entry.file.path)) {
          data = rewriteLegacyModelJson(data);
        } else if (/^assets\/[^/]+\/blockstates\/.+\.json$/i.test(entry.file.path)) {
          data = rewriteLegacyBlockstateJson(data);
        }
      }
      entry.data = data;
      if (index % 16 === 0 || index === selected.length - 1) {
        report(index + 1, selected.length, `正在读取 ${entry.file.path}`);
      }
    }
  }

  // Texture dimension checks (PNG IHDR only).
  for (const entry of selected) {
    if (!/\.png$/i.test(entry.file.path)) continue;
    let size = entry.data ? readPngSize(entry.data) : null;
    if (!size) {
      try {
        size = await readPngSizeFromFile(resolveWithin(store.sourceRoot, entry.file.path));
      } catch {
        size = null;
      }
    }
    if (!size) {
      addIssue({
        severity: 'warning',
        code: 'texture.size-unknown',
        path: entry.file.path,
        message: '无法读取 PNG 尺寸（文件可能不是有效 PNG），已跳过尺寸校验',
      });
      continue;
    }
    if (!isPowerOfTwo(size.width) || !isPowerOfTwo(size.height)) {
      addIssue({
        severity: 'warning',
        code: 'texture.non-power-of-two',
        path: entry.file.path,
        message: `贴图尺寸 ${size.width}×${size.height} 不是 2 的幂`,
      });
    }
  }

  if (edition === 'java') {
    const version = versions.java.find((entry) => entry.id === target.version) ?? nearestJavaVersion(versions, target.version);
    await validateJavaTargetAssets(store, files, fileSet, referencePaths, [version?.packFormat ?? store.packFormat, version?.packFormatMinor ?? 0], addIssue);
    if (legacyTarget) {
      await collectLegacyUnmappedWarnings(store, files, reportLegacyUnmapped);
      if (legacyWarningCount > LEGACY_WARNING_LIMIT) {
        addIssue({
          severity: 'info',
          code: 'legacy.unmapped-summary',
          message: `另有 ${legacyWarningCount - LEGACY_WARNING_LIMIT} 个旧版资源名未覆盖，已截断显示`,
        });
      }
    }
  }

  const generated: GeneratedEntry[] = [];
  if (edition === 'java') {
    generated.push(buildJavaMcmeta(store, versions, target.version));
    // Generated definitions must not collide with files the archive already
    // contains (incremental export may omit some project files, but an
    // author-provided items file is still authoritative).
    const occupiedPaths = new Set(selected.map((entry) => entry.outputPath.toLowerCase()));
    const selectedSourcePaths = new Set(selected.map((entry) => entry.file.path));
    generated.push(
      ...(await buildJavaItemModelDefinitions(
        store,
        files,
        selectedSourcePaths,
        versions,
        target.version,
        occupiedPaths,
        addIssue,
      )),
    );
  } else {
    generated.push(buildBedrockManifest(store, versions, target.version));
    // Texture registries may only reference files that are actually packed:
    // pass the selection (not every project file) so incremental archives never
    // gain entries for omitted PNGs.
    const selectedFiles = selected.map((entry) => entry.file);
    const terrain = await buildBedrockTerrain(
      store,
      selectedFiles,
      fileSet,
      context,
      addIssue,
      textureResolutions,
      vanillaIndex,
      strictVanillaKeys,
    );
    if (terrain.entry) generated.push(terrain.entry);
    const itemTexture = await buildBedrockItemTexture(
      store,
      selectedFiles,
      fileSet,
      context,
      addIssue,
      textureResolutions,
      vanillaIndex,
      strictVanillaKeys,
    );
    if (itemTexture.entry) generated.push(itemTexture.entry);
    const flipbook = await buildBedrockFlipbook(
      store,
      selectedFiles,
      fileSet,
      terrain.keys,
      context,
      addIssue,
      textureResolutions,
      vanillaIndex,
      strictVanillaKeys,
    );
    if (flipbook) generated.push(flipbook);
    reportBedrockVanilla(
      addIssue,
      bedrockVanilla,
      textureResolutions,
      new Set(selected.map((entry) => entry.file.path)),
    );
  }

  if (dropped.length > 0) {
    addIssue({
      severity: 'info',
      code: 'export.dropped',
      message: `基岩版导出自动丢弃 ${dropped.length} 个 Java 模型/blockstate 文件（D9），动画元数据已转换为 flipbook_textures.json`,
    });
  }
  if (skipped.length > 0) {
    addIssue({
      severity: 'info',
      code: 'export.skipped',
      message: `跳过 ${skipped.length} 个不进入基岩版包的 Java 资源（声音/实体/字体/Java 专有目录或非图片文件等）：${skipped.slice(0, 12).join('、')}${skipped.length > 12 ? ' …' : ''}`,
    });
  }
  if (mode === 'incremental' && autoIncluded.length > 0) {
    addIssue({
      severity: 'info',
      code: 'export.auto-included',
      message: `哈希核对后自动补入 ${autoIncluded.length} 个未标记的已修改文件`,
    });
  }
  if (selected.length === 0) {
    addIssue({
      severity: 'warning',
      code: 'export.empty',
      message: '本次导出没有可打包的源文件（增量模式下请先标记已修改文件）',
    });
  }

  return {
    target,
    mode,
    issues,
    dropped,
    skipped,
    autoIncluded,
    selected,
    generated,
    counts: { included: selected.length, total: candidates.length },
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validates one or more export targets without writing an archive. Counts follow
 * the first target (the IPC layer normally runs one target per export).
 *
 * `resolveStore` 让工作模式切换后的导出按目标模式选 store：基岩 store 只允许
 * bedrock 目标，Java store 仍走 `buildPlan` 的转换计划。调用方首次解析另一个
 * 模式的工作目录时可能触发实际转换（不是导出归档）。
 */
export async function validateExport(
  store: ProjectStore,
  targets: ExportTarget[],
  mode: ExportMode,
  versions: VersionData,
  exportContext?: ExportContext,
  resolveStore?: (target: ExportTarget) => ProjectStore | undefined,
): Promise<ExportValidation> {
  if (!targets || targets.length === 0) {
    const issues: ValidationIssue[] = [
      { severity: 'error', code: 'export.no-target', message: '未选择导出目标' },
    ];
    return { issues, dropped: [], skipped: [], autoIncluded: [], canExport: false, counts: { included: 0, total: 0 } };
  }

  const { issues, addIssue } = createIssueCollector();
  const plans: ExportPlan[] = [];
  const counts = { included: 0, total: 0 };
  // 同一个基岩包被多个目标引用时只统计一次。
  const countedDirectRoots = new Set<string>();

  for (const target of targets) {
    const targetStore = resolveStore?.(target) ?? store;
    // 基岩工作模式：项目根就是基岩包，校验与直接打包保持一致（不做 Java→基岩转换）。
    if (targetStore.workMode === 'bedrock') {
      if (target.edition !== 'bedrock') {
        addIssue({
          severity: 'error',
          code: 'export.work-mode-java',
          message: '基岩工作模式不能导出 Java 包，请先切换回 Java 工作模式',
        });
        continue;
      }
      const rootKey = path.resolve(targetStore.root);
      if (compareVersionIds(target.version, '1.21.120') < 0 && await hasBedrockPbr(targetStore)) {
        addIssue({ severity: 'error', code: 'bedrock.pbr-version', message: 'Vibrant Visuals 材质包需要基岩版 1.21.120 或更高版本' });
      }
      if (!countedDirectRoots.has(rootKey)) {
        countedDirectRoots.add(rootKey);
        const count = targetStore.listFiles().length;
        counts.included += count;
        counts.total += count;
        await validateNativeBedrockAnimations(targetStore, addIssue);
      }
      continue;
    }

    const plan = await buildPlan(targetStore, target, mode, versions, { includeData: false, exportContext });
    plans.push(plan);
    for (const issue of plan.issues) addIssue(targets.length > 1 ? {
      ...issue, message: `[${target.edition === 'java' ? 'Java' : '基岩版'} ${target.version}] ${issue.message}`,
    } : issue);
  }

  return {
    issues,
    dropped: uniqueStrings(plans.flatMap((plan) => plan.dropped)),
    skipped: uniqueStrings(plans.flatMap((plan) => plan.skipped)),
    autoIncluded: uniqueStrings(plans.flatMap((plan) => plan.autoIncluded)),
    canExport: !issues.some((issue) => issue.severity === 'error'),
    // Multi-version exports validate several targets at once; showing the sum
    // matches the "N files will be packed" summary across all archives.
    counts: plans.reduce(
      (sum, plan) => ({
        included: sum.included + plan.counts.included,
        total: sum.total + plan.counts.total,
      }),
      counts,
    ),
  };
}

/**
 * Builds and writes the optional human-readable change report (§ export).
 *
 * The baseline is the project's latest snapshot manifest; without a snapshot
 * every project file counts as newly added. When the export dialog captures the
 * change set before its auto snapshot, `baseline` overrides the manifest lookup.
 * Identical content already present in the folder is reused so exporting several
 * targets into one directory writes a single TXT instead of one per archive.
 */
async function writeChangeReport(
  store: ProjectStore,
  dir: string,
  baseline?: ChangeReportBaseline,
): Promise<string> {
  const manifest = await store.loadSnapshotManifest();
  const latest =
    manifest.snapshots.length > 0 ? manifest.snapshots[manifest.snapshots.length - 1]! : null;
  const current = store.listFiles().filter((file) => isChangeReportPath(file.path));
  const changes = baseline
    ? {
        added: [...new Set(baseline.added.filter(isChangeReportPath))].sort(),
        modified: [...new Set(baseline.modified.filter(isChangeReportPath))].sort(),
      }
    : compareProjectFiles(current, latest?.files ?? null);
  const content = buildChangeReport({
    projectName: store.config.name,
    packVersion: store.config.packVersion,
    updatedAt: store.config.updatedAt,
    added: changes.added,
    modified: changes.modified,
    displayNames: await resolveChangeReportNames(store, [...changes.added, ...changes.modified]),
  });

  await ensureDir(dir);
  const base = buildChangeReportFileName(
    store.config.name,
    store.config.packVersion,
    store.config.updatedAt,
  );
  const prefix = base.replace(/\.txt$/i, '');

  // Same project state exported twice into the same folder → reuse the existing
  // identical report ("相同内容只写一次").
  try {
    const names = await fs.readdir(dir);
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.txt')) continue;
      if (!name.startsWith(prefix)) continue;
      const candidate = path.join(dir, name);
      try {
        if ((await fs.readFile(candidate, 'utf8')) === content) return candidate;
      } catch {
        // Unreadable candidate: fall through and write a new file.
      }
    }
  } catch {
    // Folder listing failed (permissions / race): a new report is still useful.
  }

  for (let index = 0; index < 1000; index += 1) {
    const candidate = path.join(dir, withReportNameSuffix(base, index));
    try {
      await fs.access(candidate);
      continue;
    } catch {
      await writeFileAtomic(candidate, content);
      return candidate;
    }
  }
  throw new Error('无法为变更说明生成唯一文件名');
}

/** Runs the report step without letting a failure break the archive export. */
async function tryWriteChangeReport(
  store: ProjectStore,
  dir: string,
  baseline?: ChangeReportBaseline,
): Promise<{ changeReportPath: string | null; changeReportError?: string }> {
  try {
    return { changeReportPath: await writeChangeReport(store, dir, baseline) };
  } catch (error) {
    return { changeReportPath: null, changeReportError: errorMessage(error) };
  }
}

/** 把导出计划里的警告/错误文本压平成用户可读的提示（info 级忽略）。 */
function planWarnings(plan: ExportPlan): string[] {
  const warnings: string[] = [];
  for (const issue of plan.issues) {
    if (issue.severity === 'info') continue;
    warnings.push(issue.path ? `${issue.message}（${issue.path}）` : issue.message);
  }
  return warnings;
}

/** 工作目录转换记录里的文件清单保持稳定顺序（source → target → action）。 */
function sortConversionFiles(files: WorkModeConversionFile[]): WorkModeConversionFile[] {
  return [...files].sort((a, b) => {
    const sourceA = a.source ?? '';
    const sourceB = b.source ?? '';
    if (sourceA !== sourceB) return sourceA < sourceB ? -1 : 1;
    const targetA = a.target ?? '';
    const targetB = b.target ?? '';
    if (targetA !== targetB) return targetA < targetB ? -1 : 1;
    if (a.action !== b.action) return a.action < b.action ? -1 : 1;
    const reasonA = a.reason ?? '';
    const reasonB = b.reason ?? '';
    return reasonA === reasonB ? 0 : reasonA < reasonB ? -1 : 1;
  });
}

/** materializeExportToFolder 的落盘结果（供工作目录转换记录使用）。 */
export interface MaterializeExportResult {
  warnings: string[];
  files: WorkModeConversionFile[];
  fileCount: number;
  bytes: number;
}

/**
 * 把一次导出「落盘」到文件夹，而不是打包成 ZIP。
 *
 * 工作模式工作目录用它生成另一个版本的完整项目：
 *  - `plan.generated`（pack.mcmeta / manifest.json / 图集 …）直接按路径写出；
 *  - `plan.selected`（已转换内容的贴图 / 语言 / 模型）按 `outputPath` 写出。
 *
 * 路径必须通过 `assertSafeRelativePath`，且解析后位于 `outputDir` 内。
 * 返回值除 warning 文本外，还给出实际写出的文件清单 / 数量 / 字节数。
 */
export async function materializeExportToFolder(
  store: ProjectStore,
  target: ExportTarget,
  versions: VersionData,
  outputDir: string,
  exportContext?: ExportContext,
): Promise<MaterializeExportResult> {
  const root = path.resolve(outputDir);
  await ensureDir(root);
  const plan = await buildPlan(store, target, 'full', versions, {
    includeData: true,
    exportContext,
  });

  const written = new Set<string>();
  const files: WorkModeConversionFile[] = [];
  let fileCount = 0;
  let bytes = 0;
  const writeEntry = async (
    relativePath: string,
    data: Uint8Array,
    record: WorkModeConversionFile,
  ): Promise<void> => {
    const safe = assertSafeRelativePath(relativePath);
    // 同一路径生成文件与源文件冲突时，生成文件（manifest / 图集）优先。
    const key = safe.toLowerCase();
    if (written.has(key)) return;
    written.add(key);
    const absolute = resolveWithin(root, safe);
    await ensureDir(path.dirname(absolute));
    await writeFileAtomic(absolute, data);
    fileCount += 1;
    bytes += data.byteLength;
    files.push({ ...record, target: safe });
  };

  for (const generated of plan.generated) {
    await writeEntry(generated.path, generated.data, {
      source: null,
      target: generated.path,
      action: 'generated',
    });
  }
  for (const entry of plan.selected) {
    const data = entry.data ?? (await store.readFile(entry.file.path));
    const source = entry.file.path.replace(/\\/g, '/');
    const output = entry.outputPath.replace(/\\/g, '/');
    await writeEntry(entry.outputPath, data, {
      source: entry.file.path,
      target: entry.outputPath,
      action: entry.data || source !== output ? 'converted' : 'copied',
    });
  }
  for (const dropped of plan.dropped) {
    files.push({
      source: dropped,
      target: null,
      action: 'dropped',
      reason: '目标版本不支持，已丢弃',
    });
  }
  for (const skipped of plan.skipped) {
    files.push({
      source: skipped,
      target: null,
      action: 'skipped',
      reason: '目标版本不支持，已跳过',
    });
  }

  const warnings = planWarnings(plan);
  for (const dropped of plan.dropped) {
    warnings.push(`已丢弃（目标版本不支持）：${dropped}`);
  }
  for (const skipped of plan.skipped) {
    warnings.push(`已跳过（目标版本不支持）：${skipped}`);
  }
  return { warnings, files: sortConversionFiles(files), fileCount, bytes };
}

/**
 * 直接打包当前项目根（基岩工作模式下项目根已经是基岩包）。
 *
 * 不再做 Java→基岩转换：`store.listFiles()` 已排除 `.linghue`，所有文件按原
 * 路径进入 ZIP（`manifest.json` / `textures` / `texts` …），并以原子写落盘。
 */
export async function runDirectPackExport(
  store: ProjectStore,
  outputPath: string,
  includeChangeReport?: boolean,
  baseline?: ChangeReportBaseline,
  /**
   * Optional `manifest.json` bytes used instead of the file on disk. The
   * derived Bedrock work dir keeps its conversion-time manifest, but an export
   * for another target version must write the version selected in the dialog.
   */
  manifestOverride?: Uint8Array,
): Promise<ExportResult> {
  if (!outputPath) throw new Error('未指定导出路径');
  const { issues, addIssue } = createIssueCollector();
  if (store.workMode === 'bedrock') await validateNativeBedrockAnimations(store, addIssue);
  const entries: Array<{ path: string; data: Uint8Array; sourcePath: string }> = [];
  for (const file of store.listFiles()) {
    assertSafeRelativePath(file.path);
    entries.push({
      path: file.path,
      data:
        file.path === 'manifest.json' && manifestOverride
          ? manifestOverride
          : await store.readFile(file.path),
      sourcePath: file.path,
    });
  }
  const archive = packZip(entries.map((entry) => ({ path: entry.path, data: entry.data })));
  await writeFileAtomic(outputPath, archive);

  let changeReportPath: string | null = null;
  let changeReportError: string | undefined;
  if (includeChangeReport) {
    const report = await tryWriteChangeReport(store, path.dirname(outputPath), baseline);
    changeReportPath = report.changeReportPath;
    changeReportError = report.changeReportError;
  }

  const configuredVersion =
    store.config.settings.exportTargets.find((entry) => entry.edition === store.workMode)?.version ?? '';
  return {
    target: { edition: store.workMode, version: configuredVersion },
    outputPath,
    fileCount: entries.length,
    bytes: archive.byteLength,
    // 项目根本身就是目标格式：没有转换、没有丢弃。
    issues,
    dropped: [],
    skipped: [],
    autoIncluded: [],
    files: entries.map((entry) => ({
      path: entry.path,
      sourcePath: entry.sourcePath,
      size: entry.data.byteLength,
    })),
    changeReportPath,
    changeReportError,
  };
}

/**
 * Builds and writes one export archive for exactly one target (§4.8). Java uses
 * a `.zip`, Bedrock a `.mcpack` (both are ZIP containers). The output path is
 * provided by the IPC save dialog and is written atomically.
 */
export async function runExport(
  store: ProjectStore,
  request: ExportRequest,
  versions: VersionData,
  onProgress?: (progress: ExportProgress) => void,
  exportContext?: ExportContext,
): Promise<ExportResult> {
  if (!request.outputPath) throw new Error('未指定导出路径');
  if (store.workMode === 'bedrock') {
    // 基岩工作模式下项目根就是基岩包：直接打包，不再做 Java→基岩转换。
    if (request.target.edition !== 'bedrock') {
      throw new Error('基岩工作模式不能导出 Java 包，请先切换回 Java 工作模式');
    }
    const fileCount = store.listFiles().length;
    const pbr = await hasBedrockPbr(store);
    if (pbr && compareVersionIds(request.target.version, '1.21.120') < 0) {
      throw new Error('Vibrant Visuals 材质包需要基岩版 1.21.120 或更高版本');
    }
    onProgress?.({ done: 0, total: fileCount, message: `正在打包基岩资源包（${fileCount} 个文件）…` });
    // 派生工作目录的 manifest 是转换时生成的；本次导出目标版本可能不同，
    // 只在内存里替换 manifest，不修改工作目录文件。
    const manifestOverride = store.config.modePairPath
      ? buildBedrockManifest(store, versions, request.target.version, pbr).data
      : undefined;
    const result = await runDirectPackExport(
      store,
      request.outputPath,
      request.includeChangeReport,
      request.changeReportBaseline,
      manifestOverride,
    );
    result.target = request.target;
    onProgress?.({ done: result.fileCount, total: result.fileCount, message: '导出完成' });
    return result;
  }
  const mode = request.mode ?? store.config.settings.exportMode ?? 'full';
  const plan = await buildPlan(store, request.target, mode, versions, {
    snapshotBaselineId: request.snapshotBaselineId,
    includeData: true,
    onProgress,
    exportContext,
  });

  // Model/blockstate reference issues are surfaced in the report but do not
  // prevent writing a pack: Minecraft tolerates missing references and the UI
  // offers "仍要导出" anyway. Structural problems (paths, versions, language
  // conversion) still block unless `force` is set.
  const blockingErrors = plan.issues.filter(
    (issue) =>
      issue.severity === 'error' &&
      !issue.code.startsWith('model.') &&
      !issue.code.startsWith('blockstate.'),
  );
  if (blockingErrors.length > 0 && !request.force) {
    throw new Error(`导出校验未通过（${blockingErrors.length} 项错误）：${blockingErrors[0]!.message}`);
  }

  const entries: Array<{ path: string; data: Uint8Array; sourcePath: string }> = [];
  for (const generated of plan.generated) {
    entries.push({ path: generated.path, data: generated.data, sourcePath: '(generated)' });
  }
  for (const file of plan.selected) {
    const data = file.data ?? (await store.readFile(file.file.path));
    entries.push({ path: file.outputPath, data, sourcePath: file.file.path });
  }

  const seen = new Set<string>();
  for (const entry of entries) {
    try {
      assertSafeRelativePath(entry.path);
    } catch (error) {
      throw new Error(`导出路径非法：${entry.path}（${errorMessage(error)}）`);
    }
    if (seen.has(entry.path)) throw new Error(`导出路径重复：${entry.path}`);
    seen.add(entry.path);
  }

  onProgress?.({ done: 0, total: entries.length, message: `正在写入导出包（${entries.length} 个文件）…` });
  const archive = packZip(entries);
  await writeFileAtomic(request.outputPath, archive);
  onProgress?.({ done: entries.length, total: entries.length, message: '导出完成' });

  let changeReportPath: string | null = null;
  let changeReportError: string | undefined;
  if (request.includeChangeReport) {
    const report = await tryWriteChangeReport(store, path.dirname(request.outputPath), request.changeReportBaseline);
    changeReportPath = report.changeReportPath;
    changeReportError = report.changeReportError;
  }

  return {
    target: request.target,
    outputPath: request.outputPath,
    fileCount: entries.length,
    bytes: archive.byteLength,
    issues: plan.issues,
    dropped: plan.dropped,
    skipped: plan.skipped,
    autoIncluded: plan.autoIncluded,
    files: entries.map((entry) => ({
      path: entry.path,
      sourcePath: entry.sourcePath,
      size: entry.data.byteLength,
    })),
    changeReportPath,
    changeReportError,
  };
}

function safeFileName(value: string): string {
  return value
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
}

/** File extension used by the export archive for a target edition. */
export function exportArchiveExtension(edition: Edition): 'zip' | 'mcpack' {
  return edition === 'bedrock' ? 'mcpack' : 'zip';
}

/** Picks a non-existing `<prefix>-<edition>-<version>[-n].<zip|mcpack>` path. */
async function uniqueOutputPath(
  dir: string,
  prefix: string,
  packVersion: string,
  target: ExportTarget,
): Promise<string> {
  const base = `${safeFileName(prefix) || 'LingHue'}-${safeFileName(packVersion) || 'v1.0'}-${target.edition}-${safeFileName(target.version) || 'version'}`;
  const extension = exportArchiveExtension(target.edition);
  for (let index = 0; index < 1000; index++) {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const candidate = path.join(dir, `${base}${suffix}.${extension}`);
    try {
      await fs.access(candidate);
      continue;
    } catch {
      return candidate;
    }
  }
  throw new Error(`无法为 ${target.edition} ${target.version} 生成唯一文件名`);
}

/**
 * Multi-version ("batch") export: writes one archive per selected target into
 * the same folder in a single operation (Java `.zip`, Bedrock `.mcpack`). Every
 * target goes through the normal `runExport` pipeline, so validation,
 * incremental rules and generated pack.mcmeta / manifest files are identical to
 * a single export.
 */
export async function runBatchExport(
  store: ProjectStore,
  request: BatchExportRequest,
  versions: VersionData,
  onProgress?: (target: ExportTarget, progress: ExportProgress) => void,
  exportContext?: ExportContext,
  resolveStore?: (target: ExportTarget) => ProjectStore | undefined,
): Promise<BatchExportResult> {
  if (!request.outputDir || !request.outputDir.trim()) throw new Error('未指定多版本导出文件夹');
  const targets = request.targets.filter(
    (target, index, list) =>
      list.findIndex((item) => item.edition === target.edition && item.version === target.version) === index,
  );
  if (targets.length === 0) throw new Error('请至少选择一个导出目标');

  const outputDir = path.resolve(request.outputDir);
  await ensureDir(outputDir);
  // 文件名始终按主项目名称 / 包版本生成；目标模式 store 只决定打包内容，
  // 避免工作目录里较旧的 config 让同一批导出出现不同的文件名。
  const prefix = request.namePrefix?.trim() || store.config.name || 'LingHue';
  const packVersion = store.config.packVersion;
  const results: ExportResult[] = [];
  const failures: BatchExportResult['failures'] = [];

  for (const target of targets) {
    try {
      const targetStore = resolveStore?.(target) ?? store;
      const outputPath = await uniqueOutputPath(outputDir, prefix, packVersion, target);
      const result = await runExport(
        targetStore,
        {
          target,
          mode: request.mode,
          outputPath,
          force: request.force,
          snapshotBaselineId: targetStore === store ? request.snapshotBaselineId : undefined,
          // One report per folder, written after every archive succeeded.
          includeChangeReport: false,
        },
        versions,
        (progress) => onProgress?.(target, progress),
        exportContext,
      );
      results.push(result);
    } catch (error) {
      failures.push({ target, message: error instanceof Error ? error.message : String(error) });
    }
  }

  // The batch writes every target into `outputDir`; one deduplicated TXT covers
  // the whole folder (no per-target duplicates).
  let changeReportPath: string | null = null;
  let changeReportError: string | undefined;
  if (request.includeChangeReport && results.length > 0) {
    const report = await tryWriteChangeReport(store, outputDir, request.changeReportBaseline);
    changeReportPath = report.changeReportPath;
    changeReportError = report.changeReportError;
    for (const result of results) result.changeReportPath = changeReportPath;
  }

  return { results, failures, outputDir, changeReportPath, changeReportError };
}
