// Pure drawing-queue helpers shared by the main process (config
// normalisation) and the renderer (queue generation, board, tree progress row).
//
// Everything here is a deterministic function over plain data: no React, no
// DOM, no IPC. That keeps the persisted queue format testable without Electron.

import type {
  DrawQueue,
  DrawQueueScope,
  DrawQueueSource,
  FileEntry,
  ProgressState,
} from './types';

/** Default reference folder used when a queue is generated (§4.5). */
export const DEFAULT_COMPARE_FOLDER = 'textures';

/** Folders the comparison picker always offers when they exist. */
export const KNOWN_COMPARE_FOLDERS = ['textures', 'models', 'blockstates', 'lang'] as const;

/** Files under `textures` only join the queue when they are real PNG images. */
export const TEXTURE_EXTENSION = /\.png$/i;

const RELEVANT_CATEGORIES = ['textures', 'lang', 'models', 'blockstates'] as const;
const COMPARE_FOLDER_PATTERN = /^assets\/[^/]+\/(.+)$/;

export type QueuePathSource = FileEntry | string;
export type QueueProgressMap = Readonly<Record<string, { state: ProgressState } | undefined>>;

const QUEUE_SCOPES: DrawQueueScope[] = ['all', 'todo', 'directory', 'custom'];

function toPath(value: QueuePathSource): string {
  return typeof value === 'string' ? value : value.path;
}

export function normalizeQueueScope(scope: unknown): DrawQueueScope {
  return QUEUE_SCOPES.includes(scope as DrawQueueScope) ? (scope as DrawQueueScope) : 'all';
}

// ---------------------------------------------------------------------------
// Path helpers (kept here so main and renderer share one implementation)
// ---------------------------------------------------------------------------

/**
 * Normalises a directory prefix typed by the user:
 * - backslashes → slashes, collapses duplicate slashes and leading slashes
 * - `textures/block/` → `assets/minecraft/textures/block/`
 * - always ends with `/` so `block/` never matches `blocky/`
 *
 * Returns an empty string for an empty prefix.
 */
export function normalizeDirectoryPrefix(directory: string | null | undefined): string {
  let value = (directory ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!value) return '';
  const lower = value.toLowerCase();
  const isBareCategory = RELEVANT_CATEGORIES.some(
    (category) => lower === category || lower.startsWith(`${category}/`),
  );
  if (!lower.startsWith('assets/') && isBareCategory) {
    value = `assets/minecraft/${value}`;
  }
  if (!value.endsWith('/')) value += '/';
  return value;
}

/** Deterministic path ordering (independent of the host locale). */
export function compareQueuePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Normalises a reference-pack folder to a pack-relative category prefix:
 * - `assets/minecraft/textures/block` → `textures/block`
 * - `Textures\Block` → `textures/block`
 * - empty / invalid → `textures`
 */
