// Shared domain types for the LingHue main/preload/renderer processes.
// This file must stay free of Node.js and DOM imports so it can be used by all three contexts.

import type { PackMeta } from './packmeta';
import type { PbrMaterial } from './resourceTools';
import type { PlayerExportProgress, PlayerImportProgress } from './player';

export const PROJECT_EXTENSION = '.mcproj';
export const PROJECT_FORMAT_VERSION = 1;
export const APP_NAME_ZH = '灵织绘梦-材质工坊';
export const APP_NAME_EN = 'LingHue';

export type Edition = 'java' | 'bedrock';

export type UUID = string;
export type ISODate = string;

// ---------------------------------------------------------------------------
// Project configuration (project.json inside the .mcproj container)
// ---------------------------------------------------------------------------

export interface JavaPackConfig {
  /** pack_format written into pack.mcmeta; when unset the export target decides. */
  packFormat?: number;
  description: string;
}

export interface BedrockPackConfig {
  /** Fixed after first generation (D6 / §4.8). */
  headerUuid: UUID;
  moduleUuid: UUID;
  version: [number, number, number];
  minEngineVersion: [number, number, number];
}

export type ProgressState = 'todo' | 'finished' | 'modified' | 'vanilla';

export interface TextureProgressEntry {
  state: ProgressState;
  updatedAt: ISODate;
}

// ---------------------------------------------------------------------------
// Drawing queue (§4.5), persisted inside the project config
// ---------------------------------------------------------------------------

/** How the queue items were picked when the queue was generated. */
export type DrawQueueScope = 'all' | 'todo' | 'directory' | 'custom';

/** Where the queue came from: the imported vanilla pack or project files only. */
export interface DrawQueueSource {
  kind: 'reference' | 'project';
  /** Imported reference pack path (identifier); set when `kind` is `reference`. */
  referencePath?: string;
  referenceImportedAt?: ISODate;
  /** Asset folder the queue was generated from (`textures`, `models`, …). */
  folder: string;
  /** Scope used for generation. */
  scope: DrawQueueScope;
  /** Directory prefix for `directory` scope. */
  directory?: string;
}

/**
 * The project's single persisted drawing queue. Stored in
 * `.linghue/project.json` through `ProjectConfig.drawQueue`; regenerating a
 * queue replaces this object instead of appending to it.
 */
export interface DrawQueue {
  /** Queue item paths (project-relative POSIX paths), in draw order. */
  items: string[];
  /** Current position within `items`. */
  index: number;
  createdAt: ISODate;
  /** Reference folder the queue was generated from (default `textures`). */
  compareFolder: string;
  /** Whether the progress row is shown at the top of the file tree. */
  visibleInTree: boolean;
  source: DrawQueueSource;
}

/** Per-texture overrides for the vanilla comparison view (§4.5). */
export interface TextureCompareSettings {
  enabled?: boolean;
  mode?: 'side-by-side' | 'overlay' | 'blink';
  /** Side-by-side reference scale (0.25..4); 1 = same size as the texture. */
  scale?: number;
  /** Overlay opacity (0.05..1). */
  opacity?: number;
  /** Blink interval in milliseconds (80..2000). */
  blinkMs?: number;
}

/**
 * Editor-only grouping of one model's elements (打组).
 *
 * Groups are *editor metadata*: they are persisted in `.linghue/project.json`
 * (`ProjectSettings.modelGroups`) and never written into the model JSON or the
 * exported resource pack. Members are stored as indices into
 * `JavaModel.elements`; the model editor cannot delete or reorder elements, so
 * appending a new element never invalidates existing indices. Stale indices
 * (`>= elements.length`) are filtered when the groups are read.
 */
export interface ModelElementGroup {
  /** Stable group id (unique inside one model's group list). */
  id: string;
  /** User-visible group name; unique per model (duplicates get a numeric suffix). */
  name: string;
  /** Member element indices, in list order. */
  elements: number[];
  /** Fold state of the element list; absent/false = expanded. */
  collapsed?: boolean;
}

