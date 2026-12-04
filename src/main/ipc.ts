import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { IPC } from '@shared/ipcChannels';
import type {
  AppEvent,
  CreateProjectOptions,
  ExportMode,
  ExportRequest,
  ExportTarget,
  HomePreferences,
  HotInstallResult,
  PackImportRequest,
  ProgressState,
  ProjectConfig,
  ReferenceSourceKind,
  SaveFileOptions,
} from '@shared/types';
import type { PackFormatRange, PackMeta } from '@shared/packmeta';
import { withSupportedFormats } from '@shared/packmeta';
import { ProjectStore } from './services/projectStore';
import * as snapshots from './services/snapshotService';
import * as reference from './services/referenceService';
import * as exportEngine from './services/exportEngine';
import { importPack } from './services/packImporter';
import { installPackToResourcePacks } from './services/hotInstall';
import { VersionService } from './services/versionService';
import { HomeService } from './services/homeService';
import { pathExists } from './utils/fsx';
import { packThumbnail } from './utils/thumbnail';

/** Default `resourcepacks` folder of the vanilla launcher, if present. */
function detectResourcePacksDir(): string | null {
  const candidates = [
    path.join(app.getPath('appData'), '.minecraft'),
    path.join(app.getPath('home'), '.minecraft'),
  ];
  for (const minecraftDir of candidates) {
    try {
      if (!fs.existsSync(minecraftDir)) continue;
      const packs = path.join(minecraftDir, 'resourcepacks');
      // The game creates this folder on first launch; we can create it on install.
      return packs;
    } catch {
      /* ignore */
    }
  }
  return null;
}

let store: ProjectStore | null = null;
let versionService: VersionService | null = null;
let homeService: HomeService | null = null;
let getWindow: () => BrowserWindow | null = () => null;
const detachers: Array<() => void> = [];

export function getCurrentStore(): ProjectStore | null {
  return store;
}

export function getVersionService(): VersionService {
  if (!versionService) throw new Error('版本服务尚未初始化');
  return versionService;
}

export function getHomeService(): HomeService {
  if (!homeService) throw new Error('启动页服务尚未初始化');
  return homeService;
}

export async function initServices(): Promise<void> {
  const userDataDir = app.getPath('userData');
  versionService = new VersionService(userDataDir);
  await versionService.load();
  homeService = new HomeService(userDataDir);
  await homeService.load();
}

function emit(event: AppEvent): void {
  const win = getWindow();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.event, event);
}

function requireStore(): ProjectStore {
  if (!store) throw new Error('尚未打开项目');
  return store;
}

function detachStoreEvents(): void {
  while (detachers.length) {
    const off = detachers.pop();
    try {
      off?.();
    } catch {
      /* ignore */
    }
  }
}

function attachStoreEvents(target: ProjectStore): void {
  detachStoreEvents();
  detachers.push(target.on('changed', () => emit({ type: 'project:changed' })));
  detachers.push(target.on('autosaved', (at) => emit({ type: 'project:autosaved', at: String(at) })));
  detachers.push(target.on('save-failed', (message) => emit({ type: 'project:save-failed', message: String(message) })));
  updateWindowTitle(target);
}

function updateWindowTitle(target: ProjectStore | null): void {
  const win = getWindow();
  if (!win) return;
  if (!target) {
    win.setTitle('灵织绘梦 · 材质工坊 — LingHue');
    return;
  }
  const dirty = target.dirty ? ' •' : '';
  win.setTitle(`${target.config.name}${dirty} — 灵织绘梦 · 材质工坊`);
}

async function closeCurrent(): Promise<void> {
  detachStoreEvents();
  if (store) {
    const closing = store;
    store = null;
    await closing.close();
  }
}

/**
 * Adds the currently open project to the launch page's recent list. Failure is
 * logged only: a broken recent list must never block opening a project.
 */
