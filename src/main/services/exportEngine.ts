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
} from '@shared/types';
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
  resolvePackMetaSchema,
} from '@shared/export/versionCapabilities';
import {
  legacyBlockstateModelRef,
  legacyParentRef,
  legacyTextureRef,
} from '@shared/export/legacyNames';
import { packSupportedRange, parsePackMeta } from '@shared/packmeta';
import { parseAnimationMeta, toFlipbookEntry } from '@shared/animation';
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
import { isPowerOfTwo, readPngSize, readPngSizeFromFile } from './pngInfo';
import { strFromU8 } from 'fflate';
import path from 'node:path';
import { promises as fs } from 'node:fs';

export interface ExportProgress {
  done: number;
  total: number;
  message: string;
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
  /** Load file contents (true for a real export, false for validation only). */
  includeData: boolean;
  onProgress?: (progress: ExportProgress) => void;
}

type AddIssue = (issue: ValidationIssue) => void;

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
  const lower = candidate.toLowerCase();
  if (/\.(ogg|wav|mp3|fsb)$/.test(lower)) return true;
  if (/(^|\/)sounds(\/|\.json$)/.test(lower)) return true;
  if (/(^|\/)entity(\/|$)/.test(lower)) return true;
  return false;
}

function isGeneratedSource(candidate: string, edition: Edition): boolean {
  if (candidate === 'pack.mcmeta') return true;
  if (edition !== 'bedrock') return false;
  if (candidate === 'manifest.json') return true;
  return /^(assets\/minecraft\/)?textures\/(terrain_texture|flipbook_textures)\.json$/.test(candidate);
}

function isIconPath(candidate: string, edition: Edition): boolean {
  if (candidate === 'pack.png') return true;
  return edition === 'bedrock' && candidate === 'pack_icon.png';
}

async function readJsonObject(
  store: ProjectStore,
  relativePath: string,
  addIssue: AddIssue,
  code: string,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(strFromU8(await store.readFile(relativePath)));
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
  files: FileEntry[],
  fileSet: Set<string>,
  referencePaths: Set<string>,
  addIssue: AddIssue,
  hasReference: boolean,
): Promise<void> {
  const models = new Map<string, JavaModel>();
  const blockstates = new Map<string, BlockstateFile>();

  for (const file of files) {
    // Version overlays reference their own asset tree; validating them against
    // the base pack would produce false "missing texture" errors.
    const overlayAsset = !file.path.replace(/\\/g, '/').startsWith('assets/');
    if (overlayAsset) continue;
    const modelKey = modelKeyFromPath(file.path);
    if (modelKey) {
      try {
        const raw: unknown = JSON.parse(strFromU8(await store.readFile(file.path)));
        const model = parseModelJson(raw);
        if (model.parent) model.parent = normalizeResourceName(model.parent);
        models.set(modelKey, model);
      } catch (error) {
        addIssue({
          severity: 'warning',
          code: 'model.parse-error',
          path: file.path,
          message: `模型 JSON 解析失败：${errorMessage(error)}`,
        });
      }
      continue;
    }
    const blockstateKey = blockstateKeyFromPath(file.path);
    if (blockstateKey) {
      try {
        const raw: unknown = JSON.parse(strFromU8(await store.readFile(file.path)));
        blockstates.set(blockstateKey, parseBlockstateJson(raw));
      } catch (error) {
        addIssue({
          severity: 'warning',
          code: 'blockstate.parse-error',
          path: file.path,
          message: `blockstate JSON 解析失败：${errorMessage(error)}`,
        });
      }
    }
  }

  const modelExists = (name: string): boolean => {
    const normalized = normalizeResourceName(name);
    if (models.has(normalized)) return true;
    const path = resourcePathFromName(name, 'models');
    return fileSet.has(path) || referencePaths.has(path);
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
      return fileSet.has(texturePath) || referencePaths.has(texturePath);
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
      path: issue.path,
      message: unknownWithoutReference
        ? `${issue.message}（未导入原版包，无法确认是否由游戏提供）`
        : issue.message,
    });
  }
}

// ---------------------------------------------------------------------------
// Generated pack files
// ---------------------------------------------------------------------------

