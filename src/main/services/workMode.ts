import path from 'node:path';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import type {
  Edition,
  ExportTarget,
  FileEntry,
  ProjectConfig,
  ProjectUiState,
  VersionData,
  WorkModeConversionAction,
  WorkModeConversionFile,
  WorkModeConversionRecord,
  WorkModeConversionStatus,
} from '@shared/types';
import { mapExportPath } from '@shared/export/pathMap';
import { captureSyncBaseline } from './maintenanceBaseline';
import { resolvePackVersion } from '@shared/packVersion';
import { ProjectStore, PROJECT_INTERNAL_DIR, defaultProjectUiState } from './projectStore';
import { materializeExportToFolder } from './exportEngine';
import type { ExportContext } from './exportEngine';
import { convertLangBytes } from './langFile';
import {
  assertSafeRelativePath,
  ensureDir,
  pathExists,
  resolveWithin,
  walkFiles,
  writeFileAtomic,
} from '../utils/fsx';
import { jsonToBytes } from '../utils/zip';

// 工作模式（Java / 基岩）切换使用「派生工作目录」：
//
//   MyPack/                                  ← 原项目（Java 或基岩，永不原地改写）
//   ├── pack.mcmeta / manifest.json
//   └── .linghue/
//       ├── project.json
//       └── work-modes/
//           ├── bedrock/                     ← 打开项目时立即建好，首次切到基岩时才填充
//           │   ├── manifest.json
//           │   ├── textures/
//           │   ├── texts/
//           │   └── .linghue/
//           │       ├── project.json         （workMode=bedrock, modePairPath=原项目）
//           │       └── conversion.json      （转换记录：pending / complete / failed）
//           └── java/
//
// 工作目录只读原项目、不回落写：切换到工作目录时把贴图 / 语言 / 模型转换成目标格式，
// 切回原项目只打开原项目，原项目包文件永远不被工作目录的内容覆盖。

/** `.linghue/` 下存放工作模式工作目录的目录名。 */
export const WORK_MODES_DIR = 'work-modes';

/** 转换记录文件名（位于工作目录自己的 `.linghue/` 下）。 */
const CONVERSION_RECORD_FILE = 'conversion.json';

/** 找不到 Java 版本数据时的兜底 pack_format（1.21.4）。 */
const FALLBACK_JAVA_PACK_FORMAT = 46;

const LEGACY_WORKSPACE_WARNING = '旧工作目录没有转换记录，已按现有内容登记为可直接复用';

/** 导出会生成、切回 Java 时不能当作贴图搬过去的基岩文件。 */
const BEDROCK_GENERATED_FILES = new Set(
  [
    'manifest.json',
    'blocks.json',
    'terrain_texture.json',
    'item_texture.json',
    'flipbook_textures.json',
    'textures_list.json',
    'textures/terrain_texture.json',
    'textures/item_texture.json',
    'textures/flipbook_textures.json',
    'textures/textures_list.json',
  ].map((item) => item.toLowerCase()),
);

const CONVERSION_STATUSES: readonly WorkModeConversionStatus[] = ['pending', 'complete', 'failed'];
const CONVERSION_ACTIONS: readonly WorkModeConversionAction[] = [
  'copied',
  'converted',
  'generated',
  'skipped',
  'dropped',
];

export interface WorkModeSwitchOutcome {
  /** 切换后应继续使用的 store（可能是新打开的原项目 / 工作目录）。 */
  store: ProjectStore;
  /** 转换过程中产生的非致命提示（D9 丢弃、无法映射的文件等）。 */
  warnings: string[];
}

/** 转换/打开工作目录的结果。 */
export interface WorkModeWorkspaceInfo {
  target: Edition;
  path: string;
  record: WorkModeConversionRecord;
  hasContent: boolean;
  /** 本次是否新建了目录 / 配置 / 记录。 */
  created: boolean;
}

export interface WorkModeStoreResult {
  store: ProjectStore;
  warnings: string[];
  /** 直接打开已有 complete 工作目录（未重新转换）。 */
  reused: boolean;
  /** 本次执行了转换。 */
  created: boolean;
}

/** `<root>/.linghue/work-modes` 的绝对路径。 */
export function workModesRoot(root: string): string {
  return path.resolve(root, PROJECT_INTERNAL_DIR, WORK_MODES_DIR);
}

/**
 * 工作目录根：`<root>/.linghue/work-modes/<target>`。
 *
 * 路径必须通过 `assertSafeRelativePath` / `resolveWithin` 校验，并确认最终目录
 * 仍位于 `.linghue/work-modes` 之下（防止任何路径逃逸）。
 */
export function mirrorRootFor(root: string, target: Edition): string {
  const relative = `${PROJECT_INTERNAL_DIR}/${WORK_MODES_DIR}/${target}`;
  assertSafeRelativePath(relative);
  const resolved = resolveWithin(root, relative);
  const modesRoot = workModesRoot(root);
  if (resolved !== modesRoot && !resolved.startsWith(`${modesRoot}${path.sep}`)) {
    throw new Error(`镜像目录不在 .linghue/work-modes 下：${resolved}`);
  }
  return resolved;
}

/** 工作目录自己的转换记录路径：`<workDirRoot>/.linghue/conversion.json`。 */
export function conversionRecordPath(workDirRoot: string): string {
  return path.resolve(workDirRoot, PROJECT_INTERNAL_DIR, CONVERSION_RECORD_FILE);
}

function normalizeEdition(value: Edition): Edition {
  return value === 'bedrock' ? 'bedrock' : 'java';
}