export function normalizeCompareFolder(folder: string | null | undefined): string {
  let value = (folder ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  value = value.replace(/\/{2,}/g, '/').toLowerCase();
  if (!value) return DEFAULT_COMPARE_FOLDER;
  const match = COMPARE_FOLDER_PATTERN.exec(value);
  value = match ? match[1]!.replace(/^\/+|\/+$/g, '') : value;
  return value || DEFAULT_COMPARE_FOLDER;
}

/**
 * Every folder present in the given files (category + nested directories),
 * ordered with the known asset categories first. Used by the comparison folder
 * dropdown so the author can restrict a queue to e.g. `textures/block`.
 */
export function listCompareFolders(
  files: readonly QueuePathSource[],
  limit = 200,
): string[] {
  const directories = new Set<string>();
  for (const file of files) {
    const path = toPath(file);
    const match = COMPARE_FOLDER_PATTERN.exec(path);
    if (!match) continue;
    const relative = match[1]!;
    const segments = relative.split('/');
    // Skip the file name itself; register every ancestor directory.
    for (let depth = 1; depth < segments.length; depth += 1) {
      directories.add(segments.slice(0, depth).join('/').toLowerCase());
    }
  }
  const known = KNOWN_COMPARE_FOLDERS.filter((folder) => directories.has(folder));
  if (directories.size === 0) return [...KNOWN_COMPARE_FOLDERS];
  const rest = [...directories]
    .filter((folder) => !KNOWN_COMPARE_FOLDERS.includes(folder as (typeof KNOWN_COMPARE_FOLDERS)[number]))
    .sort(compareQueuePaths);
  const ordered = [...known, ...rest];
  if (!ordered.includes(DEFAULT_COMPARE_FOLDER)) ordered.unshift(DEFAULT_COMPARE_FOLDER);
  return ordered.slice(0, limit);
}

/** True when a path belongs to the queue folder and is a drawable/editable asset. */
export function isQueueItemInFolder(path: string, folder: string): boolean {
  const normalized = normalizeCompareFolder(folder);
  const match = COMPARE_FOLDER_PATTERN.exec(path);
  if (!match) return false;
  const relative = match[1]!.toLowerCase();
  if (relative !== normalized && !relative.startsWith(`${normalized}/`)) return false;
  const category = normalized.split('/')[0];
  if (category === 'textures') return TEXTURE_EXTENSION.test(path);
  // Animation metadata belongs to a texture, it is not an editable asset itself.
  return !/\.mcmeta$/i.test(path);
}

// ---------------------------------------------------------------------------
// Persisted queue normalisation
// ---------------------------------------------------------------------------

export function clampQueueIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  const value = Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.min(Math.max(value, 0), length - 1);
}

function normalizeSource(raw: unknown, fallbackFolder: string): DrawQueueSource {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<DrawQueueSource>) : {};
  const source: DrawQueueSource = {
    kind: value.kind === 'reference' ? 'reference' : 'project',
    folder: normalizeCompareFolder(typeof value.folder === 'string' ? value.folder : fallbackFolder),
    scope: normalizeQueueScope(value.scope),
  };
  if (typeof value.referencePath === 'string' && value.referencePath.trim()) {
    source.referencePath = value.referencePath;
  }
  if (typeof value.referenceImportedAt === 'string' && value.referenceImportedAt.trim()) {
    source.referenceImportedAt = value.referenceImportedAt;
  }
  if (typeof value.directory === 'string' && value.directory.trim()) {
    source.directory = value.directory;
  }
  return source;
}

/**
 * Validates a persisted `drawQueue` object coming from `project.json`. Unknown
 * fields are dropped, duplicate items removed and `index` clamped to the list.
 * Returns `undefined` when the project has no queue (or the value is invalid),
 * which lets older projects keep opening unchanged.
 */
export function normalizeDrawQueue(raw: unknown): DrawQueue | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Partial<DrawQueue>;
  const items: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value.items)) {
    for (const item of value.items) {
      if (typeof item !== 'string') continue;
      const path = item.replace(/\\/g, '/').trim();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      items.push(path);
    }
  }
  const compareFolder = normalizeCompareFolder(
    typeof value.compareFolder === 'string' ? value.compareFolder : undefined,
  );
  const createdAt =
    typeof value.createdAt === 'string' && value.createdAt.trim()
      ? value.createdAt
      : new Date().toISOString();
  return {
    items,
    index: clampQueueIndex(typeof value.index === 'number' ? value.index : 0, items.length),
    createdAt,
    compareFolder,
    visibleInTree: value.visibleInTree !== false,
    source: normalizeSource(value.source, compareFolder),
  };
}

// ---------------------------------------------------------------------------
// Queue generation
// ---------------------------------------------------------------------------

