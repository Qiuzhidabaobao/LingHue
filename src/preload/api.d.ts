import type { ResourceEdit, ResourceRenamePreview } from '@shared/resourceTools';
import type {
  AppEvent,
  AppInfo,
  BatchExportRequest,
  BatchExportResult,
  BrushExportRequest,
  BrushImportResult,
  CreateProjectOptions,
  DataDirChangeResult,
  DiffResult,
  Edition,
  ExportMode,
  ExportRequest,
  ExportResult,
  ExportTarget,
  ExportValidation,
  FileEntry,
  HomePreferences,
  HomeState,
  HotInstallResult,
  LogFileInfo,
  LogReadResult,
  LogWriteRequest,
  PackImportRequest,
  PackSourceKind,
  ProgressState,
  ProjectConfig,
  ProjectSessionInfo,
  QqGroupResult,
  ReferenceCopyResult,
  ReferenceSourceKind,
  ReportResult,
  SaveFileOptions,
  SnapshotMeta,
  SoftwareModeState,
  SoftwareWorkMode,
  UpdateDownloadResult,
  UpdateInfo,
  UpdatePreferences,
  UpdateState,
  VersionData,
  VersionUpdateResult,
  WorkModeSwitchResult,
} from '@shared/types';
import type { PackMeta } from '@shared/packmeta';
import type {
  PlayerCatalog,
  PlayerExportDefaults,
  PlayerExportRequest,
  PlayerExportResult,
  PlayerImportRequest,
  PlayerImportResult,
  PlayerWorkspaceState,
} from '@shared/player';