function otherEdition(value: Edition): Edition {
  return normalizeEdition(value) === 'java' ? 'bedrock' : 'java';
}

function modePairPath(store: ProjectStore): string | null {
  const pair = store.config.modePairPath;
  return typeof pair === 'string' && pair.trim().length > 0 ? path.resolve(pair) : null;
}

function editionLabel(edition: Edition): string {
  return edition === 'java' ? 'Java' : '基岩';
}

/** Windows 路径大小写不敏感；统一比较，避免仅大小写差异触发重写。 */
function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/** 目标 Java 版本：优先项目配置里的导出目标，其次版本表里最新的 Java 版本。 */
function resolveJavaTargetVersion(store: ProjectStore, versions: VersionData): string {
  const configured = store.config.settings.exportTargets.find((entry) => entry.edition === 'java')?.version;
  if (configured) return configured;
  const sorted = [...versions.java].sort((a, b) => a.order - b.order);
  return sorted[sorted.length - 1]?.id ?? '1.21.4';
}

/** 目标基岩版本：优先项目配置里的导出目标，其次版本表里最新的基岩版本。 */
function resolveBedrockTargetVersion(store: ProjectStore, versions: VersionData): string {
  const configured = store.config.settings.exportTargets.find((entry) => entry.edition === 'bedrock')?.version;
  if (configured) return configured;
  const sorted = [...versions.bedrock].sort((a, b) => a.order - b.order);
  return sorted[sorted.length - 1]?.id ?? '1.21.0';
}

/** 某个模式的目标版本（用于转换记录里的 sourceVersion / targetVersion）。 */
function resolveModeVersion(store: ProjectStore, edition: Edition, versions: VersionData): string {
  return normalizeEdition(edition) === 'java'
    ? resolveJavaTargetVersion(store, versions)
    : resolveBedrockTargetVersion(store, versions);
}

function isLangLike(candidate: string): boolean {
  return /\.(json|lang)$/i.test(candidate);
}

/**
 * 基岩包相对路径 → Java 材质包相对路径（不支持的文件返回 null）。
 *
 *  - `textures/blocks/x.png`        → `assets/minecraft/textures/block/x.png`
 *  - `textures/items/x.png`         → `assets/minecraft/textures/item/x.png`
 *  - `textures/<ns>/blocks/x.png`   → `assets/<ns>/textures/block/x.png`
 *  - 其它 `textures/**`             → `assets/minecraft/textures/**`
 *  - `texts/xx_YY.lang`             → `assets/minecraft/lang/xx_yy.json`
 *  - `texts/<ns>/xx_YY.lang`        → `assets/<ns>/lang/xx_yy.json`
 *  - `sounds/**`                    → `assets/minecraft/sounds/**`
 *  - `pack_icon.png`                → `pack.png`
 *
 * 模型 / 图集 / manifest 等由调用方单独判定为「跳过」。
 */
export function reverseBedrockPath(candidate: string): string | null {
  const normalized = candidate.replace(/\\/g, '/');
  if (normalized === 'pack_icon.png' || normalized === 'pack.png') return 'pack.png';

  const texture = /^textures\/(.+)$/i.exec(normalized);
  if (texture) {
    const segments = texture[1]!.split('/');
    if (segments.length >= 2 && (segments[0] === 'blocks' || segments[0] === 'items')) {
      const folder = segments[0] === 'blocks' ? 'block' : 'item';
      return `assets/minecraft/textures/${folder}/${segments.slice(1).join('/')}`;
    }
    if (segments.length >= 3 && (segments[1] === 'blocks' || segments[1] === 'items')) {
      const namespace = segments[0]!;
      const folder = segments[1] === 'blocks' ? 'block' : 'item';
      return `assets/${namespace}/textures/${folder}/${segments.slice(2).join('/')}`;
    }
    return `assets/minecraft/textures/${segments.join('/')}`;
  }

  const text = /^texts\/(?:([^/]+)\/)?([a-z]{2,3}_[a-z0-9]{2,4})\.lang$/i.exec(normalized);
  if (text) {
    const namespace = text[1] ?? 'minecraft';
    const lang = text[2]!.toLowerCase();
    return `assets/${namespace}/lang/${lang}.json`;
  }

  if (/^sounds\//i.test(normalized)) return `assets/minecraft/${normalized}`;
  return null;
}

/**
 * 一个路径从 `from` 模式映射到 `to` 模式（不可映射时返回 null）。
 *
 * Java→基岩复用导出引擎的 `mapExportPath`（含原版贴图改名规则）；
 * 基岩→Java 使用 `reverseBedrockPath`。
 */
function mapWorkPath(
  candidate: string,
  from: Edition,
  to: Edition,
  versions: VersionData,
): string | null {
  if (from === to) return candidate.replace(/\\/g, '/');
  if (to === 'java') return reverseBedrockPath(candidate);
  const mapped = mapExportPath(candidate, {
    edition: 'bedrock',
    versionId: resolveBedrockVersionId(versions),
    versions,
  });
  if (mapped.dropped) return null;
  return mapped.path;
}

/** `mapExportPath` 的基岩分支不读 versionId，给一个稳定值即可。 */
function resolveBedrockVersionId(versions: VersionData): string {
  const sorted = [...versions.bedrock].sort((a, b) => a.order - b.order);
  return sorted[sorted.length - 1]?.id ?? '1.21.0';
}

async function writeMirrorFile(root: string, relativePath: string, data: Uint8Array): Promise<void> {
  const safe = assertSafeRelativePath(relativePath);
  const absolute = resolveWithin(root, safe);
  await ensureDir(path.dirname(absolute));
  await writeFileAtomic(absolute, data);
}

// ---------------------------------------------------------------------------
// Conversion record persistence
// ---------------------------------------------------------------------------

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isConversionFile(value: unknown): value is WorkModeConversionFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const file = value as Record<string, unknown>;
  if (!(file.source === null || typeof file.source === 'string')) return false;
  if (!(file.target === null || typeof file.target === 'string')) return false;
  if (!CONVERSION_ACTIONS.includes(file.action as WorkModeConversionAction)) return false;
  if (file.reason !== undefined && typeof file.reason !== 'string') return false;
  return true;
}

