// Player-mode resource pack workspace: imports packs into an app-owned folder,
// builds a mixed-pack atlas catalog, remembers per-group selections and
// resolves export plans. Pure Node on purpose (unit tested, never imports electron).

import { promises as fs, type Dirent, type Stats } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  buildPlayerCatalog,
  defaultPlayerCompatibleVersionIds,
  hasDuplicateSelection,
  joinPlayerPackNames,
  playerPackMetaFormats,
  selectedPackIdsOf,
} from '@shared/player';
import type {
  PlayerCatalog,
  PlayerExportDefaults,
  PlayerExportPlan,
  PlayerExportPlanFile,
  PlayerImportFailure,
  PlayerImportProgress,
  PlayerImportRequest,
  PlayerImportResult,
  PlayerPackFile,
  PlayerPackInfo,
  PlayerPackSourceKind,
  PlayerWorkspaceState,
} from '@shared/player';
import { compareVersionIds } from '@shared/export/versionOrder';
import { isRecord, parseJsonText } from '@shared/jsonText';
import { parsePackMeta, type PackMeta } from '@shared/packmeta';
import type { VersionData } from '@shared/types';
import {
  analyzePlayerBlocks,
  reconcilePlayerBlockSelections,
} from '@shared/playerBlocks';
import type { PlayerBlockAnalysis } from '@shared/playerBlocks';
import { hashBytes } from '../utils/hash';
import {
  assertSafeRelativePath,
  pathExists,
  resolveWithin,
  walkFiles,
  writeFileAtomic,
} from '../utils/fsx';
import { resolvePackFile } from './packSecurity';
import { stagePackSource } from './packImporter';
import type { StagedPackSource } from './packImporter';
import { PlayerRelatedFileResolver } from './playerRelatedFiles';

/** File name of the workspace metadata inside the workspace root. */
export const PLAYER_WORKSPACE_FILE = 'workspace.json';
/** Folder (inside the workspace root) holding one sub-folder per imported pack. */
export const PLAYER_PACKS_DIR = 'packs';
/** Bumped only when the on-disk shape changes incompatibly. */
export const PLAYER_WORKSPACE_VERSION = 1;

interface StoredPlayerPack extends PlayerPackInfo {
  files: PlayerPackFile[];
}

interface PlayerWorkspaceFile {
  version: number;
  packs: StoredPlayerPack[];
  selections: Record<string, string>;
  duplicateSelections?: Record<string, string[]>;
}

interface ParsedWorkspaceFile {
  packs: StoredPlayerPack[];
  selections: Record<string, string>;
  duplicateSelections: Record<string, string[]>;
}

function comparePlainStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || '未知错误';
  const text = String(error);
  return text || '未知错误';
}

function clampPlayerImportPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

function sameSelectionRecord(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function sameDuplicateSelections(
  a: Readonly<Record<string, readonly string[]>>,
  b: Readonly<Record<string, readonly string[]>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const right = b[key];
    const left = a[key];
    if (!right || !left || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return false;
    }
  }
  return true;
}

/** Drops extras that no longer match a candidate or a primary selected source. */
function reconcileDuplicateSelections(
  catalog: PlayerCatalog,
  selections: Readonly<Record<string, string>>,
  duplicates: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  const groups = new Map(catalog.groups.map((group) => [group.group, group] as const));
  const result: Record<string, string[]> = {};
  for (const [groupKey, extras] of Object.entries(duplicates)) {
    const primary = selections[groupKey];
    const group = groups.get(groupKey);
    if (!primary || !group) continue;
    const available = new Set(group.candidates.map((candidate) => candidate.packId));
    const unique: string[] = [];
    for (const id of extras) {
      if (typeof id !== 'string' || id.length === 0 || id === primary) continue;
      if (!available.has(id) || unique.includes(id)) continue;
      unique.push(id);
    }
    if (unique.length > 0) result[groupKey] = unique;
  }
  return result;
}

function playerImportName(sourcePath: string, folder: boolean): string {
  const raw = folder ? path.basename(sourcePath) : path.parse(sourcePath).name;
  return raw.trim() || '材质包';
}

function toPackInfo(pack: StoredPlayerPack): PlayerPackInfo {
  return {
    id: pack.id,
    name: pack.name,
    description: pack.description,
    sourcePath: pack.sourcePath,
    sourceName: pack.sourceName,
    sourceKind: pack.sourceKind,
    importedAt: pack.importedAt,
    fileCount: pack.fileCount,
    bytes: pack.bytes,
    declaredFormats: [...pack.declaredFormats],
  };
}

