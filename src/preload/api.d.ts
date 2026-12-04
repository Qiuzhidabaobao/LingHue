import type {
  AppEvent,
  AppInfo,
  CreateProjectOptions,
  DiffResult,
  ExportMode,
  ExportRequest,
  ExportResult,
  ExportTarget,
  ExportValidation,
  FileEntry,
  HomePreferences,
  HomeState,
  HotInstallResult,
  PackImportRequest,
  PackSourceKind,
  ProgressState,
  ProjectConfig,
  ProjectSessionInfo,
  ReferenceSourceKind,
  ReportResult,
  SaveFileOptions,
  SnapshotMeta,
  VersionData,
  VersionUpdateResult,
} from '@shared/types';
import type { PackMeta } from '@shared/packmeta';

/** The typed surface exposed to the renderer as `window.api`. */
export interface LingHueApi {
  app: {
    info(): Promise<AppInfo>;
    openPath(filePath: string): Promise<ProjectSessionInfo>;
  };
  dialog: {
    /** Pick an existing project / resource-pack folder. */
    openProject(): Promise<string | null>;
    chooseDirectory(title?: string): Promise<string | null>;
    /** Pick a zip/jar archive to import. */
    openPack(kind: 'zip' | 'jar'): Promise<string | null>;
    /** Pick a legacy `.mcproj` container (migrated to a folder on open). */
    openLegacy(): Promise<string | null>;
    openAsset(kind: ReferenceSourceKind): Promise<string | null>;
    saveFile(options: SaveFileOptions): Promise<string | null>;
  };
  project: {
    create(dirPath: string, name: string, options?: CreateProjectOptions): Promise<ProjectSessionInfo>;
    open(dirPath: string): Promise<ProjectSessionInfo>;
    importPack(request: PackImportRequest): Promise<ProjectSessionInfo>;
    /** Links/copies the pack folder into the game's resourcepacks folder. */
    installHot(mode: 'junction' | 'copy', resourcePacksDir?: string): Promise<HotInstallResult>;
    close(): Promise<void>;
    save(): Promise<ProjectSessionInfo>;
    saveAs(dirPath: string): Promise<ProjectSessionInfo>;
    info(): Promise<ProjectSessionInfo | null>;
    listFiles(): Promise<FileEntry[]>;
    readFile(path: string): Promise<Uint8Array>;
    writeFile(path: string, data: ArrayBuffer | Uint8Array): Promise<FileEntry>;
    deleteFile(path: string): Promise<void>;
    renameFile(from: string, to: string): Promise<FileEntry>;
    updateConfig(patch: Partial<ProjectConfig>): Promise<ProjectConfig>;
    /** Persist an edited pack.mcmeta (multi-version support / overlays / description). */
    updatePackMeta(meta: PackMeta): Promise<ProjectSessionInfo>;
    setProgress(path: string, state: ProgressState): Promise<ProgressState>;
    setProgressBulk(entries: Array<{ path: string; state: ProgressState }>): Promise<void>;
  };
  snapshot: {
    create(note?: string): Promise<SnapshotMeta>;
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
  };
  reference: {
    import(kind: ReferenceSourceKind, sourcePath: string): Promise<ProjectSessionInfo>;
    clear(): Promise<ProjectSessionInfo>;
    readFile(path: string): Promise<Uint8Array>;
    listFiles(): Promise<FileEntry[]>;
  };
  versions: {
    get(): Promise<VersionData>;
    update(force?: boolean): Promise<VersionUpdateResult>;
  };
  /** Launch page: recent projects and persisted preferences. */
  home: {
    get(): Promise<HomeState>;
    setPreferences(patch: Partial<HomePreferences>): Promise<HomeState>;
    removeRecent(path: string): Promise<HomeState>;
    clearRecents(): Promise<HomeState>;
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