/**
 * Linear gradient fill settings (texture editor 渐变填充). Colours are HEX
 * (`#rrggbb`); angle 0 = left→right, 90 = top→bottom (Y down, clockwise).
 */
export interface GradientFillSettings {
  from: string;
  to: string;
  angle: number;
}

export interface ProjectSettings {
  autoSnapshotBeforeExport: boolean;
  autosaveIntervalSeconds: number;
  /** Default export content selection (§4.8). */
  exportMode: 'incremental' | 'full';
  /** Last used export targets. */
  exportTargets: ExportTarget[];
  /** Canvas grid overlay. */
  grid: boolean;
  /** Square brush edge length in pixels (1..64). */
  brushSize: number;
  /** Whether the vanilla comparison view is enabled by default. */
  compareEnabled: boolean;
  /** Reference comparison presentation (§4.5). */
  compareMode: 'side-by-side' | 'overlay' | 'blink';
  /** Side-by-side reference scale (0.25..4). */
  compareScale: number;
  /** Per-texture comparison overrides keyed by project-relative path. */
  compareByPath: Record<string, TextureCompareSettings>;
  palette: string[];
  recentColors: string[];
  /**
   * Linear gradient fill settings (texture editor 渐变填充). Optional so older
   * project files keep loading with the editor defaults.
   */
  gradientFill?: GradientFillSettings;
  /**
   * Element groups per model file, keyed by the project-relative model path
   * (`assets/<ns>/models/block/foo.json`). Editor metadata only: kept out of the
   * model JSON and the exported pack. Absent in projects created before 0.5.0.4.
   */
  modelGroups?: Record<string, ModelElementGroup[]>;
}

export interface TextWriteGuard {
  projectPath: string;
  /** null means create only. */
  original: string | null;
}

/** Editor tab id persisted with the project's last session. */
export type ProjectEditorView =
  | 'bedrock-ui'
  | 'texture'
  | 'animation'
  | 'height-map'
  | 'normal-map'
  | 'parallax-map'
  | 'model'
  | 'json'
  | 'text'
  | 'preview'
  | 'queue'
  | 'diff'
  | 'atlas'
  | 'maintenance'
  | 'resource-tools'
  | 'reference';

export interface ProjectUiState {
  /** Last opened project/reference file. */
  activePath: string | null;
  activeSource: 'project' | 'reference';
  expandedProject: string[];
  expandedReference: string[];
  /** True once the user's tree expansion has been intentionally saved. */
  expandedInitialized: boolean;
  /** Project / reference side tab. */
  fileView: 'project' | 'reference';
  /** List/tree or thumbnail gallery. */
  treeView: 'list' | 'gallery';
  /** Collapsed gallery group directories. */
  collapsedGalleryDirs: string[];
  /** Last active centre editor tab. */
  activeEditor: ProjectEditorView;
}

export interface ProjectConfig {
  formatVersion: number;
  name: string;
  description: string;
  /**
   * Project authoring mode. Absent / 'java' = the root is a Java resource pack
   * (`pack.mcmeta` + `assets/`). 'bedrock' = the root is a Bedrock resource pack
   * (`manifest.json` + `textures/` + `texts/`), edited natively.
   */
  workMode?: Edition;
  /** Original project folder this folder was converted from (mode-switch mirror). */
  modePairPath?: string;
  /** Resource-pack semantic version, e.g. `v1.0`; incremented by snapshots. */
  packVersion: string;
  /** Records that a version was explicitly set, even when it equals the default. */
  packVersionExplicit?: boolean;
  createdAt: ISODate;
  updatedAt: ISODate;
  java: JavaPackConfig;
  bedrock: BedrockPackConfig;
  settings: ProjectSettings;
  /** Drawing progress marks keyed by canonical asset path (§4.5). */
  progress: Record<string, TextureProgressEntry>;
  /** Persisted drawing queue (one per project, replaced on regeneration). */
  drawQueue?: DrawQueue;
  /** Last UI position / tree expansion restored on open. */
  uiState?: ProjectUiState;
  materialGroups?: Record<string, PbrMaterial>;
}

