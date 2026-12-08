import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { strFromU8 } from 'fflate';
import type {
  Edition,
  FileEntry,
  ModelElementGroup,
  ProjectConfig,
  ProjectEditorView,
  ProjectOverlayInfo,
  ProjectSessionInfo,
  ProjectUiState,
  ProgressState,
  ReferenceManifest,
  ReferenceSummary,
  SnapshotManifest,
  SnapshotRecord,
} from '@shared/types';
import { PROJECT_FORMAT_VERSION } from '@shared/types';
import { nextPackVersion, resolvePackVersion } from '@shared/packVersion';
import { normalizeDrawQueue } from '@shared/drawQueue';
import type { PackMeta } from '@shared/packmeta';
import {
  overlayFormatRange,
  packSupportedRange,
  parsePackMeta,
  serializePackMeta,
} from '@shared/packmeta';
import {
  assertSafeRelativePath,
  ensureDir,
  pathExists,
  removeDir,
  resolveWithin,
  walkDirectories,
  walkFiles,
  writeFileAtomic,
} from '../utils/fsx';
import { hashBytes } from '../utils/hash';
import { jsonToBytes, unpackZip } from '../utils/zip';

type StoreEvent = 'changed' | 'saved' | 'autosaved' | 'save-failed';

/** Hidden folder holding LingHue metadata; the game ignores it. */
export const PROJECT_INTERNAL_DIR = '.linghue';

const DEFAULT_PACK_FORMAT = 46;
const DEFAULT_AUTOSAVE_SECONDS = 120;

export function defaultProjectUiState(): ProjectUiState {
  return {
    activePath: null,
    activeSource: 'project',
    expandedProject: [],
    expandedReference: [],
    expandedInitialized: false,
    fileView: 'project',
    treeView: 'list',
    collapsedGalleryDirs: [],
    activeEditor: 'texture',
  };
}

const PROJECT_EDITORS: ProjectEditorView[] = [
  'texture',
  'animation',
  'model',
  'json',
  'text',
  'preview',
  'queue',
  'diff',
  'reference',
];

function normalizeProjectEditor(value: unknown): ProjectEditorView {
  return PROJECT_EDITORS.includes(value as ProjectEditorView)
    ? (value as ProjectEditorView)
    : 'texture';
}

function normalizeProjectUiState(raw: unknown): ProjectUiState {
  const value = raw && typeof raw === 'object' ? (raw as Partial<ProjectUiState>) : {};
  const strings = (input: unknown): string[] =>
    Array.isArray(input)
      ? [...new Set(input.filter((item): item is string => typeof item === 'string' && item.length > 0))]
      : [];
  return {
    activePath: typeof value.activePath === 'string' ? value.activePath : null,
    activeSource: value.activeSource === 'reference' ? 'reference' : 'project',
    expandedProject: strings(value.expandedProject),
    expandedReference: strings(value.expandedReference),
    expandedInitialized: value.expandedInitialized === true,
    fileView: value.fileView === 'reference' ? 'reference' : 'project',
    treeView: value.treeView === 'gallery' ? 'gallery' : 'list',
    collapsedGalleryDirs: strings(value.collapsedGalleryDirs),
    activeEditor: normalizeProjectEditor(value.activeEditor),
  };
}

/** 缺省工作模式是 Java（老旧项目 / 未写入 workMode 的项目都按 Java 处理）。 */
export function normalizeWorkMode(value: unknown): Edition {
  return value === 'bedrock' ? 'bedrock' : 'java';
}

export function defaultProjectConfig(name: string): ProjectConfig {
  const now = new Date().toISOString();
  return {
    formatVersion: PROJECT_FORMAT_VERSION,
    name,
    description: '',
    // 工作模式：Java 项目根是材质包（pack.mcmeta + assets/），基岩项目根是
    // 基岩资源包（manifest.json + textures/ + texts/）。镜像项目的 workMode
    // 是目标模式，modePairPath 指回原项目。
    workMode: 'java',
    packVersion: 'v1.0',
    createdAt: now,
    updatedAt: now,
    uiState: defaultProjectUiState(),
    java: { packFormat: undefined, description: `${name} — made with LingHue` },
    bedrock: {
      headerUuid: crypto.randomUUID(),
      moduleUuid: crypto.randomUUID(),
      version: [1, 0, 0],
      minEngineVersion: [1, 20, 0],
    },
    settings: {
      autoSnapshotBeforeExport: true,
      autosaveIntervalSeconds: DEFAULT_AUTOSAVE_SECONDS,
      exportMode: 'full',
      exportTargets: [
        { edition: 'java', version: '1.21.4' },
        { edition: 'bedrock', version: '1.21.0' },
      ],
      grid: true,
      brushSize: 1,
      compareEnabled: false,
      compareMode: 'side-by-side',
      compareScale: 1,
      compareByPath: {},
      palette: [],
      recentColors: [],
      modelGroups: {},
    },
    progress: {},
  };
}

/**
 * Tolerant `settings.modelGroups` normalization.
 *
 * Groups are editor metadata written by the model sidebar: a malformed or
 * hand-edited `project.json` must never stop the project from opening. Invalid
 * entries are dropped, member indices are restricted to non-negative integers
 * and de-duplicated (an element belongs to at most one group), and the fold
 * flag is reduced to a boolean.
 */