/** 防御性解析：字段不合法时返回 null（按「没有记录」处理）。 */
function parseConversionRecord(raw: unknown): WorkModeConversionRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (!CONVERSION_STATUSES.includes(record.status as WorkModeConversionStatus)) return null;
  if (record.sourceMode !== 'java' && record.sourceMode !== 'bedrock') return null;
  if (record.targetMode !== 'java' && record.targetMode !== 'bedrock') return null;
  for (const key of [
    'sourceRoot',
    'targetRoot',
    'sourceVersion',
    'targetVersion',
    'sourceFingerprint',
    'createdAt',
    'updatedAt',
  ]) {
    if (typeof record[key] !== 'string') return null;
  }
  for (const key of ['fileCount', 'bytes']) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  }
  if (!Array.isArray(record.files) || !record.files.every(isConversionFile)) return null;
  if (!isStringArray(record.warnings)) return null;
  if (record.error !== undefined && typeof record.error !== 'string') return null;
  if (record.legacy !== undefined && typeof record.legacy !== 'boolean') return null;

  const parsed: WorkModeConversionRecord = {
    version: 1,
    status: record.status as WorkModeConversionStatus,
    sourceMode: record.sourceMode,
    targetMode: record.targetMode,
    sourceRoot: record.sourceRoot as string,
    targetRoot: record.targetRoot as string,
    sourceVersion: record.sourceVersion as string,
    targetVersion: record.targetVersion as string,
    sourceFingerprint: record.sourceFingerprint as string,
    fileCount: record.fileCount as number,
    bytes: record.bytes as number,
    files: (record.files as WorkModeConversionFile[]).map((file) => {
      const entry: WorkModeConversionFile = {
        source: file.source,
        target: file.target,
        action: file.action,
      };
      if (typeof file.reason === 'string') entry.reason = file.reason;
      return entry;
    }),
    warnings: [...(record.warnings as string[])],
    createdAt: record.createdAt as string,
    updatedAt: record.updatedAt as string,
  };
  if (typeof record.error === 'string') parsed.error = record.error;
  if (record.legacy === true) parsed.legacy = true;
  return parsed;
}

/** 读取工作目录自己的转换记录；缺失 / 损坏时返回 null。 */
export async function readConversionRecord(
  workDirRoot: string,
): Promise<WorkModeConversionRecord | null> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(conversionRecordPath(workDirRoot), 'utf8'));
    return parseConversionRecord(raw);
  } catch {
    return null;
  }
}

/** 紧凑写盘（`jsonToBytes(record, false)` + 原子写）。 */
export async function writeConversionRecord(
  workDirRoot: string,
  record: WorkModeConversionRecord,
): Promise<void> {
  const target = conversionRecordPath(workDirRoot);
  await ensureDir(path.dirname(target));
  await writeFileAtomic(target, jsonToBytes(record, false));
}

// ---------------------------------------------------------------------------
// Source fingerprint
// ---------------------------------------------------------------------------

/** `path\0size\0hash` 行排序后的 sha256（纯函数，便于测试）。 */
export function fingerprintFiles(files: readonly FileEntry[]): string {
  const lines = files.map((file) => `${file.path}\0${file.size}\0${file.hash}`).sort();
  return crypto.createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
}

/** 源项目当前文件清单的 sha256 指纹。 */
export async function fingerprintProject(store: ProjectStore): Promise<string> {
  return fingerprintFiles(store.listFiles());
}

// ---------------------------------------------------------------------------
// Workspace helpers
// ---------------------------------------------------------------------------

/** 目录里除 `.linghue` 与隐藏临时项外是否还有任何文件 / 目录。 */
async function hasPackContent(dir: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.some(
      (entry) => entry.name !== PROJECT_INTERNAL_DIR && !entry.name.startsWith('.'),
    );
  } catch {
    return false;
  }
}

/**
 * 工作目录是否已经有目标模式的标志文件。
 *
 * 只用「目录非空」判断会把中断残留 / 空目录误登记为 legacy complete；
 * 标志文件能确保登记的内容至少是一个可打开的目标包。
 */
async function hasModeMarker(dir: string, target: Edition): Promise<boolean> {
  if (target === 'bedrock') return pathExists(path.join(dir, 'manifest.json'));
  return (
    (await pathExists(path.join(dir, 'pack.mcmeta'))) ||
    (await pathExists(path.join(dir, 'assets')))
  );
}