export interface FileEntry {
  /** Canonical path relative to the pack asset root, POSIX separators. */
  path: string;
  size: number;
  hash: string;
}

// ---------------------------------------------------------------------------
// Snapshots (§4.4)
// ---------------------------------------------------------------------------

export interface SnapshotMeta {
  id: string;
  createdAt: ISODate;
  note: string;
  fileCount: number;
  totalBytes: number;
  /** Resource-pack version active after the bump (new snapshots only). */
  packVersion?: string;
}

export interface SnapshotRecord extends SnapshotMeta {
  files: FileEntry[];
}

export interface SnapshotManifest {
  formatVersion: number;
  snapshots: SnapshotRecord[];
}

export type DiffStatus = 'added' | 'modified' | 'deleted' | 'unchanged';

export interface DiffEntry {
  path: string;
  status: DiffStatus;
  beforeHash?: string;
  afterHash?: string;
  beforeSize?: number;
  afterSize?: number;
}

export interface DiffCounts {
  added: number;
  modified: number;
  deleted: number;
  unchanged: number;
}

export interface DiffResult {
  snapshotId: string;
  createdAt: ISODate;
  note: string;
  entries: DiffEntry[];
  counts: DiffCounts;
}

// ---------------------------------------------------------------------------
// Reference (vanilla) pack (§4.5)
// ---------------------------------------------------------------------------

export type ReferenceSourceKind = 'jar' | 'zip' | 'folder';

export interface ReferenceManifest {
  /** Preserve native paths when reopening a reference selected by the upgrade assistant. */
  nativeLayout?: Edition;
  formatVersion: number;
  sourceKind: ReferenceSourceKind;
  sourcePath: string;
  importedAt: ISODate;
  files: FileEntry[];
}

export interface ReferenceSummary {
  available: boolean;
  sourceKind: ReferenceSourceKind | null;
  sourcePath: string | null;
  importedAt: ISODate | null;
  fileCount: number;
  /** False when the original jar/zip/folder can no longer be read. */
  readable: boolean;
}

/** Result of copying vanilla/reference files into the project source tree. */
export interface ReferenceCopyResult {
  copied: string[];
  /** Existing project files left untouched because `overwrite` was false. */
  skipped: string[];
  overwritten: string[];
}

// ---------------------------------------------------------------------------
// Version data (§4.2)
// ---------------------------------------------------------------------------

/** `pack.mcmeta` schema used by a Java version (1.21.9+ switched to min/max). */
export type PackMetaSchema = 'legacy' | 'min_max';

/** Item model definition format (`models/item/*.json` vs 1.21.4+ `items/*.json`). */
export type ItemModelFormat = 'legacy' | 'items';

/**
 * Serialized shape of `min_format` / `max_format`:
 * `number` writes `69`, `pair` writes `[69, 0]` (both are accepted by 1.21.9+).
 */
export type PackMetaFormatStyle = 'number' | 'pair';

export interface JavaVersionEntry {
  id: string;
  label: string;
  packFormat: number;
  packFormatMinor?: number;
  langFormat: 'legacy' | 'json';
  /** Monotonic ordering of release versions. */
  order: number;
  /**
   * Explicit pack.mcmeta schema for this version. Optional and backwards
   * compatible: when absent the shared resolver derives it from the version
   * order and the built-in/online adapter rules.
   */
  packMetaSchema?: PackMetaSchema;
  /** Explicit item model format for this version (1.21.4+ uses `items/`). */
  itemModelFormat?: ItemModelFormat;
  /** Human-readable note shown by validation/export hints. */
  adapterNotes?: string;
}

/**
 * One "capability switch" in the version table. Built-in entries cover the
 * known Mojang format changes; the online `version-adapters.json` source can
 * add or override entries without shipping a new app build.
 */
export interface VersionAdapter {
  version: string;
  packMetaSchema?: PackMetaSchema;
  itemModelFormat?: ItemModelFormat;
  /** Optional output style for min_format/max_format (future format changes). */
  packMetaFormatStyle?: PackMetaFormatStyle;
  notes?: string;
}