export interface DrawQueueBuildInput {
  /** Project files (entries or bare paths). */
  projectFiles?: readonly QueuePathSource[];
  /** Imported vanilla/reference pack files; when present they drive the queue. */
  referenceFiles?: readonly QueuePathSource[];
  /** Progress marks; unmarked paths count as `todo`. */
  progress?: QueueProgressMap;
  /** Reference folder to take items from (default `textures`). */
  compareFolder?: string;
  scope?: DrawQueueScope;
  /** Prefix used by `directory` scope. */
  directory?: string;
  /** Checked paths used by `custom` scope. */
  customSelected?: Iterable<string> | null;
  /** Safety cap for pathological packs (default 50000). */
  maxItems?: number;
}

export interface DrawQueueBuildResult {
  items: string[];
  /** True when the imported reference pack supplied the candidate paths. */
  usedReference: boolean;
}

function pathSet(files: readonly QueuePathSource[]): Set<string> {
  const set = new Set<string>();
  for (const file of files) set.add(toPath(file));
  return set;
}

/** A queue item counts as done when it was marked or already exists in the project. */
export function isQueueItemCompleted(
  path: string,
  progress: QueueProgressMap,
  projectFiles: ReadonlySet<string> | readonly QueuePathSource[],
): boolean {
  const state = progress[path]?.state ?? 'todo';
  if (state === 'modified' || state === 'vanilla') return true;
  if (!Array.isArray(projectFiles)) return (projectFiles as ReadonlySet<string>).has(path);
  return (projectFiles as readonly QueuePathSource[]).some((file) => toPath(file) === path);
}

/**
 * Generates a fresh queue (never appended to an existing one):
 * - candidates come from the imported reference pack when available, unioned
 *   with the project files so custom project-only assets can still be queued;
 * - `textures` only accepts `.png`, other folders accept editable assets;
 * - `todo` excludes items already marked or present in the project.
 */
export function buildDrawQueue(input: DrawQueueBuildInput): DrawQueueBuildResult {
  const folder = normalizeCompareFolder(input.compareFolder);
  const projectFiles = input.projectFiles ?? [];
  const referenceFiles = input.referenceFiles ?? [];
  const usedReference = referenceFiles.length > 0;
  const projectPaths = pathSet(projectFiles);
  const candidates = new Set<string>();
  const sources = usedReference ? [...referenceFiles, ...projectFiles] : projectFiles;
  for (const file of sources) {
    const path = toPath(file);
    if (isQueueItemInFolder(path, folder)) candidates.add(path);
  }

  const scope = normalizeQueueScope(input.scope);
  const prefix = scope === 'directory' ? normalizeDirectoryPrefix(input.directory) : '';
  const selected = scope === 'custom' ? new Set(input.customSelected ?? []) : null;
  const progress = input.progress ?? {};
  const maxItems = input.maxItems ?? 50000;

  const items = [...candidates]
    .filter((path) => {
      if (scope === 'todo' && isQueueItemCompleted(path, progress, projectPaths)) return false;
      if (scope === 'directory' && (!prefix || !path.startsWith(prefix))) return false;
      if (scope === 'custom' && (!selected || !selected.has(path))) return false;
      return true;
    })
    .sort(compareQueuePaths)
    .slice(0, maxItems);

  return { items, usedReference };
}

// ---------------------------------------------------------------------------
// Progress + board helpers
// ---------------------------------------------------------------------------

export interface QueueProgressSummary {
  completed: number;
  total: number;
  /** Rounded 0–100 percentage; 0 for an empty queue. */
  percent: number;
}

/** Completed = progress is `modified` / `vanilla`, or the path exists in the project. */
export function computeQueueProgress(
  items: readonly string[],
  projectFiles: readonly QueuePathSource[],
  progress: QueueProgressMap,
): QueueProgressSummary {
  const projectPaths = pathSet(projectFiles);
  let completed = 0;
  for (const path of items) {
    if (isQueueItemCompleted(path, progress, projectPaths)) completed += 1;
  }
  const total = items.length;
  return { completed, total, percent: total === 0 ? 0 : Math.round((completed / total) * 100) };
}