/** 统计工作目录里实际包内容的文件数 / 字节数（忽略 `.linghue`）。 */
async function measureWorkspace(dir: string): Promise<{ fileCount: number; bytes: number }> {
  const files = (await walkFiles(dir)).filter(
    (relative) =>
      relative !== PROJECT_INTERNAL_DIR && !relative.startsWith(`${PROJECT_INTERNAL_DIR}/`),
  );
  let bytes = 0;
  for (const relative of files) {
    try {
      const stat = await fs.stat(resolveWithin(dir, relative));
      if (stat.isFile()) bytes += stat.size;
    } catch {
      // 并发删除 / 权限：统计忽略该文件即可。
    }
  }
  return { fileCount: files.length, bytes };
}

function sortConversionFiles(files: WorkModeConversionFile[]): WorkModeConversionFile[] {
  return [...files].sort((a, b) => {
    const sourceA = a.source ?? '';
    const sourceB = b.source ?? '';
    if (sourceA !== sourceB) return sourceA < sourceB ? -1 : 1;
    const targetA = a.target ?? '';
    const targetB = b.target ?? '';
    if (targetA !== targetB) return targetA < targetB ? -1 : 1;
    if (a.action !== b.action) return a.action < b.action ? -1 : 1;
    return (a.reason ?? '') < (b.reason ?? '') ? -1 : (a.reason ?? '') > (b.reason ?? '') ? 1 : 0;
  });
}

interface ConversionRecordInit {
  status: WorkModeConversionStatus;
  sourceMode: Edition;
  targetMode: Edition;
  sourceRoot: string;
  targetRoot: string;
  sourceVersion: string;
  targetVersion: string;
  sourceFingerprint: string;
  fileCount: number;
  bytes: number;
  files?: WorkModeConversionFile[];
  warnings?: string[];
  error?: string;
  legacy?: boolean;
}

function createConversionRecord(init: ConversionRecordInit): WorkModeConversionRecord {
  const now = new Date().toISOString();
  const record: WorkModeConversionRecord = {
    version: 1,
    status: init.status,
    sourceMode: init.sourceMode,
    targetMode: init.targetMode,
    sourceRoot: init.sourceRoot,
    targetRoot: init.targetRoot,
    sourceVersion: init.sourceVersion,
    targetVersion: init.targetVersion,
    sourceFingerprint: init.sourceFingerprint,
    fileCount: init.fileCount,
    bytes: init.bytes,
    files: sortConversionFiles(init.files ?? []),
    warnings: [...(init.warnings ?? [])],
    createdAt: now,
    updatedAt: now,
  };
  if (init.error) record.error = init.error;
  if (init.legacy) record.legacy = true;
  return record;
}

// ---------------------------------------------------------------------------
// Workspace materialization (Bedrock ↔ Java conversion)
// ---------------------------------------------------------------------------

interface ConversionOutcome {
  record: WorkModeConversionRecord;
  warnings: string[];
}

/**
 * 在临时目录完成转换后替换工作目录，并保留原目录备份。
 */
async function assertWorkspaceDirectory(dir: string): Promise<boolean> {
  const stat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (stat && !stat.isDirectory()) throw new Error('工作目录路径必须指向普通目录：' + dir);
  return stat !== null;
}

const activeConversions = new Set<string>();

async function convertWorkspaceContent(
  source: ProjectStore,
  dir: string,
  target: Edition,
  versions: VersionData,
  exportContext?: ExportContext,
): Promise<ConversionOutcome> {
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  if (activeConversions.has(key)) throw new Error('该工作目录正在转换');
  activeConversions.add(key);
  let staging: string | undefined;
  try {
    const parent = path.dirname(dir);
    if (!samePath(dir, mirrorRootFor(path.resolve(source.root), target))) {
      throw new Error('工作目录必须位于原项目的工作模式目录内');
    }
    await assertWorkspaceDirectory(path.dirname(parent));
    await ensureDir(path.dirname(parent));
    await assertWorkspaceDirectory(parent);
    await ensureDir(parent);
    const original = await assertWorkspaceDirectory(dir);
    staging = await fs.mkdtemp(path.join(parent, '.linghue-convert-'));
    const internal = path.join(dir, PROJECT_INTERNAL_DIR);
    if (await assertWorkspaceDirectory(internal)) {
      await fs.cp(internal, path.join(staging, PROJECT_INTERNAL_DIR), { recursive: true });
    }

    const result = await populateWorkspace(source, staging, dir, target, versions, exportContext);
    if (!original) {
      await fs.rename(staging, dir);
      staging = undefined;
      return result;
    }

    const backup = await fs.mkdtemp(path.join(path.dirname(dir), '.linghue-backup-'));
    const previous = path.join(backup, path.basename(dir));
    try {
      await fs.rename(dir, previous);
    } catch (error) {
      await fs.rmdir(backup).catch(() => undefined);
      throw error;
    }
    try {
      await fs.rename(staging, dir);
      staging = undefined;
    } catch (error) {
      try {
        await fs.rename(previous, dir);
      } catch {
        throw new Error('工作目录恢复失败，备份位于 ' + previous, { cause: error });
      }
      await fs.rmdir(backup).catch(() => undefined);
      throw error;
    }

    return { ...result, warnings: [...result.warnings, '原工作目录已备份至 ' + previous] };
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    activeConversions.delete(key);
  }
}

