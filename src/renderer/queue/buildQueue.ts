import type { FileEntry, ProgressState } from '@shared/types';

/**
 * Pure queue / progress helpers shared by the drawing queue store, the queue
 * board UI and the unit tests. No React, no DOM, no IPC: everything here is a
 * deterministic function over plain data.
 */

export type QueueScope = 'all' | 'todo' | 'directory' | 'custom';

/** Minimal progress shape accepted by the helpers (matches ProjectConfig.progress). */
export type ProgressMap = Readonly<Record<string, { state: ProgressState } | undefined>>;

/**
 * Relevant asset categories. A queue only ever contains textures, but the same
 * prefix normalisation is handy for the custom picker / directory suggestions.
 */
const RELEVANT_CATEGORIES = ['textures', 'lang', 'models', 'blockstates'] as const;

const TEXTURE_PREFIX = /^assets\/[^/]+\/textures\//;

export const TEXTURE_EXTENSION = /\.png$/i;

/** Returns the drawing state for a path, defaulting to `todo` (unmarked = todo). */
export function progressStateOf(progress: ProgressMap, path: string): ProgressState {
  return progress[path]?.state ?? 'todo';
}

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

function toPath(value: FileEntry | string): string {
  return typeof value === 'string' ? value : value.path;
}

function toSelectedSet(selected: Iterable<string> | null | undefined): Set<string> | null {
  if (selected === null || selected === undefined) return null;
  return new Set(selected);
}

/**
 * Builds the ordered draw queue (§4.5-1 / §4.5-2).
 *
 * @param files     Project file entries (or bare paths).
 * @param progress  Project progress map; unmarked paths count as `todo`.
 * @param scope     `all` | `todo` | `directory` | `custom`.
 * @param directory Prefix used by `directory` scope (normalised, see above).
 * @param selected  Checked paths used by `custom` scope.
 * @returns Texture paths sorted by path (file-tree order), de-duplicated.
 */
export function buildQueue(
  files: readonly (FileEntry | string)[],
  progress: ProgressMap,
  scope: QueueScope = 'all',
  directory = '',
  selected?: Iterable<string> | null,
): string[] {
  const prefix = normalizeDirectoryPrefix(directory);
  const selectedSet = toSelectedSet(selected);
  const seen = new Set<string>();
  const queue: string[] = [];

  for (const item of files) {
    const path = toPath(item);
    if (!TEXTURE_EXTENSION.test(path)) continue;
    if (seen.has(path)) continue;
    if (scope === 'custom') {
      if (!selectedSet || !selectedSet.has(path)) continue;
    } else if (scope === 'todo') {
      if (progressStateOf(progress, path) !== 'todo') continue;
    } else if (scope === 'directory') {
      if (!prefix || !path.startsWith(prefix)) continue;
    }
    seen.add(path);
    queue.push(path);
  }

  queue.sort(compareQueuePaths);
  return queue;
}

/** Texture-only counters for the three-state board. */
export function countProgress(
  files: readonly (FileEntry | string)[],
  progress: ProgressMap,
): Record<ProgressState, number> {
  const counts: Record<ProgressState, number> = { todo: 0, modified: 0, vanilla: 0 };
  for (const item of files) {
    const path = toPath(item);
    if (!TEXTURE_EXTENSION.test(path)) continue;
    counts[progressStateOf(progress, path)] += 1;
  }
  return counts;
}

/**
 * Filters the progress table by state and search query. Results keep the same
 * deterministic path ordering as the queue.
 */
export function filterBoardFiles(
  files: readonly FileEntry[],
  progress: ProgressMap,
  filter: 'all' | ProgressState = 'all',
  query = '',
): FileEntry[] {
  const needle = query.trim().toLowerCase();
  return files
    .filter((file) => {
      if (!TEXTURE_EXTENSION.test(file.path)) return false;
      if (filter !== 'all' && progressStateOf(progress, file.path) !== filter) return false;
      if (needle && !file.path.toLowerCase().includes(needle)) return false;
      return true;
    })
    .slice()
    .sort((a, b) => compareQueuePaths(a.path, b.path));
}

/**
 * Strips `assets/<namespace>/textures/` for display. Falls back to the full
 * path for files outside a texture tree. The texture root itself becomes `.`.
 */
export function displayTexturePath(path: string): string {
  const match = TEXTURE_PREFIX.exec(path);
  if (match) return path.slice(match[0].length);
  if (/^assets\/[^/]+\/textures$/.test(path)) return '.';
  return path;
}

export interface DirectoryGroup {
  /** Canonical directory path without a trailing slash ('' for the root). */
  directory: string;
  paths: string[];
}

/** Groups texture paths by directory for the custom selection dialog. */
export function groupPathsByDirectory(paths: readonly string[], query = ''): DirectoryGroup[] {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    if (!TEXTURE_EXTENSION.test(path)) continue;
    if (needle && !path.toLowerCase().includes(needle)) continue;
    const index = path.lastIndexOf('/');
    const directory = index > 0 ? path.slice(0, index) : '';
    const list = groups.get(directory);
    if (list) list.push(path);
    else groups.set(directory, [path]);
  }
  return [...groups.entries()]
    .map(([directory, groupPaths]) => ({
      directory,
      paths: groupPaths.slice().sort(compareQueuePaths),
    }))
    .sort((a, b) => compareQueuePaths(a.directory, b.directory));
}

/** Distinct texture directories, useful as `<datalist>` suggestions. */
export function listTextureDirectories(paths: readonly string[], limit = 200): string[] {
  const directories = new Set<string>();
  for (const path of paths) {
    if (!TEXTURE_EXTENSION.test(path)) continue;
    const index = path.lastIndexOf('/');
    if (index > 0) directories.add(`${path.slice(0, index)}/`);
  }
  return [...directories].sort(compareQueuePaths).slice(0, limit);
}
