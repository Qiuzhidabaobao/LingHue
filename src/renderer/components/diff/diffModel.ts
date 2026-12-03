import type { DiffCounts, DiffEntry, DiffStatus } from '@shared/types';

export type DiffStatusFilter = DiffStatus | 'all';

export interface DiffFilterState {
  status: DiffStatusFilter;
  query: string;
  /** Include unchanged entries in the tree. */
  showUnchanged: boolean;
  /** Show only unchanged entries (overrides the status filter). */
  onlyUnchanged: boolean;
}

export function emptyCounts(): DiffCounts {
  return { added: 0, modified: 0, deleted: 0, unchanged: 0 };
}

/** Applies the status/search switches used by the diff tree. */
export function filterDiffEntries(entries: DiffEntry[], filter: DiffFilterState): DiffEntry[] {
  const query = filter.query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (filter.onlyUnchanged) {
      if (entry.status !== 'unchanged') return false;
    } else {
      if (!filter.showUnchanged && entry.status === 'unchanged') return false;
      if (filter.status !== 'all' && entry.status !== filter.status) return false;
    }
    if (query && !entry.path.toLowerCase().includes(query)) return false;
    return true;
  });
}

export interface DiffDirNode {
  kind: 'dir';
  name: string;
  path: string;
  children: DiffTreeNode[];
  counts: DiffCounts;
  /** Number of file entries below this directory (filtered). */
  total: number;
}

export interface DiffFileNode {
  kind: 'file';
  name: string;
  path: string;
  entry: DiffEntry;
}

export type DiffTreeNode = DiffDirNode | DiffFileNode;

function makeDirNode(name: string, nodePath: string): DiffDirNode {
  return { kind: 'dir', name, path: nodePath, children: [], counts: emptyCounts(), total: 0 };
}

function makeFileNode(name: string, entry: DiffEntry): DiffFileNode {
  return { kind: 'file', name, path: entry.path, entry };
}

/** Builds a directory tree keyed by `/`, sorted with directories first. */
export function buildDiffTree(entries: DiffEntry[]): DiffDirNode {
  const root = makeDirNode('', '');
  const dirs = new Map<string, DiffDirNode>([['', root]]);
  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean);
    if (segments.length === 0) continue;
    let parent = root;
    let current = '';
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      current = current ? `${current}/${segment}` : segment;
      const isLeaf = index === segments.length - 1;
      if (isLeaf) {
        parent.children.push(makeFileNode(segment, entry));
      } else {
        let child = dirs.get(current);
        if (!child) {
          child = makeDirNode(segment, current);
          dirs.set(current, child);
          parent.children.push(child);
        }
        parent = child;
      }
    }
  }
  summarize(root);
  sortTree(root);
  return root;
}

function summarize(node: DiffDirNode): void {
  const counts = emptyCounts();
  let total = 0;
  for (const child of node.children) {
    if (child.kind === 'file') {
      counts[child.entry.status] += 1;
      total += 1;
    } else {
      summarize(child);
      counts.added += child.counts.added;
      counts.modified += child.counts.modified;
      counts.deleted += child.counts.deleted;
      counts.unchanged += child.counts.unchanged;
      total += child.total;
    }
  }
  node.counts = counts;
  node.total = total;
}

function sortTree(node: DiffDirNode): void {
  node.children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const child of node.children) {
    if (child.kind === 'dir') sortTree(child);
  }
}

export interface DiffRowDirectory {
  kind: 'dir';
  key: string;
  depth: number;
  node: DiffDirNode;
  open: boolean;
}

export interface DiffRowFile {
  kind: 'file';
  key: string;
  depth: number;
  node: DiffFileNode;
}

export interface DiffRowMore {
  kind: 'more';
  key: string;
  depth: number;
  hidden: number;
}

export type DiffRow = DiffRowDirectory | DiffRowFile | DiffRowMore;

export const INITIAL_ROW_LIMIT = 1200;
export const INITIAL_DIRECTORY_LIMIT = 500;
export const ROW_LIMIT_STEP = 1200;
export const DIRECTORY_LIMIT_STEP = 500;

/**
 * Flattens only the expanded branches of the tree and enforces two render caps:
 *
 * - at most `directoryLimit` direct file rows per directory;
 * - at most `rowLimit` file rows in total.
 *
 * Rows that exceed a cap are replaced with a single "show more" row, so a
 * 5 000-entry diff never creates 5 000 React elements up front.
 */
export function flattenDiffTree(
  root: DiffDirNode,
  collapsed: ReadonlySet<string>,
  rowLimit = INITIAL_ROW_LIMIT,
  directoryLimit = INITIAL_DIRECTORY_LIMIT,
): DiffRow[] {
  const rows: DiffRow[] = [];
  let budget = Math.max(1, rowLimit);

  const walk = (dir: DiffDirNode, depth: number): void => {
    let shownFiles = 0;
    let hiddenFiles = 0;
    for (const child of dir.children) {
      if (child.kind === 'dir') {
        const open = !collapsed.has(child.path);
        rows.push({ kind: 'dir', key: `d:${child.path}`, depth, node: child, open });
        if (open) walk(child, depth + 1);
      } else if (shownFiles < directoryLimit && budget > 0) {
        rows.push({ kind: 'file', key: `f:${child.path}`, depth, node: child });
        shownFiles += 1;
        budget -= 1;
      } else {
        hiddenFiles += 1;
      }
    }
    if (hiddenFiles > 0) {
      rows.push({
        kind: 'more',
        key: `m:dir:${dir.path}`,
        depth,
        hidden: hiddenFiles,
      });
    }
  };

  walk(root, 0);
  return rows;
}

export function collectDirPaths(root: DiffDirNode): string[] {
  const paths: string[] = [];
  const walk = (dir: DiffDirNode): void => {
    for (const child of dir.children) {
      if (child.kind === 'dir') {
        paths.push(child.path);
        walk(child);
      }
    }
  };
  walk(root);
  return paths;
}

export function statusLabel(status: DiffStatus): string {
  switch (status) {
    case 'added':
      return '新增';
    case 'modified':
      return '修改';
    case 'deleted':
      return '删除';
    default:
      return '未变';
  }
}

export function formatBytes(size: number | undefined): string {
  if (size === undefined || Number.isNaN(size)) return '—';
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function sizeDescription(entry: DiffEntry): string {
  switch (entry.status) {
    case 'added':
      return `+${formatBytes(entry.afterSize)}`;
    case 'deleted':
      return `-${formatBytes(entry.beforeSize)}`;
    case 'modified':
      return `${formatBytes(entry.beforeSize)} → ${formatBytes(entry.afterSize)}`;
    default:
      return formatBytes(entry.afterSize ?? entry.beforeSize);
  }
}

export function sizeDelta(entry: DiffEntry): string | null {
  if (entry.status !== 'modified') return null;
  if (entry.beforeSize === undefined || entry.afterSize === undefined) return null;
  const delta = entry.afterSize - entry.beforeSize;
  if (delta === 0) return '大小不变';
  return delta > 0 ? `+${formatBytes(delta)}` : `-${formatBytes(Math.abs(delta))}`;
}