async function populateWorkspace(
  source: ProjectStore,
  dir: string,
  targetRoot: string,
  target: Edition,
  versions: VersionData,
  exportContext?: ExportContext,
): Promise<ConversionOutcome> {
  const sourceMode = normalizeEdition(source.workMode);
  const targetMode = normalizeEdition(target);
  const sourceRoot = path.resolve(source.root);
  const sourceVersion = resolveModeVersion(source, sourceMode, versions);
  const targetVersion = resolveModeVersion(source, targetMode, versions);
  const sourceFingerprint = await fingerprintProject(source);

  const base = {
    sourceMode,
    targetMode,
    sourceRoot,
    targetRoot,
    sourceVersion,
    targetVersion,
    sourceFingerprint,
  };

  await writeMirrorConfig(dir, source, targetMode);

  let warnings: string[];
  let files: WorkModeConversionFile[];
  let fileCount: number;
  let bytes: number;
  if (targetMode === 'bedrock') {
    const exportTarget: ExportTarget = { edition: 'bedrock', version: targetVersion };
    const result = await materializeExportToFolder(
      source,
      exportTarget,
      versions,
      dir,
      exportContext,
    );
    warnings = result.warnings;
    files = result.files;
    fileCount = result.fileCount;
    bytes = result.bytes;
  } else {
    const result = await materializeJavaFromBedrock(source, dir, targetVersion, versions);
    warnings = result.warnings;
    files = result.files;
    fileCount = result.fileCount;
    bytes = result.bytes;
  }

  const record = createConversionRecord({
    ...base,
    status: 'complete',
    fileCount,
    bytes,
    files,
    warnings,
  });
  await writeConversionRecord(dir, record);
  await captureSyncBaseline(source, dir, record);
  return { record, warnings };
}

/**
 * 基岩工作目录 → Java 工作目录：遍历基岩项目根，按目录规则还原为 Java 材质包。
 *
 * D9：基岩 `models/` 没有 Java 对应能力，直接跳过并提示；基岩图集 /
 * manifest 会在 Java 导出时重新生成，同样不搬运。
 */
async function materializeJavaFromBedrock(
  store: ProjectStore,
  mirrorRoot: string,
  javaTarget: string,
  versions: VersionData,
): Promise<{
  warnings: string[];
  files: WorkModeConversionFile[];
  fileCount: number;
  bytes: number;
}> {
  const warnings: string[] = [];
  const skippedGenerated: string[] = [];
  const skippedModels: string[] = [];
  const unmapped: string[] = [];
  /** 目标路径（小写）→ 最终写入项；重复映射时后写覆盖前写。 */
  const written = new Map<string, { file: WorkModeConversionFile; bytes: number }>();

  const recordWritten = (
    sourcePath: string,
    targetPath: string,
    data: Uint8Array,
  ): void => {
    written.set(targetPath.toLowerCase(), {
      file: {
        source: sourcePath,
        target: targetPath,
        action: sourcePath.replace(/\\/g, '/') === targetPath ? 'copied' : 'converted',
      },
      bytes: data.byteLength,
    });
  };

  for (const file of store.listFiles()) {
    const relative = file.path.replace(/\\/g, '/');
    if (relative === PROJECT_INTERNAL_DIR || relative.startsWith(`${PROJECT_INTERNAL_DIR}/`)) continue;
    if (/^models\//i.test(relative)) {
      skippedModels.push(relative);
      continue;
    }
    if (BEDROCK_GENERATED_FILES.has(relative.toLowerCase())) {
      skippedGenerated.push(relative);
      continue;
    }
    const target = reverseBedrockPath(relative);
    if (!target) {
      unmapped.push(relative);
      continue;
    }
    let data = await store.readFile(file.path);
    if (isLangLike(relative) && isLangLike(target)) {
      // 基岩 .lang → Java .json（内容转换，而不是只改扩展名）。
      try {
        data = convertLangBytes(relative, target, data);
      } catch (error) {
        warnings.push(`语言文件 ${relative} 转换为 ${target} 失败，已按原格式写入：${(error as Error).message}`);
      }
    }
    await writeMirrorFile(mirrorRoot, target, data);
    recordWritten(relative, target, data);
  }

  const packFormat =
    versions.java.find((entry) => entry.id === javaTarget)?.packFormat ?? FALLBACK_JAVA_PACK_FORMAT;
  const description =
    store.config.java.description?.trim() ||
    store.config.description?.trim() ||
    `${store.config.name} — made with LingHue`;
  const gameVersion =
    store.config.settings.exportTargets.find((entry) => entry.edition === 'java')?.version ??
    '1.21.4';
  // 提前写上 ProjectStore 会补的 version / game_version，避免它打开工作目录时
  // 再改写 pack.mcmeta，导致转换记录里的字节数与磁盘不一致。
  const mcmeta = jsonToBytes({
    pack: {
      pack_format: packFormat,
      description,
      version: resolvePackVersion(store.config.packVersion),
      game_version: gameVersion,
    },
  });
  await writeMirrorFile(mirrorRoot, 'pack.mcmeta', mcmeta);
  written.set('pack.mcmeta', {
    file: { source: null, target: 'pack.mcmeta', action: 'generated' },
    bytes: mcmeta.byteLength,
  });
  // 即使没有任何贴图也留下标准 Java 骨架，方便直接继续创作。
  await ensureDir(path.join(mirrorRoot, 'assets', 'minecraft', 'textures'));

  const files = [...written.values()].map((entry) => entry.file);
  for (const relative of skippedModels) {
    files.push({
      source: relative,
      target: null,
      action: 'skipped',
      reason: '基岩版 models/ 没有 Java 对应能力（D9）',
    });
  }
  for (const relative of skippedGenerated) {
    files.push({
      source: relative,
      target: null,
      action: 'skipped',
      reason: '基岩版 manifest / 图集由 Java 导出时重新生成',
    });
  }
  for (const relative of unmapped) {
    files.push({
      source: relative,
      target: null,
      action: 'dropped',
      reason: '无法映射到 Java 材质包路径',
    });
  }

  if (skippedModels.length > 0) {
    warnings.push(
      `基岩版 models/ 没有 Java 对应能力（D9），已跳过 ${skippedModels.length} 个模型文件：${summarize(skippedModels)}`,
    );
  }
  if (skippedGenerated.length > 0) {
    warnings.push(
      `基岩版 manifest / 图集由 Java 导出时重新生成，已跳过 ${skippedGenerated.length} 个文件：${summarize(skippedGenerated)}`,
    );
  }
  if (unmapped.length > 0) {
    warnings.push(`无法映射到 Java 的基岩文件已跳过 ${unmapped.length} 个：${summarize(unmapped)}`);
  }
  const fileCount = written.size;
  const bytes = [...written.values()].reduce((sum, entry) => sum + entry.bytes, 0);
  if (fileCount === 1) {
    warnings.push('基岩项目里没有可转换为 Java 的贴图 / 语言 / 声音文件，已生成空的 Java 材质包骨架');
  }
  return { warnings, files: sortConversionFiles(files), fileCount, bytes };
}

