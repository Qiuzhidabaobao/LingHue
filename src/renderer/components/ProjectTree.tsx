import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry, ProgressState } from '@shared/types';
import { mapExportPath } from '@shared/export/pathMap';
import { api, toBytes } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import type { FileView } from '../store/uiStore';
import { ContextMenu, useFileMenu } from './FileDialogs';
import type { MenuItem } from './FileDialogs';
import { copyReferenceFiles } from '../utils/referenceCopy';
import { assetDragPayload, setAssetDragData, type AssetDragPayload } from '../utils/assetTransfer';
import { QueueProgressRow } from './queue/QueueProgressRow';
import {
  collectTextureEntries,
  collectVisibleFilePaths,
  fileNameOf,
  findOverlayForPath,
  formatTreeFileSize,
  groupTextureEntries,
  overlayBadgeText,
  overlayTooltip,
} from './projectTreeUtils';
import { applyRangeSelection, pruneRangeSelection, type RangeSelectionState } from '../utils/rangeSelection';
import { openEditorForPath } from '../utils/openFile';
import { projectWorkMode } from '../utils/workMode';
import './projectTree.css';

interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  file?: FileEntry;
  originalPath?: string;
  children: TreeNode[];
}

function buildTree(
  files: FileEntry[],
  bedrockPaths?: Map<string, string>,
  directories: string[] = [],
): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] };
  const ensureDirNode = (displayPath: string): void => {
    const segments = displayPath.split('/');
    let node = root;
    for (const segment of segments) {
      const nextPath = node.path ? `${node.path}/${segment}` : segment;
      let child = node.children.find((c) => c.name === segment && c.dir);
      if (!child) {
        child = { name: segment, path: nextPath, dir: true, children: [] };
        node.children.push(child);
      }
      node = child;
    }
  };
  for (const file of files) {
    const displayPath = bedrockPaths?.get(file.path) ?? file.path;
    const segments = displayPath.split('/');
    let node = root;
    segments.forEach((segment, index) => {
      const isLeaf = index === segments.length - 1;
      const nextPath = node.path ? `${node.path}/${segment}` : segment;
      let child = node.children.find((c) => c.name === segment && c.dir !== isLeaf);
      if (!child) {
        child = { name: segment, path: nextPath, dir: !isLeaf, children: [] };
        node.children.push(child);
      }
      if (isLeaf) {
        child.file = file;
        child.originalPath = file.path;
      }
      node = child;
    });
  }
  // Empty folders only exist in the directory list, not in the file index.
  for (const directory of directories) ensureDirNode(directory);
  const sortNode = (node: TreeNode): void => {
    node.children.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    node.children.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

const thumbCache = new Map<string, string>();
const thumbPending = new Map<string, Promise<string | null>>();

function loadThumb(path: string, source: 'project' | 'reference'): Promise<string | null> {
  const key = `${source}:${path}`;
  const cached = thumbCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = thumbPending.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const bytes =
        source === 'project'
          ? toBytes(await api.project.readFile(path))
          : toBytes(await api.reference.readFile(path));
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
      thumbCache.set(key, url);
      return url;
    } catch {
      return null;
    } finally {
      thumbPending.delete(key);
    }
  })();
  thumbPending.set(key, promise);
  return promise;
}

function cachedThumb(path: string, source: 'project' | 'reference'): string | null {
  return thumbCache.get(`${source}:${path}`) ?? null;
}

function ThumbImage({
  path,
  source,
  className,
}: {
  path: string;
  source: 'project' | 'reference';
  className: string;
}): React.ReactElement {
  const [url, setUrl] = useState<string | null>(() => cachedThumb(path, source));
  useEffect(() => {
    let alive = true;
    void loadThumb(path, source).then((result) => {
      if (alive) setUrl(result);
    });
    return () => {
      alive = false;
    };
  }, [path, source]);
  if (!url) return <div className={className} />;
  return <img className={className} src={url} alt="" draggable={false} loading="lazy" />;
}

function Thumb({ path, source }: { path: string; source: 'project' | 'reference' }): React.ReactElement {
  return <ThumbImage path={path} source={source} className="lh-tree-thumb" />;
}

/**
 * Embedded tree file marker: a 12×12 square that renders the real thumbnail
 * when the file is a texture and a muted placeholder for other file kinds.
 * Loading is viewport-gated so opening a pack does not read hundreds of PNGs.
 */