export interface BedrockVersionEntry {
  id: string;
  label: string;
  version: [number, number, number];
  minEngineVersion: [number, number, number];
  order: number;
}

export interface PathReplacement {
  type: 'prefix' | 'exact' | 'suffix';
  from: string;
  to: string;
}

export interface PathTransform {
  id: string;
  description: string;
  /**
   * Down rules apply when exporting to a version whose order <= this version.
   * Kept optional so high-version (`minVersion`/`up`) rules can omit it.
   */
  maxVersion?: string;
  /**
   * Up rules apply when exporting to a version whose order >= this version.
   * Used for renames introduced by newer Minecraft releases.
   */
  minVersion?: string;
  /**
   * `down` (default when only maxVersion is set) rewrites modern → old,
   * `up` (default when only minVersion is set) rewrites old → new, `both`
   * keeps the rule active inside [minVersion, maxVersion].
   */
  direction?: 'down' | 'up' | 'both';
  replacements: PathReplacement[];
}

export interface VersionData {
  formatVersion: number;
  updatedAt: ISODate;
  source: string;
  java: JavaVersionEntry[];
  bedrock: BedrockVersionEntry[];
  pathTransforms: PathTransform[];
  /** Data-driven version capability switches (built-in + online overrides). */
  javaAdapters?: VersionAdapter[];
}

export interface VersionUpdateResult {
  updated: boolean;
  source: string;
  error?: string;
  versionCount?: number;
}

// ---------------------------------------------------------------------------
// Export (§4.8)
// ---------------------------------------------------------------------------

export interface ExportTarget {
  edition: Edition;
  version: string;
}

export type ExportMode = 'incremental' | 'full';

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface ValidationIssue {
  severity: IssueSeverity;
  code: string;
  path?: string;
  message: string;
}

export interface ExportValidation {
  issues: ValidationIssue[];
  /** Files that would be dropped for the target edition. */
  dropped: string[];
  /** Resource categories skipped for the first release (sounds, entities…). */
  skipped: string[];
  /** Files included because hash comparison found them changed but unmarked. */
  autoIncluded: string[];
  canExport: boolean;
  counts: { included: number; total: number };
}

/**
 * Precomputed added/modified paths for the change report. The export dialog
 * captures these paths before an automatic snapshot becomes the latest baseline.
 */
export interface ChangeReportBaseline {
  added: string[];
  modified: string[];
}

export interface ExportRequest {
  target: ExportTarget;
  mode: ExportMode;
  outputPath?: string;
  /** Export even when validation reports errors. */
  force?: boolean;
  /**
   * Also write a human-readable change report TXT next to the exported archive.
   * The report is generated from the project's latest snapshot manifest.
   */
  includeChangeReport?: boolean;
  /** Overrides the snapshot-manifest comparison (see above). */
  changeReportBaseline?: ChangeReportBaseline;
  /** Snapshot selected before the automatic snapshot. Null uses the original-pack baseline. */
  snapshotBaselineId?: string | null;
}

/** One-click export of several game versions into the same folder. */
export interface BatchExportRequest {
  targets: ExportTarget[];
  mode: ExportMode;
  /** Folder receiving one `<name>-<edition>-<version>.zip` per target. */
  outputDir: string;
  /** Export even when validation reports errors. */
  force?: boolean;
  /** File-name prefix, defaults to the project name. */
  namePrefix?: string;
  /** Also write one change report TXT into `outputDir` (de-duplicated). */
  includeChangeReport?: boolean;
  /** Overrides the snapshot-manifest comparison (see above). */
  changeReportBaseline?: ChangeReportBaseline;
  /** Snapshot selected before the automatic snapshot. Null uses the original-pack baseline. */
  snapshotBaselineId?: string | null;
}

export interface BatchExportFailure {
  target: ExportTarget;
  message: string;
}

