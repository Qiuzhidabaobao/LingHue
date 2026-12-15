import { create } from 'zustand';
import type {
  AppEvent,
  AppInfo,
  CreateProjectOptions,
  FileEntry,
  HotInstallResult,
  PackImportRequest,
  ProgressState,
  ProjectConfig,
  ProjectEditorView,
  ProjectSessionInfo,
  ProjectUiState,
  DrawQueue,
  Edition,
  ReferenceCopyResult,
  ReferenceSourceKind,
  SnapshotMeta,
  VersionData,
  VersionUpdateResult,
} from '@shared/types';
import type { PackMeta } from '@shared/packmeta';
import { api, errorMessage } from '../api';
import { currentBaseEditor, notify, useUiStore } from './uiStore';
import { projectWorkMode } from '../utils/workMode';
import { isScreenPath } from '@shared/bedrock/uiPath';

const PREFERRED_FIRST = /textures\/block\//;

function pickInitialFile(files: FileEntry[]): string | null {
  if (files.length === 0) return null;
  // Prefer base-pack assets over version overlays when opening a multi-version pack.
  const base = files.filter((f) => f.path.startsWith('assets/'));
  const pool = base.length > 0 ? base : files;
  const texture = pool.find((f) => PREFERRED_FIRST.test(f.path)) ?? pool.find((f) => f.path.endsWith('.png'));
  return (texture ?? pool[0]).path;
}