function TreeFileIcon({
  path,
  source,
  texture,
}: {
  path: string;
  source: 'project' | 'reference';
  texture: boolean;
}): React.ReactElement {
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState<boolean>(() => cachedThumb(path, source) !== null);
  useEffect(() => {
    if (!texture || visible) return undefined;
    const node = boxRef.current;
    if (!node) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [texture, visible]);
  if (!texture) return <span className="lh-tree-icon doc" aria-hidden />;
  return (
    <span className="lh-tree-icon texture" ref={boxRef}>
      {visible && <ThumbImage path={path} source={source} className="lh-tree-icon-img" />}
    </span>
  );
}

/**
 * Larger gallery tile thumbnail. Reuses the shared blob-URL cache and only
 * starts reading the file once the tile approaches the sidebar viewport.
 */
function LazyGalleryThumb({
  path,
  source,
}: {
  path: string;
  source: 'project' | 'reference';
}): React.ReactElement {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState<boolean>(() => cachedThumb(path, source) !== null);
  useEffect(() => {
    if (visible) return undefined;
    const node = boxRef.current;
    if (!node) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div className="lh-gallery-thumb-box" ref={boxRef}>
      {visible && <ThumbImage path={path} source={source} className="lh-gallery-thumb" />}
    </div>
  );
}

const PROGRESS_LABEL: Record<ProgressState, string> = {
  todo: '未开始',
  modified: '已修改',
  vanilla: '沿用原版',
};

type FilterState = 'all' | ProgressState;
type TreeView = 'list' | 'gallery';

const FILTER_LABEL: Record<FilterState, string> = {
  all: '全部',
  todo: '未开始',
  modified: '已修改',
  vanilla: '沿用',
};

const VIEW_STORAGE_KEY = 'lh.projectTree.view';

/** Shared empty multi-selection; reusing it lets React bail out of no-op clears. */
const EMPTY_SELECTION: RangeSelectionState = { selected: [], anchor: null };

/** Modifiers for keyboard activation, which behaves like a plain click. */
const NO_MODIFIERS = { shiftKey: false, ctrlKey: false, metaKey: false } as const;

function readStoredView(): TreeView {
  try {
    if (typeof localStorage === 'undefined') return 'list';
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'gallery' ? 'gallery' : 'list';
  } catch {
    return 'list';
  }
}

function storeView(view: TreeView): void {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // Private mode / disabled storage — the in-memory state still works.
  }
}

/**
 * `fileView` lives in uiStore and is written by WorkspaceTabs. The standalone
 * tree (no `embedded` prop) reuses the same slice for its own tab buttons.
 */
export interface ProjectTreeProps {
  /**
   * Embedded in the workspace shell: the top tabs / search / view switch are
   * owned by WorkspaceTabs, so only the tree body and hover tools are rendered.
   */
  embedded?: boolean;
}

export function ProjectTree({ embedded = false }: ProjectTreeProps): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const activePath = useProjectStore((s) => s.activePath);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const versions = useProjectStore((s) => s.versions);
  const requestPanel = useUiStore((s) => s.requestPanel);
  const openEditor = useUiStore((s) => s.openEditor);

  const fileView = useUiStore((s) => s.fileView);
  const setFileView = useUiStore((s) => s.setFileView);
  const isProject = fileView === 'project';
  const workMode = projectWorkMode(info);
  const isBedrock = workMode === 'bedrock';

  const [bedrockView, setBedrockView] = useState(false);
  const [filter, setFilter] = useState<FilterState>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const fileMenu = useFileMenu(activePath);
  const [refMenu, setRefMenu] = useState<{
    x: number;
    y: number;
    path: string;
    isDir: boolean;
  } | null>(null);

  const [view, setView] = useState<TreeView>(readStoredView);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());

  // Multi-selection is component-local: `activePath` (project store) stays the
  // primary selection that drives editors, `selected` only adds highlights.
  const [selection, setSelection] = useState<RangeSelectionState>(EMPTY_SELECTION);
  const selectedPaths = selection.selected;
  const selectedPathSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);

  // Embedded mode keeps the (design-image-1) top of the pane clean; search and
  // filter stays reachable through a hover toolbar so no capability is lost.
  const [searchOpen, setSearchOpen] = useState(false);
  const [toolsMenu, setToolsMenu] = useState<{ x: number; y: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Dragging a tree row / gallery tile must not also open the file: some
  // browsers still emit a click after dragend, so a click that lands right
  // after a drag gesture is swallowed once.
  const lastAssetDragAtRef = useRef(0);
  const beginAssetDrag = (event: React.DragEvent<HTMLElement>, payload: AssetDragPayload | null): void => {
    if (!payload) {
      event.preventDefault();
      return;
    }
    lastAssetDragAtRef.current = Date.now();
    setAssetDragData(event.dataTransfer, payload);
  };
  const endAssetDrag = (): void => {
    lastAssetDragAtRef.current = Date.now();
  };
  const consumeDragClick = (): boolean => {
    if (Date.now() - lastAssetDragAtRef.current > 300) return false;
    lastAssetDragAtRef.current = 0;
    return true;
  };

  const bedrockTarget = info?.config.settings.exportTargets.find((t) => t.edition === 'bedrock')?.version ?? '1.21.0';

  const bedrockPaths = useMemo(() => {
    // Native Bedrock projects already use their real paths: the Java → Bedrock
    // export-path preview only applies to Java-authored packs.
    if (isBedrock || !bedrockView || !versions) return undefined;
    const map = new Map<string, string>();
    for (const file of info?.files ?? []) {
      const mapped = mapExportPath(file.path, { edition: 'bedrock', versionId: bedrockTarget, versions });
      if (mapped.dropped) continue;
      map.set(file.path, mapped.path);
    }
    return map;
  }, [isBedrock, bedrockView, versions, info?.files, bedrockTarget]);

  const progress = info?.config.progress ?? {};

  const visibleFiles = useMemo(() => {
    const source = isProject ? info?.files ?? [] : referenceFiles;
    return source.filter((file) => {
      if (query && !file.path.toLowerCase().includes(query.toLowerCase())) return false;
      if (isProject && filter !== 'all') {
        const state = progress[file.path]?.state ?? 'todo';
        if (state !== filter) return false;
      }
      if (bedrockPaths && !bedrockPaths.has(file.path)) return false;
      return true;
    });
  }, [info?.files, referenceFiles, isProject, query, filter, progress, bedrockPaths]);

  const projectDirectories = useMemo(
    () =>
      isProject && !bedrockPaths && filter === 'all' && !query.trim() ? info?.directories ?? [] : [],
    [isProject, bedrockPaths, filter, query, info?.directories],
  );

  const tree = useMemo(
    () => buildTree(visibleFiles, bedrockPaths, projectDirectories),
    [visibleFiles, bedrockPaths, projectDirectories],
  );

  // One post-order walk instead of re-counting every subtree for every row.
  const fileCounts = useMemo(() => {
    const countsByPath = new Map<string, number>();
    const walk = (node: TreeNode): number => {
      if (!node.dir) return 1;
      let total = 0;
      for (const child of node.children) total += walk(child);
      countsByPath.set(node.path, total);
      return total;
    };
    walk(tree);
    return countsByPath;
  }, [tree]);

  /** Overlays only describe the project pack; the reference tab has no overlays. */
  const overlays = isProject ? info?.overlays : null;

  const galleryEntries = useMemo(
    () => collectTextureEntries(visibleFiles, bedrockPaths),
    [visibleFiles, bedrockPaths],
  );

  const galleryGroups = useMemo(() => groupTextureEntries(galleryEntries, overlays), [galleryEntries, overlays]);

  /**
   * Multi-selection order = the exact order rows are rendered in the current
   * view: the expanded-tree DFS for the list, or the directory-grouped tile
   * order for the gallery (collapsed groups are skipped). Hidden rows are never
   * part of a Shift range.
   */
  const visibleTreePaths = useMemo(
    () => collectVisibleFilePaths(tree, expanded),
    [tree, expanded],
  );
  const galleryVisiblePaths = useMemo(
    () =>
      galleryGroups.flatMap((group) =>
        collapsedDirs.has(group.dir) ? [] : group.items.map((item) => item.path),
      ),
    [galleryGroups, collapsedDirs],
  );
  const visibleOrder = view === 'gallery' ? galleryVisiblePaths : visibleTreePaths;

  // Filter / search / fold / view changes: keep only rows that are still visible.
  useEffect(() => {
    setSelection((previous) => pruneRangeSelection(visibleOrder, previous));
  }, [visibleOrder]);

  // Switching project ↔ reference, list ↔ gallery (or opening another pack)
  // drops the multi-selection: the two views have different row orders.
  useEffect(() => {
    setSelection(EMPTY_SELECTION);
  }, [fileView, view, info?.filePath]);

  // The "Bedrock export path" preview maps Java pack paths; it is meaningless
  // (and would hide every file) inside a native Bedrock project.
  useEffect(() => {
    if (isBedrock) setBedrockView(false);
  }, [isBedrock]);

  // Expand the first directory levels once files arrive. Embedded mode goes one
  // level deeper because every overlay folder adds a level before `assets`;
  // huge packs fall back to the shallow default to keep the tree snappy.
  // Expansion sets are kept per (project, project/reference view) so toggling
  // the workspace tabs does not collapse the other side.
  const expandedViews = useRef<Map<string, Set<string>>>(new Map());
  const expandedProject = useRef<string | null>(null);
  const activeExpandKey = useRef<string | null>(null);
  useEffect(() => {
    if (visibleFiles.length === 0 && projectDirectories.length === 0) return;
    const projectKey = info?.filePath ?? '';
    if (expandedProject.current !== projectKey) {
      expandedProject.current = projectKey;
      expandedViews.current = new Map();
      activeExpandKey.current = null;
    }
    const viewKey = `${projectKey}:${fileView}`;
    const saved = expandedViews.current.get(viewKey);
    if (saved) {
      if (activeExpandKey.current !== viewKey) {
        activeExpandKey.current = viewKey;
        setExpanded(new Set(saved));
      }
      return;
    }
    const uiState = info?.config.uiState;
    if (uiState?.expandedInitialized) {
      const persisted =
        fileView === 'project' ? uiState.expandedProject : uiState.expandedReference;
      const next = new Set(persisted);
      expandedViews.current.set(viewKey, next);
      activeExpandKey.current = viewKey;
      setExpanded(next);
      return;
    }
    const maxDepth = embedded ? (visibleFiles.length > 1200 ? 3 : 5) : 3;
    const next = new Set<string>();
    const walk = (node: TreeNode, depth: number): void => {
      for (const child of node.children) {
        if (child.dir && depth < maxDepth) {
          next.add(child.path);
          walk(child, depth + 1);
        }
      }
    };
    walk(tree, 0);
    expandedViews.current.set(viewKey, next);
    activeExpandKey.current = viewKey;
    setExpanded(new Set(next));
  }, [
    tree,
    visibleFiles.length,
    projectDirectories.length,
    embedded,
    fileView,
    info?.filePath,
    info?.config.uiState,
  ]);

  // Restore the project-specific list/gallery mode and gallery group collapse
  // state. ProjectTree still keeps a localStorage fallback for standalone use.
  useEffect(() => {
    const saved = info?.config.uiState?.treeView;
    if (saved && saved !== view) setView(saved);
    // Only react to the project identity / saved value, not local clicks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.filePath, info?.config.uiState?.treeView]);

  useEffect(() => {
    setCollapsedDirs(new Set(info?.config.uiState?.collapsedGalleryDirs ?? []));
  }, [info?.filePath, info?.config.uiState?.collapsedGalleryDirs]);

  // The embedded tree no longer has a persistent search input: Ctrl+F (outside
  // form fields) reveals it, Escape closes it.
  useEffect(() => {
    if (!embedded) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        const target = event.target as HTMLElement | null;
        const editing =
          target?.tagName === 'INPUT' ||
          target?.tagName === 'TEXTAREA' ||
          target?.tagName === 'SELECT' ||
          target?.isContentEditable === true;
        if (editing) return;
        event.preventDefault();
        setSearchOpen(true);
      } else if (event.key === 'Escape') {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const toggle = (path: string): void => {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setExpanded(next);
    const viewKey = `${info?.filePath ?? ''}:${fileView}`;
    expandedViews.current.set(viewKey, new Set(next));
    if (fileView === 'project') {
      useProjectStore.getState().updateUiState({
        expandedProject: [...next],
        expandedInitialized: true,
      });
    } else {
      useProjectStore.getState().updateUiState({
        expandedReference: [...next],
        expandedInitialized: true,
      });
    }
  };

  const toggleGroup = (dir: string): void => {
    const next = new Set(collapsedDirs);
    if (next.has(dir)) next.delete(dir);
    else next.add(dir);
    setCollapsedDirs(next);
    useProjectStore.getState().updateUiState({ collapsedGalleryDirs: [...next] });
  };

  const changeView = (next: TreeView): void => {
    setView(next);
    storeView(next);
    useProjectStore.getState().updateUiState({ treeView: next });
  };

  const changeFileView = (next: FileView): void => {
    setFileView(next);
    useProjectStore.getState().updateUiState({ fileView: next });
  };

  const changeQuery = (next: string): void => {
    setQuery(next);
  };

  const changeFilter = (next: FilterState): void => {
    setFilter(next);
  };

  const changeBedrockView = (next: boolean): void => {
    setBedrockView(next);
  };

  const clearSelection = (): void => setSelection(EMPTY_SELECTION);

  /** Clicking empty space (not a row / tile / group heading) clears multi-select. */
  const handleBodyClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('.lh-tree-row, .lh-gallery-tile, .lh-gallery-group-head, .lh-tree-multi-note')) {
      return;
    }
    clearSelection();
  };

  const selectPath = (
    path: string,
    modifiers: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ): void => {
    // Copy the modifier flags: the state updater may run after the event handler.
    const keys = {
      shiftKey: modifiers.shiftKey,
      ctrlKey: modifiers.ctrlKey,
      metaKey: modifiers.metaKey,
    };
    setSelection((previous) => applyRangeSelection(visibleOrder, previous, path, keys));
  };

  const openPath = (path: string): void => {
    setActivePath(path);
    if (isBedrock) {
      // Native Bedrock: PNG → texture, .lang → text, every .json → JSON editor
      // (never the Java 3D model editor), everything else → text.
      openEditorForPath(path, workMode);
      return;
    }
    if (/\.png$/i.test(path)) requestPanel('texture');
    else if (/\/blockstates\/.+\.json$/i.test(path)) openEditor('json');
    else if (/\/models\/.+\.json$/i.test(path)) requestPanel('model');
    else if (/\.json$/i.test(path)) openEditor('json');
    else if (/\.mcmeta$/i.test(path)) openEditor('json');
    else if (/\.(txt|lang|properties|md|yml|yaml|csv)$/i.test(path)) openEditor('text');
  };

  const openFile = (file: FileEntry): void => openPath(file.path);

  /** Reference files are read-only and open in the dedicated viewer. */
  const openReferencePath = (path: string): void => {
    setActivePath(path, 'reference');
    openEditor('reference');
  };

  const openReferenceMenu = (event: React.MouseEvent, path: string, isDir: boolean): void => {
    event.preventDefault();
    event.stopPropagation();
    setRefMenu({ x: event.clientX, y: event.clientY, path, isDir });
  };

  const referenceMenuItems = useMemo<MenuItem[]>(() => {
    if (!refMenu) return [];
    const target = refMenu.path;
    return [
      ...(refMenu.isDir
        ? []
        : [
            {
              label: '打开预览',
              onClick: () => openReferencePath(target),
            } satisfies MenuItem,
          ]),
      {
        label: refMenu.isDir ? '复制此目录到项目' : '复制到项目',
        onClick: () => void copyReferenceFiles([target]),
      },
      ...(refMenu.isDir
        ? []
        : [
            {
              label: '复制并打开',
              onClick: () => void copyReferenceFiles([target], { open: true }),
            } satisfies MenuItem,
          ]),
      { label: '', separator: true, onClick: () => undefined },
      {
        label: '复制路径',
        onClick: () => {
          void navigator.clipboard.writeText(target);
          useUiStore.getState().notify('info', '路径已复制');
        },
      },
    ];
  }, [refMenu]);

  const counts = useMemo(() => {
    const result: Record<ProgressState, number> = { todo: 0, modified: 0, vanilla: 0 };
    for (const file of info?.files ?? []) result[progress[file.path]?.state ?? 'todo'] += 1;
    return result;
  }, [info?.files, progress]);

  // Geometry per design image 1: 14px indent steps, files sit exactly at their
  // parent folder's indent (icon takes the twisty slot) in embedded mode.
  const rowBase = embedded ? 12 : 4;
  const indentPerLevel = embedded ? 14 : 12;
  const fileRowPadding = (depth: number): number =>
    rowBase + depth * indentPerLevel + (embedded ? 0 : 12);

  const renderNodes = (node: TreeNode, depth: number): React.ReactNode[] => {
    const rows: React.ReactNode[] = [];
    for (const child of node.children) {
      if (child.dir) {
        const open = expanded.has(child.path);
        const overlay = depth === 0 ? findOverlayForPath(child.path, overlays) : null;
        const count = fileCounts.get(child.path) ?? 0;
        rows.push(
          <div
            key={`d:${child.path}`}
            className={`lh-tree-row lh-tree-dir${overlay ? ' overlay-group' : ''}`}
            style={{ paddingLeft: rowBase + depth * indentPerLevel }}
            onClick={() => toggle(child.path)}
            onContextMenu={(event) =>
              isProject
                ? fileMenu.openMenu(event, child.path, true)
                : openReferenceMenu(event, child.path, true)
            }
            title={overlay ? `${child.path}\n${overlayTooltip(overlay)}` : child.path}
          >
            <span className={`lh-tree-twisty${open ? ' open' : ''}`} aria-hidden>
              {open ? '▾' : '▸'}
            </span>
            <span className="lh-tree-label">{child.name}</span>
            {overlay && (
              <span className="lh-tree-badge overlay" title={overlayTooltip(overlay)}>
                {overlayBadgeText(overlay)}
              </span>
            )}
            <span className="lh-tree-count" title={`${count} 个文件`}>
              {count}
            </span>
          </div>,
        );
        if (open) rows.push(...renderNodes(child, depth + 1));
      } else if (child.file) {
        const file = child.file;
        const state = progress[file.path]?.state ?? 'todo';
        const isActive = activePath === file.path;
        const isSelected = isActive || selectedPathSet.has(file.path);
        const isTexture = /\.png$/i.test(file.path);
        // Only project assets are draggable: reference paths do not exist inside
        // the project, so dropping them into the canvas/model panel would fail.
        const dragPayload = isProject ? assetDragPayload(file.path) : null;
        rows.push(
          <div
            key={`f:${file.path}`}
            className={`lh-tree-row lh-tree-file ${isSelected ? 'selected' : ''} ${
              isActive ? 'is-primary' : ''
            } ${isSelected && selectedPaths.length > 1 ? 'is-multi' : ''} ${
              state === 'vanilla' && isProject ? 'muted' : ''
            }`}
            aria-selected={isSelected}
            style={{ paddingLeft: fileRowPadding(depth) }}
            title={`${file.path}\n${isProject ? PROGRESS_LABEL[state] : '原版参考'}`}
            draggable={dragPayload !== null}
            onDragStart={(event) => beginAssetDrag(event, dragPayload)}
            onDragEnd={endAssetDrag}
            onClick={(event) => {
              if (consumeDragClick()) return;
              selectPath(file.path, event);
              if (isProject) openFile(file);
              else openReferencePath(file.path);
            }}
            onContextMenu={(event) => {
              if (isProject) fileMenu.openMenu(event, file.path, false);
              else openReferenceMenu(event, file.path, false);
            }}
          >
            {embedded ? (
              <TreeFileIcon path={file.path} source={isProject ? 'project' : 'reference'} texture={isTexture} />
            ) : (
              <>
                <span className="lh-tree-twisty" aria-hidden />
                {isTexture ? (
                  <Thumb path={file.path} source={isProject ? 'project' : 'reference'} />
                ) : (
                  <span style={{ width: 16 }} />
                )}
              </>
            )}
            <span className="lh-tree-label">{child.name}</span>
            {isProject && state !== 'todo' && (
              <span className={`lh-tree-badge ${state}`} title={PROGRESS_LABEL[state]}>
                {embedded ? (state === 'modified' ? '改' : '原') : PROGRESS_LABEL[state]}
              </span>
            )}
            {embedded && <span className="lh-tree-size">{formatTreeFileSize(file.size)}</span>}
          </div>,
        );
      }
    }
    return rows;
  };

  const renderGallery = (): React.ReactNode => {
    if (galleryEntries.length === 0) {
      return (
        <div className="lh-empty-note">
          {!isProject
            ? referenceFiles.length === 0
              ? '尚未导入原版包。\n工具栏 → 原版对照导入后，可在这里按原版目录浏览。'
              : '当前筛选范围内没有 .png 贴图。\n清除搜索或切换筛选试试。'
            : (info?.files.length ?? 0) === 0
              ? '项目里还没有文件。\n用画布新建贴图，或从原版包复制贴图进来。'
              : '当前筛选范围内没有 .png 贴图。\n清除搜索或切换筛选试试。'}
        </div>
      );
    }
    return (
      <>
        {galleryGroups.map((group) => {
          const collapsed = collapsedDirs.has(group.dir);
          return (
            <section className="lh-gallery-group" key={`g:${group.dir}`}>
              <div
                className="lh-gallery-group-head"
                role="button"
                tabIndex={0}
                title={group.dir || '(pack 根目录)'}
                onClick={() => toggleGroup(group.dir)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleGroup(group.dir);
                  }
                }}
              >
                <span className="lh-gallery-twisty">{collapsed ? '▸' : '▾'}</span>
                <span className="lh-gallery-group-label">{group.label}</span>
                {group.overlay && (
                  <span className="lh-tree-badge overlay" title={overlayTooltip(group.overlay)}>
                    {overlayBadgeText(group.overlay)}
                  </span>
                )}
                <span className="lh-gallery-count" title={`本页 ${group.items.length} 张贴图`}>
                  {group.items.length}
                </span>
              </div>
              {!collapsed && (
                <div className="lh-gallery-grid">
                  {group.items.map((item) => {
                    const state = progress[item.path]?.state ?? 'todo';
                    const isActive = activePath === item.path;
                    const isSelected = isActive || selectedPathSet.has(item.path);
                    const showProgress = isProject && state !== 'todo';
                    const dragPayload = isProject ? assetDragPayload(item.path) : null;
                    const activate = (modifiers: typeof NO_MODIFIERS | React.MouseEvent = NO_MODIFIERS): void => {
                      selectPath(item.path, modifiers);
                      if (isProject) openPath(item.path);
                      else openReferencePath(item.path);
                    };
                    return (
                      <div
                        key={item.path}
                        className={`lh-gallery-tile${isSelected ? ' selected' : ''}${
                          isActive ? ' is-primary' : ''
                        }${isSelected && selectedPaths.length > 1 ? ' is-multi' : ''}${
                          isProject && state === 'vanilla' ? ' muted' : ''
                        }`}
                        aria-selected={isSelected}
                        role="button"
                        tabIndex={0}
                        title={`${item.displayPath}\n${isProject ? PROGRESS_LABEL[state] : '原版参考'}`}
                        draggable={dragPayload !== null}
                        onDragStart={(event) => beginAssetDrag(event, dragPayload)}
                        onDragEnd={endAssetDrag}
                        onClick={(event) => {
                          if (consumeDragClick()) return;
                          activate(event);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            activate();
                          }
                        }}
                        onContextMenu={(event) => {
                          if (isProject) fileMenu.openMenu(event, item.path, false);
                          else openReferenceMenu(event, item.path, false);
                        }}
                      >
                        <LazyGalleryThumb path={item.path} source={isProject ? 'project' : 'reference'} />
                        {showProgress && (
                          <span className={`lh-gallery-flag ${state}`} title={PROGRESS_LABEL[state]}>
                            {state === 'modified' ? '改' : '原'}
                          </span>
                        )}
                        <span className="lh-gallery-name">{fileNameOf(item.displayPath)}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </>
    );
  };

  const toolsMenuItems: MenuItem[] = [
    ...(isProject
      ? ([
          { label: `${filter === 'all' ? '●' : '○'} 全部文件`, onClick: () => changeFilter('all') },
          { label: `${filter === 'todo' ? '●' : '○'} 未开始`, onClick: () => changeFilter('todo') },
          { label: `${filter === 'modified' ? '●' : '○'} 已修改`, onClick: () => changeFilter('modified') },
          { label: `${filter === 'vanilla' ? '●' : '○'} 沿用原版`, onClick: () => changeFilter('vanilla') },
          { label: '', separator: true, onClick: () => undefined },
        ] satisfies MenuItem[])
      : []),
    { label: `${view === 'list' ? '●' : '○'} 列表视图`, onClick: () => changeView('list') },
    { label: `${view === 'gallery' ? '●' : '○'} 缩略图墙`, onClick: () => changeView('gallery') },
    ...(isProject
      ? [
          { label: '', separator: true, onClick: () => undefined },
          ...(isBedrock
            ? []
            : ([
                {
                  label: `${bedrockView ? '●' : '○'} 基岩导出路径`,
                  onClick: () => changeBedrockView(!bedrockView),
                },
              ] satisfies MenuItem[])),
          { label: '新建文件…', onClick: () => fileMenu.openNew() } satisfies MenuItem,
          { label: '新建文件夹…', onClick: () => fileMenu.openNewFolder() } satisfies MenuItem,
        ]
      : []),
  ];

  const showEmbeddedSearch = embedded && (searchOpen || query.length > 0);

  return (
    <div ref={rootRef} className={`lh-sidebar${embedded ? ' lh-tree-embedded' : ''}`}>
      {!embedded && (
        <div className="lh-sidebar-header">
          <div className="lh-tabs">
            <button className={`lh-tab ${isProject ? 'active' : ''}`} onClick={() => changeFileView('project')}>
              项目
            </button>
            <button
              className={`lh-tab ${!isProject ? 'active' : ''}`}
              onClick={() => changeFileView('reference')}
              title={info?.reference ? info.reference.sourcePath ?? '' : '未导入原版包'}
            >
              原版 {referenceFiles.length > 0 ? `(${referenceFiles.length})` : ''}
            </button>
          </div>
          {isProject && !isBedrock && (
            <label
              className="lh-hint"
              style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
              title="按导出到基岩版时的路径显示"
            >
              <input type="checkbox" checked={bedrockView} onChange={(e) => changeBedrockView(e.target.checked)} />
              基岩
            </label>
          )}
          {isProject && (
            <button
              className="lh-btn icon sm"
              title="新建文件（右键文件树也可操作）"
              onClick={() => fileMenu.openNew()}
            >
              ＋
            </button>
          )}
        </div>
      )}

      {embedded ? (
        <>
          <div className="lh-tree-mini-tools" role="toolbar" aria-label="文件树工具">
            <button
              type="button"
              className={`lh-tree-mini-btn${searchOpen || query ? ' active' : ''}`}
              title="搜索路径（Ctrl+F）"
              onClick={() => setSearchOpen((open) => !open)}
            >
              ⌕
            </button>
            <button
              type="button"
              className={`lh-tree-mini-btn${view === 'gallery' ? ' active' : ''}`}
              title={
                view === 'gallery'
                  ? '切换为表单视图（目录树）'
                  : '切换为缩略图视图（按目录浏览贴图）'
              }
              aria-label={view === 'gallery' ? '切换为表单视图' : '切换为缩略图视图'}
              aria-pressed={view === 'gallery'}
              onClick={() => changeView(view === 'gallery' ? 'list' : 'gallery')}
            >
              {view === 'gallery' ? '☰' : '▦'}
            </button>
            <button
              type="button"
              className={`lh-tree-mini-btn${filter !== 'all' || view === 'gallery' ? ' active' : ''}`}
              title="筛选与视图"
              onClick={(event) => setToolsMenu({ x: event.clientX, y: event.clientY })}
            >
              ⋯
            </button>
            {isProject && (
              <button type="button" className="lh-tree-mini-btn" title="新建文件夹…" onClick={() => fileMenu.openNewFolder()}>
                ⊞
              </button>
            )}
            {isProject && (
              <button type="button" className="lh-tree-mini-btn" title="新建文件…" onClick={() => fileMenu.openNew()}>
                ＋
              </button>
            )}
          </div>
          {showEmbeddedSearch && (
            <div className="lh-tree-embedded-search">
              <input
                ref={searchInputRef}
                className="lh-tree-search"
                placeholder="搜索路径…"
                value={query}
                onChange={(e) => changeQuery(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setSearchOpen(false);
                    if (query) changeQuery('');
                    event.stopPropagation();
                  }
                }}
              />
              <button
                type="button"
                className="lh-tree-mini-btn"
                title="关闭搜索"
                onClick={() => {
                  setSearchOpen(false);
                  changeQuery('');
                }}
              >
                ✕
              </button>
            </div>
          )}
          {isProject && filter !== 'all' && (
            <button
              type="button"
              className="lh-tree-filter-note"
              title="清除筛选"
              onClick={() => changeFilter('all')}
            >
              筛选：{FILTER_LABEL[filter]} ✕
            </button>
          )}
        </>
      ) : (
        <div className="lh-tree-controls">
          <div className="lh-tree-search-row">
            <input
              className="lh-tree-search"
              placeholder="搜索路径…"
              value={query}
              onChange={(e) => changeQuery(e.target.value)}
            />
            <div className="lh-view-switch" role="group" aria-label="文件视图切换">
              <button
                type="button"
                className={`lh-view-option ${view === 'list' ? 'active' : ''}`}
                title="列表视图：保留目录树、展开折叠与右键菜单"
                onClick={() => changeView('list')}
              >
                列表
              </button>
              <button
                type="button"
                className={`lh-view-option ${view === 'gallery' ? 'active' : ''}`}
                title="缩略图视图：按目录浏览当前筛选范围内的贴图"
                onClick={() => changeView('gallery')}
              >
                缩略图
              </button>
            </div>
          </div>
          {isProject && (
            <div className="lh-chip-row">
              <span className={`lh-chip ${filter === 'all' ? 'active' : ''}`} onClick={() => changeFilter('all')}>
                全部 {info?.files.length ?? 0}
              </span>
              <span className={`lh-chip ${filter === 'todo' ? 'active' : ''}`} onClick={() => changeFilter('todo')}>
                未开始 {counts.todo}
              </span>
              <span
                className={`lh-chip ${filter === 'modified' ? 'active' : ''}`}
                onClick={() => changeFilter('modified')}
              >
                已修改 {counts.modified}
              </span>
              <span
                className={`lh-chip ${filter === 'vanilla' ? 'active' : ''}`}
                onClick={() => changeFilter('vanilla')}
              >
                沿用 {counts.vanilla}
              </span>
            </div>
          )}
        </div>
      )}

      {isProject && <QueueProgressRow />}

      <div
        className={`lh-sidebar-body ${view === 'gallery' ? 'lh-gallery' : 'lh-tree'}`}
        onClick={handleBodyClick}
      >
        {selectedPaths.length > 1 ? (
          <div className="lh-tree-multi-note" role="status">
            已选 {selectedPaths.length} 项 · Shift 连选 / Ctrl 多选
          </div>
        ) : null}
        {view === 'gallery' ? (
          renderGallery()
        ) : visibleFiles.length === 0 && projectDirectories.length === 0 ? (
          <div className="lh-empty-note">
            {!isProject
              ? '尚未导入原版包。\n工具栏 → 原版对照导入后，可在这里按原版目录浏览。'
              : info?.files.length === 0
                ? '项目里还没有文件。\n用画布新建贴图，或从原版包复制贴图进来。'
                : '没有匹配的文件。'}
          </div>
        ) : (
          renderNodes(tree, 0)
        )}
      </div>

      {!embedded && (
        <div style={{ borderTop: '1px solid var(--border)', padding: '5px 8px', display: 'flex', gap: 6 }}>
          <button
            className="lh-btn sm ghost"
            style={{ flex: 1 }}
            disabled={!info}
            onClick={() => useUiStore.getState().requestPanel('queue')}
          >
            绘制队列
          </button>
          <button
            className="lh-btn sm ghost"
            style={{ flex: 1 }}
            disabled={!info}
            onClick={() => useUiStore.getState().requestPanel('preview')}
          >
            预览
          </button>
        </div>
      )}

      {fileMenu.layer}
      {refMenu && (
        <ContextMenu
          x={refMenu.x}
          y={refMenu.y}
          items={referenceMenuItems}
          onClose={() => setRefMenu(null)}
        />
      )}
      {toolsMenu && (
        <ContextMenu
          x={toolsMenu.x}
          y={toolsMenu.y}
          items={toolsMenuItems}
          onClose={() => setToolsMenu(null)}
        />
      )}
    </div>
  );
}
