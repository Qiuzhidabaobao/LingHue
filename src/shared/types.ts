// Shared domain types for the LingHue main/preload/renderer processes.
// This file must stay free of Node.js and DOM imports so it can be used by all three contexts.

import type { PackMeta } from './packmeta';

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

export type ProgressState = 'todo' | 'modified' | 'vanilla';

export interface TextureProgressEntry {
  state: ProgressState;
  updatedAt: ISODate;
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
  /** Reference comparison presentation (§4.5). */
  compareMode: 'side-by-side' | 'overlay' | 'blink';
  palette: string[];
  recentColors: string[];
}

export interface ProjectConfig {
  formatVersion: number;
  name: string;
  description: string;
  createdAt: ISODate;
  updatedAt: ISODate;
  java: JavaPackConfig;
  bedrock: BedrockPackConfig;
  settings: ProjectSettings;
  /** Drawing progress marks keyed by canonical asset path (§4.5). */
  progress: Record<string, TextureProgressEntry>;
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

// ---------------------------------------------------------------------------
// Version data (§4.2)
// ---------------------------------------------------------------------------

export interface JavaVersionEntry {
  id: string;
  label: string;
  packFormat: number;
  langFormat: 'legacy' | 'json';
  /** Monotonic ordering of release versions. */
  order: number;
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
  /** Transform applies when exporting to a version whose order <= this version id. */
  maxVersion: string;
  replacements: PathReplacement[];
}

export interface VersionData {
  formatVersion: number;
  updatedAt: ISODate;
  source: string;
  java: JavaVersionEntry[];
  bedrock: BedrockVersionEntry[];
  pathTransforms: PathTransform[];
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

export interface ExportRequest {
  target: ExportTarget;
  mode: ExportMode;
  outputPath?: string;
  /** Export even when validation reports errors. */
  force?: boolean;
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
}

export interface BatchExportFailure {
  target: ExportTarget;
  message: string;
}

export interface BatchExportResult {
  results: ExportResult[];
  failures: BatchExportFailure[];
  outputDir: string;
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
  appName: string;
  /** `%USERPROFILE%\Documents`, used as the default new-project location. */
  documentsPath: string;
  /** Detected `resourcepacks` folder, used for one-click hot-reload install. */
  minecraftResourcePacksDir: string | null;
  /** Folder holding per-day diagnostic log files. */
  logsPath: string;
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

export interface HomePreferences {
  /** Target versions preselected on the launch page and applied to new projects. */
  defaultJavaVersion: string;
  defaultBedrockVersion: string;
  /** Remembered presentation of the recent-project list. */
  recentView: RecentView;
}

export interface HomeState {
  recents: RecentProjectEntry[];
  preferences: HomePreferences;
}

export interface ProjectOverlayInfo {
  directory: string;
  minFormat: number | null;
  maxFormat: number | null;
  description?: string;
}

export interface ProjectSessionInfo {
  /** Project root folder — also the Java resource pack root (pack.mcmeta lives here). */
  filePath: string;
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

/** Extra creation settings gathered by the new-project dialog. */
export interface CreateProjectOptions {
  /** Optional pack description (also written into `pack.mcmeta`). */
  description?: string;
  /** Initial export targets; default to the launch-page preferences. */
  javaVersion?: string;
  bedrockVersion?: string;
  /** Java `pack_format` range written to `pack.mcmeta` (`supported_formats`). */
  supportedFormats?: { min: number; max: number } | null;
}

export interface PackImportRequest {
  sourcePath: string;
  kind: PackSourceKind;
  /** Destination folder for zip/jar imports; ignored for folder imports (in place). */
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
  | { type: 'update:error'; message: string };

export interface DialogFileFilter {
  name: string;
  extensions: string[];
}

export interface SaveFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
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
  /** Optional `SHA256SUMS.txt` next to the installer. */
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
  /** True when `SHA256SUMS.txt` was available and matched. */
  checksumVerified: boolean;
}

export interface UpdateDownloadProgress {
  version: string;
  received: number;
  total: number;
  message: string;
}