/** The typed surface exposed to the renderer as `window.api`. */
export interface LingHueApi {
  maintenance: import('@shared/maintenance').MaintenanceApi;
  app: {
    info(): Promise<AppInfo>;
    openPath(filePath: string): Promise<ProjectSessionInfo>;
    /** Opens QQ group join page when QQ is running, otherwise copies the group number. */
    joinQqGroup(): Promise<QqGroupResult>;
    /** Copies current data to `directory` (null = default) and relaunches. */
    setDataDir(directory: string | null): Promise<DataDirChangeResult>;
  };
  dialog: {
    saveTextureGif(name: string, data: Uint8Array): Promise<string | null>;
    /** Pick an existing project / resource-pack folder. */
    openProject(): Promise<string | null>;
    chooseDirectory(title?: string): Promise<string | null>;
    /** Pick a PNG texture; `defaultPath` may be a folder or file. */
    openImage(defaultPath?: string): Promise<string | null>;
    /** Pick a zip/jar archive to import. */
    openPack(kind: 'zip' | 'jar'): Promise<string | null>;
    /** Pick a legacy `.mcproj` container (migrated to a folder on open). */
    openLegacy(): Promise<string | null>;
    openAsset(kind: ReferenceSourceKind): Promise<string | null>;
    /** Pick one or more player-mode pack folders or zip/mcpack archives. */
    openPlayerPacks(kind: 'archive' | 'folder'): Promise<string[]>;
    saveFile(options: SaveFileOptions): Promise<string | null>;
  };
  brushes: {
    /** 弹出另存为对话框并写入画笔库 JSON；取消返回 null。 */
    exportFile(request: BrushExportRequest): Promise<string | null>;
    /** 弹出打开文件对话框并读取画笔库 JSON；取消返回 null。 */
    importFile(): Promise<BrushImportResult | null>;
  };
  project: {
    textureSource(root: string, path: string, kind: 'saved'|'draft', data?: Uint8Array | null): Promise<Uint8Array | null>;
    assetNames(root: string): Promise<Record<string, string>>;
    selectGameLog(root: string): Promise<string | null>;
    pollGameLog(root: string): Promise<string>;
    create(dirPath: string, name: string, options?: CreateProjectOptions): Promise<ProjectSessionInfo>;
    open(dirPath: string): Promise<ProjectSessionInfo>;
    importPack(request: PackImportRequest): Promise<ProjectSessionInfo>;
    droppedPath(file: File): string;
    /** Links/copies the pack folder into the game's resourcepacks folder. */
    installHot(mode: 'junction' | 'copy', resourcePacksDir?: string): Promise<HotInstallResult>;
    close(): Promise<void>;
    save(): Promise<ProjectSessionInfo>;
    saveAs(dirPath: string): Promise<ProjectSessionInfo>;
    info(): Promise<ProjectSessionInfo | null>;
    /**
     * Switches the open project between Java and Bedrock authoring modes.
     * The main process closes the current project and opens the mirror before
     * returning, so the renderer must not call `open()` afterwards.
     */
    switchWorkMode(mode: Edition, activePath?: string): Promise<WorkModeSwitchResult>;
    listFiles(): Promise<FileEntry[]>;
    readFile(path: string): Promise<Uint8Array>;
    vanillaUi(path: string, refresh?: boolean): Promise<import('@shared/bedrock/uiPath').UiAsset>;
    writeFile(path: string, data: ArrayBuffer | Uint8Array, guard?: import('@shared/types').TextWriteGuard): Promise<FileEntry>;
    /** Copies an external file (PNG) into the project and marks it modified. */
    importFile(sourcePath: string, targetPath: string): Promise<FileEntry>;
    deleteFile(path: string): Promise<void>;
    renameFile(from: string, to: string): Promise<FileEntry>;
    applyResourceEdits(root: string, edits: ResourceEdit[]): Promise<void>;
    previewResourceRename(root: string, from: string, name: string): Promise<ResourceRenamePreview>;
    applyResourceRename(root: string, from: string, name: string, revision: string): Promise<string>;
    resourceReferences(root: string, path: string): Promise<Pick<ResourceRenamePreview, 'references' | 'warnings'>>;
    undoResourceRename(root: string): Promise<ResourceRenamePreview['moves'] | null>;
    resourceRenameUndoPaths(root: string): Promise<string[]>;
    updateConfig(patch: Partial<ProjectConfig>): Promise<ProjectConfig>;
    /** Persist an edited pack.mcmeta (multi-version support / overlays / description). */
    updatePackMeta(meta: PackMeta): Promise<ProjectSessionInfo>;
    /** Creates an empty project folder and returns the refreshed session. */
    createFolder(path: string): Promise<ProjectSessionInfo>;
    setProgress(path: string, state: ProgressState): Promise<ProgressState>;
    setProgressBulk(entries: Array<{ path: string; state: ProgressState }>): Promise<void>;
  };
  snapshot: {
    create(note?: string): Promise<SnapshotMeta>;
    createIfChanged(note: string): Promise<SnapshotMeta | null>;
    list(): Promise<SnapshotMeta[]>;
    diff(snapshotId: string): Promise<DiffResult>;
    restoreAll(snapshotId: string): Promise<ProjectSessionInfo>;
    restoreFile(snapshotId: string, path: string): Promise<FileEntry>;
    readFile(snapshotId: string, path: string): Promise<Uint8Array>;
    delete(snapshotId: string): Promise<SnapshotMeta[]>;
    exportReport(snapshotId: string, format: 'csv' | 'html'): Promise<ReportResult>;
  };
  exportPack: {
    validate(targets: ExportTarget[], mode: ExportMode): Promise<ExportValidation>;
    run(request: ExportRequest): Promise<ExportResult>;
    /** One ZIP per target, all written into the chosen folder. */
    runBatch(request: BatchExportRequest): Promise<BatchExportResult>;
  };
  /** Diagnostics log shown in Settings → Logs. */
  logs: {
    list(): Promise<LogFileInfo[]>;
    read(name: string, maxLines?: number): Promise<LogReadResult>;
    clear(): Promise<{ removed: number }>;
    openDir(): Promise<void>;
    write(request: LogWriteRequest): Promise<void>;
  };
  /** GitHub Releases update check / installer download. */
  update: {
    state(): Promise<UpdateState>;
    check(): Promise<UpdateState>;
    setPreferences(patch: Partial<UpdatePreferences>): Promise<UpdateState>;
    skip(version: string): Promise<UpdateState>;
    resetSkip(): Promise<UpdateState>;
    download(info: UpdateInfo): Promise<UpdateDownloadResult>;
    install(filePath: string): Promise<boolean>;
    openRelease(url: string): Promise<void>;
  };
  reference: {
    import(kind: ReferenceSourceKind, sourcePath: string): Promise<ProjectSessionInfo>;
    clear(): Promise<ProjectSessionInfo>;
    readFile(path: string): Promise<Uint8Array>;
    listFiles(): Promise<FileEntry[]>;
    copyToProject(paths: string[], options?: { overwrite?: boolean }): Promise<ReferenceCopyResult>;
  };
  versions: {
    get(): Promise<VersionData>;
    update(force?: boolean): Promise<VersionUpdateResult>;
  };
  /** Launch page: recent projects and persisted preferences. */
  home: {
    get(): Promise<HomeState>;
    getSoftwareMode(): Promise<SoftwareModeState>;
    setSoftwareMode(mode: SoftwareWorkMode): Promise<SoftwareModeState>;
    setPreferences(patch: Partial<HomePreferences>): Promise<HomeState>;
    removeRecent(path: string): Promise<HomeState>;
    clearRecents(): Promise<HomeState>;
  };
  /** Player-mode pack workspace: imported packs, catalog mix and export. */
  player: {
    state(): Promise<PlayerWorkspaceState>;
    importPacks(request: PlayerImportRequest): Promise<PlayerImportResult>;
    catalog(): Promise<PlayerCatalog>;
    /** A string sets the primary source; an array selects multiple versions (multi-select conflict). */
    setSelections(patch: Record<string, string | string[] | null>): Promise<PlayerWorkspaceState>;
    removePack(packId: string): Promise<PlayerWorkspaceState>;
    clear(): Promise<PlayerWorkspaceState>;
    readFile(packId: string, path: string): Promise<Uint8Array>;
    exportDefaults(): Promise<PlayerExportDefaults>;
    /** Writes the selected mix into a zip; `null` when the folder picker was canceled. */
    exportPack(request: PlayerExportRequest): Promise<PlayerExportResult | null>;
    /** Official Mojang Bedrock sample entity geometry by model stem; `null` when unavailable. */
    vanillaEntityModel(name: string): Promise<{ version: string; text: string } | null>;
    /** Ensures/loads the vanilla Java reference used by player-mode block icons. */
    vanillaReferenceInfo(): Promise<{ version: string } | null>;
    /** Reads one canonical asset from that reference; `null` when unavailable. */
    vanillaReferenceFile(version: string, path: string): Promise<Uint8Array | null>;
  };
  shell: {
    openPath(path: string): Promise<void>;
    openExternal(url: string): Promise<void>;
    showItemInFolder(path: string): Promise<void>;
  };
  events: {
    subscribe(listener: (event: AppEvent) => void): () => void;
  };
}

export type { PackSourceKind };