/** 警告里的文件列表最多展示 12 个，避免长列表淹没对话框。 */
function summarize(values: string[]): string {
  return `${values.slice(0, 12).join('、')}${values.length > 12 ? ` …（共 ${values.length} 个）` : ''}`;
}

function cloneConfig(config: ProjectConfig): ProjectConfig {
  return JSON.parse(JSON.stringify(config)) as ProjectConfig;
}

/** 把工作目录配置写入 `<mirrorRoot>/.linghue/project.json`。 */
async function writeMirrorConfig(
  mirrorRoot: string,
  source: ProjectStore,
  target: Edition,
): Promise<void> {
  const config = cloneConfig(source.config);
  config.workMode = target;
  config.modePairPath = path.resolve(source.root);
  // 名称保持原项目名称，时间戳保留创建时间、刷新更新时间。
  config.name = source.config.name;
  config.createdAt = source.config.createdAt;
  config.updatedAt = new Date().toISOString();
  config.uiState = {
    ...defaultProjectUiState(),
    ...(config.uiState ?? {}),
    activePath: null,
    activeSource: 'project',
  };
  await ensureDir(path.join(mirrorRoot, PROJECT_INTERNAL_DIR));
  await writeFileAtomic(path.join(mirrorRoot, PROJECT_INTERNAL_DIR, 'project.json'), jsonToBytes(config));
}

/**
 * 修复已存在工作目录的 `workMode` / `modePairPath`。
 *
 * 项目文件夹被整体移动/复制后，旧工作目录里的绝对 `modePairPath` 会指回旧
 * 位置；再次打开根项目时把它改回当前根目录，避免切换模式打开到另一个项目。
 * 只改这两个字段（和 updatedAt），保留工作目录自己的 uiState / progress。
 */
async function repairMirrorPair(
  mirrorRoot: string,
  sourceRoot: string,
  target: Edition,
): Promise<boolean> {
  const configPath = path.join(mirrorRoot, PROJECT_INTERNAL_DIR, 'project.json');
  let config: ProjectConfig;
  try {
    config = JSON.parse(await fs.readFile(configPath, 'utf8')) as ProjectConfig;
  } catch {
    return false;
  }
  if (!config || typeof config !== 'object') return false;
  const pair = typeof config.modePairPath === 'string' ? path.resolve(config.modePairPath) : '';
  if (config.workMode === target && samePath(pair, sourceRoot)) return true;
  config.workMode = target;
  config.modePairPath = sourceRoot;
  config.updatedAt = new Date().toISOString();
  await writeFileAtomic(configPath, jsonToBytes(config));
  return true;
}

// ---------------------------------------------------------------------------
// Workspace inspection / creation
// ---------------------------------------------------------------------------

/** 当前打开的是工作目录时：登记自己的工作目录，绝不创建嵌套工作目录。 */
async function ensureOpenWorkspace(
  store: ProjectStore,
  pairPath: string,
  versions: VersionData,
): Promise<WorkModeWorkspaceInfo> {
  const target = normalizeEdition(store.workMode);
  const dir = path.resolve(store.root);
  const hasContent = await hasPackContent(dir);
  let record = await readConversionRecord(dir);
  let created = false;

  if (!record) {
    created = true;
    const sourceMode = otherEdition(target);
    const sourceVersion = resolveModeVersion(store, sourceMode, versions);
    const targetVersion = resolveModeVersion(store, target, versions);
    const base = {
      sourceMode,
      targetMode: target,
      sourceRoot: pairPath,
      targetRoot: dir,
      sourceVersion,
      targetVersion,
      sourceFingerprint: '',
    };
    if (hasContent && (await hasModeMarker(dir, target))) {
      const stats = await measureWorkspace(dir);
      record = createConversionRecord({
        ...base,
        status: 'complete',
        legacy: true,
        fileCount: stats.fileCount,
        bytes: stats.bytes,
        files: [],
        warnings: [LEGACY_WORKSPACE_WARNING],
      });
    } else {
      record = createConversionRecord({
        ...base,
        status: 'pending',
        fileCount: 0,
        bytes: 0,
        files: [],
        warnings: [],
      });
    }
    await writeConversionRecord(dir, record);
  }

  return { target, path: dir, record, hasContent, created };
}

