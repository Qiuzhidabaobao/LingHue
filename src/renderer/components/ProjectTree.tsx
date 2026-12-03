import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry, ProgressState } from '@shared/types';
import { mapExportPath } from '@shared/export/pathMap';
import { api, toBytes } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { useFileMenu } from './FileDialogs';
import {
  GALLERY_PAGE_SIZE,
  collectTextureEntries,
  fileNameOf,
  findOverlayForPath,
  galleryPageCount,
  groupTextureEntries,
  hasMoreGalleryItems,
  overlayBadgeText,
  overlayTooltip,
  sliceGalleryPage,
} from './projectTreeUtils';
import './projectTree.css';

interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  file?: FileEntry;
  originalPath?: string;
  children: TreeNode[];
}

function buildTree(files: FileEntry[], bedrockPaths?: Map<string, string>): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] };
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
      { rootMargin: '160px' },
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

const VIEW_STORAGE_KEY = 'lh.projectTree.view';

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

export function ProjectTree(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const activePath = useProjectStore((s) => s.activePath);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const versions = useProjectStore((s) => s.versions);
  const requestPanel = useUiStore((s) => s.requestPanel);

  const [tab, setTab] = useState<'project' | 'reference'>('project');
  const [bedrockView, setBedrockView] = useState(false);
  const [filter, setFilter] = useState<FilterState>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const expandedInitialised = useRef(false);
  const fileMenu = useFileMenu(activePath);

  const [view, setView] = useState<TreeView>(readStoredView);
  const [galleryPage, setGalleryPage] = useState(1);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());

  const bedrockTarget = info?.config.settings.exportTargets.find((t) => t.edition === 'bedrock')?.version ?? '1.21.0';

  const bedrockPaths = useMemo(() => {
    if (!bedrockView || !versions) return undefined;
    const map = new Map<string, string>();
    for (const file of info?.files ?? []) {
      const mapped = mapExportPath(file.path, { edition: 'bedrock', versionId: bedrockTarget, versions });
      if (mapped.dropped) continue;
      map.set(file.path, mapped.path);
    }
    return map;
  }, [bedrockView, versions, info?.files, bedrockTarget]);

  const progress = info?.config.progress ?? {};

  const visibleFiles = useMemo(() => {
    const source = tab === 'project' ? info?.files ?? [] : referenceFiles;
    return source.filter((file) => {
      if (query && !file.path.toLowerCase().includes(query.toLowerCase())) return false;
      if (tab === 'project' && filter !== 'all') {
        const state = progress[file.path]?.state ?? 'todo';
        if (state !== filter) return false;
      }
      if (bedrockPaths && !bedrockPaths.has(file.path)) return false;
      return true;
    });
  }, [info?.files, referenceFiles, tab, query, filter, progress, bedrockPaths]);

  const tree = useMemo(() => buildTree(visibleFiles, bedrockPaths), [visibleFiles, bedrockPaths]);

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
  const overlays = tab === 'project' ? info?.overlays : null;

  const galleryEntries = useMemo(
    () => collectTextureEntries(visibleFiles, bedrockPaths),
    [visibleFiles, bedrockPaths],
  );

  const totalGalleryPages = galleryPageCount(galleryEntries.length);
  const currentPage = Math.min(galleryPage, totalGalleryPages);
  const pagedEntries = useMemo(() => sliceGalleryPage(galleryEntries, currentPage), [galleryEntries, currentPage]);
  const galleryGroups = useMemo(() => groupTextureEntries(pagedEntries, overlays), [pagedEntries, overlays]);
  const hasMoreTextures = hasMoreGalleryItems(galleryEntries, currentPage);

  // Any filter/tab/view change starts the gallery from the first page again.
  useEffect(() => {
    setGalleryPage(1);
  }, [query, filter, tab, bedrockView, view, info?.filePath]);

  // Expand the first three directory levels once files arrive.
  useEffect(() => {
    if (expandedInitialised.current || visibleFiles.length === 0) return;
    expandedInitialised.current = true;
    const next = new Set<string>();
    const walk = (node: TreeNode, depth: number): void => {
      for (const child of node.children) {
        if (child.dir && depth < 3) {
          next.add(child.path);
          walk(child, depth + 1);
        }
      }
    };
    walk(tree, 0);
    setExpanded(next);
  }, [tree, visibleFiles.length]);

  const toggle = (path: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleGroup = (dir: string): void => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  };

  const changeView = (next: TreeView): void => {
    setView(next);
    setGalleryPage(1);
    storeView(next);
  };

  // Reset pagination synchronously so the gallery never flashes a stale page.
  const changeTab = (next: 'project' | 'reference'): void => {
    setTab(next);
    setGalleryPage(1);
  };

  const changeQuery = (next: string): void => {
    setQuery(next);
    setGalleryPage(1);
  };

  const changeFilter = (next: FilterState): void => {
    setFilter(next);
    setGalleryPage(1);
  };

  const changeBedrockView = (next: boolean): void => {
    setBedrockView(next);
    setGalleryPage(1);
  };

  const openPath = (path: string): void => {
    setActivePath(path);
    if (/\.png$/i.test(path)) requestPanel('texture');
    else if (/\/models\/.+\.json$/i.test(path) || /\/blockstates\/.+\.json$/i.test(path)) {
      requestPanel('model');
    }
  };

  const openFile = (file: FileEntry): void => openPath(file.path);

  const counts = useMemo(() => {
    const result: Record<ProgressState, number> = { todo: 0, modified: 0, vanilla: 0 };
    for (const file of info?.files ?? []) result[progress[file.path]?.state ?? 'todo'] += 1;
    return result;
  }, [info?.files, progress]);

  const renderNodes = (node: TreeNode, depth: number): React.ReactNode[] => {
    const rows: React.ReactNode[] = [];
    for (const child of node.children) {
      if (child.dir) {
        const open = expanded.has(child.path);
        const overlay = depth === 0 ? findOverlayForPath(child.path, overlays) : null;
        rows.push(
          <div
            key={`d:${child.path}`}
            className="lh-tree-row"
            style={{ paddingLeft: 4 + depth * 12 }}
            onClick={() => toggle(child.path)}
            onContextMenu={(event) => fileMenu.openMenu(event, child.path, true)}
            title={overlay ? `${child.path}\n${overlayTooltip(overlay)}` : child.path}
          >
            <span className="lh-tree-twisty">{open ? '▼' : '▶'}</span>
            <span style={{ color: 'var(--gold)', fontSize: 11 }}>{open ? '▾' : '▸'}</span>
            <span className="lh-tree-label">{child.name}</span>
            {overlay && (
              <span className="lh-tree-badge overlay" title={overlayTooltip(overlay)}>
                {overlayBadgeText(overlay)}
              </span>
            )}
            <span className="lh-tree-badge">{fileCounts.get(child.path) ?? 0}</span>
          </div>,
        );
        if (open) rows.push(...renderNodes(child, depth + 1));
      } else if (child.file) {
        const file = child.file;
        const state = progress[file.path]?.state ?? 'todo';
        const isActive = tab === 'project' && activePath === file.path;
        const isTexture = /\.png$/i.test(file.path);
        rows.push(
          <div
            key={`f:${file.path}`}
            className={`lh-tree-row ${isActive ? 'selected' : ''} ${state === 'vanilla' && tab === 'project' ? 'muted' : ''}`}
            style={{ paddingLeft: 4 + depth * 12 + 12 }}
            title={`${file.path}\n${tab === 'project' ? PROGRESS_LABEL[state] : '原版参考'}`}
            onClick={() => {
              if (tab === 'project') openFile(file);
              else setActivePath(file.path);
            }}
            onContextMenu={(event) => {
              if (tab === 'project') fileMenu.openMenu(event, file.path, false);
            }}
          >
            <span className="lh-tree-twisty" />
            {isTexture ? <Thumb path={file.path} source={tab === 'project' ? 'project' : 'reference'} /> : <span style={{ width: 16 }} />}
            <span className="lh-tree-label">{child.name}</span>
            {tab === 'project' && state !== 'todo' && (
              <span className={`lh-tree-badge ${state}`}>{PROGRESS_LABEL[state]}</span>
            )}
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
          {tab === 'reference'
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
                    const isActive = tab === 'project' && activePath === item.path;
                    const showProgress = tab === 'project' && state !== 'todo';
                    const activate = (): void => {
                      if (tab === 'project') openPath(item.path);
                      else setActivePath(item.path);
                    };
                    return (
                      <div
                        key={item.path}
                        className={`lh-gallery-tile${isActive ? ' selected' : ''}${
                          tab === 'project' && state === 'vanilla' ? ' muted' : ''
                        }`}
                        role="button"
                        tabIndex={0}
                        title={`${item.displayPath}\n${tab === 'project' ? PROGRESS_LABEL[state] : '原版参考'}`}
                        onClick={activate}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            activate();
                          }
                        }}
                        onContextMenu={(event) => {
                          if (tab === 'project') fileMenu.openMenu(event, item.path, false);
                        }}
                      >
                        <LazyGalleryThumb path={item.path} source={tab === 'project' ? 'project' : 'reference'} />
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
        {hasMoreTextures && (
          <button
            className="lh-btn sm ghost lh-gallery-more"
            title={`再加载 ${GALLERY_PAGE_SIZE} 张贴图`}
            onClick={() => setGalleryPage(currentPage + 1)}
          >
            加载更多（{pagedEntries.length} / {galleryEntries.length}）
          </button>
        )}
      </>
    );
  };

  return (
    <div className="lh-sidebar">
      <div className="lh-sidebar-header">
        <div className="lh-tabs">
          <button className={`lh-tab ${tab === 'project' ? 'active' : ''}`} onClick={() => changeTab('project')}>
            项目
          </button>
          <button
            className={`lh-tab ${tab === 'reference' ? 'active' : ''}`}
            onClick={() => changeTab('reference')}
            title={info?.reference ? info.reference.sourcePath ?? '' : '未导入原版包'}
          >
            原版 {referenceFiles.length > 0 ? `(${referenceFiles.length})` : ''}
          </button>
        </div>
        {tab === 'project' && (
          <label
            className="lh-hint"
            style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
            title="按导出到基岩版时的路径显示"
          >
            <input type="checkbox" checked={bedrockView} onChange={(e) => changeBedrockView(e.target.checked)} />
            基岩
          </label>
        )}
        {tab === 'project' && (
          <button
            className="lh-btn icon sm"
            title="新建文件（右键文件树也可操作）"
            onClick={() => fileMenu.openNew()}
          >
            ＋
          </button>
        )}
      </div>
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
        {tab === 'project' && (
          <div className="lh-chip-row">
            <span className={`lh-chip ${filter === 'all' ? 'active' : ''}`} onClick={() => changeFilter('all')}>
              全部 {info?.files.length ?? 0}
            </span>
            <span className={`lh-chip ${filter === 'todo' ? 'active' : ''}`} onClick={() => changeFilter('todo')}>
              未开始 {counts.todo}
            </span>
            <span className={`lh-chip ${filter === 'modified' ? 'active' : ''}`} onClick={() => changeFilter('modified')}>
              已修改 {counts.modified}
            </span>
            <span className={`lh-chip ${filter === 'vanilla' ? 'active' : ''}`} onClick={() => changeFilter('vanilla')}>
              沿用 {counts.vanilla}
            </span>
          </div>
        )}
      </div>
      <div className={`lh-sidebar-body ${view === 'gallery' ? 'lh-gallery' : 'lh-tree'}`}>
        {view === 'gallery' ? (
          renderGallery()
        ) : visibleFiles.length === 0 ? (
          <div className="lh-empty-note">
            {tab === 'reference'
              ? '尚未导入原版包。\n工具栏 → 原版对照导入后，可在这里按原版目录浏览。'
              : info?.files.length === 0
                ? '项目里还没有文件。\n用画布新建贴图，或从原版包复制贴图进来。'
                : '没有匹配的文件。'}
          </div>
        ) : (
          renderNodes(tree, 0)
        )}
      </div>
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
      {fileMenu.layer}
    </div>
  );
}
