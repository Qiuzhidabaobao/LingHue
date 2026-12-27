import { useAtlas } from '../editors/atlas/useAtlas';
import { createThumbnailCache } from '../utils/thumbnailCache';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry, ProgressState } from '@shared/types';
import { mapExportPath } from '@shared/export/pathMap';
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
  buildTree,
  collectTreeRows,
  treeThumbnailKey,
  type TreeRow,
  type TreeNode,
  fileNameOf,
  findOverlayForPath,
  formatTreeFileSize,
  groupTextureEntries,
  overlayBadgeText,
  overlayTooltip,
} from './projectTreeUtils';
import { applyRangeSelection, pruneRangeSelection, type RangeSelectionState } from '../utils/rangeSelection';
import {
  applyGridClickSelection,
  selectAllGridSelection,
} from '../utils/gridSelection';
import { useGridMarquee } from './selection/useGridMarquee';
import { GridMarqueeOverlay } from './selection/GridMarqueeOverlay';
import { openEditorForPath } from '../utils/openFile';
import { projectWorkMode } from '../utils/workMode';
import { ProjectTreeBody } from './ProjectTreeBody';
import { canOpenTreePath } from '../editors/model/switchBoundModel';
import './projectTree.css';

const thumbCache = createThumbnailCache(384);
const EMPTY_PROGRESS: Record<string, { state: ProgressState }> = {};

interface ThumbProps {
  path: string;
  source: FileView;
  cacheKey: string;
}

function ThumbImage({ path, source, cacheKey, className }: ThumbProps & { className: string }): React.ReactElement {
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(cacheKey));
  useEffect(() => {
    let alive = true;
    void thumbCache.load(cacheKey, path, source).then((result) => {
      if (alive) setUrl(result);
    });
    return () => { alive = false; };
  }, [cacheKey, path, source]);
  if (!url) return <div className={className} />;
  return <img className={className} src={url} alt="" draggable={false} loading="lazy" />;
}

/**
 * Embedded tree file marker: a 12×12 square that renders the real thumbnail
 * when the file is a texture and a muted placeholder for other file kinds.
 * Loading is viewport-gated so opening a pack does not read hundreds of PNGs.
 */
function TreeFileIcon({ path, source, cacheKey, texture }: ThumbProps & { texture: boolean }): React.ReactElement {
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState<boolean>(() => thumbCache.get(cacheKey) !== null);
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
      {visible && <ThumbImage key={cacheKey} cacheKey={cacheKey} path={path} source={source} className="lh-tree-icon-img" />}
    </span>
  );
}

/**
 * Larger gallery tile thumbnail. Reuses the shared blob-URL cache and only
 * starts reading the file once the tile approaches the sidebar viewport.
 */
function LazyGalleryThumb({ path, source, cacheKey }: ThumbProps): React.ReactElement {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = boxRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '120px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="lh-gallery-thumb-box" ref={boxRef}>
      {visible && <ThumbImage key={cacheKey} cacheKey={cacheKey} path={path} source={source} className="lh-gallery-thumb" />}
    </div>
  );
}

const PROGRESS_LABEL: Record<ProgressState, string> = {
  todo: '未开始',
  modified: '绘制中',
  finished: '已完成',
  vanilla: '沿用原版',
};

type FilterState = 'all' | ProgressState;
type TreeView = 'list' | 'gallery';

const FILTER_LABEL: Record<FilterState, string> = {
  all: '全部',
  todo: '未开始',
  modified: '绘制中',
  finished: '已完成',
  vanilla: '沿用',
};

const VIEW_STORAGE_KEY = 'lh.projectTree.view';

/** Shared empty multi-selection; reusing it lets React bail out of no-op clears. */
const EMPTY_SELECTION: RangeSelectionState = { selected: [], anchor: null };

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

