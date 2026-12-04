import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '@shared/ipcChannels';
import type { LingHueApi } from './api';
import type {
  AppEvent,
  CreateProjectOptions,
  ExportMode,
  ExportRequest,
  ExportTarget,
  HomePreferences,
  PackImportRequest,
  ProgressState,
  ProjectConfig,
  ReferenceSourceKind,
  SaveFileOptions,
} from '@shared/types';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>;

const api: LingHueApi = {
  app: {
    info: () => invoke(IPC.appInfo),
    openPath: (filePath) => invoke(IPC.appOpenPath, filePath),
  },
  dialog: {
    openProject: () => invoke(IPC.dialogOpenProject),
    chooseDirectory: (title?: string) => invoke(IPC.dialogChooseDirectory, title),
    openPack: (kind: 'zip' | 'jar') => invoke(IPC.dialogOpenPack, kind),
    openLegacy: () => invoke(IPC.dialogOpenLegacy),
    openAsset: (kind) => invoke(IPC.dialogOpenAsset, kind),
    saveFile: (options: SaveFileOptions) => invoke(IPC.dialogSaveFile, options),
  },
  project: {
    create: (dirPath, name, options: CreateProjectOptions = {}) => invoke(IPC.projectCreate, dirPath, name, options),
    open: (dirPath) => invoke(IPC.projectOpen, dirPath),
    importPack: (request: PackImportRequest) => invoke(IPC.projectImport, request),
    installHot: (mode, resourcePacksDir?: string) => invoke(IPC.projectHotInstall, mode, resourcePacksDir),
    close: () => invoke(IPC.projectClose),
    save: () => invoke(IPC.projectSave),
    saveAs: (dirPath) => invoke(IPC.projectSaveAs, dirPath),
    info: () => invoke(IPC.projectInfo),
    listFiles: () => invoke(IPC.projectListFiles),
    readFile: (path) => invoke(IPC.projectReadFile, path),
    writeFile: (path, data) => invoke(IPC.projectWriteFile, path, data),
    deleteFile: (path) => invoke(IPC.projectDeleteFile, path),
    renameFile: (from, to) => invoke(IPC.projectRenameFile, from, to),
    updateConfig: (patch: Partial<ProjectConfig>) => invoke(IPC.projectUpdateConfig, patch),
    updatePackMeta: (meta) => invoke(IPC.projectUpdatePackMeta, meta),
    setProgress: (path: string, state: ProgressState) => invoke(IPC.projectSetProgress, path, state),
    setProgressBulk: (entries) => invoke(IPC.projectSetProgressBulk, entries),
  },
  snapshot: {
    create: (note) => invoke(IPC.snapshotCreate, note),
    list: () => invoke(IPC.snapshotList),
    diff: (id) => invoke(IPC.snapshotDiff, id),
    restoreAll: (id) => invoke(IPC.snapshotRestoreAll, id),
    restoreFile: (id, path) => invoke(IPC.snapshotRestoreFile, id, path),
    readFile: (id, path) => invoke(IPC.snapshotReadFile, id, path),
    delete: (id) => invoke(IPC.snapshotDelete, id),
    exportReport: (id, format) => invoke(IPC.snapshotExportReport, id, format),
  },
  exportPack: {
    validate: (targets: ExportTarget[], mode: ExportMode) => invoke(IPC.exportValidate, targets, mode),
    run: (request: ExportRequest) => invoke(IPC.exportRun, request),
  },
  reference: {
    import: (kind: ReferenceSourceKind, sourcePath: string) => invoke(IPC.referenceImport, kind, sourcePath),
    clear: () => invoke(IPC.referenceClear),
    readFile: (path) => invoke(IPC.referenceReadFile, path),
    listFiles: () => invoke(IPC.referenceListFiles),
  },
  versions: {
    get: () => invoke(IPC.versionsGet),
    update: (force?: boolean) => invoke(IPC.versionsUpdate, force),
  },
  home: {
    get: () => invoke(IPC.homeGet),
    setPreferences: (patch: Partial<HomePreferences>) => invoke(IPC.homeSetPreferences, patch),
    removeRecent: (path: string) => invoke(IPC.homeRemoveRecent, path),
    clearRecents: () => invoke(IPC.homeClearRecents),
  },
  shell: {
    openPath: (path) => invoke(IPC.shellOpenPath, path),
    openExternal: (url) => invoke(IPC.shellOpenExternal, url),
    showItemInFolder: (path) => invoke(IPC.shellShowItem, path),
  },
  events: {
    subscribe(listener: (event: AppEvent) => void) {
      const handler = (_e: Electron.IpcRendererEvent, event: AppEvent) => listener(event);
      ipcRenderer.on(IPC.event, handler);
      return () => {
        ipcRenderer.removeListener(IPC.event, handler);
      };
    },
  },
};

contextBridge.exposeInMainWorld('api', api);