/** Returns `value` as an integer or as a `[major, 0]` pair (1.21.9+ accepts both). */
function formatVersionValue(value: number, style: 'number' | 'pair'): number | [number, number] {
  return style === 'pair' ? [value, 0] : value;
}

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
    description: packDescription(store),
  };
  // Semantic pack version + the game version this archive targets. Keep the
  // serialized order `version` before `game_version` (requested storage order).
  delete pack.version;
  delete pack.game_version;
  pack.version = store.config.packVersion;
  pack.game_version = targetVersion;
  const supported = packSupportedRange(projectMeta);
  // 1.21.9 replaced `pack_format` / `supported_formats` with min_format /
  // max_format. The switch is data-driven (see `versionAdapters.ts`), so a
  // future release that changes the schema again only needs a rule update.
  const packMetaSchema = resolvePackMetaSchema(versions, targetVersion);
  if (packMetaSchema === 'min_max') {
    // A declared compatibility range is widened so the exported target always
    // loads; without one the pack advertises exactly this format.
    const min = supported ? Math.min(supported.min, packFormat) : packFormat;
    const max = supported ? Math.max(supported.max, packFormat) : packFormat;
    delete pack.pack_format;
    delete pack.supported_formats;
    const style = resolvePackMetaFormatStyle(versions, targetVersion);
    pack.min_format = formatVersionValue(min, style);
    pack.max_format = formatVersionValue(max, style);
  } else {
    pack.pack_format = packFormat;
    if (supported) {
      // Widen the declared range so the exported target always loads.
      pack.supported_formats = [Math.min(supported.min, packFormat), Math.max(supported.max, packFormat)];
      if (pack.min_format !== undefined) pack.min_format = Math.min(supported.min, packFormat);
      if (pack.max_format !== undefined) pack.max_format = Math.max(supported.max, packFormat);
    }
  }

  const document: Record<string, unknown> = { ...projectMeta, pack };
  if (projectMeta.overlays?.entries?.length) {
    document.overlays = projectMeta.overlays;
  } else {
    delete document.overlays;
  }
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

function buildBedrockManifest(store: ProjectStore, versions: VersionData, targetVersion: string): GeneratedEntry {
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
  return { path: 'manifest.json', data: jsonToBytes(manifest) };
}

async function buildBedrockTerrain(
  store: ProjectStore,
  files: FileEntry[],
  fileSet: Set<string>,
  context: PathMapContext,
  addIssue: AddIssue,
): Promise<GeneratedEntry> {
  const existingPath = ['assets/minecraft/textures/terrain_texture.json', 'textures/terrain_texture.json'].find(
    (candidate) => fileSet.has(candidate),
  );
  const existing = existingPath ? await readJsonObject(store, existingPath, addIssue, 'terrain.parse-error') : null;

  const textureData: Record<string, unknown> = {};
  if (existing && isRecord(existing.texture_data)) Object.assign(textureData, existing.texture_data);

  for (const file of files) {
    if (!/\.png$/i.test(file.path)) continue;
    if (isSkippedBedrockResource(file.path)) continue;
    const mapped = mapExportPath(file.path, context);
    if (mapped.dropped || !mapped.path.startsWith('textures/')) continue;
    const logicalPath = mapped.path.replace(/\.png$/i, '');
    const key = logicalPath.slice('textures/'.length);
    if (!key) continue;
    // Project-generated entries override same-named existing entries while all
    // other hand-written entries are preserved (D6). Bedrock accepts both a
    // plain texture string and an object with a `path` (plus optional tint /
    // variation fields); the object form keeps room for future tint support.
    textureData[key] = { textures: { path: logicalPath } };
  }

  const document: Record<string, unknown> = existing
    ? { ...existing, texture_data: textureData }
    : {
        resource_pack_name: store.config.name,
        texture_name: 'atlas.terrain',
        padding: 8,
        num_mip_levels: 4,
        texture_data: textureData,
      };
  return { path: 'textures/terrain_texture.json', data: jsonToBytes(document) };
}

async function buildBedrockFlipbook(
  store: ProjectStore,
  files: FileEntry[],
  fileSet: Set<string>,
  context: PathMapContext,
  addIssue: AddIssue,
): Promise<GeneratedEntry | null> {
  const existingPath = ['assets/minecraft/textures/flipbook_textures.json', 'textures/flipbook_textures.json'].find(
    (candidate) => fileSet.has(candidate),
  );
  const existing = existingPath ? await readJsonObject(store, existingPath, addIssue, 'flipbook.parse-error') : null;

  const byTexture = new Map<string, unknown>();
  if (existing && Array.isArray(existing.flipbook_textures)) {
    for (const raw of existing.flipbook_textures) {
      if (!isRecord(raw) || typeof raw.flipbook_texture !== 'string') continue;
      byTexture.set(raw.flipbook_texture, raw);
    }
  }

  let generatedAny = false;
  for (const file of files) {
    if (!/\.png\.mcmeta$/i.test(file.path)) continue;
    if (isSkippedBedrockResource(file.path)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(strFromU8(await store.readFile(file.path)));
    } catch (error) {
      addIssue({
        severity: 'warning',
        code: 'animation.parse-error',
        path: file.path,
        message: `动画 mcmeta 解析失败：${errorMessage(error)}`,
      });
      continue;
    }
    const animation = parseAnimationMeta(parsed);
    if (!animation) continue;

    const texturePath = file.path.slice(0, -'.mcmeta'.length);
    const mapped = mapExportPath(texturePath, context);
    if (mapped.dropped) continue;
    const entry = toFlipbookEntry(texturePath, animation);
    const logicalPath = mapped.path.replace(/\.png$/i, '');
    // `toFlipbookEntry` keeps the Java category (`block/x`); Bedrock stores the
    // full pack-relative path (`textures/blocks/x`).
    entry.flipbook_texture = logicalPath;
    entry.atlas_tile = logicalPath.split('/').pop() ?? logicalPath;
    byTexture.set(logicalPath, entry);
    generatedAny = true;
  }

  if (!generatedAny && byTexture.size === 0) return null;
  const document: Record<string, unknown> = existing ? { ...existing } : {};
  document.flipbook_textures = [...byTexture.values()];
  return { path: 'textures/flipbook_textures.json', data: jsonToBytes(document) };
}