function normalizeModelGroups(raw: unknown): Record<string, ModelElementGroup[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, ModelElementGroup[]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !Array.isArray(value)) continue;
    const groups: ModelElementGroup[] = [];
    const ids = new Set<string>();
    const claimed = new Set<number>();
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const candidate = item as Partial<ModelElementGroup>;
      if (typeof candidate.id !== 'string' || !candidate.id.trim()) continue;
      if (typeof candidate.name !== 'string') continue;
      const id = candidate.id.trim();
      if (ids.has(id)) continue;
      const name = candidate.name.trim() || `组 ${groups.length + 1}`;
      const elements: number[] = [];
      for (const index of Array.isArray(candidate.elements) ? candidate.elements : []) {
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) continue;
        if (claimed.has(index) || elements.includes(index)) continue;
        elements.push(index);
      }
      for (const index of elements) claimed.add(index);
      ids.add(id);
      const group: ModelElementGroup = { id, name, elements };
      if (candidate.collapsed === true) group.collapsed = true;
      groups.push(group);
    }
    if (groups.length > 0) result[key] = groups;
  }
  return result;
}

export interface ProjectStoreOptions {
  /** Kept for API compatibility; folder projects write directly to disk. */
  workRoot?: string;
  /** 新建项目的工作模式；缺省 java（打开项目时以磁盘内容为准）。 */
  workMode?: Edition;
  /** 新建项目的描述（写入 manifest / config）。 */
  description?: string;
  /** 新建基岩项目时选定的基岩版本（manifest 仍使用稳定的 1.0.0 / 1.20.0 模板）。 */
  bedrockVersion?: string;
}