async function recordSession(target: ProjectStore): Promise<void> {
  try {
    const info = await target.sessionInfo();
    const prefs = getHomeService().state().preferences;
    const exportTargets = info.config.settings.exportTargets;
    const javaVersion =
      exportTargets.find((entry) => entry.edition === 'java')?.version ?? prefs.defaultJavaVersion;
    const bedrockVersion =
      exportTargets.find((entry) => entry.edition === 'bedrock')?.version ?? prefs.defaultBedrockVersion;
    await getHomeService().record({
      path: info.filePath,
      name: info.config.name,
      javaVersion,
      bedrockVersion,
      packFormat: info.packFormat,
      fileCount: info.files.length,
      thumbnail: packThumbnail(info.filePath),
    });
  } catch (err) {
    console.error('[home] 记录最近项目失败：', err);
  }
}

const wrap = <T>(fn: (...args: never[]) => Promise<T>) => {
  return async (_event: Electron.IpcMainInvokeEvent, ...args: unknown[]): Promise<T> => {
    try {
      updateWindowTitle(store);
      return await (fn as unknown as (...a: unknown[]) => Promise<T>)(...args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Optional files (e.g. `*.png.mcmeta`) are probed with read-file; ENOENT is
      // a normal answer for those, so keep the log clean.
      if (!/ENOENT/.test(message)) console.error('[ipc]', message);
      throw new Error(message);
    }
  };
};

/**
 * Normalizes the new-project dialog's compatibility range. Both bounds must be
 * finite numbers; anything else is treated as "no explicit range".
 */
function normalizeSupportedFormats(
  value: CreateProjectOptions['supportedFormats'],
): PackFormatRange | null {
  if (!value || typeof value !== 'object') return null;
  const { min, max } = value;
  if (typeof min !== 'number' || !Number.isFinite(min)) return null;
  if (typeof max !== 'number' || !Number.isFinite(max)) return null;
  return { min: Math.min(min, max), max: Math.max(min, max) };
}

export function registerIpc(windowGetter: () => BrowserWindow | null): void {
  getWindow = windowGetter;

  ipcMain.handle(
    IPC.appInfo,
    wrap(async () => ({
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      chromius: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      userDataPath: app.getPath('userData'),
      appName: '灵织绘梦 · 材质工坊',
      documentsPath: app.getPath('documents'),
      minecraftResourcePacksDir: detectResourcePacksDir(),
    })),
  );

  ipcMain.handle(
    IPC.dialogOpenProject,
    wrap(async () => {
      const win = getWindow();
      const result = await dialog.showOpenDialog(win!, {
        title: '打开材质包项目（选择 pack 文件夹）',
        properties: ['openDirectory'],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    }),
  );

  ipcMain.handle(
    IPC.dialogChooseDirectory,
    wrap(async (title?: string) => {
      const win = getWindow();
      const result = await dialog.showOpenDialog(win!, {
        title: title ?? '选择文件夹',
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    }),
  );

  ipcMain.handle(
    IPC.dialogOpenLegacy,
    wrap(async () => {
      const win = getWindow();
      const result = await dialog.showOpenDialog(win!, {
        title: '打开旧版 .mcproj 项目（会转换为材质包文件夹）',
        properties: ['openFile'],
        filters: [{ name: 'LingHue 旧版项目', extensions: ['mcproj'] }],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    }),
  );

  ipcMain.handle(
    IPC.dialogOpenPack,
    wrap(async (kind: 'zip' | 'jar') => {
      const win = getWindow();
      const result = await dialog.showOpenDialog(win!, {
        title: kind === 'jar' ? '选择 Minecraft jar 或材质包压缩包' : '选择材质包 zip',
        properties: ['openFile'],
        filters: [{ name: kind === 'jar' ? 'jar / zip' : 'zip', extensions: ['zip', 'jar'] }],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    }),
  );

  ipcMain.handle(
    IPC.dialogOpenAsset,
    wrap(async (kind: ReferenceSourceKind) => {
      const win = getWindow();
      if (kind === 'folder') {
        const result = await dialog.showOpenDialog(win!, {
          title: '选择解包后的资源包文件夹',
          properties: ['openDirectory'],
        });
        return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
      }
      const extensions = kind === 'jar' ? ['jar', 'zip'] : ['zip', 'jar'];
      const result = await dialog.showOpenDialog(win!, {
        title: kind === 'jar' ? '选择原版 jar 或资源包' : '选择资源包 zip',
        properties: ['openFile'],
        filters: [{ name: kind === 'jar' ? 'Minecraft jar / 资源包' : '资源包', extensions }],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    }),
  );

  ipcMain.handle(
    IPC.dialogSaveFile,
    wrap(async (options: SaveFileOptions) => {
      const win = getWindow();
      const result = await dialog.showSaveDialog(win!, {
        title: options.title ?? '保存文件',
        defaultPath: options.defaultPath,
        filters: options.filters,
      });
      return result.canceled || !result.filePath ? null : result.filePath;
    }),
  );

  ipcMain.handle(
    IPC.projectCreate,
    wrap(async (dirPath: string, name: string, options: CreateProjectOptions = {}) => {
      await closeCurrent();
      const prefs = getHomeService().state().preferences;
      const javaVersion = options.javaVersion?.trim() || prefs.defaultJavaVersion;
      const bedrockVersion = options.bedrockVersion?.trim() || prefs.defaultBedrockVersion;
      const packFormat = getVersionService().findJava(javaVersion)?.packFormat ?? 46;
      store = await ProjectStore.create(dirPath, name, packFormat);

      // New projects start with the launch-page target versions so the first
      // export matches what the user picked on the welcome screen, and keep the
      // description the user typed in the dialog.
      const description = options.description?.trim() ?? '';
      const packDescription = description || `${name} — made with LingHue`;
      await store.updateConfig({
        description,
        java: { description: packDescription },
        settings: {
          ...store.config.settings,
          exportTargets: [
            { edition: 'java', version: javaVersion },
            { edition: 'bedrock', version: bedrockVersion },
          ],
        },
      });

      // An explicit compatibility range is written to pack.mcmeta together with
      // the effective description; without a range nothing is added.
      const supportedFormats = normalizeSupportedFormats(options.supportedFormats);
      if (supportedFormats || description) {
        const meta = withSupportedFormats(store.packMeta, supportedFormats);
        await store.updatePackMeta({
          ...meta,
          pack: { ...meta.pack, description: packDescription },
        });
      }

      store.markClean();
      attachStoreEvents(store);
      await recordSession(store);
      return store.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.projectOpen,
    wrap(async (dirPath: string) => {
      await closeCurrent();
      store = await ProjectStore.open(dirPath);
      attachStoreEvents(store);
      await recordSession(store);
      return store.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.projectImport,
    wrap(async (request: PackImportRequest) => {
      await closeCurrent();
      store = await importPack(request, (progress) => {
        emit({ type: 'reference:progress', done: progress.done, total: progress.total, message: progress.message });
      });
      attachStoreEvents(store);
      await recordSession(store);
      return store.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.projectHotInstall,
    wrap(async (mode: 'junction' | 'copy', resourcePacksDir?: string): Promise<HotInstallResult> => {
      const current = requireStore();
      const root = resourcePacksDir ? path.resolve(resourcePacksDir) : detectResourcePacksDir();
      if (!root) {
        throw new Error('未找到 .minecraft/resourcepacks 目录，请手动选择资源包文件夹');
      }
      return installPackToResourcePacks(current.filePath, root, mode);
    }),
  );

  ipcMain.handle(
    IPC.projectClose,
    wrap(async () => {
      await closeCurrent();
      updateWindowTitle(null);
    }),
  );

  ipcMain.handle(
    IPC.projectSave,
    wrap(async () => {
      const current = requireStore();
      await current.save();
      updateWindowTitle(current);
      return current.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.projectSaveAs,
    wrap(async (filePath: string) => {
      const current = requireStore();
      await current.saveAs(filePath);
      updateWindowTitle(current);
      await recordSession(current);
      return current.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.projectInfo,
    wrap(async () => (store ? store.sessionInfo() : null)),
  );

  ipcMain.handle(
    IPC.projectListFiles,
    wrap(async () => requireStore().listFiles()),
  );

  ipcMain.handle(
    IPC.projectReadFile,
    wrap(async (relPath: string) => {
      const data = await requireStore().readFile(relPath);
      return data;
    }),
  );

  ipcMain.handle(
    IPC.projectWriteFile,
    wrap(async (relPath: string, data: Uint8Array) => {
      const current = requireStore();
      const entry = await current.writeFile(relPath, new Uint8Array(data));
      updateWindowTitle(current);
      return entry;
    }),
  );

  ipcMain.handle(
    IPC.projectDeleteFile,
    wrap(async (relPath: string) => {
      const current = requireStore();
      await current.deleteFile(relPath);
      updateWindowTitle(current);
    }),
  );

  ipcMain.handle(
    IPC.projectRenameFile,
    wrap(async (from: string, to: string) => requireStore().renameFile(from, to)),
  );

  ipcMain.handle(
    IPC.projectUpdateConfig,
    wrap(async (patch: Partial<ProjectConfig>) => {
      const current = requireStore();
      const previousJava = current.config.settings.exportTargets.find((t) => t.edition === 'java')?.version;
      const config = await current.updateConfig(patch);
      const nextJava = config.settings.exportTargets.find((t) => t.edition === 'java')?.version;
      if (nextJava && nextJava !== previousJava) {
        // Keep the on-disk pack.mcmeta valid so F3+T picks the pack up after a
        // target-version switch (hot testing relies on this).
        const entry = getVersionService().findJava(nextJava);
        if (entry) {
          await current.syncPackFormat(entry.packFormat);
          return current.config;
        }
      }
      return config;
    }),
  );

  ipcMain.handle(
    IPC.projectUpdatePackMeta,
    wrap(async (meta: PackMeta) => {
      const current = requireStore();
      await current.updatePackMeta(meta);
      return current.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.projectSetProgress,
    wrap(async (relPath: string, state: ProgressState) => requireStore().setProgress(relPath, state)),
  );

  ipcMain.handle(
    IPC.projectSetProgressBulk,
    wrap(async (entries: Array<{ path: string; state: ProgressState }>) => requireStore().setProgressBulk(entries)),
  );

  ipcMain.handle(
    IPC.snapshotCreate,
    wrap(async (note?: string) => {
      const meta = await snapshots.createSnapshot(requireStore(), note ?? '');
      updateWindowTitle(store);
      return meta;
    }),
  );

  ipcMain.handle(
    IPC.snapshotList,
    wrap(async () => snapshots.listSnapshots(requireStore())),
  );

  ipcMain.handle(
    IPC.snapshotDiff,
    wrap(async (snapshotId: string) => snapshots.diffSnapshot(requireStore(), snapshotId)),
  );

  ipcMain.handle(
    IPC.snapshotRestoreAll,
    wrap(async (snapshotId: string) => {
      const current = requireStore();
      await snapshots.restoreAll(current, snapshotId);
      updateWindowTitle(current);
      return current.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.snapshotRestoreFile,
    wrap(async (snapshotId: string, relPath: string) => snapshots.restoreFile(requireStore(), snapshotId, relPath)),
  );

  ipcMain.handle(
    IPC.snapshotReadFile,
    wrap(async (snapshotId: string, relPath: string) => snapshots.readSnapshotFile(requireStore(), snapshotId, relPath)),
  );

  ipcMain.handle(
    IPC.snapshotDelete,
    wrap(async (snapshotId: string) => snapshots.deleteSnapshot(requireStore(), snapshotId)),
  );

  ipcMain.handle(
    IPC.snapshotExportReport,
    wrap(async (snapshotId: string, format: 'csv' | 'html') => {
      const current = requireStore();
      const win = getWindow();
      const result = await dialog.showSaveDialog(win!, {
        title: '导出差异报告',
        defaultPath: path.join(
          app.getPath('documents'),
          `${current.config.name}-diff-${snapshotId}.${format}`,
        ),
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (result.canceled || !result.filePath) return { outputPath: null, written: false };
      await snapshots.exportReport(current, snapshotId, format, result.filePath);
      return { outputPath: result.filePath, written: true };
    }),
  );

  ipcMain.handle(
    IPC.exportValidate,
    wrap(async (targets: ExportTarget[], mode: ExportMode) =>
      exportEngine.validateExport(requireStore(), targets, mode, getVersionService().data),
    ),
  );

  ipcMain.handle(
    IPC.exportRun,
    wrap(async (request: ExportRequest) => {
      const current = requireStore();
      const win = getWindow();
      let outputPath = request.outputPath;
      if (!outputPath) {
        const suffix = `${current.config.name}-${request.target.edition}-${request.target.version}`;
        const result = await dialog.showSaveDialog(win!, {
          title: '导出材质包',
          defaultPath: path.join(app.getPath('documents'), `${suffix}.zip`),
          filters: [{ name: 'ZIP', extensions: ['zip'] }],
        });
        if (result.canceled || !result.filePath) throw new Error('已取消导出');
        outputPath = result.filePath;
      }
      return exportEngine.runExport(current, { ...request, outputPath }, getVersionService().data, (progress) => {
        emit({
          type: 'export:progress',
          target: request.target,
          done: progress.done,
          total: progress.total,
          message: progress.message,
        });
      });
    }),
  );

  ipcMain.handle(
    IPC.referenceImport,
    wrap(async (kind: ReferenceSourceKind, sourcePath: string) => {
      const current = requireStore();
      await reference.importReference(current, kind, sourcePath);
      return current.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.referenceClear,
    wrap(async () => {
      const current = requireStore();
      await reference.clearReference(current);
      return current.sessionInfo();
    }),
  );

  ipcMain.handle(
    IPC.referenceReadFile,
    wrap(async (relPath: string) => reference.readReferenceFile(requireStore(), relPath)),
  );

  ipcMain.handle(
    IPC.referenceListFiles,
    wrap(async () => reference.listReferenceFiles(requireStore())),
  );

  ipcMain.handle(
    IPC.versionsGet,
    wrap(async () => getVersionService().data),
  );

  ipcMain.handle(
    IPC.versionsUpdate,
    wrap(async (force?: boolean) => {
      const result = await getVersionService().update(force);
      if (result.updated) emit({ type: 'versions:updated', source: result.source });
      return result;
    }),
  );

  ipcMain.handle(
    IPC.homeGet,
    wrap(async () => getHomeService().state()),
  );

  ipcMain.handle(
    IPC.homeSetPreferences,
    wrap(async (patch: Partial<HomePreferences>) => getHomeService().setPreferences(patch ?? {})),
  );

  ipcMain.handle(
    IPC.homeRemoveRecent,
    wrap(async (target: string) => getHomeService().removeRecent(target)),
  );

  ipcMain.handle(
    IPC.homeClearRecents,
    wrap(async () => getHomeService().clearRecents()),
  );

  ipcMain.handle(
    IPC.shellOpenPath,
    wrap(async (target: string) => {
      await shell.openPath(target);
    }),
  );

  ipcMain.handle(
    IPC.shellOpenExternal,
    wrap(async (url: string) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http(s) 链接');
      await shell.openExternal(url);
    }),
  );

  ipcMain.handle(
    IPC.shellShowItem,
    wrap(async (target: string) => {
      if (await pathExists(target)) shell.showItemInFolder(target);
    }),
  );

  ipcMain.handle(
    IPC.appOpenPath,
    wrap(async (targetPath: string) => {
      await closeCurrent();
      store = await ProjectStore.open(targetPath);
      attachStoreEvents(store);
      await recordSession(store);
      return store.sessionInfo();
    }),
  );
}

export async function closeStoreOnQuit(): Promise<void> {
  await closeCurrent();
}