export function ProjectTree(props: ProjectTreeProps): React.ReactElement {
  const root = useProjectStore(s => s.info?.filePath);
  return <ProjectTreeContents key={root} {...props} />;
}

function ProjectTreeContents({ embedded = false }: ProjectTreeProps): React.ReactElement {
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
  const [expansion, setExpansion] = useState<Partial<Record<FileView, Set<string>>>>({});
  const fileMenu = useFileMenu(activePath);
  const [refMenu, setRefMenu] = useState<{
    x: number;
    y: number;
    path: string;
    isDir: boolean;
  } | null>(null);

  const [view, setView] = useState<TreeView>(() => info?.config.uiState?.treeView ?? readStoredView());
  const [collapsedDirs, setCollapsedDirs] = useState(() => new Set(info?.config.uiState?.collapsedGalleryDirs ?? []));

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
    if (isBedrock || !isProject || !bedrockView || !versions || info?.partialIndex) return undefined;
    const map = new Map<string, string>();
    for (const file of info?.files ?? []) {
      const mapped = mapExportPath(file.path, { edition: 'bedrock', versionId: bedrockTarget, versions });
      if (mapped.dropped) continue;
      map.set(file.path, mapped.path);
    }
    return map;
  }, [isBedrock, isProject, bedrockView, versions, info?.files, info?.partialIndex, bedrockTarget]);

  const progress = info?.config.progress ?? EMPTY_PROGRESS;
  const pendingIndex = Boolean(info?.partialIndex);
  const term = query.trim().toLowerCase();
  const atlas = useAtlas(!pendingIndex && Boolean(term));
  const filterProgress = isProject && filter !== 'all' ? progress : null;
  const visibleFiles = useMemo(() => {
    if (pendingIndex) return [];
    const source = isProject ? info?.files ?? [] : referenceFiles;
    if (!term && !filterProgress && !bedrockPaths) return source;
    return source.filter((file) => {
      if (term && !(atlas.get(file.path)?.search ?? file.path.toLowerCase()).includes(term)) return false;
      if (filterProgress && (filterProgress[file.path]?.state ?? 'todo') !== filter) return false;
      if (bedrockPaths && !bedrockPaths.has(file.path)) return false;
      return true;
    });
  }, [pendingIndex, info?.files, referenceFiles, isProject, term, filter, filterProgress, bedrockPaths, atlas]);

  const projectDirectories = useMemo(
    () =>
      isProject && !bedrockPaths && filter === 'all' && !query.trim() ? info?.directories ?? [] : [],
    [isProject, bedrockPaths, filter, query, info?.directories],
  );

  const tree = useMemo(
    () => view === 'list' && !pendingIndex ? buildTree(visibleFiles, bedrockPaths, projectDirectories) : buildTree([]),
    [view, pendingIndex, visibleFiles, bedrockPaths, projectDirectories],
  );

  // Do not commit expansion defaults from the temporary startup index.
  const expanded = useMemo(() => {
    const changed = expansion[fileView];
    if (changed) return changed;
    const saved = info?.config.uiState;
    if (saved?.expandedInitialized) {
      return new Set(isProject ? saved.expandedProject : saved.expandedReference);
    }
    const result = new Set<string>();
    const maxDepth = embedded && visibleFiles.length <= 1200 ? 5 : 3;
    function visit(node: TreeNode, depth: number) {
      if (depth >= maxDepth) return;
      for (const child of node.children) {
        if (!child.dir) break; // Directories are sorted before files.
        result.add(child.path);
        visit(child, depth + 1);
      }
    }
    if (!pendingIndex) visit(tree, 0);
    return result;
  }, [expansion, fileView, info?.config.uiState?.expandedInitialized, info?.config.uiState?.expandedProject,
    info?.config.uiState?.expandedReference, isProject, embedded, visibleFiles.length, tree, pendingIndex]);

  /** Overlays only describe the project pack; the reference tab has no overlays. */
  const overlays = isProject ? info?.overlays : null;

  const galleryEntries = useMemo(
    () => view === 'gallery' ? collectTextureEntries(visibleFiles, bedrockPaths) : [],
    [view, visibleFiles, bedrockPaths],
  );

  const galleryGroups = useMemo(() => view === 'gallery' ? groupTextureEntries(galleryEntries, overlays) : [], [view, galleryEntries, overlays]);

  /**
   * Multi-selection order = the exact order rows are rendered in the current
   * view: the expanded-tree DFS for the list, or the directory-grouped tile
   * order for the gallery (collapsed groups are skipped). Hidden rows are never
   * part of a Shift range.
   */
  const list = useMemo(() => collectTreeRows(tree, expanded), [tree, expanded]);
  const galleryVisiblePaths = useMemo(
    () =>
      galleryGroups.flatMap((group) =>
        collapsedDirs.has(group.dir) ? [] : group.items.map((item) => item.path),
      ),
    [galleryGroups, collapsedDirs],
  );
  const visibleOrder = view === 'gallery' ? galleryVisiblePaths : list.paths;

  // Filter / search / fold / view changes: keep only rows that are still visible.
  useEffect(() => {
    if (!pendingIndex) setSelection(previous => previous.selected.length || previous.anchor ?
      pruneRangeSelection(visibleOrder, previous) : previous);
  }, [visibleOrder, pendingIndex]);

  // Switching project ↔ reference, list ↔ gallery (or opening another pack)
  // drops the multi-selection: the two views have different row orders.
  useEffect(() => {
    setSelection(EMPTY_SELECTION);
  }, [fileView, view, info?.filePath]);

  /**
   * Gallery-only selection: blank-space marquee and Ctrl/Cmd+A. List mode keeps
   * its own click/range behavior (`selectPath`) and disables this hook.
   */
  const clearSelection = (): void => setSelection(EMPTY_SELECTION);
  const selectAllGallery = (): void => setSelection(selectAllGridSelection(galleryVisiblePaths));
  const { rect: galleryMarqueeRect } = useGridMarquee({
    surfaceSelector: '.lh-gallery',
    itemSelector: '.lh-gallery-tile',
    orderIds: galleryVisiblePaths,
    getSelectedIds: () => selection.selected,
    onChange: (nextSelected, info) => {
      setSelection(previous => {
        const first = nextSelected[0] ?? null;
        // Additive marquees keep a still-selected anchor; other gestures anchor
        // at the first selected tile (or null when nothing is selected).
        const keepAnchor =
          info.additive && previous.anchor !== null && nextSelected.includes(previous.anchor);
        const anchor = keepAnchor ? previous.anchor : first;
        if (
          previous.anchor === anchor &&
          previous.selected.length === nextSelected.length &&
          previous.selected.every((id, index) => id === nextSelected[index])
        ) {
          return previous;
        }
        return { selected: nextSelected, anchor };
      });
    },
    onBlankClick: clearSelection,
    onSelectAll: selectAllGallery,
    disabled: view !== 'gallery',
  });

  // The "Bedrock export path" preview maps Java pack paths; it is meaningless
  // (and would hide every file) inside a native Bedrock project.
  useEffect(() => {
    if (isBedrock) setBedrockView(false);
  }, [isBedrock]);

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
    if (pendingIndex) return;
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setExpansion(old => ({ ...old, [fileView]: next }));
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
    const result: Record<ProgressState, number> = { todo: 0, finished: 0, modified: 0, vanilla: 0 };
    if (!embedded && !pendingIndex) {
      for (const file of info?.files ?? []) result[progress[file.path]?.state ?? 'todo'] += 1;
    }
    return result;
  }, [embedded, pendingIndex, info?.files, progress]);

  // Geometry per design image 1: 14px indent steps, files sit exactly at their
  // parent folder's indent (icon takes the twisty slot) in embedded mode.
  const rowBase = embedded ? 12 : 4;
  const indentPerLevel = embedded ? 14 : 12;
  const fileRowPadding = (depth: number): number =>
    rowBase + depth * indentPerLevel + (embedded ? 0 : 12);

  const thumbKey = (path: string, hash?: string) => treeThumbnailKey(
    info?.filePath ?? '', fileView, path, isProject ? hash ?? '' : (info?.reference?.importedAt ?? '') + ':' + (hash ?? ''),
  );
  const renderRow = ({ node: child, depth }: TreeRow): React.ReactNode => {
    if (child.dir) {
      const open = expanded.has(child.path);
      const overlay = depth === 0 ? findOverlayForPath(child.path, overlays) : null;
      const count = child.count;
      return (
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
        </div>
      );
    } else if (child.file) {
      const file = child.file;
      const state = progress[file.path]?.state ?? 'todo';
      const isActive = activePath === file.path;
      const isSelected = isActive || selectedPathSet.has(file.path);
      const isTexture = /\.png$/i.test(file.path);
      // Only project assets are draggable: reference paths do not exist inside
      // the project, so dropping them into the canvas/model panel would fail.
      const dragPayload = isProject ? assetDragPayload(file.path) : null;
      return (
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
            if (consumeDragClick() || !canOpenTreePath(file.path, fileView)) return;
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
            <TreeFileIcon path={file.path} source={fileView} cacheKey={isTexture ? thumbKey(file.path, file.hash) : ''} texture={isTexture} />
          ) : (
            <>
              <span className="lh-tree-twisty" aria-hidden />
              {isTexture ? (
                <ThumbImage key={thumbKey(file.path, file.hash)} path={file.path} source={fileView} cacheKey={thumbKey(file.path, file.hash)} className="lh-tree-thumb" />
              ) : (
                <span style={{ width: 16 }} />
              )}
            </>
          )}
          <span className="lh-tree-label">{child.name}</span>
          {isProject && state !== 'todo' && (
            <span className={`lh-tree-badge ${state}`} title={PROGRESS_LABEL[state]}>
              {embedded ? (state === 'modified' ? '改' : state === 'finished' ? '完' : '原') : PROGRESS_LABEL[state]}
            </span>
          )}
          {embedded && <span className="lh-tree-size">{formatTreeFileSize(file.size)}</span>}
        </div>
      );
    }
    return null;
  };

  const renderGallery = (): React.ReactNode => {
    if (galleryEntries.length === 0) {
      return (
        <div className="lh-empty-note">
          {!isProject
            ? referenceFiles.length === 0
              ? '尚未导入原版包'
              : '没有匹配的 PNG 贴图'
            : (info?.files.length ?? 0) === 0
              ? '项目暂无文件'
              : '没有匹配的 PNG 贴图'}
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
                    // Gallery tiles show the multi-selection, not the active editor
                    // path: clicking the sole selected tile again must un-highlight it.
                    const isSelected = selectedPathSet.has(item.path);
                    const showProgress = isProject && state !== 'todo';
                    const dragPayload = isProject ? assetDragPayload(item.path) : null;
                    const openItem = (): void => {
                      if (isProject) openPath(item.path);
                      else openReferencePath(item.path);
                    };
                    /** Open via double-click / keyboard: keep a multi-selection, otherwise select only this tile. */
                    const ensureSelected = (): void => {
                      setSelection(previous =>
                        previous.selected.includes(item.path)
                          ? previous
                          : { selected: [item.path], anchor: item.path },
                      );
                    };
                    return (
                      <div
                        key={item.path}
                        data-select-id={item.path}
                        className={`lh-gallery-tile${isSelected ? ' selected' : ''}${
                          isActive ? ' is-primary' : ''
                        }${isSelected && selectedPaths.length > 1 ? ' is-multi' : ''}${
                          isProject && state === 'vanilla' ? ' muted' : ''
                        }`}
                        aria-selected={isSelected}
                        role="button"
                        tabIndex={0}
                        title={`${item.displayPath}\n单击选择 · 双击打开 · Ctrl/Shift 多选\n${
                          isProject ? PROGRESS_LABEL[state] : '原版参考'
                        }`}
                        draggable={dragPayload !== null}
                        onDragStart={(event) => beginAssetDrag(event, dragPayload)}
                        onDragEnd={endAssetDrag}
                        onClick={(event) => {
                          if (consumeDragClick()) return;
                          // The second click of a double-click must not toggle what
                          // the first click just set (or cleared).
                          if (event.detail > 1) return;
                          const keys = {
                            shiftKey: event.shiftKey,
                            ctrlKey: event.ctrlKey,
                            metaKey: event.metaKey,
                          };
                          setSelection(previous =>
                            applyGridClickSelection(galleryVisiblePaths, previous, item.path, keys),
                          );
                        }}
                        onDoubleClick={() => {
                          if (consumeDragClick()) return;
                          if (!canOpenTreePath(item.path, fileView)) return;
                          ensureSelected();
                          openItem();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            if (!canOpenTreePath(item.path, fileView)) return;
                            ensureSelected();
                            openItem();
                          }
                        }}
                        onContextMenu={(event) => {
                          if (isProject) fileMenu.openMenu(event, item.path, false);
                          else openReferenceMenu(event, item.path, false);
                        }}
                      >
                        <LazyGalleryThumb path={item.path} source={fileView} cacheKey={thumbKey(item.path, item.hash)} />
                        {showProgress && (
                          <span className={`lh-gallery-flag ${state}`} title={PROGRESS_LABEL[state]}>
                            {state === 'modified' ? '改' : state === 'finished' ? '完' : '原'}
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
    { label: (filter === 'finished' ? '●' : '○') + ' 已完成', onClick: () => changeFilter('finished') },
          { label: `${filter === 'modified' ? '●' : '○'} 绘制中`, onClick: () => changeFilter('modified') },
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
              title="搜索名称、拼音、路径（Ctrl+F）"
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
                placeholder="名称、拼音、ID 或路径…"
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
              placeholder="名称、拼音、ID 或路径…"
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
                绘制中 {counts.modified}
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

      {view === 'gallery' && (
        <div className="lh-gallery-top">
          <span
            className="lh-gallery-top-hint"
            title="单击选择 · 双击打开 · Ctrl/Shift 多选 · 空白处拖动框选 · Ctrl+A 全选"
          >
            已选 {selectedPaths.length} 项
          </span>
          <button
            type="button"
            className="lh-gallery-top-btn"
            title="全选当前缩略图（Ctrl+A）"
            disabled={galleryVisiblePaths.length === 0}
            onClick={selectAllGallery}
          >
            全选
          </button>
        </div>
      )}

      <ProjectTreeBody
        project={info?.filePath}
        scope={['@tree', fileView, view, embedded, Boolean(bedrockPaths)].join('/')}
        ready={!pendingIndex && (visibleFiles.length > 0 || projectDirectories.length > 0)}
        filtered={Boolean(term || filterProgress)}
        embedded={embedded}
        gallery={view === 'gallery'}
        selected={selectedPaths.length}
        rows={list.rows}
        renderRow={renderRow}
        onClick={handleBodyClick}
      >
        {pendingIndex ? <div className="lh-empty-note">正在整理文件目录…</div> : view === 'gallery' ? (
          renderGallery()
        ) : visibleFiles.length === 0 && projectDirectories.length === 0 ? (
          <div className="lh-empty-note">
            {!isProject
              ? '尚未导入原版包'
              : info?.files.length === 0
                ? '项目暂无文件'
                : '没有匹配的文件'}
          </div>
        ) : null}
      </ProjectTreeBody>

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

      <GridMarqueeOverlay rect={galleryMarqueeRect} />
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
