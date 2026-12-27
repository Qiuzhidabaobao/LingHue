import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC } from '@shared/ipcChannels';
import type { LingHueApi } from './api';
import type {
  AppEvent,
  BatchExportRequest,
  BrushExportRequest,
  CreateProjectOptions,
  Edition,
  ExportMode,
  ExportRequest,
  ExportTarget,
  HomePreferences,
  LogWriteRequest,
  PackImportRequest,
  ProgressState,
  ProjectConfig,
  ReferenceSourceKind,
  SaveFileOptions,
  SoftwareWorkMode,
  UpdateInfo,
  UpdatePreferences,
  WorkModeSwitchResult,
} from '@shared/types';
import type { PlayerExportRequest, PlayerImportRequest } from '@shared/player';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>;

const api: LingHueApi = {
  maintenance: (root, request) => invoke(IPC.maintenance, root, request),
  app: {
    info: () => invoke(IPC.appInfo),
    openPath: (filePath) => invoke(IPC.appOpenPath, filePath),
    joinQqGroup: () => invoke(IPC.appJoinQqGroup),
    setDataDir: (directory: string | null) => invoke(IPC.appSetDataDir, directory),
  },
  dialog: {
    saveTextureGif: (name, data) => invoke(IPC.saveTextureGif, name, data),
    openProject: () => invoke(IPC.dialogOpenProject),
    chooseDirectory: (title?: string) => invoke(IPC.dialogChooseDirectory, title),
    openImage: (defaultPath?: string) => invoke(IPC.dialogOpenImage, defaultPath),
    openPack: (kind: 'zip' | 'jar') => invoke(IPC.dialogOpenPack, kind),
    openLegacy: () => invoke(IPC.dialogOpenLegacy),
    openAsset: (kind) => invoke(IPC.dialogOpenAsset, kind),
    openPlayerPacks: (kind: 'archive' | 'folder') => invoke(IPC.dialogOpenPlayerPacks, kind),
    saveFile: (options: SaveFileOptions) => invoke(IPC.dialogSaveFile, options),
  },
  brushes: {
    exportFile: (request: BrushExportRequest) => invoke(IPC.brushExport, request),
    importFile: () => invoke(IPC.brushImport),
  },
  project: {
    textureSource: (root, path, kind, data) => invoke(IPC.textureSource, root, path, kind, data),
    assetNames: (root) => invoke(IPC.assetNames, root),
    selectGameLog: (root) => invoke(IPC.selectGameLog, root),
    pollGameLog: (root) => invoke(IPC.pollGameLog, root),
    droppedPath: (file) => webUtils.getPathForFile(file),
    create: (dirPath, name, options: CreateProjectOptions = {}) => invoke(IPC.projectCreate, dirPath, name, options),
    open: (dirPath) => invoke(IPC.projectOpen, dirPath),
    importPack: (request: PackImportRequest) => invoke(IPC.projectImport, request),
    installHot: (mode, resourcePacksDir?: string) => invoke(IPC.projectHotInstall, mode, resourcePacksDir),
    close: () => invoke(IPC.projectClose),
    save: () => invoke(IPC.projectSave),
    saveAs: (dirPath) => invoke(IPC.projectSaveAs, dirPath),
    info: () => invoke(IPC.projectInfo),
    switchWorkMode: (mode: Edition, activePath?: string) =>
      invoke<WorkModeSwitchResult>(IPC.projectSwitchWorkMode, mode, activePath),
    listFiles: () => invoke(IPC.projectListFiles),
    readFile: (path) => invoke(IPC.projectReadFile, path),
    vanillaUi: (path, refresh) => invoke(IPC.vanillaUi, path, refresh),
    writeFile: (path, data, guard) => invoke(IPC.projectWriteFile, path, data, guard),
    importFile: (sourcePath: string, targetPath: string) =>
      invoke(IPC.projectImportFile, sourcePath, targetPath),
    deleteFile: (path) => invoke(IPC.projectDeleteFile, path),
    renameFile: (from, to) => invoke(IPC.projectRenameFile, from, to),
    applyResourceEdits: (root, edits) => invoke(IPC.projectResourceEdits, root, edits),
    previewResourceRename: (root, from, name) => invoke(IPC.projectResourceRenamePreview, root, from, name),
    applyResourceRename: (root, from, name, revision) => invoke(IPC.projectResourceRename, root, from, name, revision),
    resourceReferences: (root, path) => invoke(IPC.projectResourceReferences, root, path),
    undoResourceRename: (root) => invoke(IPC.projectResourceRenameUndo, root),
    resourceRenameUndoPaths: (root) => invoke(IPC.projectResourceRenameUndoPaths, root),
    updateConfig: (patch: Partial<ProjectConfig>) => invoke(IPC.projectUpdateConfig, patch),
    updatePackMeta: (meta) => invoke(IPC.projectUpdatePackMeta, meta),
    createFolder: (path: string) => invoke(IPC.projectCreateFolder, path),
    setProgress: (path: string, state: ProgressState) => invoke(IPC.projectSetProgress, path, state),
    setProgressBulk: (entries) => invoke(IPC.projectSetProgressBulk, entries),
  },
  snapshot: {
    create: (note) => invoke(IPC.snapshotCreate, note),
    createIfChanged: (note) => invoke(IPC.snapshotCreate, note, true),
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
    runBatch: (request: BatchExportRequest) => invoke(IPC.exportBatchRun, request),
  },
  logs: {
    list: () => invoke(IPC.logsList),
    read: (name: string, maxLines?: number) => invoke(IPC.logsRead, name, maxLines),
    clear: () => invoke(IPC.logsClear),
    openDir: () => invoke(IPC.logsOpenDir),
    write: (request: LogWriteRequest) => invoke(IPC.logsWrite, request),
  },
  update: {
    state: () => invoke(IPC.updateState),
    check: () => invoke(IPC.updateCheck),
    setPreferences: (patch: Partial<UpdatePreferences>) => invoke(IPC.updateSetPreferences, patch),
    skip: (version: string) => invoke(IPC.updateSkip, version),
    resetSkip: () => invoke(IPC.updateResetSkip),
    download: (info: UpdateInfo) => invoke(IPC.updateDownload, info),
    install: (filePath: string) => invoke(IPC.updateInstall, filePath),
    openRelease: (url: string) => invoke(IPC.updateOpenRelease, url),
  },
  reference: {
    import: (kind: ReferenceSourceKind, sourcePath: string) => invoke(IPC.referenceImport, kind, sourcePath),
    clear: () => invoke(IPC.referenceClear),
    readFile: (path) => invoke(IPC.referenceReadFile, path),
    listFiles: () => invoke(IPC.referenceListFiles),
    copyToProject: (paths: string[], options?: { overwrite?: boolean }) =>
      invoke(IPC.referenceCopyToProject, paths, options),
  },
  versions: {
    get: () => invoke(IPC.versionsGet),
    update: (force?: boolean) => invoke(IPC.versionsUpdate, force),
  },
  home: {
    get: () => invoke(IPC.homeGet),
    getSoftwareMode: () => invoke(IPC.homeGetSoftwareMode),
    setSoftwareMode: (mode: SoftwareWorkMode) => invoke(IPC.homeSetSoftwareMode, mode),
    setPreferences: (patch: Partial<HomePreferences>) => invoke(IPC.homeSetPreferences, patch),
    removeRecent: (path: string) => invoke(IPC.homeRemoveRecent, path),
    clearRecents: () => invoke(IPC.homeClearRecents),
  },
  player: {
    state: () => invoke(IPC.playerState),
    importPacks: (request: PlayerImportRequest) => invoke(IPC.playerImportPacks, request),
    catalog: () => invoke(IPC.playerCatalog),
    setSelections: (patch: Record<string, string | string[] | null>) =>
      invoke(IPC.playerSetSelections, patch),
    removePack: (packId: string) => invoke(IPC.playerRemovePack, packId),
    clear: () => invoke(IPC.playerClear),
    readFile: (packId, path) => invoke(IPC.playerReadFile, packId, path),
    exportDefaults: () => invoke(IPC.playerExportDefaults),
    exportPack: (request: PlayerExportRequest) => invoke(IPC.playerExport, request),
    vanillaEntityModel: (name: string) => invoke(IPC.playerVanillaEntityModel, name),
    vanillaReferenceInfo: () => invoke(IPC.playerVanillaReferenceInfo),
    vanillaReferenceFile: (version: string, path: string) =>
      invoke(IPC.playerVanillaReferenceFile, version, path),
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