function defaultUiState(): ProjectUiState {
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

function inferEditor(
  path: string | null,
  source: 'project' | 'reference',
  workMode: Edition = 'java',
): ProjectEditorView {
  if (source === 'reference') return 'reference';
  if (!path) return 'texture';
  if (workMode === 'bedrock') {
    if (isScreenPath(path)) return 'bedrock-ui';
    // Bedrock models must never enter the Java 3D model editor.
    if (/\.png$/i.test(path)) return 'texture';
    if (/\.lang$/i.test(path)) return 'text';
    if (/\.json$/i.test(path)) return 'json';
    return 'text';
  }
  if (/\/blockstates\/[^/]+\.json$/i.test(path) || /(^|\/)pack\.mcmeta$/i.test(path)) return 'json';
  if (/\/models\/[^/]+\.json$/i.test(path)) return 'model';
  if (/\.png$/i.test(path) || /\.mcmeta$/i.test(path)) return 'texture';
  if (/\.(json|mcmeta)$/i.test(path)) return 'json';
  return 'text';
}

function selectionFromUi(
  info: ProjectSessionInfo,
  referenceFiles: FileEntry[],
): { activePath: string | null; activeSource: 'project' | 'reference'; fileView: 'project' | 'reference' } {
  const ui = info.config.uiState;
  if (
    ui?.activeSource === 'reference' &&
    ui.activePath &&
    referenceFiles.some((file) => file.path === ui.activePath)
  ) {
    return { activePath: ui.activePath, activeSource: 'reference', fileView: 'reference' };
  }
  if (ui?.activePath && info.files.some((file) => file.path === ui.activePath)) {
    return { activePath: ui.activePath, activeSource: 'project', fileView: 'project' };
  }
  const hasReference = referenceFiles.length > 0;
  return {
    activePath: pickInitialFile(info.files),
    activeSource: 'project',
    fileView: hasReference && ui?.fileView === 'reference' ? 'reference' : 'project',
  };
}

function editorForSelection(
  info: ProjectSessionInfo,
  selection: { activePath: string | null; activeSource: 'project' | 'reference' },
): ProjectEditorView {
  if (selection.activeSource === 'reference') return 'reference';
  const workMode = projectWorkMode(info);
  const stored = info.config.uiState?.activeEditor;
  if (stored && stored !== 'reference') {
    if (stored === 'bedrock-ui' && workMode !== 'bedrock') {
      return inferEditor(selection.activePath, selection.activeSource, workMode);
    }
    // Migrated projects have no saved editor and default to texture; derive a
    // sensible editor when the restored file is clearly a model/blockstate.
    // Bedrock never opens non-PNG files in the texture editor.
    if (
      stored === 'texture' &&
      selection.activePath &&
      (workMode === 'bedrock'
        ? !/\.png$/i.test(selection.activePath)
        : /\/models\/|\/blockstates\//i.test(selection.activePath))
    ) {
      return inferEditor(selection.activePath, selection.activeSource, workMode);
    }
    // The stored Java model editor does not exist for Bedrock projects.
    if (stored === 'model' && workMode === 'bedrock') {
      return inferEditor(selection.activePath, selection.activeSource, workMode);
    }
    return stored;
  }
  return inferEditor(selection.activePath, selection.activeSource, workMode);
}

let uiSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingUiState: ProjectUiState | null = null;

interface ProjectState {
  info: ProjectSessionInfo | null;
  appInfo: AppInfo | null;
  loading: boolean;
  /** True while opening/importing a project and scanning its files. */
  scanning: boolean;
  scanMessage: string;
  error: string | null;
  versions: VersionData | null;
  snapshots: SnapshotMeta[];
  referenceFiles: FileEntry[];
  referenceAuto: 'idle' | 'running' | 'error';
  referenceAutoMessage: string | null;
  activePath: string | null;
  /** Whether `activePath` belongs to the project source or the vanilla reference. */
  activeSource: 'project' | 'reference';
  lastSavedAt: string | null;

  bootstrap(): Promise<void>;
  createProject(dirPath: string, name: string, options?: CreateProjectOptions): Promise<boolean>;
  openProject(dirPath: string): Promise<boolean>;
  /**
   * Converts/opens the project mirror in `mode` (Java ↔ Bedrock). The main
   * process already closes the old project and opens the target session, so
   * this only refreshes the renderer state and selection.
   */
  switchWorkMode(mode: Edition): Promise<boolean>;
  importPack(request: PackImportRequest): Promise<boolean>;
  installHot(mode: 'junction' | 'copy', resourcePacksDir?: string): Promise<HotInstallResult | null>;
  closeProject(): Promise<void>;
  save(): Promise<boolean>;
  saveAs(filePath: string): Promise<boolean>;
  refresh(): Promise<void>;
  setActivePath(path: string | null, source?: 'project' | 'reference'): void;
  /** Merges per-project UI restoration state and debounces disk persistence. */
  updateUiState(patch: Partial<ProjectUiState>): void;
  flushUiState(): Promise<void>;
  copyReference(paths: string[], options?: { overwrite?: boolean }): Promise<ReferenceCopyResult | null>;
  setProgress(path: string, state: ProgressState): Promise<void>;
  updateConfig(patch: Partial<ProjectConfig>): Promise<void>;
  /** Persists the single drawing queue inside `.linghue/project.json`. */
  setDrawQueue(queue: DrawQueue | null): Promise<void>;
  updatePackMeta(meta: PackMeta): Promise<void>;
  createFolder(path: string): Promise<boolean>;
  importReference(kind: ReferenceSourceKind, sourcePath: string): Promise<boolean>;
  clearReference(): Promise<void>;
  refreshSnapshots(): Promise<void>;
  createSnapshot(note?: string): Promise<SnapshotMeta | null>;
  refreshVersions(): Promise<void>;
  updateVersions(force?: boolean): Promise<VersionUpdateResult | null>;
  handleEvent(event: AppEvent): void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  info: null,
  appInfo: null,
  loading: false,
  scanning: false,
  scanMessage: '正在扫描文件…',
  error: null,
  versions: null,
  snapshots: [],
  referenceFiles: [],
  referenceAuto: 'idle',
  referenceAutoMessage: null,
  activePath: null,
  activeSource: 'project',
  lastSavedAt: null,

  async bootstrap() {
    set({ loading: true });
    try {
      const [versions, appInfo] = await Promise.all([api.versions.get(), api.app.info()]);
      set({ versions, appInfo });
      const info = await api.project.info();
      if (info) {
        const referenceFiles = info.reference ? await api.reference.listFiles() : [];
        const selection = selectionFromUi(info, referenceFiles);
        set({ info, referenceFiles, ...selection });
        useUiStore.getState().setFileView(selection.fileView);
        useUiStore.getState().openEditor(editorForSelection(info, selection));
        await get().refreshSnapshots();
      }
    } catch (err) {
      set({ error: errorMessage(err) });
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async createProject(dirPath, name, options) {
    set({ loading: true, scanning: true, scanMessage: '正在创建项目并扫描文件…', error: null });
    try {
      await get().flushUiState();
      const info = await api.project.create(dirPath, name, options);
      set({
        info,
        activePath: pickInitialFile(info.files),
        activeSource: 'project',
        snapshots: [],
        referenceFiles: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
      });
      useUiStore.getState().setFileView('project');
      useUiStore
        .getState()
        .openEditor(inferEditor(pickInitialFile(info.files), 'project', projectWorkMode(info)));
      notify('success', '项目已创建', info.filePath);
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      notify('error', '新建项目失败', errorMessage(err));
      return false;
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async openProject(dirPath) {
    set({ loading: true, scanning: true, scanMessage: '正在扫描项目文件…', error: null });
    try {
      await get().flushUiState();
      const info = await api.project.open(dirPath);
      const referenceFiles = info.reference ? await api.reference.listFiles() : [];
      const selection = selectionFromUi(info, referenceFiles);
      set({
        info,
        referenceFiles,
        activePath: selection.activePath,
        activeSource: selection.activeSource,
        snapshots: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
        error: null,
      });
      useUiStore.getState().setFileView(selection.fileView);
      useUiStore.getState().openEditor(editorForSelection(info, selection));
      await get().refreshSnapshots();
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      notify('error', '打开项目失败', errorMessage(err));
      return false;
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async switchWorkMode(mode) {
    const state = get();
    const info = state.info;
    if (!info || projectWorkMode(info) === mode) return false;
    const activePath = state.activePath;
    set({ scanning: true, scanMessage: '正在转换项目…', error: null });
    try {
      // Persist the old project's pending UI state before the main process
      // closes it; the debounced flush would otherwise land on the new mirror.
      await get().flushUiState();
      const result = await api.project.switchWorkMode(mode, activePath ?? undefined);
      if (!result?.info) throw new Error('切换工作模式失败：主进程没有返回目标项目信息');
      const next = result.info;
      let referenceFiles: FileEntry[] = [];
      if (next.reference) {
        try {
          referenceFiles = await api.reference.listFiles();
        } catch {
          referenceFiles = [];
        }
      }
      const savedPath = next.config.uiState?.activePath;
      const nextActivePath =
        savedPath && next.files.some((file) => file.path === savedPath)
          ? savedPath
          : pickInitialFile(next.files);
      set({
        info: next,
        referenceFiles,
        activePath: nextActivePath,
        activeSource: 'project',
        snapshots: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
        scanning: false,
        scanMessage: '',
        error: null,
      });
      useUiStore.getState().setFileView('project');
      useUiStore
        .getState()
        .openEditor(inferEditor(nextActivePath, 'project', projectWorkMode(next)));
      await get().refreshSnapshots();
      const warnings = result.warnings ?? [];
      const warningSummary =
        warnings.length > 3
          ? `${warnings.slice(0, 3).join('；')} 等 ${warnings.length} 条提示`
          : warnings.join('；');
      notify(
        'success',
        mode === 'bedrock' ? '已切换到基岩工作模式' : '已切换到 Java 工作模式',
        warningSummary || next.filePath,
      );
      return true;
    } catch (err) {
      set({ scanning: false, scanMessage: '', error: errorMessage(err) });
      notify('error', '切换工作模式失败', errorMessage(err));
      return false;
    }
  },

  async importPack(request) {
    set({ loading: true, scanning: true, scanMessage: '正在导入并扫描文件…', error: null });
    try {
      await get().flushUiState();
      const info = await api.project.importPack(request);
      const referenceFiles = info.reference ? await api.reference.listFiles() : [];
      const selection = selectionFromUi(info, referenceFiles);
      set({
        info,
        referenceFiles,
        activePath: selection.activePath,
        activeSource: selection.activeSource,
        snapshots: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
      });
      useUiStore.getState().setFileView(selection.fileView);
      useUiStore.getState().openEditor(editorForSelection(info, selection));
      await get().refreshSnapshots();
      notify('success', '材质包已导入', `${info.files.length} 个文件 · ${info.filePath}`);
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      notify('error', '导入材质包失败', errorMessage(err));
      return false;
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async installHot(mode, resourcePacksDir) {
    try {
      const result = await api.project.installHot(mode, resourcePacksDir);
      if (result.ok) notify('success', '热测试已就绪', result.message);
      return result;
    } catch (err) {
      notify('error', '热测试安装失败', errorMessage(err));
      return null;
    }
  },

  async closeProject() {
    await get().flushUiState();
    await api.project.close();
    set({
      info: null,
      activePath: null,
      activeSource: 'project',
      snapshots: [],
      referenceFiles: [],
      referenceAuto: 'idle',
      referenceAutoMessage: null,
    });
  },

  async save() {
    try {
      const info = await api.project.save();
      set({ info, lastSavedAt: new Date().toISOString() });
      notify('success', '已保存', info.filePath);
      return true;
    } catch (err) {
      notify('error', '保存失败', errorMessage(err));
      return false;
    }
  },

  async saveAs(filePath) {
    try {
      const info = await api.project.saveAs(filePath);
      set({ info, lastSavedAt: new Date().toISOString() });
      notify('success', '已另存为', info.filePath);
      return true;
    } catch (err) {
      notify('error', '另存为失败', errorMessage(err));
      return false;
    }
  },

  async refresh() {
    try {
      const info = await api.project.info();
      if (!info) return;
      const state = get();
      // Keep a read-only reference selection across refreshes (copy actions can
      // trigger a refresh while the sidebar still shows the vanilla file).
      const keepReference =
        state.activeSource === 'reference' &&
        Boolean(state.activePath) &&
        state.referenceFiles.some((file) => file.path === state.activePath);
      set({
        info,
        activeSource: keepReference ? 'reference' : 'project',
        activePath: keepReference
          ? state.activePath
          : info.files.some((f) => f.path === state.activePath)
            ? state.activePath
            : pickInitialFile(info.files),
      });
    } catch (err) {
      console.error(err);
    }
  },

  setActivePath(path, source = 'project') {
    const ui = useUiStore.getState();
    const projectPath = get().info?.filePath;
    const leavesPair = (pair: NonNullable<typeof ui.modelReturnTarget>): boolean =>
      source !== 'project' || pair.projectPath !== projectPath
      || (path !== pair.texturePath && path !== pair.modelPath);
    if (ui.modelReturnTarget && leavesPair(ui.modelReturnTarget)) {
      ui.setModelReturnTarget(null);
    }
    if (ui.textureReturnView && leavesPair(ui.textureReturnView)) {
      ui.setTextureReturnView(null);
    }
    set({ activePath: path, activeSource: source });
    get().updateUiState({ activePath: path, activeSource: source });
    // Blockstates and pack.mcmeta are JSON documents in practice; jump
    // straight to the form so the author can edit them without switching tabs.
    // Reference files are read-only and open in the dedicated viewer instead.
    if (
      source === 'project' &&
      path &&
      (/\/blockstates\/[^/]+\.json$/i.test(path) || /(^|\/)pack\.mcmeta$/i.test(path))
    ) {
      useUiStore.getState().openEditor('json');
    }
  },

  updateUiState(patch) {
    const info = get().info;
    if (!info) return;
    const next = {
      ...(info.config.uiState ?? defaultUiState()),
      ...patch,
    };
    set({ info: { ...info, config: { ...info.config, uiState: next } } });
    pendingUiState = next;
    if (uiSaveTimer) clearTimeout(uiSaveTimer);
    uiSaveTimer = setTimeout(() => {
      void get().flushUiState();
    }, 300);
  },

  async flushUiState() {
    if (uiSaveTimer) {
      clearTimeout(uiSaveTimer);
      uiSaveTimer = null;
    }
    const info = get().info;
    if (!info) {
      pendingUiState = null;
      return;
    }
    const state = pendingUiState ?? info.config.uiState;
    pendingUiState = null;
    if (!state) return;
    const activeEditor = useUiStore.getState().activeEditor;
    try {
      await api.project.updateConfig({
        uiState: {
          ...state,
          // The brush workspace is app-level; persist the base editor instead.
          activeEditor: activeEditor === 'brush' ? currentBaseEditor() : activeEditor,
        },
      });
    } catch (err) {
      console.warn('[projectStore] 保存界面状态失败', err);
    }
  },

  async copyReference(paths, options = {}) {
    try {
      const result = await api.reference.copyToProject(paths, options);
      await get().refresh();
      return result;
    } catch (err) {
      notify('error', '复制原版文件失败', errorMessage(err));
      return null;
    }
  },

  async setProgress(path, state) {
    await api.project.setProgress(path, state);
    await get().refresh();
  },

  async updateConfig(patch) {
    const config = await api.project.updateConfig(patch);
    const info = get().info;
    if (!info) return;
    // pack.mcmeta's version/game_version follow target-version changes; reload
    // the whole session so settings badges stay in sync.
    if (patch.packVersion !== undefined || patch.settings?.exportTargets !== undefined) {
      const next = await api.project.info();
      if (next) {
        set({ info: next });
        return;
      }
    }
    set({ info: { ...info, config } });
  },

  async setDrawQueue(queue) {
    const config = await api.project.updateConfig({ drawQueue: queue ?? undefined });
    const info = get().info;
    if (info) set({ info: { ...info, config } });
  },

  async updatePackMeta(meta) {
    const info = await api.project.updatePackMeta(meta);
    set({ info });
    notify('success', 'pack.mcmeta 已更新', '多版本兼容 / overlay 设置已写入项目');
  },  async createFolder(path) {
    try {
      const info = await api.project.createFolder(path);
      set({ info });
      notify('success', '文件夹已创建', path);
      return true;
    } catch (err) {
      notify('error', '创建文件夹失败', errorMessage(err));
      return false;
    }
  },

  async importReference(kind, sourcePath) {
    set({ loading: true });
    try {
      const info = await api.reference.import(kind, sourcePath);
      set({ info, referenceFiles: await api.reference.listFiles() });
      notify('success', '原版包已导入', `${info.reference?.fileCount ?? 0} 个文件已索引`);
      return true;
    } catch (err) {
      notify('error', '导入原版包失败', errorMessage(err));
      return false;
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async clearReference() {
    const info = await api.reference.clear();
    set({ info, referenceFiles: [] });
    notify('info', '已移除原版包索引');
  },

  async refreshSnapshots() {
    try {
      const session = get().info?.filePath;
      const snapshots = await api.snapshot.list();
      set((state) => state.info?.filePath === session
        ? { snapshots, info: state.info ? { ...state.info, snapshotCount: snapshots.length } : state.info }
        : state);
    } catch (err) {
      console.error(err);
    }
  },

  async createSnapshot(note) {
    try {
      const meta = await api.snapshot.create(note ?? '');
      await get().refreshSnapshots();
      // The snapshot bumped project.json + pack.mcmeta; reload both so the
      // settings/version badges do not keep stale values.
      const info = await api.project.info();
      if (info) set({ info });
      notify(
        'success',
        '快照已创建',
        `${meta.fileCount} 个文件 · ${meta.id}${meta.packVersion ? ` · 材质包版本 ${meta.packVersion}` : ''}`,
      );
      return meta;
    } catch (err) {
      notify('error', '创建快照失败', errorMessage(err));
      return null;
    }
  },

  async refreshVersions() {
    set({ versions: await api.versions.get() });
  },

  async updateVersions(force) {
    try {
      const result = await api.versions.update(force);
      if (result.updated) {
        await get().refreshVersions();
        notify('success', '版本数据已更新', result.source);
      } else {
        notify('warning', '版本数据更新失败，继续使用内置表', result.error);
      }
      return result;
    } catch (err) {
      notify('error', '版本数据更新失败', errorMessage(err));
      return null;
    }
  },

  handleEvent(event) {
    switch (event.type) {
      case 'pack:security-warning':
        notify('warning', '材质包安全提醒', event.message);
        break;
      case 'project:changed':
        void get().refresh();
        break;
      case 'project:autosaved':
        set({ lastSavedAt: event.at });
        break;
      case 'project:save-failed':
        notify('error', '自动保存失败', event.message);
        break;
      case 'reference:auto-start':
        set({ referenceAuto: 'running', referenceAutoMessage: `正在从 Mojang 官方源下载 ${event.version} 原版资源…` });
        notify('info', '正在从 Mojang 官方源获取原版资源', event.version);
        break;
      case 'reference:auto-progress':
        set({ referenceAuto: 'running', referenceAutoMessage: event.message });
        break;
      case 'reference:auto-done':
        set({ referenceAuto: 'idle', referenceAutoMessage: null });
        void (async () => {
          await get().refresh();
          try {
            set({ referenceFiles: await api.reference.listFiles() });
          } catch {
            /* reference list is optional */
          }
        })();
        notify('success', 'Minecraft 原版资源已自动载入', `${event.fileCount} 个文件 · ${event.version}`);
        break;
      case 'reference:auto-error':
        set({ referenceAuto: 'error', referenceAutoMessage: event.message });
        notify('warning', '自动载入 Minecraft 原版资源失败', event.message);
        break;
      case 'versions:updated':
        // Background version/adapter refresh (Mojang format changes).
        void get().refreshVersions();
        break;
      default:
        break;
    }
  },
}));