/** Non-following file-kind probe (`other` covers missing paths, links and special files). */
async function lstatKind(target: string): Promise<'file' | 'directory' | 'other'> {
  try {
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink()) return 'other';
    if (stat.isFile()) return 'file';
    if (stat.isDirectory()) return 'directory';
    return 'other';
  } catch {
    return 'other';
  }
}

async function readRelativeFile(root: string, relative: string): Promise<Uint8Array> {
  const absolute = await resolvePackFile(root, relative);
  return fs.readFile(absolute);
}

async function readPackMeta(root: string): Promise<PackMeta | null> {
  try {
    const text = Buffer.from(await readRelativeFile(root, 'pack.mcmeta'))
      .toString('utf8')
      .replace(/^\uFEFF/, '');
    return parsePackMeta(parseJsonText(text));
  } catch {
    // A missing or malformed pack.mcmeta is tolerated (formats [] / description '').
    return null;
  }
}

function packDescription(meta: PackMeta): string {
  const description: unknown = meta.pack.description;
  if (typeof description === 'string') return description;
  if (isRecord(description) && typeof description.text === 'string') return description.text;
  return '';
}

function normalizeStoredFile(raw: unknown): PlayerPackFile | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.path !== 'string' || typeof raw.hash !== 'string') return null;
  if (typeof raw.size !== 'number' || !Number.isFinite(raw.size) || raw.size < 0) return null;
  let safe: string;
  try {
    safe = assertSafeRelativePath(raw.path);
  } catch {
    return null;
  }
  if (safe !== raw.path || !safe.startsWith('assets/')) return null;
  return { path: safe, size: raw.size, hash: raw.hash };
}

function normalizeStoredPack(raw: unknown): StoredPlayerPack | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.includes('/')) return null;
  try {
    if (assertSafeRelativePath(raw.id) !== raw.id) return null;
  } catch {
    return null;
  }
  if (!Array.isArray(raw.files)) return null;
  const seen = new Set<string>();
  const files: PlayerPackFile[] = [];
  let bytes = 0;
  for (const item of raw.files) {
    const file = normalizeStoredFile(item);
    if (!file || seen.has(file.path)) continue;
    seen.add(file.path);
    files.push(file);
    bytes += file.size;
  }
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name : '材质包';
  const sourceKind: PlayerPackSourceKind = raw.sourceKind === 'archive' ? 'archive' : 'folder';
  const formats: number[] = [];
  if (Array.isArray(raw.declaredFormats)) {
    for (const value of raw.declaredFormats) {
      if (typeof value === 'number' && Number.isInteger(value) && value > 0 && !formats.includes(value)) {
        formats.push(value);
      }
    }
  }
  formats.sort((a, b) => a - b);
  return {
    id: raw.id,
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    sourcePath: typeof raw.sourcePath === 'string' ? raw.sourcePath : '',
    sourceName: typeof raw.sourceName === 'string' ? raw.sourceName : name,
    sourceKind,
    importedAt:
      typeof raw.importedAt === 'string' && raw.importedAt.length > 0
        ? raw.importedAt
        : new Date(0).toISOString(),
    fileCount: files.length,
    bytes,
    declaredFormats: formats,
    files,
  };
}

/** Parses and validates the on-disk workspace. Throws for malformed documents. */
function parseWorkspaceFile(raw: string): ParsedWorkspaceFile {
  const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!isRecord(parsed)) throw new Error('workspace.json 根节点不是对象');
  if (parsed.version !== PLAYER_WORKSPACE_VERSION) throw new Error('workspace.json 版本不受支持');
  if (!Array.isArray(parsed.packs)) throw new Error('workspace.json 的 packs 不是数组');
  const selectionsRaw: unknown = parsed.selections;
  if (selectionsRaw !== undefined && !isRecord(selectionsRaw)) {
    throw new Error('workspace.json 的 selections 不是对象');
  }
  const duplicateRaw: unknown = parsed.duplicateSelections;
  if (duplicateRaw !== undefined && !isRecord(duplicateRaw)) {
    throw new Error('workspace.json 的 duplicateSelections 不是对象');
  }
  const packs: StoredPlayerPack[] = [];
  const seen = new Set<string>();
  for (const item of parsed.packs) {
    const pack = normalizeStoredPack(item);
    if (!pack || seen.has(pack.id)) continue;
    seen.add(pack.id);
    packs.push(pack);
  }
  const selections: Record<string, string> = {};
  for (const [group, value] of Object.entries(isRecord(selectionsRaw) ? selectionsRaw : {})) {
    if (group.length === 0) continue;
    if (typeof value === 'string' && value.length > 0) selections[group] = value;
  }
  const duplicateSelections: Record<string, string[]> = {};
  for (const [group, value] of Object.entries(isRecord(duplicateRaw) ? duplicateRaw : {})) {
    if (group.length === 0 || !Array.isArray(value)) continue;
    const ids: string[] = [];
    for (const id of value) {
      if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id);
    }
    if (ids.length > 0) duplicateSelections[group] = ids;
  }
  return { packs, selections, duplicateSelections };
}

