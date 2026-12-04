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
  ProjectSessionInfo,
  ReferenceSourceKind,
  SnapshotMeta,
  VersionData,
  VersionUpdateResult,
} from '@shared/types';
import type { PackMeta } from '@shared/packmeta';
import { api, errorMessage } from '../api';
import { notify, useUiStore } from './uiStore';

const PREFERRED_FIRST = /textures\/block\//;

function pickInitialFile(files: FileEntry[]): string | null {
  if (files.length === 0) return null;
  // Prefer base-pack assets over version overlays when opening a multi-version pack.
  const base = files.filter((f) => f.path.startsWith('assets/'));
  const pool = base.length > 0 ? base : files;
  const texture = pool.find((f) => PREFERRED_FIRST.test(f.path)) ?? pool.find((f) => f.path.endsWith('.png'));
  return (texture ?? pool[0]).path;
}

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
  lastSavedAt: string | null;

  bootstrap(): Promise<void>;
  createProject(dirPath: string, name: string, options?: CreateProjectOptions): Promise<boolean>;
  openProject(dirPath: string): Promise<boolean>;
  importPack(request: PackImportRequest): Promise<boolean>;
  installHot(mode: 'junction' | 'copy', resourcePacksDir?: string): Promise<HotInstallResult | null>;
  closeProject(): Promise<void>;
  save(): Promise<boolean>;
  saveAs(filePath: string): Promise<boolean>;
  refresh(): Promise<void>;
  setActivePath(path: string | null): void;
  setProgress(path: string, state: ProgressState): Promise<void>;
  updateConfig(patch: Partial<ProjectConfig>): Promise<void>;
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
  lastSavedAt: null,

  async bootstrap() {
    set({ loading: true });
    try {
      const [versions, appInfo] = await Promise.all([api.versions.get(), api.app.info()]);
      set({ versions, appInfo });
      const info = await api.project.info();
      if (info) {
        set({ info, activePath: pickInitialFile(info.files) });
        await get().refreshSnapshots();
        if (info.reference) set({ referenceFiles: await api.reference.listFiles() });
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
      const info = await api.project.create(dirPath, name, options);
      set({
        info,
        activePath: pickInitialFile(info.files),
        snapshots: [],
        referenceFiles: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
      });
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
      const info = await api.project.open(dirPath);
      set({
        info,
        activePath: pickInitialFile(info.files),
        snapshots: [],
        referenceFiles: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
        error: null,
      });
      await get().refreshSnapshots();
      if (info.reference) set({ referenceFiles: await api.reference.listFiles() });
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      notify('error', '打开项目失败', errorMessage(err));
      return false;
    } finally {
      set({ loading: false, scanning: false });
    }
  },

  async importPack(request) {
    set({ loading: true, scanning: true, scanMessage: '正在导入并扫描文件…', error: null });
    try {
      const info = await api.project.importPack(request);
      set({
        info,
        activePath: pickInitialFile(info.files),
        snapshots: [],
        referenceFiles: [],
        referenceAuto: 'idle',
        referenceAutoMessage: null,
      });
      await get().refreshSnapshots();
      if (info.reference) set({ referenceFiles: await api.reference.listFiles() });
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
    await api.project.close();
    set({
      info: null,
      activePath: null,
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
      set({ info, activePath: info.files.some((f) => f.path === get().activePath) ? get().activePath : pickInitialFile(info.files) });
    } catch (err) {
      console.error(err);
    }
  },

  setActivePath(path) {
    set({ activePath: path });
    // Blockstates and pack.mcmeta are JSON documents in practice; jump
    // straight to the form so the author can edit them without switching tabs.
    if (path && (/\/blockstates\/[^/]+\.json$/i.test(path) || /(^|\/)pack\.mcmeta$/i.test(path))) {
      useUiStore.getState().openEditor('json');
    }
  },

  async setProgress(path, state) {
    await api.project.setProgress(path, state);
    await get().refresh();
  },

  async updateConfig(patch) {
    const config = await api.project.updateConfig(patch);
    const info = get().info;
    if (info) set({ info: { ...info, config } });
  },

  async updatePackMeta(meta) {
    const info = await api.project.updatePackMeta(meta);
    set({ info });
    notify('success', 'pack.mcmeta 已更新', '多版本兼容 / overlay 设置已写入项目');
  },

  async createFolder(path) {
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
      set({ snapshots: await api.snapshot.list() });
    } catch (err) {
      console.error(err);
    }
  },

  async createSnapshot(note) {
    try {
      const meta = await api.snapshot.create(note ?? '');
      await get().refreshSnapshots();
      const current = get().info;
      if (current) set({ info: { ...current, snapshotCount: 1 } });
      notify('success', '快照已更新（仅保留最新一份）', `${meta.fileCount} 个文件 · ${meta.id}`);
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
      default:
        break;
    }
  },
}));