export interface BatchExportResult {
  results: ExportResult[];
  failures: BatchExportFailure[];
  outputDir: string;
  /** Change report TXT written into `outputDir` (one per folder). */
  changeReportPath?: string | null;
  /** Report generation error; the archives themselves still succeeded. */
  changeReportError?: string;
}

export interface ExportFileReport {
  path: string;
  sourcePath: string;
  size: number;
}

export interface ExportResult {
  target: ExportTarget;
  outputPath: string;
  fileCount: number;
  bytes: number;
  issues: ValidationIssue[];
  dropped: string[];
  skipped: string[];
  autoIncluded: string[];
  files: ExportFileReport[];
  /** Path of the generated change report TXT (only when requested). */
  changeReportPath?: string | null;
  /** Report generation error; the archive itself still succeeded. */
  changeReportError?: string;
}

// ---------------------------------------------------------------------------
// IPC payloads
// ---------------------------------------------------------------------------

export interface AppInfo {
  appVersion: string;
  electron: string;
  chromium: string;
  node: string;
  platform: string;
  userDataPath: string;
  /** Electron's default userData folder (used by "恢复默认位置"). */
  defaultUserDataPath: string;
  /** True when the current userData folder was customised. */
  customDataDir: boolean;
  appName: string;
  /** `%USERPROFILE%\Documents`, used as the default new-project location. */
  documentsPath: string;
  /** Detected `resourcepacks` folder, used for one-click hot-reload install. */
  minecraftResourcePacksDir: string | null;
  /** Folder holding per-day diagnostic log files. */
  logsPath: string;
}

export interface DataDirChangeResult {
  dataDir: string;
  defaultDataDir: string;
  copied: string[];
  failed: string[];
  /** False when locked files stopped the switch; the old location stays active. */
  applied: boolean;
}

/** Outcome of the About-page “join QQ group” action. */
export interface QqGroupResult {
  group: string;
  /** Whether a running QQ process was detected. */
  running: boolean;
  /** Whether the mqqapi join page was opened. */
  opened: boolean;
  /** Whether the group number was copied to the clipboard. */
  copied: boolean;
}