/**
 * 只在打开 / 新建项目时调用：确保另一个模式的工作目录 + 配置 + 转换记录存在，
 * **不转换内容**。首次切换时由 `ensureWorkModeStore` 填充。
 */
export async function ensureWorkModeWorkspace(
  store: ProjectStore,
  versions: VersionData,
): Promise<WorkModeWorkspaceInfo> {
  const pairPath = modePairPath(store);
  if (pairPath) return ensureOpenWorkspace(store, pairPath, versions);

  const sourceMode = normalizeEdition(store.workMode);
  const target = otherEdition(sourceMode);
  const sourceRoot = path.resolve(store.root);
  const dir = mirrorRootFor(sourceRoot, target);
  await assertWorkspaceDirectory(path.join(sourceRoot, PROJECT_INTERNAL_DIR));
  await assertWorkspaceDirectory(path.dirname(dir));
  const dirExisted = await assertWorkspaceDirectory(dir);
  await assertWorkspaceDirectory(path.join(dir, PROJECT_INTERNAL_DIR));
  await ensureDir(dir);
  const configPath = path.join(dir, PROJECT_INTERNAL_DIR, 'project.json');
  const configExisted = await pathExists(configPath);
  if (!configExisted) {
    await writeMirrorConfig(dir, store, target);
  } else if (!(await repairMirrorPair(dir, sourceRoot, target))) {
    // 配置损坏：保留工作目录内容，只重建配置。
    await writeMirrorConfig(dir, store, target);
  }

  let created = !dirExisted || !configExisted;
  let record = await readConversionRecord(dir);
  const hasContent = await hasPackContent(dir);

  // 项目移动 / 复制后，旧记录里的绝对路径也要跟着当前根目录走；只修路径，
  // 不改状态、文件清单或源指纹，complete 记录仍然直接复用。
  if (
    record &&
    (!samePath(record.sourceRoot, sourceRoot) || !samePath(record.targetRoot, dir))
  ) {
    record = {
      ...record,
      sourceRoot,
      targetRoot: dir,
      updatedAt: new Date().toISOString(),
    };
    await writeConversionRecord(dir, record);
  }

  if (!record) {
    created = true;
    const sourceVersion = resolveModeVersion(store, sourceMode, versions);
    const targetVersion = resolveModeVersion(store, target, versions);
    const sourceFingerprint = await fingerprintProject(store);
    const base = {
      sourceMode,
      targetMode: target,
      sourceRoot,
      targetRoot: dir,
      sourceVersion,
      targetVersion,
      sourceFingerprint,
    };
    if (hasContent && (await hasModeMarker(dir, target))) {
      // 0.6.0.1 旧镜像目录：有内容但没有记录 → 登记为 legacy complete 并直接复用。
      const stats = await measureWorkspace(dir);
      record = createConversionRecord({
        ...base,
        status: 'complete',
        legacy: true,
        fileCount: stats.fileCount,
        bytes: stats.bytes,
        files: [],
        warnings: [LEGACY_WORKSPACE_WARNING],
      });
    } else {
      record = createConversionRecord({
        ...base,
        status: 'pending',
        fileCount: 0,
        bytes: 0,
        files: [],
        warnings: [],
      });
    }
    await writeConversionRecord(dir, record);
  } else if (record.status === 'pending') {
    // 源项目可能已变化：刷新指纹 / 目标版本，仍保持 pending（首次切换才转换）。
    const sourceFingerprint = await fingerprintProject(store);
    const sourceVersion = resolveModeVersion(store, sourceMode, versions);
    const targetVersion = resolveModeVersion(store, target, versions);
    if (
      record.sourceFingerprint !== sourceFingerprint ||
      record.sourceVersion !== sourceVersion ||
      record.targetVersion !== targetVersion ||
      !samePath(record.sourceRoot, sourceRoot) ||
      !samePath(record.targetRoot, dir)
    ) {
      record = {
        ...record,
        sourceRoot,
        targetRoot: dir,
        sourceVersion,
        sourceFingerprint,
        targetVersion,
        updatedAt: new Date().toISOString(),
      };
      await writeConversionRecord(dir, record);
    }
  }

  return { target, path: dir, record, hasContent, created };
}

/**
 * 切换 / 导出共用：返回目标模式可用的 store。
 *
 * - 已是目标模式：原样返回；
 * - 当前是工作目录：打开原项目（不转换、不回写）；
 * - 当前是原项目：complete 且有内容的工作目录直接复用，否则全量转换。
 */