/**
 * Stores a player's imported Java resource packs, builds the multi-pack atlas
 * catalog, remembers per-group (per-content) selections, reads pack files,
 * resolves export selections and computes export defaults.
 *
 * Packs are immutable copies under `<workspaceDir>/packs/<uuid>`; source packs
 * are never modified. All mutations are serialized through a promise queue and
 * workspace.json is written atomically.
 */
export class PlayerWorkspaceService {
  readonly workspaceDir: string;
  private readonly workspaceFile: string;
  private readonly packsDir: string;
  private packs: StoredPlayerPack[] = [];
  private selections: Record<string, string> = {};
  private duplicateSelections: Record<string, string[]> = {};
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private catalogCache: PlayerCatalog | null = null;
  /** Cached block grouping; recomputed only when the pack set changes. */
  private blockAnalysis: PlayerBlockAnalysis | null = null;

  constructor(workspaceDir: string) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.workspaceFile = path.join(this.workspaceDir, PLAYER_WORKSPACE_FILE);
    this.packsDir = path.join(this.workspaceDir, PLAYER_PACKS_DIR);
  }

  /** Runs tasks one after another so read-modify-write cycles never interleave. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Reads workspace.json once. Missing or corrupt files fall back to an empty workspace. */
  async load(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.enqueue(() => this.readFromDisk());
    }
    await this.loadPromise;
  }

  private async readFromDisk(): Promise<void> {
    let packs: StoredPlayerPack[] = [];
    let selections: Record<string, string> = {};
    let duplicateSelections: Record<string, string[]> = {};
    try {
      const raw = await fs.readFile(this.workspaceFile, 'utf8');
      const parsed = parseWorkspaceFile(raw);
      packs = parsed.packs;
      selections = parsed.selections;
      duplicateSelections = parsed.duplicateSelections;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[PlayerWorkspaceService] workspace.json 读取失败，已回退为空工作区：', error);
      }
    }
    this.packs = packs;
    this.selections = selections;
    this.duplicateSelections = duplicateSelections;
    await this.refreshBlockAnalysis();
    this.loaded = true;
  }

  private invalidateCatalog(): void {
    this.catalogCache = null;
  }

  /**
   * Reads blockstate/model/lang text straight from the immutable pack folders
   * and builds the cached block grouping. The returned reader never resolves
   * missing files or rejects, so malformed/missing pack content cannot break
   * catalog building.
   */
  private async computeBlockAnalysis(): Promise<PlayerBlockAnalysis> {
    const packs = this.packs;
    const roots = new Map<string, string>();
    const fileSets = new Map<string, Set<string>>();
    for (const pack of packs) {
      try {
        roots.set(pack.id, await this.resolvePackRoot(pack));
      } catch {
        // A missing/invalid folder simply yields no readable text for that pack.
      }
      fileSets.set(pack.id, new Set(pack.files.map((file) => file.path)));
    }
    return analyzePlayerBlocks(
      packs.map((pack) => ({ info: { id: pack.id, name: pack.name }, files: pack.files })),
      async (packId, filePath) => {
        const root = roots.get(packId);
        if (!root || !fileSets.get(packId)?.has(filePath)) return null;
        try {
          const bytes = await readRelativeFile(root, filePath);
          return Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '');
        } catch {
          return null;
        }
      },
    );
  }

  /**
   * Recomputes the cached block analysis after load/import/remove/clear and
   * reconciles stale selections. Selection patches never call this, so they
   * never re-read pack files.
   */
  private async refreshBlockAnalysis(): Promise<void> {
    let analysis: PlayerBlockAnalysis;
    try {
      analysis = await this.computeBlockAnalysis();
    } catch (error) {
      console.warn('[PlayerWorkspaceService] 方块分组分析失败，已回退为平面分组：', error);
      analysis = { groups: [], aliases: {} };
    }
    this.blockAnalysis = analysis;
    this.invalidateCatalog();
    // Old flat selections whose group no longer exists are remapped to the
    // unambiguous consumed block group when the selected pack still owns that
    // content; otherwise they are cleared, so an export never silently targets
    // the wrong block or crashes on a stale key.
    const reconciled = reconcilePlayerBlockSelections(this.getCatalog(), analysis.aliases, this.selections);
    if (!sameSelectionRecord(reconciled, this.selections)) {
      this.selections = reconciled;
      this.invalidateCatalog();
    }
    // Extras are only meaningful while their primary source still exists and
    // both pack versions are real candidates. Reconcile them after the primary
    // remap so an unresolved conflict never leaks into export state.
    const reconciledExtras = reconcileDuplicateSelections(
      this.getCatalog(),
      this.selections,
      this.duplicateSelections,
    );
    if (!sameDuplicateSelections(reconciledExtras, this.duplicateSelections)) {
      this.duplicateSelections = reconciledExtras;
      this.invalidateCatalog();
    }
  }

  private getCatalog(): PlayerCatalog {
    if (this.catalogCache === null) {
      this.catalogCache = buildPlayerCatalog(
        this.packs.map((pack) => ({ info: { id: pack.id, name: pack.name }, files: pack.files })),
        this.selections,
        this.blockAnalysis,
        this.duplicateSelections,
      );
    }
    return this.catalogCache;
  }

  /** Snapshot for the renderer. Synchronous after {@link load}. */
  state(): PlayerWorkspaceState {
    const catalog = this.getCatalog();
    const packs = this.packs.map(toPackInfo);
    const selectedPackIds = new Set<string>();
    for (const group of catalog.groups) {
      for (const packId of selectedPackIdsOf(group)) selectedPackIds.add(packId);
    }
    const mixedPackIds: string[] = [];
    const mixedPackNames: string[] = [];
    for (const pack of packs) {
      if (!selectedPackIds.has(pack.id)) continue;
      mixedPackIds.push(pack.id);
      mixedPackNames.push(pack.name);
    }
    const hasSelection = catalog.selectedGroupCount > 0;
    const defaultPackName = hasSelection
      ? joinPlayerPackNames(mixedPackNames)
      : joinPlayerPackNames(packs.map((pack) => pack.name));
    return {
      workspacePath: this.workspaceDir,
      packs,
      selections: { ...this.selections },
      duplicateSelections: Object.fromEntries(
        Object.entries(this.duplicateSelections).map(([group, ids]) => [group, [...ids]]),
      ),
      mixedPackIds,
      mixedPackNames,
      defaultPackName,
      selectedFileCount: catalog.selectedFileCount,
    };
  }

  async catalog(): Promise<PlayerCatalog> {
    await this.load();
    return this.getCatalog();
  }

  private async persist(): Promise<void> {
    const payload: PlayerWorkspaceFile = {
      version: PLAYER_WORKSPACE_VERSION,
      packs: this.packs.map((pack) => ({
        ...pack,
        declaredFormats: [...pack.declaredFormats],
        files: pack.files.map((file) => ({ ...file })),
      })),
      selections: { ...this.selections },
      duplicateSelections: Object.fromEntries(
        Object.entries(this.duplicateSelections).map(([group, ids]) => [group, [...ids]]),
      ),
    };
    await writeFileAtomic(this.workspaceFile, JSON.stringify(payload, null, 2));
  }

  /**
   * Stages, validates, moves, indexes and reads metadata for one source.
   * Throws on any failure; staging and any partially created target folder are
   * removed before the error escapes. Progress updates are best-effort: a
   * throwing listener never interrupts the import.
   */
  private async importOne(
    source: string,
    onWarning?: (message: string) => void,
    onProgress?: (progress: PlayerImportProgress) => void,
    batch?: { index: number; total: number },
  ): Promise<StoredPlayerPack> {
    if (typeof source !== 'string' || source.trim().length === 0) throw new Error('材质包路径不能为空');
    const sourcePath = path.resolve(source);
    const index = batch?.index ?? 0;
    const total = batch?.total ?? 1;
    const span = total > 0 ? 100 / total : 0;
    const basePercent = index * span;
    const endPercent = (index + 1) * span;
    const sourceKind = await lstatKind(sourcePath);
    const sourceIsFolder = sourceKind === 'directory';
    const progressName = playerImportName(sourcePath, sourceIsFolder);
    let lastPercent = basePercent;
    let lastReported = Math.round(basePercent);
    const report = (percent: number, message: string): void => {
      const clamped = clampPlayerImportPercent(percent);
      lastPercent = clamped;
      lastReported = Math.round(clamped);
      if (!onProgress) return;
      try {
        onProgress({
          sourcePath,
          sourceName: progressName,
          index,
          total,
          percent: clamped,
          message,
        });
      } catch {
        // A broken progress listener must never interrupt an import.
      }
    };
    report(basePercent, `正在读取 ${progressName} 材质包`);
    if (sourceKind === 'file' || sourceKind === 'directory') {
      // Show the staging phase before the first importer callback arrives so
      // small folders/archives still surface their unpack/copy wording.
      report(
        basePercent + span * 0.05,
        `${sourceIsFolder ? '正在复制' : '正在解包'} ${progressName} 材质包`,
      );
    }
    let staged: StagedPackSource | null = null;
    let target: string | null = null;
    let moved = false;
    try {
      staged = await stagePackSource({
        sourcePath,
        kind: 'drop',
        destinationParent: this.packsDir,
        onWarning,
        requirePackContent: false,
        onProgress: (progress) => {
          const ratio =
            progress.total > 0
              ? Math.min(1, Math.max(0, progress.done / progress.total))
              : Math.min(1, Math.max(0, progress.done / 100));
          report(
            basePercent + span * (0.05 + 0.3 * ratio),
            `${sourceIsFolder ? '正在复制' : '正在解包'} ${progressName} 材质包`,
          );
        },
      });
      const root = staged.root;
      const hasMeta = (await lstatKind(path.join(root, 'pack.mcmeta'))) === 'file';
      const hasAssets = (await lstatKind(path.join(root, 'assets'))) === 'directory';
      if (!hasMeta && !hasAssets) {
        if ((await lstatKind(path.join(root, 'manifest.json'))) === 'file') {
          throw new Error('这是基岩版材质包，玩家模式仅支持 Java 版材质包');
        }
        throw new Error('没有找到 Java 材质包内容：根目录需要 pack.mcmeta 或 assets 目录');
      }

      const id = randomUUID();
      target = resolveWithin(this.packsDir, id);
      if (await pathExists(target)) throw new Error('无法为材质包分配唯一的存储目录');
      await fs.rename(root, target);
      moved = true;

      // Only Java base assets are indexed; root metadata, overlays and other
      // files stay in the pack folder but are never exported.
      const assetPaths = (await walkFiles(target)).filter((relative) =>
        relative.startsWith('assets/'),
      );
      const files: PlayerPackFile[] = [];
      let bytes = 0;
      for (let position = 0; position < assetPaths.length; position += 1) {
        const relative = assetPaths[position]!;
        const data = await readRelativeFile(target, relative);
        files.push({ path: relative, size: data.byteLength, hash: hashBytes(data) });
        bytes += data.byteLength;
        const percent = basePercent + span * (0.35 + 0.65 * ((position + 1) / assetPaths.length));
        if (
          position === 0 ||
          position === assetPaths.length - 1 ||
          Math.round(percent) >= lastReported + 1
        ) {
          report(percent, `正在解析 ${progressName} 材质包`);
        }
      }
      if (files.length === 0) throw new Error('材质包中没有可用的 assets 资源文件');

      const displayName = staged.folder ? path.basename(sourcePath) : path.parse(sourcePath).name;
      const name = displayName.trim() || '材质包';
      const meta = hasMeta ? await readPackMeta(target) : null;
      report(endPercent, `已解析 ${progressName} 材质包`);
      return {
        id,
        name,
        description: meta ? packDescription(meta) : '',
        sourcePath,
        sourceName: path.basename(sourcePath),
        sourceKind: staged.folder ? 'folder' : 'archive',
        importedAt: new Date().toISOString(),
        fileCount: files.length,
        bytes,
        declaredFormats: meta ? playerPackMetaFormats(meta) : [],
        files,
      };
    } catch (error) {
      report(lastPercent, `无法导入 ${progressName} 材质包`);
      if (moved && target !== null) {
        await fs.rm(target, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      }
      throw error;
    } finally {
      if (staged !== null) await staged.cleanup();
    }
  }

  async importPacks(
    request: PlayerImportRequest,
    onWarning?: (message: string) => void,
    onProgress?: (progress: PlayerImportProgress) => void,
  ): Promise<PlayerImportResult> {
    await this.load();
    return this.enqueue(async () => {
      const imported: PlayerPackInfo[] = [];
      const failures: PlayerImportFailure[] = [];
      const sourcePaths = Array.isArray(request?.sourcePaths) ? request.sourcePaths : [];
      const total = sourcePaths.length;
      // Remember the latest update so the final "done" event can inherit its source.
      let lastProgress: PlayerImportProgress | null = null;
      const report = (progress: PlayerImportProgress): void => {
        lastProgress = progress;
        if (!onProgress) return;
        try {
          onProgress(progress);
        } catch {
          // Progress listeners are best-effort and must not break imports.
        }
      };
      // Read through a function so TypeScript sees the closure assignment.
      const latestProgress = (): PlayerImportProgress | null => lastProgress;
      for (let index = 0; index < sourcePaths.length; index += 1) {
        const source = sourcePaths[index]!;
        try {
          const pack = await this.importOne(source, onWarning, report, { index, total });
          this.packs.push(pack);
          imported.push(toPackInfo(pack));
        } catch (error) {
          failures.push({
            sourcePath:
              typeof source === 'string' && source.trim().length > 0
                ? path.resolve(source)
                : String(source),
            message: errorMessage(error),
          });
        }
      }
      if (imported.length > 0) {
        await this.refreshBlockAnalysis();
        await this.persist();
      }
      if (total > 0) {
        const lastSource = sourcePaths[total - 1];
        const fallbackPath =
          typeof lastSource === 'string' && lastSource.trim().length > 0
            ? path.resolve(lastSource)
            : String(lastSource);
        report({
          sourcePath: latestProgress()?.sourcePath ?? fallbackPath,
          sourceName: latestProgress()?.sourceName ?? '材质包',
          index: total - 1,
          total,
          percent: 100,
          message: '材质包导入完成',
        });
      }
      return { state: this.state(), imported, failures };
    });
  }

  async setSelections(
    patch: Record<string, string | string[] | null>,
  ): Promise<PlayerWorkspaceState> {
    await this.load();
    return this.enqueue(async () => {
      if (!isRecord(patch)) throw new Error('内容选择格式无效');
      const entries = Object.entries(patch);
      if (entries.length === 0) return this.state();
      const catalog = this.getCatalog();
      const groups = new Map(catalog.groups.map((group) => [group.group, group] as const));
      // Validate every entry before touching the stored selections.
      const changes = new Map<string, { primary: string | null; extras: string[] }>();
      for (const [groupKey, rawValue] of entries) {
        const group = groups.get(groupKey);
        if (!group) throw new Error(`图鉴中不存在该内容分组：${groupKey}`);
        if (rawValue === null || rawValue === undefined || rawValue === '') {
          changes.set(groupKey, { primary: null, extras: [] });
          continue;
        }
        const values = Array.isArray(rawValue) ? rawValue : [rawValue];
        if (values.length === 0) {
          changes.set(groupKey, { primary: null, extras: [] });
          continue;
        }
        const ids: string[] = [];
        for (const value of values) {
          if (typeof value !== 'string' || value.length === 0) {
            throw new Error(`材质包选择值无效：${groupKey}`);
          }
          if (!group.candidates.some((candidate) => candidate.packId === value)) {
            throw new Error(`材质包不存在或不包含该内容分组（${groupKey}）：${value}`);
          }
          if (!ids.includes(value)) ids.push(value);
        }
        changes.set(groupKey, { primary: ids[0]!, extras: ids.slice(1) });
      }
      for (const [groupKey, change] of changes) {
        if (change.primary === null) {
          delete this.selections[groupKey];
          delete this.duplicateSelections[groupKey];
          continue;
        }
        this.selections[groupKey] = change.primary;
        if (change.extras.length > 0) this.duplicateSelections[groupKey] = change.extras;
        else delete this.duplicateSelections[groupKey];
      }
      this.invalidateCatalog();
      await this.persist();
      return this.state();
    });
  }

  async removePack(packId: string): Promise<PlayerWorkspaceState> {
    await this.load();
    return this.enqueue(async () => {
      const index = this.packs.findIndex((pack) => pack.id === packId);
      if (index === -1) throw new Error(`材质包不存在：${packId}`);
      const pack = this.packs[index]!;
      let directory: string;
      try {
        directory = resolveWithin(this.packsDir, pack.id);
      } catch {
        throw new Error(`材质包目录不合法：${packId}`);
      }
      let stat: Stats | null = null;
      try {
        stat = await fs.lstat(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new Error(`无法检查材质包目录：${packId}`);
        }
      }
      if (stat !== null) {
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new Error(`材质包目录不安全，已拒绝删除：${packId}`);
        }
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
      }
      this.packs.splice(index, 1);
      for (const [groupKey, selectedPackId] of Object.entries(this.selections)) {
        if (selectedPackId !== pack.id) continue;
        const extras = (this.duplicateSelections[groupKey] ?? []).filter((id) => id !== pack.id);
        delete this.selections[groupKey];
        const promoted = extras[0];
        if (promoted !== undefined) {
          this.selections[groupKey] = promoted;
          if (extras.length > 1) this.duplicateSelections[groupKey] = extras.slice(1);
          else delete this.duplicateSelections[groupKey];
        } else {
          delete this.duplicateSelections[groupKey];
        }
      }
      for (const [groupKey, extras] of Object.entries(this.duplicateSelections)) {
        if (!extras.includes(pack.id)) continue;
        const next = extras.filter((id) => id !== pack.id);
        if (next.length > 0) this.duplicateSelections[groupKey] = next;
        else delete this.duplicateSelections[groupKey];
      }
      await this.refreshBlockAnalysis();
      await this.persist();
      return this.state();
    });
  }

  async clear(): Promise<PlayerWorkspaceState> {
    await this.load();
    return this.enqueue(async () => {
      let entries: Dirent[] = [];
      try {
        entries = await fs.readdir(this.packsDir, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      for (const entry of entries) {
        // Never follow links: only real pack directories are removed.
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const directory = resolveWithin(this.packsDir, entry.name);
        if (path.dirname(directory) !== path.resolve(this.packsDir)) continue;
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
      }
      this.packs = [];
      this.selections = {};
      this.duplicateSelections = {};
      await this.refreshBlockAnalysis();
      await this.persist();
      return this.state();
    });
  }

  /** Resolves (and checks) the real folder of an imported pack without following links. */
  private async resolvePackRoot(pack: StoredPlayerPack): Promise<string> {
    let root: string;
    try {
      root = resolveWithin(this.packsDir, pack.id);
    } catch {
      throw new Error(`材质包目录不合法：${pack.name}`);
    }
    let stat: Stats;
    try {
      stat = await fs.lstat(root);
    } catch {
      throw new Error(`材质包文件夹已丢失：${pack.name}`);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`材质包文件夹不安全：${pack.name}`);
    }
    return root;
  }

  async readFile(packId: string, relPath: string): Promise<Uint8Array> {
    await this.load();
    const pack = this.packs.find((item) => item.id === packId);
    if (!pack) throw new Error(`材质包不存在：${packId}`);
    if (typeof relPath !== 'string' || !pack.files.some((file) => file.path === relPath)) {
      throw new Error(`材质包中不存在该文件：${String(relPath)}`);
    }
    const root = await this.resolvePackRoot(pack);
    const absolute = await resolvePackFile(root, relPath);
    try {
      return await fs.readFile(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`材质包文件已丢失：${relPath}`);
      }
      throw new Error(`无法读取材质包文件 ${relPath}：${errorMessage(error)}`);
    }
  }

  async exportDefaults(versionData: VersionData): Promise<PlayerExportDefaults> {
    await this.load();
    const catalog = this.getCatalog();
    const state = this.state();
    const java = versionData.java;
    const duplicateCount =
      catalog.duplicateGroupCount ?? catalog.groups.filter(hasDuplicateSelection).length;
    const canExport =
      catalog.selectedGroupCount > 0 && this.packs.length > 0 && duplicateCount === 0;
    const hasSelection = catalog.selectedGroupCount > 0;
    const contributingPackIds = hasSelection ? [...state.mixedPackIds] : this.packs.map((pack) => pack.id);
    const contributingPackNames = hasSelection ? [...state.mixedPackNames] : this.packs.map((pack) => pack.name);
    const contributing = new Set(contributingPackIds);
    const formats = new Set<number>();
    for (const pack of this.packs) {
      if (!contributing.has(pack.id)) continue;
      for (const format of pack.declaredFormats) formats.add(format);
    }
    const versions = defaultPlayerCompatibleVersionIds(formats, java);
    const availableVersions = [...java].sort(
      (a, b) => a.order - b.order || compareVersionIds(a.id, b.id),
    );
    const result: PlayerExportDefaults = {
      packName: state.defaultPackName,
      versions,
      availableVersions,
      contributingPackIds,
      contributingPackNames,
      canExport,
    };
    if (this.packs.length === 0) result.reason = '请先导入材质包';
    else if (!hasSelection) result.reason = '请先在图鉴中选择要混搭的内容';
    else if (duplicateCount > 0) {
      result.reason = `有 ${duplicateCount} 项内容同时选择了多个材质包版本，请先在右侧重复列表中选择要使用的版本`;
    }
    return result;
  }

  async exportSelectionPlan(): Promise<PlayerExportPlan> {
    await this.load();
    const catalog = this.getCatalog();
    if (catalog.selectedGroupCount === 0) throw new Error('请先在图鉴中选择要混搭的内容');
    const duplicateCount =
      catalog.duplicateGroupCount ?? catalog.groups.filter(hasDuplicateSelection).length;
    if (duplicateCount > 0) {
      throw new Error(`有 ${duplicateCount} 项内容同时选择了多个材质包版本，请先处理重复内容`);
    }

    // Never silently export a partial mix when a remembered selection is stale.
    const groupsByKey = new Map(catalog.groups.map((group) => [group.group, group] as const));
    for (const [groupKey, packId] of Object.entries(this.selections)) {
      const group = groupsByKey.get(groupKey);
      if (!group) {
        throw new Error(`已选择的内容分组不存在：${groupKey}，请重新选择后再导出`);
      }
      if (!group.candidates.some((candidate) => candidate.packId === packId)) {
        throw new Error(`已选择的内容分组所对应的材质包不存在：${groupKey}，请重新选择后再导出`);
      }
    }

    const records = new Map(this.packs.map((pack) => [pack.id, pack] as const));
    const filesByPack = new Map<string, Map<string, PlayerPackFile>>();
    for (const pack of this.packs) {
      filesByPack.set(pack.id, new Map(pack.files.map((file) => [file.path, file] as const)));
    }

    // Known blockstate ids are shared across packs so a file such as
    // `stone_bricks_double` belongs to stone_bricks while `acacia_planks_double`
    // belongs to acacia_planks. This keeps other selectable blocks out of a
    // selected block's family.
    const knownBlockIds = new Map<string, Set<string>>();
    const rememberBlockId = (namespace: string, id: string): void => {
      const key = namespace.toLowerCase();
      const value = path.posix.basename(id).toLowerCase();
      let ids = knownBlockIds.get(key);
      if (!ids) {
        ids = new Set<string>();
        knownBlockIds.set(key, ids);
      }
      ids.add(value);
    };
    for (const pack of this.packs) {
      for (const file of pack.files) {
        const match = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/i.exec(file.path);
        if (match) rememberBlockId(match[1]!, match[2]!);
      }
    }
    for (const group of catalog.groups) {
      if (group.kind !== 'block') continue;
      const match = /^([^:]+):block:(.+)$/.exec(group.group);
      if (match) rememberBlockId(match[1]!, match[2]!);
    }

    const resolvers = new Map<string, PlayerRelatedFileResolver>();
    const resolverFor = (packId: string): PlayerRelatedFileResolver => {
      const existing = resolvers.get(packId);
      if (existing) return existing;
      const record = records.get(packId);
      if (!record) throw new Error(`已选择的材质包不存在：${packId}`);
      const available = filesByPack.get(packId);
      if (!available) throw new Error(`已选择的材质包不存在：${packId}`);
      let rootPromise: Promise<string> | null = null;
      const resolver = new PlayerRelatedFileResolver({
        files: [...available.keys()],
        readText: async (filePath) => {
          if (!rootPromise) rootPromise = this.resolvePackRoot(record);
          const root = await rootPromise;
          const bytes = await readRelativeFile(root, filePath);
          return Buffer.from(bytes).toString('utf8');
        },
        blockstateIdsByNamespace: knownBlockIds,
      });
      resolvers.set(packId, resolver);
      return resolver;
    };

    // Every selected group resolves its own related-file closure inside its
    // chosen pack: catalog files, same-identity variants, forward references
    // (JSON/OBJ/MTL), OptiFine metadata and texture metadata pairs.
    const picked = new Map<string, { packId: string; group: string }>();
    const selectedGroups = catalog.groups
      .filter((group) => group.selectedPackId !== null)
      .sort((a, b) => comparePlainStrings(a.group, b.group));
    const items: PlayerExportPlan["items"] = [];
    for (const group of selectedGroups) {
      const candidate = group.candidates.find((item) => item.packId === group.selectedPackId);
      if (!candidate) {
        throw new Error(`已选择的内容分组缺少对应材质包：${group.group}，请重新选择后再导出`);
      }
      const resolver = resolverFor(candidate.packId);
      const related = await resolver.expand({
        group: group.group,
        id: group.id,
        kind: group.kind,
        files: candidate.files.map((file) => file.path),
      });
      for (const filePath of related) {
        picked.set(filePath, { packId: candidate.packId, group: group.group });
      }
      items.push({
        group: group.group,
        label: group.label,
        packId: candidate.packId,
        packName: candidate.packName,
        fileCount: 0,
      });
    }

    const files: PlayerExportPlanFile[] = [];
    const usedPackIds = new Set<string>();
    const fileCounts = new Map<string, number>();
    for (const [filePath, owner] of picked) {
      const record = records.get(owner.packId);
      if (!record) throw new Error(`已选择的材质包不存在：${owner.packId}`);
      files.push({
        path: filePath,
        packId: owner.packId,
        packName: record.name,
        group: owner.group,
      });
      usedPackIds.add(owner.packId);
      fileCounts.set(owner.group, (fileCounts.get(owner.group) ?? 0) + 1);
    }
    files.sort((a, b) => comparePlainStrings(a.path, b.path));
    for (const item of items) item.fileCount = fileCounts.get(item.group) ?? 0;
    const contributingPacks = this.packs
      .filter((pack) => usedPackIds.has(pack.id))
      .map(toPackInfo);
    const state = this.state();
    return { defaultPackName: state.defaultPackName, contributingPacks, files, items };
  }
}