export interface HotInstallResult {
  ok: boolean;
  mode: 'junction' | 'copy';
  targetPath: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Launch page (welcome screen): recent projects + persisted preferences
// ---------------------------------------------------------------------------

/** Presentation mode of the recent-project list (design: 表格 / 缩略图). */
export type RecentView = 'table' | 'thumbnails';

export interface RecentProjectEntry {
  /** Project root folder — also the Java resource-pack root. */
  path: string;
  /** Display name (`project.json` name). */
  name: string;
  lastOpenedAt: ISODate;
  /** Last used export targets, shown under the project name. */
  javaVersion: string;
  bedrockVersion: string;
  packFormat: number | null;
  fileCount: number;
  /** Data URL of a 128×128 `pack.png` thumbnail; null when the pack has no icon. */
  thumbnail: string | null;
  /** Recomputed from disk when the list is read; false means the folder is gone. */
  available: boolean;
}

export type VanillaSourcePreference = 'auto' | 'local' | 'online';

export interface HomePreferences {
  /** Target versions preselected on the launch page and applied to new projects. */
  defaultJavaVersion: string;
  defaultBedrockVersion: string;
  /** Remembered presentation of the recent-project list. */
  recentView: RecentView;
  /**
   * Where the vanilla template comes from:
   * - auto: local game first, official template online if absent;
   * - local: local game/cache only;
   * - online: official template only.
   */
  vanillaSource: VanillaSourcePreference;
}

export interface HomeState {
  recents: RecentProjectEntry[];
  preferences: HomePreferences;
}

/** Software work mode chosen for this installation (player pack manager / creator). */
export type SoftwareWorkMode = 'player' | 'creator';

export interface SoftwareModeState {
  mode: SoftwareWorkMode;
  /** True only until this installation has chosen a software work mode once. */
  onboardingRequired: boolean;
}

export interface ProjectOverlayInfo {
  directory: string;
  minFormat: number | null;
  maxFormat: number | null;
  description?: string;
}

export interface ProjectSessionInfo {
  /** The previous local file list is immediately available while on-disk changes are checked. */
  indexPending?: boolean;
  partialIndex?: boolean;
  /** Project root folder — Java root (`pack.mcmeta`) or Bedrock root (`manifest.json`). */
  filePath: string;
  /** Current authoring mode (Java / Bedrock). */
  workMode: Edition;
  /** Root the file tree/editors read from (same as filePath; kept explicit for mode UIs). */
  workRoot: string;
  /** `pack_format` currently written in the project's pack.mcmeta. */
  packFormat: number;
  structure: 'pack-folder';
  /** Minecraft multi-version support range (`supported_formats`). */
  supportedFormats: { min: number; max: number } | null;
  /** Version overlay folders declared in pack.mcmeta (`overlays.entries`). */
  overlays: ProjectOverlayInfo[];
  /** Raw pack.mcmeta (keeps unknown author fields when editing). */
  packMeta: PackMeta;
  config: ProjectConfig;
  files: FileEntry[];
  /** All project directories (POSIX relative), including empty overlay folders. */
  directories: string[];
  reference: ReferenceSummary | null;
  snapshotCount: number;
  dirty: boolean;
}

export type PackSourceKind = 'folder' | 'zip' | 'jar';

// ---------------------------------------------------------------------------
// Work-mode workspaces (derived project of the other edition)
// ---------------------------------------------------------------------------

/** Lifecycle of a derived work-mode workspace conversion. */
export type WorkModeConversionStatus = 'pending' | 'complete' | 'failed';

/** What happened to one source file while populating a work-mode workspace. */
export type WorkModeConversionAction = 'copied' | 'converted' | 'generated' | 'skipped' | 'dropped';

/**
 * One entry of a conversion record. `source` is the source-project relative
 * path (POSIX); generated files have no source. `target` is the workspace
 * relative path and is null for skipped/dropped entries.
 */
export interface WorkModeConversionFile {
  /** 源项目相对路径；generated 项为 null。 */
  source: string | null;
  /** 目标工作目录相对路径；skipped/dropped 为 null。 */
  target: string | null;
  action: WorkModeConversionAction;
  reason?: string;
}

/**
 * Persisted inside the workspace itself (`<workDir>/.linghue/conversion.json`),
 * so the conversion is never repeated while the record stays complete and the
 * workspace still has content.
 */
export interface WorkModeConversionRecord {
  version: 1;
  status: WorkModeConversionStatus;
  sourceMode: Edition;
  targetMode: Edition;
  /** 源项目根（绝对路径），用于诊断项目移动。 */
  sourceRoot: string;
  /** 工作目录根（绝对路径）。 */
  targetRoot: string;
  /** 源模式的目标版本（Java/Bedrock 各取设置里的 exportTargets）。 */
  sourceVersion: string;
  targetVersion: string;
  /** 源项目文件路径 + size + hash 的 sha256。 */
  sourceFingerprint: string;
  /** 实际写出的目标文件数。 */
  fileCount: number;
  bytes: number;
  files: WorkModeConversionFile[];
  warnings: string[];
  error?: string;
  /** 0.6.0.1 之前的旧镜像目录：有内容但从未写过记录。 */
  legacy?: boolean;
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** Result of switching a project between Java and Bedrock authoring modes. */
export interface WorkModeSwitchResult {
  /** Project folder the renderer should open after the switch. */
  path: string;
  mode: Edition;
  /** Session of the project that is now open (main process already switched). */
  info: ProjectSessionInfo;
  /** Non-fatal conversion notes (dropped Java models, unsupported files, …). */
  warnings: string[];
}

/** Extra creation settings gathered by the new-project dialog. */
export interface CreateProjectOptions {
  /** Optional pack description (also written into `pack.mcmeta` / Bedrock manifest). */
  description?: string;
  /** Authoring mode; absent = latest Java (backwards compatible default). */
  workMode?: Edition;
  /** Initial export targets; default to the launch-page preferences. */
  javaVersion?: string;
  bedrockVersion?: string;
  /** Java `pack_format` range written to `pack.mcmeta` (`supported_formats`). */
  supportedFormats?: { min: number; max: number } | null;
}

export interface PackImportRequest {
  sourcePath: string;
  kind: PackSourceKind | 'drop';
  /** ZIP/JAR destination. Drops use the main process's Documents directory. */
  destination?: string;
  name?: string;
}

export type MenuCommand =
  | 'new-project'
  | 'open-project'
  | 'import-pack'
  | 'save'
  | 'save-as'
  | 'close-project'
  | 'snapshot'
  | 'export'
  | 'hot-reload'
  | 'check-update';

export type AppEvent =
  | { type: 'menu'; command: MenuCommand; filePath?: string }
  | { type: 'project:changed' }
  | { type: 'project:index'; root: string; state: 'checking' | 'ready' | 'error'; changed: boolean; message?: string }
  | { type: 'pack:security-warning'; message: string }
  | { type: 'project:autosaved'; at: ISODate }
  | { type: 'project:save-failed'; message: string }
  | { type: 'export:progress'; target: ExportTarget; done: number; total: number; message: string }
  | { type: 'reference:progress'; done: number; total: number; message: string }
  | { type: 'reference:auto-start'; version: string; sourcePath: string }
  | { type: 'reference:auto-progress'; received: number; total: number; message: string }
  | { type: 'reference:auto-done'; fileCount: number; version: string }
  | { type: 'reference:auto-error'; message: string }
  | { type: 'versions:updated'; source: string }
  | { type: 'update:available'; info: UpdateInfo }
  | { type: 'update:progress'; progress: UpdateDownloadProgress }
  | { type: 'update:downloaded'; result: UpdateDownloadResult }
  | { type: 'update:error'; message: string }
  | { type: 'player:import-progress'; progress: PlayerImportProgress }
  | { type: 'player:export-progress'; progress: PlayerExportProgress };

export interface DialogFileFilter {
  name: string;
  extensions: string[];
}

export interface SaveFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
}

/** 画笔库导出请求：data 为 JSON 文本，defaultName 不含路径。 */
export interface BrushExportRequest {
  defaultName: string;
  data: string;
}

/** 画笔库导入结果。 */
export interface BrushImportResult {
  path: string;
  data: string;
}

export interface ReportResult {
  outputPath: string | null;
  written: boolean;
}

// ---------------------------------------------------------------------------
// Diagnostics log (§ Settings → Logs)
// ---------------------------------------------------------------------------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogFileInfo {
  /** File name, e.g. `linghue-2026-12-04.log`. */
  name: string;
  size: number;
  modifiedAt: ISODate;
}