export async function ensureWorkModeStore(
  store: ProjectStore,
  target: Edition,
  versions: VersionData,
  exportContext?: ExportContext,
): Promise<WorkModeStoreResult> {
  const mode = normalizeEdition(target);
  if (store.workMode === mode) {
    return { store, warnings: [], reused: true, created: false };
  }

  const pairPath = modePairPath(store);
  if (pairPath && samePath(mirrorRootFor(pairPath, store.workMode), store.root)) {
    if (!(await pathExists(pairPath))) {
      throw new Error(`镜像项目对应的原项目不存在：${pairPath}`);
    }
    const warnings = [
      '已切回原项目；目标模式工作目录中的修改保留在工作目录中，不会写回根目录',
    ];
    const origin = await ProjectStore.open(pairPath);
    if (origin.workMode !== mode) {
      // 原项目磁盘内容与预期不一致（例如被外部改动过）：仍然打开它，只提示。
      warnings.push(
        `原项目实际工作模式为 ${editionLabel(origin.workMode)}，与目标 ${editionLabel(mode)} 不一致；已按磁盘实际内容打开`,
      );
    }
    return { store: origin, warnings, reused: true, created: false };
  }
  if (pairPath) {
    // pair 不再指向当前目录（例如工作目录被单独复制到别处）：把它当作独立
    // 项目，避免切换时跳到旧项目根。
    await store.updateConfig({ modePairPath: undefined });
  }

  const workspace = await ensureWorkModeWorkspace(store, versions);
  const targetVersion = resolveModeVersion(store, mode, versions);
  const label = editionLabel(mode);

  if (
    workspace.record.status === 'complete' &&
    workspace.hasContent &&
    (await hasModeMarker(workspace.path, mode))
  ) {
    const warnings: string[] = [];
    const currentFingerprint = await fingerprintProject(store);
    if (
      workspace.record.sourceFingerprint &&
      workspace.record.sourceFingerprint !== currentFingerprint
    ) {
      warnings.push(
        `源项目内容自上次转换后有变化；已直接复用现有 ${label} 工作目录（未重新转换）`,
      );
    }
    if (workspace.record.targetVersion && workspace.record.targetVersion !== targetVersion) {
      warnings.push(
        `源项目的 ${label} 导出目标版本已从 ${workspace.record.targetVersion} 变为 ${targetVersion}；已直接复用现有 ${label} 工作目录（未重新转换）`,
      );
    }
    if (
      workspace.record.sourceRoot &&
      !samePath(workspace.record.sourceRoot, store.root)
    ) {
      warnings.push(
        `工作目录记录的源项目位置已变化（${workspace.record.sourceRoot} → ${path.resolve(store.root)}）；已直接复用现有 ${label} 工作目录`,
      );
    }
    const opened = await ProjectStore.open(workspace.path);
    return { store: opened, warnings, reused: true, created: false };
  }

  const { warnings } = await convertWorkspaceContent(
    store,
    workspace.path,
    mode,
    versions,
    exportContext,
  );
  const opened = await ProjectStore.open(workspace.path);
  return { store: opened, warnings, reused: false, created: true };
}

/**
 * 强制清空并重新转换目标工作目录（供未来 UI / 测试使用）。
 *
 * 对原项目调用时转换 `other(workMode)`；对工作目录调用时重建它自己。
 */
export async function rebuildWorkModeWorkspace(
  store: ProjectStore,
  target: Edition,
  versions: VersionData,
  exportContext?: ExportContext,
): Promise<WorkModeWorkspaceInfo> {
  const mode = normalizeEdition(target);
  const pairPath = modePairPath(store);
  let source = store;
  let dir: string;

  if (pairPath) {
    if (mode !== store.workMode) {
      throw new Error('工作目录不能创建嵌套工作目录，请先切回原项目');
    }
    if (!(await pathExists(pairPath))) {
      throw new Error(`镜像项目对应的原项目不存在：${pairPath}`);
    }
    source = await ProjectStore.open(pairPath);
    dir = path.resolve(store.root);
  } else {
    if (mode === normalizeEdition(source.workMode)) {
      throw new Error('目标模式与当前模式相同，无需重建工作目录');
    }
    dir = mirrorRootFor(path.resolve(source.root), mode);
  }

  const { record } = await convertWorkspaceContent(source, dir, mode, versions, exportContext);
  return { target: mode, path: dir, record, hasContent: true, created: true };
}

// ---------------------------------------------------------------------------
// Active path / mode switch
// ---------------------------------------------------------------------------

/**
 * 挑选切换后应聚焦的文件：路径映射成功且目标项目里存在就用它，否则回落到
 * 第一个 PNG，再否则第一个文件。都不存在时为 null。
 */
function pickActivePath(
  target: ProjectStore,
  map: (candidate: string) => string | null,
  activePath: string | undefined,
): string | null {
  const files = target.listFiles();
  const has = (candidate: string): boolean => files.some((file) => file.path === candidate);
  if (activePath) {
    const mapped = map(activePath);
    if (mapped && has(mapped)) return mapped;
  }
  const firstPng = files.find((file) => /\.png$/i.test(file.path));
  return firstPng?.path ?? files[0]?.path ?? null;
}

async function applyActivePath(target: ProjectStore, activePath: string | null): Promise<void> {
  const uiState: ProjectUiState = {
    ...defaultProjectUiState(),
    ...(target.config.uiState ?? {}),
    activePath,
    activeSource: 'project',
  };
  // uiState-only 更新不会改写 pack.mcmeta，只落盘 config。
  await target.updateConfig({ uiState });
}

/**
 * 切换项目工作模式（Java / 基岩）。
 *
 * - 已在目标模式：原样返回，不产生任何文件变化。
 * - 当前是工作目录：目标就是原项目 → 直接打开原项目（不回写、不同步）。
 * - 当前是原项目：复用 / 生成 `.linghue/work-modes/<target>` 工作目录并打开。
 */
export async function switchProjectWorkMode(
  store: ProjectStore,
  target: Edition,
  activePath: string | undefined,
  versions: VersionData,
): Promise<WorkModeSwitchOutcome> {
  const mode = normalizeEdition(target);
  if (store.workMode === mode) return { store, warnings: [] };

  const sourceMode = store.workMode;
  const result = await ensureWorkModeStore(store, mode, versions);
  const desired = pickActivePath(
    result.store,
    (candidate) => mapWorkPath(candidate, sourceMode, mode, versions),
    activePath,
  );
  await applyActivePath(result.store, desired);
  return { store: result.store, warnings: result.warnings };
}
