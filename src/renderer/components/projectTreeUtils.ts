import type { ProjectOverlayInfo } from '@shared/types';

/** How many texture tiles are rendered before the "load more" button appears. */
export const GALLERY_PAGE_SIZE = 240;

export interface TextureEntry {
  /** Canonical path — used to read the file and to open it. */
  path: string;
  /** Path shown to the user (the bedrock export path when that view is active). */
  displayPath: string;
}

export interface TextureGroup {
  /** Directory that contains the textures (display path, '' for the pack root). */
  dir: string;
  /** Short label for the group heading. */
  label: string;
  /** Overlay declared in pack.mcmeta that this directory belongs to, if any. */
  overlay: ProjectOverlayInfo | null;
  items: TextureEntry[];
}

export function isTexturePath(path: string): boolean {
  return /\.png$/i.test(path);
}

export function fileNameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function directoryOf(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index > 0 ? normalized.slice(0, index) : '';
}

/**
 * Compact file size for tree rows (design ref: raw byte count for small files).
 * `FileEntry.size` is always in bytes.
 */
export function formatTreeFileSize(size: number | null | undefined): string {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return String(Math.round(size));
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** Drops the noisy `assets/minecraft/` prefix and shortens very deep paths. */
export function shortenGroupLabel(dir: string, maxLength = 44): string {
  if (!dir) return '(pack 根目录)';
  const segments = dir.split('/').filter(Boolean);
  const mcIndex = segments.findIndex(
    (segment, index) => segment === 'assets' && segments[index + 1] === 'minecraft',
  );
  const trimmed = mcIndex >= 0 ? [...segments.slice(0, mcIndex), ...segments.slice(mcIndex + 2)] : segments;
  const label = trimmed.join('/');
  if (label.length <= maxLength) return label;
  return `…/${trimmed.slice(-2).join('/')}`;
}

export function normalizeOverlayDirectory(directory: string): string {
  return directory
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

/**
 * Returns the overlay whose directory contains `path`.
 * Overlay roots live at the pack root, so matching is segment-based
 * (`1.21.2` matches `1.21.2/...`, but `121` never matches `1.21.2/...`).
 */
export function findOverlayForPath(
  path: string,
  overlays?: readonly ProjectOverlayInfo[] | null,
): ProjectOverlayInfo | null {
  if (!overlays || overlays.length === 0) return null;
  const normalizedPath = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalizedPath) return null;
  for (const overlay of overlays) {
    const dir = normalizeOverlayDirectory(overlay.directory);
    if (!dir) continue;
    if (normalizedPath === dir || normalizedPath.startsWith(`${dir}/`)) return overlay;
  }
  return null;
}

export function overlayBadgeText(overlay: Pick<ProjectOverlayInfo, 'minFormat' | 'maxFormat'>): string {
  if (overlay.minFormat == null || overlay.maxFormat == null) return '覆盖';
  return `覆盖 ${overlay.minFormat}–${overlay.maxFormat}`;
}

export function overlayTooltip(overlay: ProjectOverlayInfo): string {
  const lines = ['Minecraft 版本覆盖目录（pack.mcmeta overlays）'];
  if (overlay.minFormat != null && overlay.maxFormat != null) {
    lines.push(`pack_format ${overlay.minFormat}–${overlay.maxFormat}`);
  }
  const description = overlay.description?.trim();
  if (description) lines.push(description);
  return lines.join('\n');
}

/**
 * Texture entries for the gallery: only `.png` files, mapped to their display
 * path (bedrock view) and sorted so directory groups stay contiguous.
 */
export function collectTextureEntries(
  files: readonly { path: string }[],
  bedrockPaths?: ReadonlyMap<string, string> | null,
): TextureEntry[] {
  const entries: TextureEntry[] = [];
  for (const file of files) {
    if (!isTexturePath(file.path)) continue;
    const displayPath = bedrockPaths?.get(file.path) ?? file.path;
    entries.push({ path: file.path, displayPath });
  }
  entries.sort((a, b) => a.displayPath.localeCompare(b.displayPath));
  return entries;
}

export function groupTextureEntries(
  entries: readonly TextureEntry[],
  overlays?: readonly ProjectOverlayInfo[] | null,
): TextureGroup[] {
  const groups = new Map<string, TextureGroup>();
  for (const entry of entries) {
    const dir = directoryOf(entry.displayPath);
    let group = groups.get(dir);
    if (!group) {
      group = {
        dir,
        label: shortenGroupLabel(dir),
        overlay: findOverlayForPath(dir, overlays),
        items: [],
      };
      groups.set(dir, group);
    }
    group.items.push(entry);
  }
  return [...groups.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

function safePage(page: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.max(1, Math.floor(page));
}

/**
 * Minimal shape of the tree rows built by `ProjectTree`: only files that are
 * actually rendered count, so collapsed folders and their children are skipped.
 */
export interface VisibleTreeFileNode {
  dir: boolean;
  path: string;
  children: readonly VisibleTreeFileNode[];
}

/**
 * File paths in the exact order the list view renders them (depth-first).
 * Used by Shift range selection so it never crosses a collapsed folder.
 */
export function collectVisibleFilePaths(
  tree: VisibleTreeFileNode,
  expanded: ReadonlySet<string>,
): string[] {
  const paths: string[] = [];
  const walk = (node: VisibleTreeFileNode): void => {
    for (const child of node.children) {
      if (child.dir) {
        if (expanded.has(child.path)) walk(child);
      } else {
        paths.push(child.path);
      }
    }
  };
  walk(tree);
  return paths;
}

export function sliceGalleryPage<T>(
  items: readonly T[],
  page: number,
  pageSize = GALLERY_PAGE_SIZE,
): T[] {
  return items.slice(0, safePage(page) * pageSize);
}

export function hasMoreGalleryItems(
  items: readonly unknown[],
  page: number,
  pageSize = GALLERY_PAGE_SIZE,
): boolean {
  return safePage(page) * pageSize < items.length;
}

export function galleryPageCount(total: number, pageSize = GALLERY_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
}