export interface LogReadResult {
  name: string;
  content: string;
  totalLines: number;
  /** True when only the newest `maxLines` lines were returned. */
  truncated: boolean;
}

export interface LogWriteRequest {
  level: LogLevel;
  scope: string;
  message: string;
  detail?: string;
}

// ---------------------------------------------------------------------------
// Application updates (GitHub Releases)
// ---------------------------------------------------------------------------

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
}

export interface UpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  notes: string;
  publishedAt: ISODate;
  /** Windows installer asset; null when the release has no `.exe`. */
  asset: UpdateAsset | null;
  /** Signed LingHue-update.json next to the installer. */
  checksumAsset: UpdateAsset | null;
  source: 'github' | 'cache';
}

export interface UpdatePreferences {
  /** Check GitHub Releases automatically on every launch. */
  autoCheck: boolean;
  /** Version the user explicitly asked to skip. */
  skippedVersion: string | null;
}

export interface UpdateState {
  info: UpdateInfo | null;
  preferences: UpdatePreferences;
  lastCheckedAt: ISODate | null;
}

export interface UpdateDownloadResult {
  filePath: string;
  version: string;
  bytes: number;
  /** SHA-256 of the downloaded installer (hex). */
  sha256: string;
  /** True after verification of the signed manifest and the installer's digest. */
  checksumVerified: boolean;
}

export interface UpdateDownloadProgress {
  version: string;
  received: number;
  total: number;
  message: string;
}
