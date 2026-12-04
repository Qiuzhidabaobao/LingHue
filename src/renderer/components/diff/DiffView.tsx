import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { DiffCounts, DiffEntry, DiffResult, SnapshotMeta } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { notify, useUiStore } from '../../store/uiStore';
import { Modal } from '../ui/Modal';
import {
  buildDiffTree,
  collectDirPaths,
  DIRECTORY_LIMIT_STEP,
  filterDiffEntries,
  flattenDiffTree,
  INITIAL_DIRECTORY_LIMIT,
  INITIAL_ROW_LIMIT,
  ROW_LIMIT_STEP,
  sizeDelta,
  sizeDescription,
  statusLabel,
  type DiffFilterState,
  type DiffRow,
  type DiffStatusFilter,
} from './diffModel';
import './diff.css';

const EMPTY_COUNTS: DiffCounts = { added: 0, modified: 0, deleted: 0, unchanged: 0 };

type ConfirmState =
  | { kind: 'restore-all' }
  | { kind: 'delete-snapshot' };

const STATUS_FILTERS: Array<{ value: DiffStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'added', label: '新增' },
  { value: 'modified', label: '修改' },
  { value: 'deleted', label: '删除' },
];

function formatDateTime(iso: string | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/**
 * Snapshot-based diff panel (§4.4).
 *
 * The browser only ever renders the expanded branches of the directory tree and
 * caps both the number of rows per directory and the total row count, so large
 * diffs (thousands of files) stay responsive without losing any functionality:
 * search/filter and "load more" reach every entry.
 */
export function DiffView({ snapshotId }: { snapshotId?: string }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const snapshots = useProjectStore((s) => s.snapshots);
  const refresh = useProjectStore((s) => s.refresh);
  const refreshSnapshots = useProjectStore((s) => s.refreshSnapshots);
  const diffSnapshotId = useUiStore((s) => s.diffSnapshotId);
  const setDiffSnapshotId = useUiStore((s) => s.setDiffSnapshotId);
  const setDialog = useUiStore((s) => s.setDialog);

  const [selected, setSelected] = useState<string | undefined>(
    () => snapshotId ?? diffSnapshotId ?? snapshots[0]?.id,
  );
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const [statusFilter, setStatusFilter] = useState<DiffStatusFilter>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [onlyUnchanged, setOnlyUnchanged] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const [limits, setLimits] = useState({ rows: INITIAL_ROW_LIMIT, perDir: INITIAL_DIRECTORY_LIMIT });
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [lastReport, setLastReport] = useState<{ format: 'csv' | 'html'; outputPath: string } | null>(null);

  const selectedMeta: SnapshotMeta | undefined = selected
    ? snapshots.find((snapshot) => snapshot.id === selected)
    : undefined;
  const counts = diff?.counts ?? EMPTY_COUNTS;
  const entries = diff?.entries ?? [];
  const changedCount = counts.added + counts.modified + counts.deleted;
  const projectPath = info?.filePath ?? null;

  // Reset transient UI state when a different project is opened.
  const projectPathRef = useRef<string | null>(projectPath);
  useEffect(() => {
    if (projectPathRef.current === projectPath) return;
    projectPathRef.current = projectPath;
    setSelected(undefined);
    setDiff(null);
    setError(null);
    setCollapsed(new Set());
    setStatusFilter('all');
    setQuery('');
    setShowUnchanged(false);
    setOnlyUnchanged(false);
    setLimits({ rows: INITIAL_ROW_LIMIT, perDir: INITIAL_DIRECTORY_LIMIT });
    setLastReport(null);
  }, [projectPath]);

  // A snapshot requested by the snapshot dialog / toolbar. Consuming it (null)
  // keeps repeated requests for the same snapshot working.
  useEffect(() => {
    if (!diffSnapshotId) return;
    setSelected(diffSnapshotId);
    setDiffSnapshotId(null);
  }, [diffSnapshotId, setDiffSnapshotId]);

  useEffect(() => {
    if (snapshotId) setSelected(snapshotId);
  }, [snapshotId]);

  // Keep the selection valid after snapshots are deleted/created. Wait for the
  // list to load before overriding a requested id.
  useEffect(() => {
    if (snapshots.length === 0) {
      if (info && info.snapshotCount === 0) setSelected(undefined);
      return;
    }
    if (!selected || !snapshots.some((snapshot) => snapshot.id === selected)) {
      setSelected(snapshots[0].id);
    }
  }, [snapshots, selected, info]);

  // Load (and reload) the diff for the selected base snapshot.
  useEffect(() => {
    if (!selected) {
      setDiff(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDiff((previous) => (previous && previous.snapshotId === selected ? previous : null));
    void api.snapshot
      .diff(selected)
      .then((result) => {
        if (!cancelled) setDiff(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(errorMessage(err));
          setDiff(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, reloadSeq]);

  // Auto-refresh when the source files change (hash signature, debounced). A
  // manual "重新对比" button provides the same action without waiting.
  const filesSignature = useMemo(
    () => (info?.files ?? []).map((file) => `${file.path}:${file.hash}`).join('\n'),
    [info?.files],
  );
  const previousSignature = useRef<string | null>(null);
  useEffect(() => {
    if (previousSignature.current === null) {
      previousSignature.current = filesSignature;
      return;
    }
    if (previousSignature.current === filesSignature) return;
    previousSignature.current = filesSignature;
    const timer = window.setTimeout(() => setReloadSeq((value) => value + 1), 350);
    return () => window.clearTimeout(timer);
  }, [filesSignature]);

  const filterState = useMemo<DiffFilterState>(
    () => ({
      status: statusFilter,
      query: deferredQuery,
      showUnchanged,
      onlyUnchanged,
    }),
    [statusFilter, deferredQuery, showUnchanged, onlyUnchanged],
  );

  const filteredEntries = useMemo(() => filterDiffEntries(entries, filterState), [entries, filterState]);
  const tree = useMemo(() => buildDiffTree(filteredEntries), [filteredEntries]);
  const allDirPaths = useMemo(() => collectDirPaths(tree), [tree]);
  const rows = useMemo(
    () => flattenDiffTree(tree, collapsed, limits.rows, limits.perDir),
    [tree, collapsed, limits],
  );

  const toggleDir = useCallback((dirPath: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  const collapseAll = (): void => setCollapsed(new Set(allDirPaths));
  const expandAll = (): void => setCollapsed(new Set());
  const revealMore = (): void =>
    setLimits((previous) => ({
      rows: previous.rows + ROW_LIMIT_STEP,
      perDir: previous.perDir + DIRECTORY_LIMIT_STEP,
    }));

  const resetFilters = (): void => {
    setStatusFilter('all');
    setQuery('');
    setShowUnchanged(false);
    setOnlyUnchanged(false);
  };

  const handleRefresh = async (): Promise<void> => {
    setActionBusy('refresh');
    try {
      await refreshSnapshots();
      setReloadSeq((value) => value + 1);
    } finally {
      setActionBusy(null);
    }
  };

  const restoreOne = async (entry: DiffEntry): Promise<void> => {
    if (!selected || actionBusy) return;
    setActionBusy(`restore:${entry.path}`);
    try {
      await api.snapshot.restoreFile(selected, entry.path);
      await refresh();
      setReloadSeq((value) => value + 1);
      notify('success', '已恢复文件', entry.path);
    } catch (err) {
      notify('error', '恢复文件失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const doRestoreAll = async (): Promise<void> => {
    if (!selected) return;
    setActionBusy('restore-all');
    try {
      await api.snapshot.restoreAll(selected);
      await refresh();
      setReloadSeq((value) => value + 1);
      setConfirm(null);
      notify('success', '已整体回滚到快照', `source 已恢复为快照 ${formatDateTime(diff?.createdAt)} 的内容`);
    } catch (err) {
      notify('error', '整体回滚失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const doDeleteSnapshot = async (): Promise<void> => {
    if (!selected) return;
    setActionBusy('delete-snapshot');
    try {
      await api.snapshot.delete(selected);
      await refreshSnapshots();
      const current = useProjectStore.getState().info;
      if (current) useProjectStore.setState({ info: { ...current, snapshotCount: 0 } });
      setConfirm(null);
      setDiff(null);
      setSelected(undefined);
      notify('success', '快照已删除', '快照引用的内容块已回收');
    } catch (err) {
      notify('error', '删除快照失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const exportDiff = async (format: 'csv' | 'html'): Promise<void> => {
    if (!selected) return;
    setActionBusy(`export-${format}`);
    try {
      const result = await api.snapshot.exportReport(selected, format);
      if (!result.written || !result.outputPath) {
        notify('info', '已取消导出');
        return;
      }
      setLastReport({ format, outputPath: result.outputPath });
      notify('success', `${format.toUpperCase()} 差异报告已导出`, `${result.outputPath}\n可在资源管理器中打开`);
    } catch (err) {
      notify('error', '导出差异报告失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const revealReport = (): void => {
    if (!lastReport) return;
    void api.shell.showItemInFolder(lastReport.outputPath).catch((err) => {
      notify('error', '无法打开资源管理器', errorMessage(err));
    });
  };

  const closeConfirm = (): void => {
    if (!actionBusy) setConfirm(null);
  };

  const renderRow = (row: DiffRow): React.ReactElement => {
    if (row.kind === 'dir') {
      return (
        <div
          key={row.key}
          className="lh-diff-row lh-diff-dir"
          style={{ paddingLeft: 8 + row.depth * 14 }}
          role="button"
          tabIndex={0}
          title={row.node.path}
          onClick={() => toggleDir(row.node.path)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggleDir(row.node.path);
            }
          }}
        >
          <span className="lh-tree-twisty">{row.open ? '▼' : '▶'}</span>
          <span className="lh-diff-folder">{row.open ? '▾' : '▸'}</span>
          <span className="lh-diff-name">{row.node.name}</span>
          <span className="lh-diff-dir-counts">
            {row.node.counts.added > 0 && <span className="added">+{row.node.counts.added}</span>}
            {row.node.counts.modified > 0 && <span className="modified">~{row.node.counts.modified}</span>}
            {row.node.counts.deleted > 0 && <span className="deleted">−{row.node.counts.deleted}</span>}
            {row.node.counts.unchanged > 0 && <span className="unchanged">={row.node.counts.unchanged}</span>}
          </span>
          <span className="lh-tree-badge">{row.node.total}</span>
        </div>
      );
    }

    if (row.kind === 'file') {
      const entry = row.node.entry;
      const canRestore = entry.status === 'modified' || entry.status === 'deleted';
      const delta = sizeDelta(entry);
      return (
        <div
          key={row.key}
          className={`lh-diff-row lh-diff-file ${entry.status}`}
          style={{ paddingLeft: 8 + row.depth * 14 }}
          title={`${entry.path}\n${statusLabel(entry.status)} · ${sizeDescription(entry)}`}
        >
          <span className="lh-tree-twisty" />
          <span className={`lh-diff-dot ${entry.status}`} />
          <span className="lh-diff-name">{row.node.name}</span>
          <span className={`lh-diff-badge ${entry.status}`}>{statusLabel(entry.status)}</span>
          <span className="lh-diff-size">{sizeDescription(entry)}</span>
          {delta && (
            <span className={`lh-diff-delta ${entry.afterSize !== undefined && entry.beforeSize !== undefined && entry.afterSize >= entry.beforeSize ? 'up' : 'down'}`}>
              {delta}
            </span>
          )}
          <span className="lh-diff-path" title={entry.path}>
            {entry.path}
          </span>
          {canRestore && (
            <button
              className="lh-btn sm ghost lh-diff-restore"
              disabled={actionBusy !== null}
              title="用快照中的内容覆盖当前文件"
              onClick={(event) => {
                event.stopPropagation();
                void restoreOne(entry);
              }}
            >
              {actionBusy === `restore:${entry.path}` ? '恢复中…' : '恢复'}
            </button>
          )}
        </div>
      );
    }

    return (
      <div
        key={row.key}
        className="lh-diff-more"
        style={{ paddingLeft: 8 + row.depth * 14 }}
        role="button"
        tabIndex={0}
        onClick={revealMore}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            revealMore();
          }
        }}
      >
        <span className="lh-tree-twisty">…</span>
        还有 {row.hidden} 项未渲染 · 点击显示更多
      </div>
    );
  };

  const renderFilters = (): React.ReactElement => (
    <div className="lh-diff-filters">
      <div className="lh-seg lh-diff-seg">
        {STATUS_FILTERS.map((item) => (
          <button
            key={item.value}
            className={statusFilter === item.value && !onlyUnchanged ? 'active' : ''}
            onClick={() => {
              setStatusFilter(item.value);
              setOnlyUnchanged(false);
              setShowUnchanged(false);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <input
        className="lh-diff-search"
        placeholder="搜索路径…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label="搜索路径"
      />
      <label className="lh-check-row">
        <input
          type="checkbox"
          checked={showUnchanged}
          onChange={(event) => {
            const checked = event.target.checked;
            setShowUnchanged(checked);
            if (checked) {
              setStatusFilter('all');
              setOnlyUnchanged(false);
            }
          }}
        />
        显示未变 ({counts.unchanged})
      </label>
      <label className="lh-check-row" title="只查看与快照相同、没有变化的文件">
        <input
          type="checkbox"
          checked={onlyUnchanged}
          onChange={(event) => setOnlyUnchanged(event.target.checked)}
        />
        只看未变
      </label>
      <button className="lh-btn sm ghost" disabled={allDirPaths.length === 0} onClick={collapseAll}>
        全部折叠
      </button>
      <button className="lh-btn sm ghost" disabled={collapsed.size === 0} onClick={expandAll}>
        全部展开
      </button>
      <span className="lh-toolbar-spacer" />
      {!showUnchanged && !onlyUnchanged && counts.unchanged > 0 && (
        <button
          className="lh-diff-link"
          onClick={() => {
            setStatusFilter('all');
            setOnlyUnchanged(false);
            setShowUnchanged(true);
          }}
        >
          未变 {counts.unchanged} 项已隐藏 · 显示
        </button>
      )}
      <span className="lh-hint">
        显示 {filteredEntries.length} / {entries.length} 项
      </span>
    </div>
  );

  const renderTree = (): React.ReactElement => (
    <div className="lh-diff-tree">
      {loading && (
        <div className="lh-diff-refreshing">
          <span className="lh-spinner" />
          正在重新计算差异…
        </div>
      )}
      {rows.length === 0 ? (
        <div className="lh-empty-note">
          {changedCount === 0 && !onlyUnchanged && !showUnchanged
            ? '与快照相比没有变化。'
            : '没有符合筛选条件的文件。'}
          <div className="lh-diff-empty-actions">
            <button className="lh-btn sm ghost" onClick={resetFilters}>
              重置筛选
            </button>
            {!showUnchanged && counts.unchanged > 0 && (
              <button
                className="lh-btn sm ghost"
                onClick={() => {
                  setStatusFilter('all');
                  setOnlyUnchanged(false);
                  setShowUnchanged(true);
                }}
              >
                显示 {counts.unchanged} 个未变文件
              </button>
            )}
          </div>
        </div>
      ) : (
        rows.map(renderRow)
      )}
    </div>
  );

  const renderConfirm = (): React.ReactElement | null => {
    if (!confirm) return null;
    const busy = actionBusy !== null;
    if (confirm.kind === 'restore-all') {
      return (
        <Modal
          title="整体回滚到快照"
          width={540}
          onClose={closeConfirm}
          footer={
            <>
              <button className="lh-btn ghost" disabled={busy} onClick={closeConfirm}>
                取消
              </button>
              <button className="lh-btn danger" disabled={busy} onClick={() => void doRestoreAll()}>
                {busy ? '回滚中…' : '确认回滚'}
              </button>
            </>
          }
        >
          <div className="lh-diff-confirm">
            <p>
              将用快照 <strong>{formatDateTime(diff?.createdAt ?? selectedMeta?.createdAt)}</strong>（
              {selectedMeta?.fileCount ?? diff?.entries.length ?? 0} 个文件）覆盖当前 <code>source</code> 目录。
            </p>
            <p className="danger-note">
              将影响 {changedCount} 个文件：新增 {counts.added} · 修改 {counts.modified} · 删除{' '}
              {counts.deleted}。当前变化会丢失。
            </p>
            <p>回滚不可撤销，建议先创建一个快照保留当前状态。</p>
          </div>
        </Modal>
      );
    }
    return (
      <Modal
        title="删除快照"
        width={520}
        onClose={closeConfirm}
        footer={
          <>
            <button className="lh-btn ghost" disabled={busy} onClick={closeConfirm}>
              取消
            </button>
            <button className="lh-btn danger" disabled={busy} onClick={() => void doDeleteSnapshot()}>
              {busy ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <div className="lh-diff-confirm">
          <p>
            确定删除快照 <strong>{formatDateTime(selectedMeta?.createdAt)}</strong>（
            {selectedMeta?.fileCount ?? 0} 个文件）吗？
          </p>
          <p>删除后会回收该快照引用的内容块；项目源文件不会被删除。</p>
          <p className="danger-note">此操作不可撤销。</p>
        </div>
      </Modal>
    );
  };

  const renderContent = (): React.ReactNode => {
    if (!info) return <div className="lh-empty-note">请先打开一个项目。</div>;
    if (snapshots.length === 0) {
      if (info.snapshotCount > 0) {
        return (
          <div className="lh-panel-empty">
            <span className="lh-spinner" />
            <div>正在读取快照列表…</div>
            <button className="lh-btn sm ghost" onClick={() => void refreshSnapshots()}>
              刷新列表
            </button>
          </div>
        );
      }
      return (
        <div className="lh-panel-empty">
          <div>还没有快照。先打一个快照，再在这里查看与当前文件的差异。</div>
          <button className="lh-btn primary" onClick={() => setDialog('snapshot', true)}>
            打一个快照
          </button>
          <div className="lh-hint">快照只记录哈希清单；项目只保留最新一份，用以计算与当前文件的差异。</div>
        </div>
      );
    }
    if (!selected) return <div className="lh-empty-note">请选择一个基准快照。</div>;
    if (error) {
      return (
        <div className="lh-panel-empty">
          <div>读取差异失败：{error}</div>
          <button className="lh-btn ghost" onClick={() => setReloadSeq((value) => value + 1)}>
            重试
          </button>
        </div>
      );
    }
    if (!diff) {
      return (
        <div className="lh-panel-empty">
          <span className="lh-spinner" />
          <div>正在计算差异…</div>
        </div>
      );
    }
    return (
      <>
        {renderFilters()}
        {renderTree()}
      </>
    );
  };

  return (
    <div className="lh-panel lh-diff">
      <div className="lh-panel-toolbar lh-diff-toolbar">
        <span className="lh-hint">对比基准</span>
        <select
          className="lh-select lh-diff-select"
          value={selected ?? ''}
          onChange={(event) => setSelected(event.target.value || undefined)}
          disabled={snapshots.length === 0 || actionBusy !== null}
          aria-label="基准快照"
        >
          {snapshots.length === 0 && <option value="">没有快照</option>}
          {snapshots.map((snapshot) => (
            <option key={snapshot.id} value={snapshot.id}>
              {formatDateTime(snapshot.createdAt)} · {snapshot.note || '无备注'} · {snapshot.fileCount} 个文件
            </option>
          ))}
        </select>
        <button
          className="lh-btn sm ghost"
          onClick={() => void handleRefresh()}
          disabled={actionBusy !== null}
          title="刷新快照列表并重新计算差异"
        >
          刷新
        </button>
        <button
          className="lh-btn sm danger"
          onClick={() => setConfirm({ kind: 'delete-snapshot' })}
          disabled={!selected || actionBusy !== null}
        >
          删除快照
        </button>
        <span className="lh-diff-toolbar-meta">
          {diff && diff.snapshotId === selected
            ? `与快照 ${formatDateTime(diff.createdAt)} 对比`
            : selectedMeta
              ? `与快照 ${formatDateTime(selectedMeta.createdAt)} 对比`
              : '选择快照作为基准'}
        </span>
        {selectedMeta && (
          <span className="lh-hint lh-diff-note">
            {selectedMeta.note || '无备注'} · {selectedMeta.fileCount} 个文件
          </span>
        )}
      </div>

      <div className="lh-panel-toolbar lh-diff-actions">
        <span className="lh-diff-summary">
          <span className="lh-diff-count added">新增 {counts.added}</span>
          <span className="lh-diff-sep">·</span>
          <span className="lh-diff-count modified">修改 {counts.modified}</span>
          <span className="lh-diff-sep">·</span>
          <span className="lh-diff-count deleted">删除 {counts.deleted}</span>
          <span className="lh-diff-sep">·</span>
          <span className="lh-diff-count unchanged">未变 {counts.unchanged}</span>
        </span>
        <span className="lh-toolbar-spacer" />
        <button
          className="lh-btn sm ghost"
          disabled={!selected || loading || actionBusy !== null}
          onClick={() => setReloadSeq((value) => value + 1)}
          title="立即重新计算与所选快照的差异"
        >
          重新对比
        </button>
        <button
          className="lh-btn sm ghost"
          disabled={!info || actionBusy !== null}
          onClick={() => setDialog('snapshot', true)}
          title="为当前 source 创建一个新快照"
        >
          新建快照
        </button>
        <button
          className="lh-btn sm ghost"
          disabled={!selected || actionBusy !== null}
          onClick={() => void exportDiff('csv')}
        >
          {actionBusy === 'export-csv' ? '导出中…' : '导出 CSV'}
        </button>
        <button
          className="lh-btn sm ghost"
          disabled={!selected || actionBusy !== null}
          onClick={() => void exportDiff('html')}
        >
          {actionBusy === 'export-html' ? '导出中…' : '导出 HTML'}
        </button>
        <button
          className="lh-btn sm danger"
          disabled={!diff || !selected || changedCount === 0 || actionBusy !== null}
          onClick={() => setConfirm({ kind: 'restore-all' })}
          title="用该快照覆盖当前全部 source 文件"
        >
          整体回滚
        </button>
      </div>

      <div className="lh-panel-body lh-diff-body">{renderContent()}</div>

      {lastReport && (
        <div className="lh-diff-footer">
          <span className="lh-hint lh-diff-report-path" title={lastReport.outputPath}>
            已导出 {lastReport.format.toUpperCase()} 报告：{lastReport.outputPath}
          </span>
          <button className="lh-btn sm ghost" onClick={revealReport}>
            在资源管理器中显示
          </button>
        </div>
      )}

      {renderConfirm()}
    </div>
  );
}
