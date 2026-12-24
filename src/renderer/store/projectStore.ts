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
  if (/\/models\/.+\.json$/i.test(path)) return 'model';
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
    (referenceFiles.some((file) => file.path === ui.activePath) || (!referenceFiles.length && info.reference))
  ) {
    return { activePath: ui.activePath, activeSource: 'reference', fileView: ui.fileView ?? 'reference' };
  }
  if (ui?.activePath && info.files.some((file) => file.path === ui.activePath)) {
    return { activePath: ui.activePath, activeSource: 'project', fileView: info.reference ? ui.fileView ?? 'project' : 'project' };
  }
  const hasReference = !!info.reference || referenceFiles.length > 0;
  return {
    activePath: info.partialIndex ? null : pickInitialFile(info.files),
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
  const stored = selection.activePath === info.config.uiState?.activePath ? info.config.uiState?.activeEditor : undefined;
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
    if (stored === 'model' && (workMode === 'bedrock' || /\.png$/i.test(selection.activePath ?? ''))) {
      return inferEditor(selection.activePath, selection.activeSource, workMode);
    }
    return stored;
  }
  return inferEditor(selection.activePath, selection.activeSource, workMode);
}

let uiSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingUiState: ProjectUiState | null = null;


const journalKey = (path: string) => 'LingHue.pending-ui.v1.' + path;
let writingUi: { root: string; state: ProjectUiState } | null = null;

export function rememberPendingUi(): void {
  const root = useProjectStore.getState().info?.filePath;
  if (!root) return;
  const state = pendingUiState ?? (writingUi?.root === root ? writingUi.state : null);
  if (state) {
    try { localStorage.setItem(journalKey(root), JSON.stringify(state)); } catch { /* optional */ }
  }
}

function resumeSession(session: ProjectSessionInfo): void {
  const root = session.filePath;
  let info = session;
  try {
    const raw = localStorage.getItem(journalKey(root));
    if (raw) {
      const ui = JSON.parse(raw) as ProjectUiState;
      if (Array.isArray(ui.expandedProject) && Array.isArray(ui.expandedReference)
          && Array.isArray(ui.collapsedGalleryDirs) && (ui.activePath === null || typeof ui.activePath === 'string')) {
        info = { ...info, config: { ...info.config, uiState: ui } };
      }
    }
  } catch { /* use the saved project settings */ }

  const selection = selectionFromUi(info, []);
  const ui = useUiStore.getState();
  useUiStore.setState({ extraEditors: [], modelReturnTarget: null, textureReturnView: null, previewModelPreference: null });
  if (selection.activePath && selection.activeSource==='project' && info.workMode==='java') {
    try {
      const pair=JSON.parse(localStorage.getItem('LingHue.model-pair.v1.'+root) ?? 'null');
      if (pair?.projectPath===root && [pair.texturePath,pair.modelPath].includes(selection.activePath)
          && typeof pair.texturePath==='string' && typeof pair.modelPath==='string'
          && /\.png$/i.test(pair.texturePath) && /\/models\/.+\.json$/i.test(pair.modelPath)
          && (info.partialIndex || (info.files.some(f=>f.path===pair.modelPath) && info.files.some(f=>f.path===pair.texturePath)))) {
        ui.setModelReturnTarget(pair);
      }
    } catch { /* The current file is still usable without a return target. */ }
  }
  ui.setFileView(selection.fileView);
  ui.openEditor(inferEditor(selection.activePath, selection.activeSource, projectWorkMode(info)));
  ui.openEditor(editorForSelection(info, selection));
  useProjectStore.setState({
    info, activePath: selection.activePath, activeSource: selection.activeSource,
    snapshots: [], referenceFiles: [], referenceAuto: 'idle', referenceAutoMessage: null,
    loading: false, scanning: false, error: null, lastSavedAt: null,
    indexStatus: info.indexPending ? 'checking' : 'idle', indexMessage: '',
  });
  if (info !== session && info.config.uiState) useProjectStore.getState().updateUiState(info.config.uiState);

  // Do not wait for thousands of reference entries or snapshot manifests before showing the document.
  const current = () => useProjectStore.getState().info?.filePath === root;
  setTimeout(() => {
    if (!current()) return;
    void useProjectStore.getState().refreshSnapshots();
    if (info.reference) void api.reference.listFiles().then(referenceFiles => {
      if (!current() || useProjectStore.getState().info?.reference?.importedAt !== info.reference?.importedAt) return;
      useProjectStore.setState({ referenceFiles });
      const state = useProjectStore.getState();
      if (state.activeSource === 'reference' && !referenceFiles.some(f => f.path === state.activePath)) {
        const next = pickInitialFile(state.info!.files);
        state.setActivePath(next);
        useUiStore.getState().openEditor(inferEditor(next, 'project', projectWorkMode(info)));
      }
    }).catch(err => {
      if (current()) notify('warning', '无法加载原版文件列表', errorMessage(err));
    });
  }, 24);
}

function rootKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

async function canLeaveProject(): Promise<boolean> {
  const {projectTransitionBlocker} = await import('../utils/projectTransition');
  const reason = projectTransitionBlocker();
  if (reason) notify('warning',reason);
  return !reason;
}

let refreshing = 0;

interface ProjectState {
  info: ProjectSessionInfo | null;
  appInfo: AppInfo | null;
  loading: boolean;
  /** True while opening/importing a project and scanning its files. */
  scanning: boolean;
  indexStatus: 'idle' | 'checking' | 'error';
  indexMessage: string;
  externalDocumentVersion: number;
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
  refresh(external?: boolean): Promise<void>;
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
  indexStatus: 'idle',
  indexMessage: '',
  externalDocumentVersion: 0,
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
      if (info) resumeSession(info);
    } catch (err) {
      set({ error: errorMessage(err) });
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async createProject(dirPath, name, options) {
    if (get().info && !await canLeaveProject()) return false;
    set({ loading: true, scanning: true, scanMessage: '正在创建项目并扫描文件…', error: null });
    try {
      await get().flushUiState();
      const info = await api.project.create(dirPath, name, options);
      set({
        info,
        indexStatus: 'idle', indexMessage: '',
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
    if (get().loading || get().scanning) return false;
    const current = get().info;
    if (current && rootKey(dirPath) === rootKey(current.filePath)) return true;
    if (current && !await canLeaveProject()) return false;
    set({ loading: true, error: null, scanMessage: '正在读取项目文件…' });
    const overlay = setTimeout(() => set({scanning: true}), 180);
    try {
      await get().flushUiState();
      const info = await api.project.open(dirPath);
      resumeSession(info);
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      notify('error', '打开项目失败', errorMessage(err));
      return false;
    } finally {
      clearTimeout(overlay);
      set({ loading: false, scanning: false });
    }
  },

  async switchWorkMode(mode) {
    const state = get();
    const info = state.info;
    if (!info || projectWorkMode(info) === mode) return false;
    const activePath = state.activePath;
    if (!await canLeaveProject()) return false;
    set({ scanning: true, scanMessage: '正在转换项目…', error: null });
    try {
      // Persist the old project's pending UI state before the main process
      // closes it; the debounced flush would otherwise land on the new mirror.
      await get().flushUiState();
      const result = await api.project.switchWorkMode(mode, activePath ?? undefined);
      if (!result?.info) throw new Error('未能读取目标项目');
      const next = result.info;
      resumeSession(next);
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
    if (get().info && !await canLeaveProject()) return false;
    set({ loading: true, scanning: true, scanMessage: '正在导入并扫描文件…', error: null });
    try {
      await get().flushUiState();
      const info = await api.project.importPack(request);
      resumeSession(info);
      notify('success', '材质包已导入', `${info.files.length} 个文件 · ${info.filePath}`);
      return true;
    } catch (err) {
      const detail = errorMessage(err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
      const message = /central directory|invalid (?:signature|zip)|unexpected end|invalid compressed|file is truncated/i.test(detail)
        ? '无法读取 ZIP，请检查压缩包是否完整。'
        : /encrypted/i.test(detail) ? '请先解密压缩包，再拖入文件夹或未加密的 ZIP。' : detail;
      set({ error: message });
      notify('error', '导入材质包失败', message);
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
    if (!await canLeaveProject()) return;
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

  async refresh(external = false) {
    const previous = get().info;
    if (!previous) return;
    const revision = ++refreshing;
    try {
      const info = await api.project.info();
      const state = get();
      if (revision !== refreshing || !info || state.info?.filePath !== previous.filePath || info.filePath !== previous.filePath) return;
      if (pendingUiState) info.config = { ...info.config, uiState: pendingUiState };
      const path = state.activePath;
      if (state.activeSource === 'reference' && path && info.reference) {
        set({ info });
        return;
      }
      const file = info.files.find(f => f.path === path);
      if (path && !file && useUiStore.getState().activeEditor === 'model') {
        const { useModelSession } = await import('../editors/model/session');
        if (revision !== refreshing || get().info?.filePath !== info.filePath) return;
        const draft = useModelSession.getState().textureDraft;
        if ((draft?.projectPath === info.filePath && draft.path === path) || get().activePath !== path) {
          set({info});
          return;
        }
      }
      if (external && path && !file && !info.partialIndex) {
        const { projectTransitionBlocker } = await import('../utils/projectTransition');
        if (revision !== refreshing || get().info?.filePath !== info.filePath) return;
        if (get().activePath !== path || get().activeSource !== 'project') { set({info}); return; }
        if (projectTransitionBlocker()) {
          set({info});
          notify('warning', '文件已在外部移除，保留当前编辑', path);
          return;
        }
      }
      const next = file || info.partialIndex ? path : pickInitialFile(info.files);
      set({ info, activeSource: 'project', activePath: next });
      if (external && next !== path) {
        const editor = inferEditor(next, 'project', projectWorkMode(info));
        if (!['atlas','queue','diff','maintenance','resource-tools'].includes(useUiStore.getState().activeEditor)) {
          useUiStore.getState().openEditor(editor);
        }
        get().updateUiState({activePath: next, activeSource:'project'});
      }
      if (!external || !file || !path) return;
      const changed = (name:string) => previous.files.find(f=>f.path===name)?.hash !== info.files.find(f=>f.path===name)?.hash;
      if (/\.png$/i.test(path)) {
        const metaChanged = changed(path+'.mcmeta') || (info.workMode==='bedrock' && changed('textures/flipbook_textures.json'));
        if (changed(path) || metaChanged) {
          const { refreshExternalTexture } = await import('../editors/texture/state/loadSave');
          if (get().info?.filePath === info.filePath) await refreshExternalTexture(path, file.hash, metaChanged);
        }
      } else if (changed(path)) {
        const editor = useUiStore.getState().activeEditor;
        if (editor==='model') {
          const {useModelSession} = await import('../editors/model/session');
          if (get().info?.filePath!==info.filePath || get().activePath!==path) return;
          const model = useModelSession.getState();
          if (model.path===path && !model.dirty && !model.saving && !model.textureDraft && !model.loading) {
            await model.load(path,{force:true});
            return;
          }
        }
        if ((editor==='text'||editor==='json') && typeof document!=='undefined' &&
            !document.querySelector('.lh-doc-badge.is-dirty, [data-ui-writing="true"], [data-ui-unsaved="true"]')) {
          set(s=>({externalDocumentVersion:s.externalDocumentVersion+1}));
          return;
        }
        notify('warning','当前文件已在外部更改，请核对后再保存',path);
      }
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
    const state = pendingUiState;
    pendingUiState = null;
    if (!state) return;
    const activeEditor = useUiStore.getState().activeEditor;
    const snapshot = { root: info.filePath, state: {
      ...state, activeEditor: activeEditor === 'brush' ? currentBaseEditor() :
        activeEditor === 'model' && state.activePath?.endsWith('.png') ? 'texture' as const : activeEditor,
    }};
    writingUi = snapshot;
    try {
      await api.project.updateConfig({uiState: snapshot.state});
      if (writingUi === snapshot) {
        try { localStorage.removeItem(journalKey(snapshot.root)); } catch { /* optional */ }
      }
    } catch (err) {
      rememberPendingUi();
      console.warn('[projectStore] 保存界面状态失败', err);
    } finally {
      if (writingUi === snapshot) writingUi = null;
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
    notify('success', 'pack.mcmeta 已更新');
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
        notify('success', '版本数据已更新');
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
      case 'project:index': {
        const info = get().info;
        if (!info || rootKey(event.root) !== rootKey(info.filePath)) return;
        set({indexStatus: event.state === 'ready' ? 'idle' : event.state, indexMessage: event.message ?? ''});
        if (event.state === 'ready') {
          if (event.changed || info.partialIndex) void get().refresh(true);
          else if (info.indexPending) set({info:{...info,indexPending:false}});
        }
        break;
      }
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
            const root = get().info?.filePath;
            const referenceFiles = await api.reference.listFiles();
            if (root && root === get().info?.filePath) set({ referenceFiles });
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