// ---------------------------------------------------------------------------
// Planning (shared by validateExport + runExport)
// ---------------------------------------------------------------------------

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
  const snapshotManifest = mode === 'incremental' ? await store.loadSnapshotManifest() : null;
  const latestSnapshot =
    snapshotManifest && snapshotManifest.snapshots.length > 0
      ? snapshotManifest.snapshots[snapshotManifest.snapshots.length - 1]
      : null;
  const snapshotHashes = latestSnapshot
    ? new Map<string, string>(latestSnapshot.files.map((file) => [file.path, file.hash] as const))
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

  const candidates: Candidate[] = [];
  for (let index = 0; index < files.length; index++) {
    const file = files[index]!;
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
    candidates.push({ file, outputPath: mapped.path });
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
    const marked = progress[file.path]?.state === 'modified';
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
    await validateJavaReferences(store, files, fileSet, referencePaths, addIssue, referenceHashes.size > 0);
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
    generated.push(await buildBedrockTerrain(store, files, fileSet, context, addIssue));
    const flipbook = await buildBedrockFlipbook(store, files, fileSet, context, addIssue);
    if (flipbook) generated.push(flipbook);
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
      message: `首版跳过 ${skipped.length} 个声音/实体资源（D7）：${skipped.slice(0, 12).join('、')}${skipped.length > 12 ? ' …' : ''}`,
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
 * Validates one or more export targets without writing anything. Counts follow
 * the first target (the IPC layer normally runs one target per export).
 */
export async function validateExport(
  store: ProjectStore,
  targets: ExportTarget[],
  mode: ExportMode,
  versions: VersionData,
): Promise<ExportValidation> {
  if (!targets || targets.length === 0) {
    const issues: ValidationIssue[] = [
      { severity: 'error', code: 'export.no-target', message: '未选择导出目标' },
    ];
    return { issues, dropped: [], skipped: [], autoIncluded: [], canExport: false, counts: { included: 0, total: 0 } };
  }

  const plans: ExportPlan[] = [];
  for (const target of targets) {
    plans.push(await buildPlan(store, target, mode, versions, { includeData: false }));
  }

  const issues: ValidationIssue[] = [];
  const keys = new Set<string>();
  for (const plan of plans) {
    for (const issue of plan.issues) {
      const key = `${issue.severity}\u0000${issue.code}\u0000${issue.path ?? ''}\u0000${issue.message}`;
      if (keys.has(key)) continue;
      keys.add(key);
      issues.push(issue);
    }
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
      { included: 0, total: 0 },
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
): Promise<ExportResult> {
  if (!request.outputPath) throw new Error('未指定导出路径');
  const mode = request.mode ?? store.config.settings.exportMode ?? 'full';
  const plan = await buildPlan(store, request.target, mode, versions, {
    includeData: true,
    onProgress,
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
): Promise<BatchExportResult> {
  if (!request.outputDir || !request.outputDir.trim()) throw new Error('未指定多版本导出文件夹');
  const targets = request.targets.filter(
    (target, index, list) =>
      list.findIndex((item) => item.edition === target.edition && item.version === target.version) === index,
  );
  if (targets.length === 0) throw new Error('请至少选择一个导出目标');

  const outputDir = path.resolve(request.outputDir);
  await ensureDir(outputDir);
  const prefix = request.namePrefix?.trim() || store.config.name || 'LingHue';
  const results: ExportResult[] = [];
  const failures: BatchExportResult['failures'] = [];

  for (const target of targets) {
    try {
      const outputPath = await uniqueOutputPath(outputDir, prefix, store.config.packVersion, target);
      const result = await runExport(
        store,
        {
          target,
          mode: request.mode,
          outputPath,
          force: request.force,
          // One report per folder, written after every archive succeeded.
          includeChangeReport: false,
        },
        versions,
        (progress) => onProgress?.(target, progress),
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