export interface DrawQueueBoardItem {
  path: string;
  state: ProgressState;
  /** Same rule as the file-tree progress row. */
  completed: boolean;
  inProject: boolean;
  inReference: boolean;
  size: number;
  hash: string;
  projectEntry: FileEntry | null;
  referenceEntry: FileEntry | null;
}

/** Joins queue items with project/reference entries for the progress board. */
export function buildDrawQueueBoardItems(
  items: readonly string[],
  projectFiles: readonly FileEntry[],
  referenceFiles: readonly FileEntry[],
  progress: QueueProgressMap,
): DrawQueueBoardItem[] {
  const projectByPath = new Map(projectFiles.map((file) => [file.path, file]));
  const referenceByPath = new Map(referenceFiles.map((file) => [file.path, file]));
  return items.map((path) => {
    const projectEntry = projectByPath.get(path) ?? null;
    const referenceEntry = referenceByPath.get(path) ?? null;
    const state = progress[path]?.state ?? 'todo';
    return {
      path,
      state,
      completed: state === 'modified' || state === 'vanilla' || projectEntry !== null,
      inProject: projectEntry !== null,
      inReference: referenceEntry !== null,
      size: projectEntry?.size ?? referenceEntry?.size ?? 0,
      hash: projectEntry?.hash ?? referenceEntry?.hash ?? '',
      projectEntry,
      referenceEntry,
    };
  });
}

/**
 * User-facing board state. It differs from the persisted `ProgressState` in one
 * important way: an unmarked (`todo`) queue item that already exists in the
 * project is *effectively done*, so it gets its own `done` class instead of
 * being counted and filtered as `todo`.
 */
export type DrawQueueDisplayState = 'todo' | 'done' | 'modified' | 'vanilla';

/** Stable iteration order for the four mutually exclusive display states. */
export const DRAW_QUEUE_DISPLAY_STATES: readonly DrawQueueDisplayState[] = [
  'todo',
  'done',
  'modified',
  'vanilla',
];

/** `all` is the board-wide filter; it deliberately excludes `done` rows. */
export type DrawQueueStateFilter = 'all' | DrawQueueDisplayState;

export type DrawQueueBoardCounts = Record<DrawQueueDisplayState, number>;

/**
 * Classifies one board row into exactly one display state:
 * - `done`: unmarked (`todo`) but the project already contains the file;
 * - `todo`: unmarked and still missing from the project;
 * - `modified` / `vanilla`: explicitly marked, even though they also count as
 *   completed for the progress summary (they must not be double-counted in
 *   `done`).
 */
export function displayQueueState(item: DrawQueueBoardItem): DrawQueueDisplayState {
  if (item.state === 'modified' || item.state === 'vanilla') return item.state;
  return item.completed ? 'done' : 'todo';
}

/** Counts the four display states; the sum equals the queue length. */
export function countDrawQueueBoardItems(
  items: readonly DrawQueueBoardItem[],
): DrawQueueBoardCounts {
  const counts: DrawQueueBoardCounts = { todo: 0, done: 0, modified: 0, vanilla: 0 };
  for (const item of items) counts[displayQueueState(item)] += 1;
  return counts;
}

/**
 * Filters board rows by display state and a path search query (both stack).
 * `all` shows todo + modified + vanilla but never `done`; `done` shows only
 * automatically completed rows.
 */
export function filterDrawQueueBoardItems(
  items: readonly DrawQueueBoardItem[],
  filter: DrawQueueStateFilter = 'all',
  query = '',
): DrawQueueBoardItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    const state = displayQueueState(item);
    if (filter === 'all') {
      if (state === 'done') return false;
    } else if (state !== filter) {
      return false;
    }
    if (needle && !item.path.toLowerCase().includes(needle)) return false;
    return true;
  });
}