/** 内置 1×1 透明 PNG：找不到 build/icon.png 时保证 pack_icon.png 一定存在。 */
const BUILTIN_PACK_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/** Electron 打包后 `process.resourcesPath` 指向 resources 目录。 */
function resourcesPathValue(): string | null {
  const value = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * 把应用自带图标复制成基岩包的 `pack_icon.png`。
 *
 * 开发模式读 `process.cwd()/build/icon.png`；打包后优先 `process.resourcesPath`
 * 下的 build/icon.png。两者都找不到时写内置 1×1 PNG，保证文件始终存在。
 */
async function writeBedrockPackIcon(root: string): Promise<void> {
  const candidates = [
    path.join(process.cwd(), 'build', 'icon.png'),
    path.join(process.cwd(), 'resources', 'icon.png'),
  ];
  const resources = resourcesPathValue();
  if (resources) {
    candidates.push(path.join(resources, 'icon.png'));
    candidates.push(path.join(resources, 'build', 'icon.png'));
  }
  for (const candidate of candidates) {
    try {
      if (!(await pathExists(candidate))) continue;
      await writeFileAtomic(path.join(root, 'pack_icon.png'), await fs.readFile(candidate));
      return;
    } catch {
      // 读取失败（权限 / 文件损坏）时继续尝试下一个候选路径。
    }
  }
  await writeFileAtomic(path.join(root, 'pack_icon.png'), Buffer.from(BUILTIN_PACK_ICON_BASE64, 'base64'));
}

function isInternalPath(rel: string): boolean {
  if (rel === PROJECT_INTERNAL_DIR || rel.startsWith(`${PROJECT_INTERNAL_DIR}/`)) return true;
  // Hidden files/dirs at the project root are never pack content (`.git`, `.DS_Store`, …).
  return rel.split('/')[0]!.startsWith('.');
}

/**
 * A project is a Java or Bedrock resource-pack folder on disk:
 *
 *   MyPack/                          MyPack/
 *   ├── pack.mcmeta                  ├── manifest.json
 *   ├── pack.png                     ├── pack_icon.png
 *   ├── assets/minecraft/…           ├── textures/
 *   └── .linghue/                    ├── texts/
 *                                    └── .linghue/
 *
 * Because the project root *is* the pack root, dropping it into
 * `.minecraft/resourcepacks` / the Bedrock `resource_packs` folder and pressing
 * F3+T / reopening the world hot-tests without exporting.
 *
 * 工作模式切换使用「镜像项目」：`<项目根>/.linghue/work-modes/<模式>` 是另一
 * 模式的完整项目（`workMode` = 目标模式，`modePairPath` 指回原项目）。
 */
export class ProjectStore {
  private rootPathValue: string;
  private configValue: ProjectConfig;
  private index = new Map<string, FileEntry>();
  private directoriesValue: string[] = [];
  private dirtyFlag = false;
  private packFormatValue = DEFAULT_PACK_FORMAT;
  private packMetaValue: PackMeta = { pack: {} };
  private listeners = new Map<StoreEvent, Set<(...args: unknown[]) => void>>();
  private referenceCache: Map<string, Uint8Array> | null = null;
  private closed = false;

  private constructor(root: string, config: ProjectConfig) {
    this.rootPathValue = root;
    this.configValue = config;
  }

  get filePath(): string {
    return this.rootPathValue;
  }
  get root(): string {
    return this.rootPathValue;
  }
  get sourceRoot(): string {
    return this.rootPathValue;
  }
  get internalRoot(): string {
    return path.join(this.rootPathValue, PROJECT_INTERNAL_DIR);
  }
  get snapshotsRoot(): string {
    return path.join(this.internalRoot, 'snapshots');
  }
  get blobsDir(): string {
    return path.join(this.snapshotsRoot, 'blobs');
  }
  get referenceRoot(): string {
    return path.join(this.internalRoot, 'reference');
  }
  get config(): ProjectConfig {
    return this.configValue;
  }
  /** 当前项目根的工作模式；镜像项目的改值来自 config.workMode。 */
  get workMode(): Edition {
    return this.configValue.workMode === 'bedrock' ? 'bedrock' : 'java';
  }
  get dirty(): boolean {
    return this.dirtyFlag;
  }
  get packFormat(): number {
    return this.packFormatValue;
  }
  get packMeta(): PackMeta {
    return this.packMetaValue;
  }
  get overlays(): ProjectOverlayInfo[] {
    const entries = this.packMetaValue.overlays?.entries ?? [];
    return entries.map((entry) => {
      const range = overlayFormatRange(entry);
      return {
        directory: entry.directory,
        minFormat: range?.min ?? null,
        maxFormat: range?.max ?? null,
        description: typeof entry.description === 'string' ? entry.description : undefined,
      };
    });
  }
  get packMcmetaPath(): string {
    return path.join(this.rootPathValue, 'pack.mcmeta');
  }

  // -- events ---------------------------------------------------------------

  on(event: StoreEvent, listener: (...args: unknown[]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => set!.delete(listener);
  }

  private emit(event: StoreEvent, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(...args);
      } catch (err) {
        console.error(`[ProjectStore] listener error on ${event}`, err);
      }
    }
  }

  // -- lifecycle ------------------------------------------------------------

  /**
   * Creates a new pack folder. `packFormat` should come from the selected Java
   * target version so the generated pack.mcmeta is immediately playable.
   *
   * 基岩模式不写 pack.mcmeta，而是写 `manifest.json`（固定模板：1.0.0 /
   * min_engine_version 1.20.0，UUID 来自 config.bedrock），并创建
   * `textures/blocks`、`textures/items`、`texts` 空目录与 `pack_icon.png`。
   */
  static async create(
    dirPath: string,
    name: string,
    packFormat = DEFAULT_PACK_FORMAT,
    options: ProjectStoreOptions = {},
  ): Promise<ProjectStore> {
    const root = path.resolve(dirPath);
    const workMode = normalizeWorkMode(options.workMode);
    if (await pathExists(root)) {
      const entries = await fs.readdir(root).catch(() => [] as string[]);
      if (entries.length > 0) throw new Error(`目标文件夹已存在且不为空：${root}`);
    }
    await ensureDir(root);
    const config = defaultProjectConfig(name || path.basename(root));
    config.workMode = workMode;
    if (typeof options.description === 'string') config.description = options.description;
    if (workMode === 'bedrock') {
      // 基岩项目没有 pack.mcmeta，描述集中保存在 config；同时写进
      // config.java.description，切到 Java 镜像时 pack.mcmeta 能沿用同一描述。
      config.java.description =
        config.description.trim() || `${config.name} — made with LingHue`;
    }
    const store = new ProjectStore(root, config);
    await ensureDir(store.internalRoot);
    store.packFormatValue = packFormat;
    await store.persistConfig();
    if (workMode === 'bedrock') {
      await store.writeBedrockManifest();
      await store.prepareBedrockLayout();
    } else {
      await store.writePackMcmeta(packFormat);
    }
    await store.rebuildIndex();
    store.dirtyFlag = false;
    return store;
  }

  /** 新建基岩项目时的 manifest.json（模板固定，UUID 与版本来自 config）。 */
  private async writeBedrockManifest(): Promise<void> {
    const description =
      this.configValue.description?.trim() ||
      this.configValue.java.description?.trim() ||
      `${this.configValue.name} — made with LingHue`;
    const manifest = {
      format_version: 2,
      header: {
        name: this.configValue.name,
        description,
        uuid: this.configValue.bedrock.headerUuid,
        version: [1, 0, 0],
        min_engine_version: [1, 20, 0],
      },
      modules: [
        {
          type: 'resources',
          uuid: this.configValue.bedrock.moduleUuid,
          version: [1, 0, 0],
        },
      ],
    };
    await writeFileAtomic(path.join(this.rootPathValue, 'manifest.json'), jsonToBytes(manifest));
  }

  /** 基岩项目骨架：贴图/语言目录 + 包图标（不写 pack.mcmeta）。 */
  private async prepareBedrockLayout(): Promise<void> {
    for (const dir of ['textures/blocks', 'textures/items', 'texts']) {
      await ensureDir(resolveWithin(this.rootPathValue, dir));
    }
    await writeBedrockPackIcon(this.rootPathValue);
  }

  /**
   * Opens a project. Accepts:
   *  - a LingHue project folder (`.linghue/project.json`),
   *  - an existing resource-pack folder (initializes metadata in place),
   *  - a legacy `.mcproj` ZIP (extracted into a sibling folder first).
   *
   * 工作模式优先取 config.workMode；旧项目没有该字段时按磁盘布局识别。
   * 基岩模式不会读写 pack.mcmeta（packMeta 为空对象）。
   */
  static async open(dirPath: string, _options: ProjectStoreOptions = {}): Promise<ProjectStore> {
    const resolved = path.resolve(dirPath);
    if (!(await pathExists(resolved))) throw new Error(`路径不存在：${resolved}`);
    const stat = await fs.stat(resolved);
    if (stat.isFile()) {
      if (!/\.mcproj$/i.test(resolved)) {
        throw new Error('请选择一个材质包文件夹（或旧版 .mcproj 文件）');
      }
      const migrated = await ProjectStore.migrateContainer(resolved);
      return ProjectStore.open(migrated);
    }

    const configPath = path.join(resolved, PROJECT_INTERNAL_DIR, 'project.json');
    let config: ProjectConfig | null = null;
    // 旧 config 没有 workMode 时需要按磁盘内容补全并写回。
    let configNeedsPersist = false;
    if (await pathExists(configPath)) {
      try {
        const raw = JSON.parse(await fs.readFile(configPath, 'utf8')) as ProjectConfig;
        config = normalizeConfig(raw);
        if (raw.workMode !== 'java' && raw.workMode !== 'bedrock') {
          config.workMode = await ProjectStore.detectWorkMode(resolved);
          configNeedsPersist = true;
        }
      } catch (err) {
        throw new Error(`项目配置解析失败（.linghue/project.json）：${(err as Error).message}`);
      }
      if (config.formatVersion > PROJECT_FORMAT_VERSION) {
        throw new Error(
          `项目格式版本 ${config.formatVersion} 高于本程序支持的 ${PROJECT_FORMAT_VERSION}，请升级 LingHue`,
        );
      }
    } else if (await ProjectStore.looksLikePack(resolved)) {
      // Import an existing resource pack in place: keep files where they are so
      // the folder can stay inside `.minecraft/resourcepacks`.
      config = defaultProjectConfig(path.basename(resolved) || '导入的材质包');
      config.workMode = await ProjectStore.detectWorkMode(resolved);
    } else {
      throw new Error(
        '不是有效项目：文件夹里没有 .linghue/project.json，也没有 pack.mcmeta / assets（Java）或 manifest.json + textures / texts（基岩）',
      );
    }

    const store = new ProjectStore(resolved, config);
    await ensureDir(store.internalRoot);
    if (store.workMode === 'bedrock') {
      // 基岩项目没有 pack.mcmeta；packMeta 用空对象占位，避免调用方判空出错。
      store.packMetaValue = { pack: {} };
      await store.persistConfig();
    } else {
      if (!(await pathExists(configPath)) || configNeedsPersist) await store.persistConfig();
      await store.loadPackMeta();
      await store.ensurePackMcmeta();
    }
    await store.rebuildIndex();
    store.dirtyFlag = false;
    return store;
  }

  /** Compatibility alias: direct-write folder projects have no recovery archive. */
  static async recover(dirPath: string, options: ProjectStoreOptions = {}): Promise<ProjectStore> {
    return ProjectStore.open(dirPath, options);
  }

  static async looksLikePack(dir: string): Promise<boolean> {
    if (await pathExists(path.join(dir, 'pack.mcmeta'))) return true;
    if (await pathExists(path.join(dir, 'assets'))) return true;
    // 基岩资源包：根 manifest.json + textures / texts / models / sounds 任一目录。
    if (await pathExists(path.join(dir, 'manifest.json'))) {
      for (const child of ['textures', 'texts', 'models', 'sounds']) {
        if (await pathExists(path.join(dir, child))) return true;
      }
    }
    return false;
  }

  /**
   * 按磁盘布局识别工作模式：
   *  - `pack.mcmeta` / `assets` → Java（强信号，优先）
   *  - 根 `manifest.json` → 基岩
   *  - 都没有 → Java（缺省）
   */
  static async detectWorkMode(dir: string): Promise<Edition> {
    // `pack.mcmeta` 是强信号，优先当作 Java 项目。
    if (await pathExists(path.join(dir, 'pack.mcmeta'))) return 'java';
    if (await pathExists(path.join(dir, 'assets'))) return 'java';
    if (await pathExists(path.join(dir, 'manifest.json'))) return 'bedrock';
    return 'java';
  }

  /** Extracts a legacy `.mcproj` ZIP into a sibling folder in pack layout. */
  static async migrateContainer(zipPath: string): Promise<string> {
    const parsed = path.parse(zipPath);
    let folder = path.join(parsed.dir, parsed.name);
    if (await pathExists(folder)) folder = path.join(parsed.dir, `${parsed.name}-${Date.now().toString(36)}`);
    await ensureDir(folder);
    let entries: Map<string, Uint8Array>;
    try {
      entries = unpackZip(await fs.readFile(zipPath));
    } catch (err) {
      throw new Error(`旧版项目文件已损坏，无法解包：${(err as Error).message}`);
    }
    let config: ProjectConfig | null = null;
    for (const [entryPath, data] of entries) {
      if (entryPath === 'project.json') {
        config = normalizeConfig(JSON.parse(strFromU8(data)) as ProjectConfig);
        await ensureDir(path.join(folder, PROJECT_INTERNAL_DIR));
        await writeFileAtomic(path.join(folder, PROJECT_INTERNAL_DIR, 'project.json'), jsonToBytes(config));
      } else if (entryPath.startsWith('source/')) {
        const rel = entryPath.slice('source/'.length);
        assertSafeRelativePath(rel);
        const target = resolveWithin(folder, rel);
        await ensureDir(path.dirname(target));
        await fs.writeFile(target, data);
      } else if (entryPath.startsWith('snapshots/')) {
        const rel = entryPath.slice('snapshots/'.length);
        assertSafeRelativePath(rel);
        const target = resolveWithin(path.join(folder, PROJECT_INTERNAL_DIR, 'snapshots'), rel);
        await ensureDir(path.dirname(target));
        await fs.writeFile(target, data);
      } else if (entryPath.startsWith('reference/')) {
        const rel = entryPath.slice('reference/'.length);
        assertSafeRelativePath(rel);
        const target = resolveWithin(path.join(folder, PROJECT_INTERNAL_DIR, 'reference'), rel);
        await ensureDir(path.dirname(target));
        await fs.writeFile(target, data);
      }
    }
    const store = new ProjectStore(folder, config ?? defaultProjectConfig(path.basename(folder)));
    await store.ensurePackMcmeta();
    return folder;
  }

  /** Copies this project (pack + metadata) to a new folder and re-points the store. */
  async saveAs(targetDirPath: string): Promise<void> {
    const target = path.resolve(targetDirPath);
    if (await pathExists(target)) {
      const entries = await fs.readdir(target).catch(() => [] as string[]);
      if (entries.length > 0) throw new Error(`目标文件夹已存在且不为空：${target}`);
    }
    await ensureDir(path.dirname(target));
    await fs.cp(this.rootPathValue, target, { recursive: true, force: false, errorOnExist: false });
    // 工作模式镜像只是派生视图，不随“另存为”复制（否则副本会多占一份完整项目）。
    await removeDir(path.join(target, PROJECT_INTERNAL_DIR, 'work-modes'));
    // 工作目录自身的转换记录也不属于新的独立项目。
    await fs.rm(path.join(target, PROJECT_INTERNAL_DIR, 'conversion.json'), { force: true });
    this.rootPathValue = target;
    // 另存为一个工作目录时，副本应成为独立项目，而不是继续指回原项目的工作目录。
    if (this.configValue.modePairPath) {
      this.configValue = {
        ...this.configValue,
        modePairPath: undefined,
        updatedAt: new Date().toISOString(),
      };
      await this.persistConfig();
    }
    await this.rebuildIndex();
    this.emit('saved');
  }

  // -- pack.mcmeta ----------------------------------------------------------

  private async loadPackMeta(): Promise<void> {
    try {
      const raw: unknown = JSON.parse(await fs.readFile(this.packMcmetaPath, 'utf8'));
      this.packMetaValue = parsePackMeta(raw);
    } catch {
      this.packMetaValue = { pack: {} };
    }
    const format = this.packMetaValue.pack.pack_format;
    if (typeof format === 'number' && Number.isFinite(format)) this.packFormatValue = format;
  }

  private async writePackMetaFile(meta: PackMeta): Promise<void> {
    // 基岩项目根没有 pack.mcmeta：整体 no-op，避免污染基岩包。
    if (this.workMode === 'bedrock') return;
    const next = this.withPackIdentity(meta);
    this.packMetaValue = next;
    const serialized = serializePackMeta(next);
    await writeFileAtomic(this.packMcmetaPath, serialized);
    const data = new TextEncoder().encode(serialized);
    this.index.set('pack.mcmeta', {
      path: 'pack.mcmeta',
      size: data.byteLength,
      hash: hashBytes(data),
    });
    const format = next.pack?.pack_format;
    if (typeof format === 'number' && Number.isFinite(format)) this.packFormatValue = format;
  }

  /** Selected Java target; written to pack.mcmeta as `pack.game_version`. */
  private javaTargetVersion(): string {
    return (
      this.configValue.settings.exportTargets.find((target) => target.edition === 'java')?.version ??
      '1.21.4'
    );
  }

  /**
   * Keeps the semantic pack version and target game version in pack.mcmeta.
   * `version` is inserted before `game_version` so serialized metadata keeps
   * the requested "pack version before game version" order.
   */
  private withPackIdentity(meta: PackMeta): PackMeta {
    const pack = { ...(meta.pack ?? {}) };
    delete pack.version;
    delete pack.game_version;
    return {
      ...meta,
      pack: {
        ...pack,
        version: resolvePackVersion(this.configValue.packVersion),
        game_version: this.javaTargetVersion(),
      },
    };
  }

  /** Increments the pack version after a snapshot and syncs project.json + pack.mcmeta. */
  async bumpPackVersion(): Promise<string> {
    const next = nextPackVersion(this.configValue.packVersion);
    this.configValue = {
      ...this.configValue,
      packVersion: next,
      updatedAt: new Date().toISOString(),
    };
    await this.persistConfig();
    // 基岩模式只更新 config（writePackMetaFile 自身在基岩模式下是 no-op）。
    await this.writePackMetaFile(this.packMetaValue);
    this.touch();
    return next;
  }

  private async writePackMcmeta(format: number): Promise<void> {
    const description =
      this.configValue.java.description || this.configValue.description || `${this.configValue.name} — made with LingHue`;
    await this.writePackMetaFile({ pack: { pack_format: format, description } });
  }

  /** Writes pack.mcmeta when missing and keeps `pack_format` valid. */
  async ensurePackMcmeta(): Promise<void> {
    if (this.workMode === 'bedrock') return;
    if (!(await pathExists(this.packMcmetaPath))) {
      await this.writePackMcmeta(this.packFormatValue);
      return;
    }
    await this.loadPackMeta();
    const expectedVersion = resolvePackVersion(this.configValue.packVersion);
    const expectedGameVersion = this.javaTargetVersion();
    const needsFormat = typeof this.packMetaValue.pack?.pack_format !== 'number';
    const needsIdentity =
      this.packMetaValue.pack?.version !== expectedVersion ||
      this.packMetaValue.pack?.game_version !== expectedGameVersion;
    if (needsFormat || needsIdentity) {
      await this.writePackMetaFile({
        ...this.packMetaValue,
        pack: {
          ...this.packMetaValue.pack,
          ...(needsFormat ? { pack_format: this.packFormatValue } : {}),
        },
      });
    }
  }

  /** Rewrites `pack_format` for the new target version (hot reload relies on it). */
  async syncPackFormat(format: number): Promise<void> {
    if (this.workMode === 'bedrock') {
      // 基岩项目没有 pack_format；只把 config 落盘即可。
      await this.persistConfig();
      this.touch();
      return;
    }
    await this.loadPackMeta();
    await this.writePackMetaFile({
      ...this.packMetaValue,
      pack: { ...this.packMetaValue.pack, pack_format: format },
    });
    await this.persistConfig();
    this.touch();
  }

  /**
   * Saves an edited pack.mcmeta (supported_formats / overlays / description)
   * without losing unknown fields the author added.
   *
   * 基岩模式没有 pack.mcmeta：只保存 config，不写文件。
   */
  async updatePackMeta(meta: PackMeta): Promise<PackMeta> {
    if (this.workMode === 'bedrock') {
      await this.persistConfig();
      this.touch();
      return this.packMetaValue;
    }
    for (const entry of meta.overlays?.entries ?? []) {
      assertSafeRelativePath(entry.directory);
    }
    await this.writePackMetaFile(parsePackMeta(meta));
    await this.ensureOverlayDirectories();
    await this.persistConfig();
    this.touch();
    return this.packMetaValue;
  }

  /**
   * Creating an overlay in project settings makes the folder real immediately:
   * every declared overlay gets the standard `assets/minecraft/...` skeleton so
   * it appears in the tree and can receive files right away.
   */
  private async ensureOverlayDirectories(): Promise<void> {
    for (const entry of this.packMetaValue.overlays?.entries ?? []) {
      const directory = assertSafeRelativePath(entry.directory);
      for (const sub of [
        'assets/minecraft',
        'assets/minecraft/textures',
        'assets/minecraft/models',
        'assets/minecraft/blockstates',
        'assets/minecraft/lang',
      ]) {
        await ensureDir(resolveWithin(this.rootPathValue, `${directory}/${sub}`));
      }
    }
    this.directoriesValue = (await walkDirectories(this.rootPathValue)).filter((dir) => !isInternalPath(dir));
  }

  private async persistConfig(): Promise<void> {
    await ensureDir(this.internalRoot);
    await writeFileAtomic(path.join(this.internalRoot, 'project.json'), jsonToBytes(this.configValue));
  }

  // -- index / files --------------------------------------------------------

  private async rebuildIndex(): Promise<void> {
    const all = await walkFiles(this.rootPathValue);
    const next = new Map<string, FileEntry>();
    for (const rel of all) {
      if (isInternalPath(rel)) continue;
      const abs = path.join(this.rootPathValue, ...rel.split('/'));
      let stat;
      try {
        stat = await fs.stat(abs);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      const data = await fs.readFile(abs);
      next.set(rel, { path: rel, size: stat.size, hash: hashBytes(data) });
    }
    this.index = next;
    this.directoriesValue = (await walkDirectories(this.rootPathValue)).filter((rel) => !isInternalPath(rel));
  }

  listFiles(): FileEntry[] {
    return [...this.index.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Directories (POSIX relative) including empty overlay/asset folders. */
  listDirectories(): string[] {
    return [...this.directoriesValue];
  }

  getFileEntry(rel: string): FileEntry | undefined {
    return this.index.get(assertSafeRelativePath(rel));
  }

  private assertProjectFile(rel: string): string {
    const safe = assertSafeRelativePath(rel);
    if (isInternalPath(safe)) throw new Error(`不能直接编辑 LingHue 内部文件：${safe}`);
    return safe;
  }

  async readFile(rel: string): Promise<Uint8Array> {
    const safe = this.assertProjectFile(rel);
    return fs.readFile(resolveWithin(this.rootPathValue, safe));
  }

  async writeFile(rel: string, data: Uint8Array): Promise<FileEntry> {
    const safe = this.assertProjectFile(rel);
    const abs = resolveWithin(this.rootPathValue, safe);
    await ensureDir(path.dirname(abs));
    await writeFileAtomic(abs, data);
    const entry: FileEntry = { path: safe, size: data.byteLength, hash: hashBytes(data) };
    this.index.set(safe, entry);
    if (safe === 'pack.mcmeta' && this.workMode === 'java') {
      await this.loadPackMeta();
      // Keep the semantic version / game version fields authoritative even
      // when pack.mcmeta is edited through the JSON or text editor.
      await this.writePackMetaFile(this.packMetaValue);
      // Editing pack.mcmeta directly (JSON form / text editor) follows the same
      // overlay-directory rule as the project settings dialog.
      await this.ensureOverlayDirectories();
      this.touch();
      return this.index.get('pack.mcmeta') ?? entry;
    }
    this.touch();
    return entry;
  }

  async deleteFile(rel: string): Promise<void> {
    const safe = this.assertProjectFile(rel);
    await fs.rm(resolveWithin(this.rootPathValue, safe), { force: true });
    this.index.delete(safe);
    this.touch();
  }

  async renameFile(from: string, to: string): Promise<FileEntry> {
    const fromSafe = this.assertProjectFile(from);
    const toSafe = this.assertProjectFile(to);
    if (this.index.has(toSafe)) throw new Error(`目标文件已存在：${toSafe}`);
    const fromAbs = resolveWithin(this.rootPathValue, fromSafe);
    const toAbs = resolveWithin(this.rootPathValue, toSafe);
    await ensureDir(path.dirname(toAbs));
    await fs.rename(fromAbs, toAbs);
    const existing = this.index.get(fromSafe);
    this.index.delete(fromSafe);
    const stat = await fs.stat(toAbs);
    const entry: FileEntry = {
      path: toSafe,
      size: stat.size,
      hash: existing?.hash ?? hashBytes(await fs.readFile(toAbs)),
    };
    this.index.set(toSafe, entry);
    this.touch();
    return entry;
  }

  /** Creates an empty project folder (visible even without any files). */
  async createFolder(rel: string): Promise<void> {
    const safe = this.assertProjectFile(rel);
    const abs = resolveWithin(this.rootPathValue, safe);
    if (await pathExists(abs)) {
      const stat = await fs.stat(abs);
      if (!stat.isDirectory()) throw new Error(`同名文件已存在：${safe}`);
      return;
    }
    await ensureDir(abs);
    this.directoriesValue = (await walkDirectories(this.rootPathValue)).filter((dir) => !isInternalPath(dir));
    this.touch();
  }

  /** Replaces the whole pack content (used by snapshot restore). */
  async replaceAllFiles(files: Array<{ path: string; data: Uint8Array }>): Promise<void> {
    const existing = await walkFiles(this.rootPathValue);
    for (const rel of existing) {
      if (isInternalPath(rel)) continue;
      await fs.rm(resolveWithin(this.rootPathValue, rel), { force: true });
    }
    for (const file of files) {
      const safe = this.assertProjectFile(file.path);
      const abs = resolveWithin(this.rootPathValue, safe);
      await ensureDir(path.dirname(abs));
      await writeFileAtomic(abs, file.data);
    }
    // A restored pack.mcmeta must still agree with the current project config
    // (snapshot restore does not roll the config version back).
    if (files.some((file) => file.path === 'pack.mcmeta')) {
      await this.loadPackMeta();
      await this.writePackMetaFile(this.packMetaValue);
    }
    await this.rebuildIndex();
    this.touch();
  }

  async resyncIndex(): Promise<void> {
    await this.rebuildIndex();
    this.touch();
  }

  // -- config ---------------------------------------------------------------

  async updateConfig(patch: Partial<ProjectConfig>): Promise<ProjectConfig> {
    const uiOnly =
      (patch.uiState !== undefined || patch.drawQueue !== undefined) &&
      Object.keys(patch).every((key) => key === 'uiState' || key === 'drawQueue');
    const next: ProjectConfig = {
      ...this.configValue,
      ...patch,
      java: { ...this.configValue.java, ...(patch.java ?? {}) },
      bedrock: { ...this.configValue.bedrock, ...(patch.bedrock ?? {}) },
      settings: { ...this.configValue.settings, ...(patch.settings ?? {}) },
      progress: patch.progress ? { ...this.configValue.progress, ...patch.progress } : this.configValue.progress,
      updatedAt: new Date().toISOString(),
    };
    this.configValue = normalizeConfig(next);
    await this.persistConfig();
    // UI restoration state is not pack content: it must not mark the project
    // dirty or trigger a pack.mcmeta rewrite.
    if (uiOnly) return this.configValue;
    // Keep pack.mcmeta's identity fields in sync when the pack version or the
    // Java target version changes (and fill them for migrated projects).
    // 基岩模式只同步 config，不写 pack.mcmeta。
    if (
      this.workMode === 'java' &&
      (this.packMetaValue.pack?.version !== this.configValue.packVersion ||
        this.packMetaValue.pack?.game_version !== this.javaTargetVersion())
    ) {
      await this.writePackMetaFile(this.packMetaValue);
    }
    this.touch();
    return this.configValue;
  }

  async setProgress(rel: string, state: ProgressState): Promise<ProgressState> {
    const safe = assertSafeRelativePath(rel);
    this.configValue.progress[safe] = { state, updatedAt: new Date().toISOString() };
    this.configValue.updatedAt = new Date().toISOString();
    await this.persistConfig();
    this.touch();
    return state;
  }

  async setProgressBulk(entries: Array<{ path: string; state: ProgressState }>): Promise<void> {
    const now = new Date().toISOString();
    for (const entry of entries) {
      const safe = assertSafeRelativePath(entry.path);
      this.configValue.progress[safe] = { state: entry.state, updatedAt: now };
    }
    this.configValue.updatedAt = now;
    await this.persistConfig();
    this.touch();
  }

  // -- snapshots / reference storage shared with services -------------------

  async loadSnapshotManifest(): Promise<SnapshotManifest> {
    const target = path.join(this.snapshotsRoot, 'manifest.json');
    try {
      const parsed = JSON.parse(await fs.readFile(target, 'utf8')) as SnapshotManifest;
      if (!parsed || !Array.isArray(parsed.snapshots)) throw new Error('bad manifest');
      return parsed;
    } catch {
      return { formatVersion: 1, snapshots: [] as SnapshotRecord[] };
    }
  }

  async saveSnapshotManifest(manifest: SnapshotManifest): Promise<void> {
    await ensureDir(this.snapshotsRoot);
    await writeFileAtomic(path.join(this.snapshotsRoot, 'manifest.json'), jsonToBytes(manifest));
  }

  async writeBlob(hash: string, data: Uint8Array): Promise<void> {
    const target = path.join(this.blobsDir, hash);
    if (await pathExists(target)) return;
    await ensureDir(this.blobsDir);
    await writeFileAtomic(target, data);
  }

  async readBlob(hash: string): Promise<Uint8Array> {
    return fs.readFile(path.join(this.blobsDir, hash));
  }

  async hasBlob(hash: string): Promise<boolean> {
    return pathExists(path.join(this.blobsDir, hash));
  }

  async loadReferenceManifest(): Promise<ReferenceManifest | null> {
    try {
      const parsed = JSON.parse(
        await fs.readFile(path.join(this.referenceRoot, 'manifest.json'), 'utf8'),
      ) as ReferenceManifest;
      if (!parsed || !Array.isArray(parsed.files)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async saveReferenceManifest(manifest: ReferenceManifest | null): Promise<void> {
    if (manifest === null) {
      await removeDir(this.referenceRoot);
      this.referenceCache = null;
      return;
    }
    await ensureDir(this.referenceRoot);
    await writeFileAtomic(path.join(this.referenceRoot, 'manifest.json'), jsonToBytes(manifest));
  }

  setReferenceCache(cache: Map<string, Uint8Array> | null): void {
    this.referenceCache = cache;
  }

  getReferenceCache(): Map<string, Uint8Array> | null {
    return this.referenceCache;
  }

  async referenceSummary(): Promise<ReferenceSummary | null> {
    const manifest = await this.loadReferenceManifest();
    if (!manifest) return null;
    return {
      available: true,
      sourceKind: manifest.sourceKind,
      sourcePath: manifest.sourcePath,
      importedAt: manifest.importedAt,
      fileCount: manifest.files.length,
      readable: await pathExists(manifest.sourcePath),
    };
  }

  // -- session info ---------------------------------------------------------

  async sessionInfo(): Promise<ProjectSessionInfo> {
    const supported = packSupportedRange(this.packMetaValue);
    return {
      filePath: this.rootPathValue,
      workMode: this.workMode,
      workRoot: this.rootPathValue,
      packFormat: this.packFormatValue,
      structure: 'pack-folder',
      supportedFormats: supported,
      overlays: this.overlays,
      packMeta: this.packMetaValue,
      config: this.configValue,
      files: this.listFiles(),
      directories: this.listDirectories(),
      reference: await this.referenceSummary(),
      snapshotCount: (await this.loadSnapshotManifest()).snapshots.length,
      dirty: this.dirtyFlag,
    };
  }

  // -- persistence ----------------------------------------------------------

  /**
   * Files are already on disk; saving re-syncs config and pack.mcmeta and marks
   * the project clean. Kept for the toolbar / Ctrl+S flow.
   */
  async save(): Promise<void> {
    await this.persistConfig();
    await this.ensurePackMcmeta();
    this.dirtyFlag = false;
    this.emit('saved');
  }

  /** No background archive to flush; kept for API/event compatibility. */
  async autosave(): Promise<void> {
    if (!this.dirtyFlag) return;
    await this.save();
    this.emit('autosaved', new Date().toISOString());
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
  }

  touch(): void {
    this.dirtyFlag = true;
    this.emit('changed');
  }

  markClean(): void {
    this.dirtyFlag = false;
  }
}

/** Fills fields added by later versions so old projects keep opening. */
export function normalizeConfig(raw: ProjectConfig): ProjectConfig {
  const defaults = defaultProjectConfig(raw.name ?? '未命名项目');
  const drawQueue = normalizeDrawQueue(raw.drawQueue);
  const mergedSettings = { ...defaults.settings, ...(raw.settings ?? {}) };
  const rawBrushSize = Number(mergedSettings.brushSize);
  const brushSize = Number.isFinite(rawBrushSize)
    ? Math.max(1, Math.min(64, Math.round(rawBrushSize)))
    : 1;
  const rawCompareScale = Number(mergedSettings.compareScale);
  const compareScale = Number.isFinite(rawCompareScale)
    ? Math.max(0.25, Math.min(4, Math.round(rawCompareScale * 100) / 100))
    : 1;
  const compareMode =
    mergedSettings.compareMode === 'overlay' || mergedSettings.compareMode === 'blink'
      ? mergedSettings.compareMode
      : 'side-by-side';
  const compareByPath =
    mergedSettings.compareByPath &&
    typeof mergedSettings.compareByPath === 'object' &&
    !Array.isArray(mergedSettings.compareByPath)
      ? mergedSettings.compareByPath
      : {};
  const settings: ProjectConfig['settings'] = {
    ...mergedSettings,
    brushSize,
    compareEnabled: mergedSettings.compareEnabled === true,
    compareMode,
    compareScale,
    compareByPath,
    // Editor metadata added in 0.5.0.4: old projects simply get an empty map.
    modelGroups: normalizeModelGroups(mergedSettings.modelGroups),
  };
  return {
    ...defaults,
    ...raw,
    formatVersion: PROJECT_FORMAT_VERSION,
    // 缺省 Java；镜像项目的 workMode 是目标模式，modePairPath 指回原项目。
    workMode: normalizeWorkMode(raw.workMode),
    modePairPath:
      typeof raw.modePairPath === 'string' && raw.modePairPath.trim().length > 0 ? raw.modePairPath : undefined,
    packVersion: resolvePackVersion(raw.packVersion),
    uiState: normalizeProjectUiState(raw.uiState),
    java: { ...defaults.java, ...(raw.java ?? {}) },
    bedrock: { ...defaults.bedrock, ...(raw.bedrock ?? {}) },
    settings,
    progress: raw.progress ?? {},
    drawQueue,
    createdAt: raw.createdAt ?? defaults.createdAt,
    updatedAt: raw.updatedAt ?? defaults.updatedAt,
  };
}
