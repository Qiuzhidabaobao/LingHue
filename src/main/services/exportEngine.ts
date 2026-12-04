import type {
  BatchExportRequest,
  BatchExportResult,
  BedrockVersionEntry,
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
import { mapExportPath, transformJavaPath, type PathMapContext } from '@shared/export/pathMap';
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
  const entry = versions.java.find((version) => version.id === versionId);
  if (entry) return entry.langFormat === 'legacy';
  return compareVersionIds(versionId, '1.13') < 0;
}

/** Maps a model texture slot reference (`block/stone`) through the rename table. */
function flattenTextureRef(ref: string, targetVersion: string, versions: VersionData): string {
  const colon = ref.indexOf(':');
  const namespace = colon > 0 ? ref.slice(0, colon) : 'minecraft';
  const rest = colon > 0 ? ref.slice(colon + 1) : ref;
  if (namespace !== 'minecraft' || rest.length === 0) return ref;

  const texturePath = `assets/minecraft/textures/${rest}.png`;
  const mapped = transformJavaPath(texturePath, targetVersion, versions);
  const prefix = 'assets/minecraft/textures/';
  if (!mapped.startsWith(prefix) || !mapped.endsWith('.png')) return ref;
  const mappedRest = mapped.slice(prefix.length, -'.png'.length);
  return colon > 0 ? `${namespace}:${mappedRest}` : mappedRest;
}

/**
 * Java < 1.13 models must reference the flattened texture folders
 * (`blocks/stone`), otherwise a model included in an old-version pack points at
 * a texture path that no longer exists. Only model files are touched; blockstate
 * and parent paths keep their names across 1.13.
 */
function rewriteLegacyModelTextures(data: Uint8Array, targetVersion: string, versions: VersionData): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(data));
  } catch {
    return data;
  }
  if (!isRecord(parsed) || !isRecord(parsed.textures)) return data;

  let changed = false;
  const textures: Record<string, unknown> = { ...parsed.textures };
  for (const [slot, value] of Object.entries(textures)) {
    if (typeof value !== 'string' || value.startsWith('#')) continue;
    const mapped = flattenTextureRef(value, targetVersion, versions);
    if (mapped !== value) {
      textures[slot] = mapped;
      changed = true;
    }
  }
  if (!changed) return data;
  return jsonToBytes({ ...parsed, textures });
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
    pack_format: packFormat,
    description: packDescription(store),
  };
  const supported = packSupportedRange(projectMeta);
  if (supported) {
    // Widen the declared range so the exported target always loads.
    pack.supported_formats = [Math.min(supported.min, packFormat), Math.max(supported.max, packFormat)];
    if (pack.min_format !== undefined) pack.min_format = Math.min(supported.min, packFormat);
    if (pack.max_format !== undefined) pack.max_format = Math.max(supported.max, packFormat);
  }

  const document: Record<string, unknown> = { ...projectMeta, pack };
  if (projectMeta.overlays?.entries?.length) {
    document.overlays = projectMeta.overlays;
  } else {
    delete document.overlays;
  }
  return { path: 'pack.mcmeta', data: jsonToBytes(document) };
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
      } else if (
        edition === 'java' &&
        isLegacyJavaTarget(versions, target.version) &&
        /^assets\/[^/]+\/models\/.+\.json$/i.test(entry.file.path)
      ) {
        data = rewriteLegacyModelTextures(data, target.version, versions);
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
  }

  const generated: GeneratedEntry[] = [];
  if (edition === 'java') {
    generated.push(buildJavaMcmeta(store, versions, target.version));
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
    // matches the "N files will be packed" summary across all ZIPs.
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
 * Builds and writes one ZIP for exactly one target (§4.8). The output path is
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

  onProgress?.({ done: 0, total: entries.length, message: `正在写入 ZIP（${entries.length} 个文件）…` });
  const archive = packZip(entries);
  await writeFileAtomic(request.outputPath, archive);
  onProgress?.({ done: entries.length, total: entries.length, message: '导出完成' });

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
  };
}

function safeFileName(value: string): string {
  return value
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
}

/** Picks a non-existing `<prefix>-<edition>-<version>[-n].zip` path. */
async function uniqueOutputPath(dir: string, prefix: string, target: ExportTarget): Promise<string> {
  const base = `${safeFileName(prefix) || 'LingHue'}-${target.edition}-${safeFileName(target.version) || 'version'}`;
  for (let index = 0; index < 1000; index++) {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const candidate = path.join(dir, `${base}${suffix}.zip`);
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
 * Multi-version ("batch") export: writes one ZIP per selected target into the
 * same folder in a single operation. Every target goes through the normal
 * `runExport` pipeline, so validation, incremental rules and generated
 * pack.mcmeta / manifest files are identical to a single export.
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
      const outputPath = await uniqueOutputPath(outputDir, prefix, target);
      const result = await runExport(
        store,
        { target, mode: request.mode, outputPath, force: request.force },
        versions,
        (progress) => onProgress?.(target, progress),
      );
      results.push(result);
    } catch (error) {
      failures.push({ target, message: error instanceof Error ? error.message : String(error) });
    }
  }

  return { results, failures, outputDir };
}
