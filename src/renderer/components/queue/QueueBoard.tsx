import { useEffect, useMemo, useRef, useState } from 'react';
import { QueueAdvanceActions } from './QueueAdvanceActions';
import type { ProgressState, ReferenceSourceKind } from '@shared/types';
import {
  buildDrawQueueBoardItems,
  computeQueueProgress,
  countDrawQueueBoardItems,
  displayQueueState,
  filterDrawQueueBoardItems,
  isQueueItemInFolder,
  listCompareFolders,
  normalizeCompareFolder,
  type DrawQueueStateFilter,
} from '@shared/drawQueue';
import { api, errorMessage } from '../../api';
import { displayTexturePath, normalizeDirectoryPrefix, type QueueScope } from '../../queue/buildQueue';
import { useProjectStore } from '../../store/projectStore';
import { flushDrawQueue, useQueueStore } from '../../store/queueStore';
import { useUiStore } from '../../store/uiStore';
import { openEditorForPath } from '../../utils/openFile';
import { matchesShortcut } from '../../shortcuts';
import { CustomScopeDialog } from './CustomScopeDialog';
import { ProgressTable, displayBoardPath } from './ProgressTable';
import './QueueBoard.css';

const SCOPE_OPTIONS: Array<[QueueScope, string]> = [
  ['all', '全部'],
  ['todo', '只看未完成'],
  ['directory', '指定目录'],
  ['custom', '自定义勾选'],
];

const SCOPE_LABEL: Record<QueueScope, string> = {
  all: '全部',
  todo: '只看未完成',
  directory: '指定目录',
  custom: '自定义勾选',
};

const STATE_LABEL: Record<ProgressState, string> = {
  todo: '未开始',
  modified: '已修改',
  vanilla: '沿用原版',
};

const SOURCE_LABEL: Record<ReferenceSourceKind, string> = {
  jar: '原版 jar',
  zip: '资源包 zip',
  folder: '解包文件夹',
};

/** Rendering cap for the queue list (vanilla packs can contain thousands). */
const QUEUE_LIST_LIMIT = 400;

function formatImportedAt(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function formatCreatedAt(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function folderLabel(folder: string): string {
  return folder === 'textures' ? 'textures（贴图）' : folder;
}

/** Drawing queue + three-state progress board (§4.5). */
export function QueueBoard(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const activePath = useProjectStore((s) => s.activePath);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const setProgress = useProjectStore((s) => s.setProgress);
  const importReference = useProjectStore((s) => s.importReference);
  const copyReference = useProjectStore((s) => s.copyReference);
  const reference = info?.reference ?? null;

  const notify = useUiStore((s) => s.notify);
  const requestPanel = useUiStore((s) => s.requestPanel);

  const queue = useQueueStore((s) => s.queue);
  const index = useQueueStore((s) => s.index);
  const scope = useQueueStore((s) => s.scope);
  const directory = useQueueStore((s) => s.directory);
  const customSelected = useQueueStore((s) => s.customSelected);
  const compareFolder = useQueueStore((s) => s.compareFolder);
  const visibleInTree = useQueueStore((s) => s.visibleInTree);
  const createdAt = useQueueStore((s) => s.createdAt);
  const source = useQueueStore((s) => s.source);
  const build = useQueueStore((s) => s.build);
  const openQueueItem = useQueueStore((s) => s.open);
  const next = useQueueStore((s) => s.next);
  const prev = useQueueStore((s) => s.prev);
  const skip = useQueueStore((s) => s.skip);
  const setScope = useQueueStore((s) => s.setScope);
  const setDirectory = useQueueStore((s) => s.setDirectory);
  const setCustomSelected = useQueueStore((s) => s.setCustomSelected);
  const setCompareFolder = useQueueStore((s) => s.setCompareFolder);
  const setVisibleInTree = useQueueStore((s) => s.setVisibleInTree);
  const syncIndexToActive = useQueueStore((s) => s.syncIndexToActive);

  const [stateFilter, setStateFilter] = useState<DrawQueueStateFilter>('all');
  const [query, setQuery] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [importBusy, setImportBusy] = useState<{ kind: ReferenceSourceKind; startedAt: number } | null>(null);
  const [importElapsed, setImportElapsed] = useState(0);
  const [lastImport, setLastImport] = useState<{ ok: boolean; ms: number; count: number } | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const queueListRef = useRef<HTMLDivElement>(null);

  const projectFiles = info?.files ?? [];
  const progress = info?.config.progress ?? {};

  const referencePaths = useMemo(
    () => new Set(referenceFiles.map((file) => file.path.toLowerCase())),
    [referenceFiles],
  );

  const boardItems = useMemo(
    () => buildDrawQueueBoardItems(queue, projectFiles, referenceFiles, progress),
    [queue, projectFiles, referenceFiles, progress],
  );
  const boardByPath = useMemo(() => new Map(boardItems.map((item) => [item.path, item])), [boardItems]);
  const counts = useMemo(() => countDrawQueueBoardItems(boardItems), [boardItems]);
  // "全部" is what the board can still act on: done rows are excluded so the
  // chip and the `all` filter always describe the same list.
  const activeCount = boardItems.length - counts.done;
  const summary = useMemo(
    () => computeQueueProgress(queue, projectFiles, progress),
    [queue, projectFiles, progress],
  );
  const filteredItems = useMemo(
    () => filterDrawQueueBoardItems(boardItems, stateFilter, query),
    [boardItems, stateFilter, query],
  );
  // Batch marking must not pretend to move automatically completed rows back
  // to "未开始": they stay done because the project already has the file.
  const batchTargets = useMemo(
    () => filteredItems.filter((item) => displayQueueState(item) !== 'done'),
    [filteredItems],
  );
  const skippedDoneCount = filteredItems.length - batchTargets.length;
  const folderOptions = useMemo(
    () => listCompareFolders(referenceFiles.length > 0 ? referenceFiles : projectFiles),
    [referenceFiles, projectFiles],
  );
  const directoryOptions = useMemo(() => {
    const suffix = `/${compareFolder}`.toLowerCase();
    return (info?.directories ?? [])
      .filter((dir) => dir.toLowerCase().includes(suffix) || dir.toLowerCase() === compareFolder.toLowerCase())
      .slice(0, 200);
  }, [info?.directories, compareFolder]);

  /** All reference (or project) paths under the selected comparison folder. */
  const candidatePaths = useMemo(() => {
    const files = referenceFiles.length > 0 ? referenceFiles : projectFiles;
    return files
      .map((file) => file.path)
      .filter((path) => isQueueItemInFolder(path, compareFolder))
      .slice(0, 20000);
  }, [referenceFiles, projectFiles, compareFolder]);

  const currentQueuePath = queue[index] ?? null;
  const targetPath =
    activePath && queue.includes(activePath) ? activePath : currentQueuePath ?? activePath ?? null;
  const targetInReference = Boolean(targetPath && referencePaths.has(targetPath.toLowerCase()));
  const queuePosition = queue.length === 0 ? 0 : Math.min(index + 1, queue.length);
  const visibleQueue = queue.slice(0, QUEUE_LIST_LIMIT);

  // §4.5-7: keep the queue highlight in sync with the file tree / canvas.
  useEffect(() => {
    if (activePath) syncIndexToActive();
  }, [activePath, queue, syncIndexToActive]);

  // Keep the current queue row visible while walking with next/prev.
  useEffect(() => {
    const current = queueListRef.current?.querySelector<HTMLElement>('.lh-qb-queue-item.current');
    current?.scrollIntoView({ block: 'nearest' });
  }, [index, queue.length]);

  // Import timing text (§4.5-6).
  useEffect(() => {
    if (!importBusy) {
      setImportElapsed(0);
      return;
    }
    const startedAt = importBusy.startedAt;
    setImportElapsed(0);
    const timer = window.setInterval(() => setImportElapsed((Date.now() - startedAt) / 1000), 200);
    return () => window.clearInterval(timer);
  }, [importBusy]);

  const handlePickReference = async (kind: ReferenceSourceKind): Promise<void> => {
    try {
      const sourcePath = await api.dialog.openAsset(kind);
      if (!sourcePath) return;
      const startedAt = Date.now();
      setImportBusy({ kind, startedAt });
      const ok = await importReference(kind, sourcePath);
      const count = useProjectStore.getState().info?.reference?.fileCount ?? 0;
      setLastImport({ ok, ms: Date.now() - startedAt, count });
    } catch (err) {
      notify('error', '导入原版包失败', errorMessage(err));
    } finally {
      setImportBusy(null);
    }
  };

  const handleRescanReference = async (): Promise<void> => {
    setActionBusy('rescan');
    try {
      const { refresh } = useProjectStore.getState();
      await refresh();
      const fresh = useProjectStore.getState().info?.reference ?? null;
      if (!fresh?.available) {
        notify('warning', '尚未导入原版包', '点击顶部 jar / zip / 文件夹按钮导入');
        return;
      }
      if (!fresh.readable) {
        notify('warning', '原版包已不可读，请重新导入', fresh.sourcePath ?? '');
        return;
      }
      await api.reference.listFiles();
      notify(
        'success',
        '原版包可读',
        `${fresh.sourceKind ? SOURCE_LABEL[fresh.sourceKind] : '未知来源'} · ${fresh.fileCount} 个文件 · 导入于 ${formatImportedAt(fresh.importedAt)}`,
      );
    } catch (err) {
      notify('error', '扫描原版包失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleCopyFromReference = async (): Promise<void> => {
    if (!targetPath) {
      notify('warning', '请先选择队列中的一项');
      return;
    }
    if (!reference?.available) {
      notify('warning', '尚未导入原版包', '先导入原版 jar / zip / 文件夹，再复制同路径文件');
      return;
    }
    if (!targetInReference) {
      notify('warning', '原版包中没有同路径文件', displayBoardPath(targetPath));
      return;
    }
    setActionBusy('copy');
    try {
      const result = await copyReference([targetPath], { overwrite: false });
      if (!result) return;
      if (result.copied.length === 0) {
        notify('info', '项目内已有该文件', displayBoardPath(targetPath));
      } else {
        notify('success', '已从原版新建当前文件', displayBoardPath(targetPath));
      }
      setActivePath(targetPath, 'project');
      useUiStore.getState().setFileView('project');
      openEditorForPath(targetPath);
    } catch (err) {
      notify('error', '复制原版文件失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleMarkVanilla = async (): Promise<void> => {
    if (!targetPath) {
      notify('warning', '请先选择队列中的一项');
      return;
    }
    setActionBusy('vanilla');
    try {
      await setProgress(targetPath, 'vanilla');
      notify('success', '已标记沿用原版', displayBoardPath(targetPath));
    } catch (err) {
      notify('error', '标记失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleBatch = async (state: ProgressState): Promise<void> => {
    if (batchTargets.length === 0) {
      notify(
        'warning',
        '当前筛选没有可批量标记的项目',
        skippedDoneCount > 0
          ? '「已完成」的项目内已有文件，标记为未开始后仍会显示为已完成。'
          : undefined,
      );
      return;
    }
    const label = STATE_LABEL[state];
    const skippedText =
      skippedDoneCount > 0 ? `\n已跳过 ${skippedDoneCount} 项「已完成」（项目内已有文件，无法改回未开始）。` : '';
    if (
      !window.confirm(`将当前筛选的 ${batchTargets.length} 项全部标记为「${label}」？${skippedText}`)
    ) {
      return;
    }
    setActionBusy(`batch:${state}`);
    try {
      await api.project.setProgressBulk(batchTargets.map((item) => ({ path: item.path, state })));
      await useProjectStore.getState().refresh();
      notify(
        'success',
        `已标记 ${batchTargets.length} 项`,
        `${label}${skippedDoneCount > 0 ? ` · 跳过 ${skippedDoneCount} 项已完成` : ''}`,
      );
    } catch (err) {
      notify('error', '批量标记失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleOpenCustom = (): void => {
    setScope('custom');
    if (customSelected.length === 0 && candidatePaths.length > 0) {
      setCustomSelected(candidatePaths.slice(0, 4000));
    }
    setCustomOpen(true);
  };

  const handleApplyCustom = (paths: string[]): void => {
    setCustomSelected(paths);
    setScope('custom');
    setCustomOpen(false);
  };

  const handleGenerate = async (): Promise<void> => {
    if (!info) return;
    if (scope === 'directory' && !normalizeDirectoryPrefix(directory)) {
      notify('warning', '请先输入目录前缀', '例如：assets/minecraft/textures/block/');
      return;
    }
    if (scope === 'custom' && customSelected.length === 0) {
      notify('warning', '请先在自定义勾选中选择文件');
      return;
    }
    const wasEmpty = queue.length === 0;
    const count = build(scope, directory, customSelected);
    // Generation overwrites the persisted queue (never appends).
    const saved = await flushDrawQueue();
    const state = useQueueStore.getState();
    if (!saved) {
      notify('warning', '队列已生成，但保存到项目失败', '重新打开项目后可能读取到旧队列');
    }
    if (count === 0) {
      notify(
        'warning',
        `「${folderLabel(state.compareFolder)}」范围内没有可加入队列的文件`,
        reference?.available ? '可换一个文件夹或范围再生成。' : '项目内没有对应文件；导入原版包后可按原版生成。',
      );
      return;
    }
    if (!activePath || !state.queue.includes(activePath)) {
      // Keep the board visible after generation; clicking a row (or the editor
      // toolbar) opens the matching editor. Generation itself never writes to
      // the project, so vanilla-only items are copied only when opened.
      requestPanel('queue');
    }
    notify(
      'success',
      wasEmpty ? '绘制队列已生成' : '绘制队列已重新生成',
      `${count} 项 · ${folderLabel(state.compareFolder)} · ${SCOPE_LABEL[scope]}${reference?.available ? '' : ' · 未导入原版包，仅用项目文件'}`,
    );
  };

  const handleQueueOpen = (position: number): void => {
    // Opening a queue row switches to the editor that fits the item type
    // (texture / model / json); the queue stays reachable through its tab.
    openQueueItem(position);
  };

  const handleNext = (): void => {
    next();
    requestPanel('queue');
  };

  const handlePrev = (): void => {
    prev();
    requestPanel('queue');
  };

  const handleSkip = (): void => {
    skip();
    requestPanel('queue');
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (target?.isContentEditable) return;
    if (queue.length === 0) return;
    // Bindings are resolved from the shared registry, so rebinding queue
    // navigation in Settings → 快捷键 applies here and in the texture editor.
    if (matchesShortcut(event, 'queue.prev')) {
      event.preventDefault();
      handlePrev();
    } else if (matchesShortcut(event, 'queue.next')) {
      event.preventDefault();
      handleNext();
    } else if (matchesShortcut(event, 'queue.skip')) {
      event.preventDefault();
      handleSkip();
    }
  };

  const renderReferenceSection = (): React.ReactElement => (
    <div className="lh-qb-section">
      <div className="lh-qb-section-head">
        <span className="lh-qb-section-title">原版包（队列默认对比来源）</span>
        {reference && (
          <span className={`lh-chip ${reference.readable ? 'active' : ''}`}>
            {reference.readable ? '可读' : '不可读'}
          </span>
        )}
        <div className="lh-toolbar-spacer" />
        <button
          className="lh-btn sm ghost"
          disabled={!info || actionBusy === 'rescan'}
          onClick={() => void handleRescanReference()}
          title="检查当前原版参考包是否还能读取，并重新读取文件列表。"
        >
          {actionBusy === 'rescan' ? '检查中…' : '检查原版参考包'}
        </button>
      </div>
      {reference ? (
        <div className="lh-qb-ref-summary">
          <span className="lh-hint">
            {reference.sourceKind ? SOURCE_LABEL[reference.sourceKind] : '未知来源'} · {reference.fileCount} 个文件 · 导入于{' '}
            {formatImportedAt(reference.importedAt)}
          </span>
          <div className="lh-hint lh-qb-wrap" title={reference.sourcePath ?? ''}>
            来源：{reference.sourcePath ?? '—'}
          </div>
          {!reference.readable && (
            <div className="lh-inline-error">原版包路径已不可读，请重新导入原版 jar / zip / 文件夹。</div>
          )}
        </div>
      ) : (
        <div className="lh-hint">
          尚未导入原版包：队列只能使用项目内已有文件。导入后即可按原版 <span className="lh-mono">textures</span>{' '}
          等文件夹生成队列。
        </div>
      )}
      <div className="lh-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <button
          className="lh-btn sm primary"
          disabled={!targetPath || Boolean(actionBusy)}
          onClick={() => void handleCopyFromReference()}
          title="将原版包中与当前选中项路径相同的文件复制到项目并打开编辑。已有项目文件会保留，原版中没有同路径文件时会提示。"
        >
          {actionBusy === 'copy' ? '复制中…' : '复制原版文件到项目'}
        </button>
        <button
          className="lh-btn sm ghost"
          disabled={!targetPath || Boolean(actionBusy)}
          onClick={() => void handleMarkVanilla()}
          title="将当前选中项标记为使用原版，计入队列完成进度。点击只会更新队列状态。"
        >
          标记此项使用原版
        </button>
        <span className="lh-hint">
          当前：{targetPath ? displayBoardPath(targetPath) : '未选择'}
          {targetPath && reference ? (targetInReference ? ' · 原版包内有同路径文件' : ' · 原版包内无同路径文件') : ''}
        </span>
      </div>
      {targetPath && <QueueAdvanceActions path={targetPath} />}
    </div>
  );

  return (
    <div className="lh-panel lh-qb" tabIndex={0} onKeyDown={handleKeyDown}>
      <div className="lh-panel-toolbar">
        <span className="lh-hint" style={{ color: 'var(--text-dim)' }}>
          绘制队列
        </span>
        <span className="lh-qb-counter">{queue.length > 0 ? `${queuePosition} / ${queue.length}` : '—'}</span>
        <span className="lh-qb-visibility" title="队列存在时，在文件树顶部显示「绘制进度 NN%」">
          <input
            type="checkbox"
            checked={visibleInTree}
            disabled={queue.length === 0}
            onChange={(event) => setVisibleInTree(event.target.checked)}
          />
          文件树进度行
        </span>
        <div className="lh-toolbar-spacer" />
        <span className="lh-hint">导入原版</span>
        {(['jar', 'zip', 'folder'] as const).map((kind) => (
          <button
            key={kind}
            className="lh-btn sm ghost lh-qb-import-btn"
            disabled={!info || Boolean(importBusy)}
            onClick={() => void handlePickReference(kind)}
            title={`导入${SOURCE_LABEL[kind]}`}
          >
            {kind === 'jar' ? 'jar' : kind === 'zip' ? 'zip' : '文件夹'}
          </button>
        ))}
        {importBusy && (
          <span className="lh-hint">
            正在索引{SOURCE_LABEL[importBusy.kind]}… {importElapsed.toFixed(1)}s
          </span>
        )}
        {!importBusy && lastImport && (
          <span className="lh-hint" title="本次会话最近一次导入耗时">
            {lastImport.ok
              ? `上次导入 ${lastImport.ms} ms · ${lastImport.count} 个文件`
              : `上次导入失败（${lastImport.ms} ms）`}
          </span>
        )}
      </div>

      <div className="lh-panel-body lh-qb-body">
        {!info ? (
          <div className="lh-panel-empty">
            <div style={{ fontSize: 28, opacity: 0.4 }}>☰</div>
            <div>尚未打开项目</div>
            <div className="lh-hint">打开或新建项目后，可在这里选择范围、生成依次绘制队列，并用三态看板跟踪进度。</div>
          </div>
        ) : (
          <>
            <div className="lh-qb-section">
              <div className="lh-qb-section-head">
                <span className="lh-qb-section-title">1. 队列来源与范围</span>
                <span className="lh-hint">{compareFolderHint(compareFolder, reference?.available ?? false)}</span>
                <div className="lh-toolbar-spacer" />
                <button className="lh-btn sm primary" onClick={() => void handleGenerate()}>
                  {queue.length > 0 ? '重新生成队列' : '生成队列'}
                </button>
              </div>
              <div className="lh-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <label className="lh-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  对比文件夹
                  <select
                    className="lh-select lh-qb-folder"
                    value={normalizeCompareFolder(compareFolder)}
                    onChange={(event) => setCompareFolder(event.target.value)}
                    title="从原版包已有文件夹中选择；默认 textures 只取 PNG 贴图"
                  >
                    {!folderOptions.includes(normalizeCompareFolder(compareFolder)) && (
                      <option value={normalizeCompareFolder(compareFolder)}>{compareFolder}</option>
                    )}
                    {folderOptions.map((folder) => (
                      <option key={folder} value={folder}>
                        {folderLabel(folder)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="lh-seg">
                  {SCOPE_OPTIONS.map(([value, label]) => (
                    <button
                      key={value}
                      className={scope === value ? 'active' : ''}
                      onClick={() => {
                        if (value === 'custom') handleOpenCustom();
                        else setScope(value);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {scope === 'custom' && (
                  <button className="lh-btn sm ghost" onClick={handleOpenCustom}>
                    编辑勾选（{customSelected.length}）
                  </button>
                )}
              </div>
              {scope === 'directory' && (
                <input
                  className="lh-qb-directory-input"
                  list="lh-qb-directory-options"
                  placeholder="assets/minecraft/textures/block/"
                  value={directory}
                  onChange={(event) => setDirectory(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleGenerate();
                  }}
                />
              )}
              <datalist id="lh-qb-directory-options">
                {directoryOptions.map((option) => (
                  <option key={option} value={`${option}/`} />
                ))}
              </datalist>
              <div className="lh-hint">
                {reference?.available
                  ? `默认使用已导入的原版包作为对比来源：从「${compareFolder}」中取文件；项目中已有同路径文件的项会直接算作已完成。`
                  : '尚未导入原版包：队列只能用项目内文件生成；导入原版后可生成包含缺失贴图的队列。'}
              </div>
              {scope === 'todo' && (
                <div className="lh-hint">只包含尚未完成的项（未标记且项目中不存在）；已修改 / 沿用原版 / 项目已有会被排除。</div>
              )}
              {scope === 'directory' && (
                <div className="lh-hint">按路径前缀匹配（自动补成以 / 结尾）；可从下拉建议选择目录。</div>
              )}
            </div>

            <div className="lh-qb-section">
              <div className="lh-qb-section-head">
                <span className="lh-qb-section-title">2. 依次绘制</span>
                <span className="lh-qb-counter">{queue.length > 0 ? `${queuePosition} / ${queue.length}` : '未生成'}</span>
                <div className="lh-toolbar-spacer" />
                <button className="lh-btn sm" disabled={queue.length === 0} onClick={handlePrev} title="上一项（←）">
                  ◀ 上一项
                </button>
                <button className="lh-btn sm" disabled={queue.length === 0} onClick={handleNext} title="下一项（→）">
                  下一项 ▶
                </button>
                <button className="lh-btn sm ghost" disabled={queue.length === 0} onClick={handleSkip} title="跳过（S，不改变进度）">
                  跳过
                </button>
              </div>
              <div className="lh-qb-current">
                <span className="lh-hint">当前</span>
                <span className="lh-mono" title={currentQueuePath ?? ''}>
                  {currentQueuePath ? displayTexturePath(currentQueuePath) : '—'}
                </span>
              </div>
              <div className="lh-qb-meta">
                <span>生成于：{formatCreatedAt(createdAt)}</span>
                <span>来源：{source?.kind === 'reference' ? '原版包' : '项目文件'}</span>
                <span>文件夹：{compareFolder}</span>
                {source?.referencePath && (
                  <span className="lh-qb-wrap" title={source.referencePath}>
                    参考包：{source.referencePath}
                  </span>
                )}
              </div>
              <div className="lh-qb-queue-list" ref={queueListRef}>
                {queue.length === 0 ? (
                  <div className="lh-empty-note">选择上方来源与范围后点击「生成队列」；生成后再次进入会保留队列与当前进度。</div>
                ) : (
                  visibleQueue.map((path, position) => {
                    const item = boardByPath.get(path);
                    const state = item?.state ?? 'todo';
                    const projectDone = Boolean(item?.completed) && state === 'todo';
                    return (
                      <button
                        key={path}
                        className={`lh-qb-queue-item ${position === index ? 'current' : ''}`}
                        onClick={() => handleQueueOpen(position)}
                        title={`${path}\n${STATE_LABEL[state]}${
                          projectDone ? '（项目内已有，计入已完成）' : ''
                        }${item && !item.inProject ? '\n项目中尚未创建（仅原版）' : ''}`}
                      >
                        <span className="lh-qb-queue-num">
                          {position + 1}/{queue.length}
                        </span>
                        <span className="lh-qb-queue-path">{displayBoardPath(path)}</span>
                        {item && !item.inProject && <span className="lh-qb-missing-flag">仅原版</span>}
                        <span
                          className={`lh-qb-dot ${projectDone ? 'completed' : state}`}
                          title={projectDone ? '项目内已有（已完成）' : STATE_LABEL[state]}
                        />
                      </button>
                    );
                  })
                )}
                {queue.length > QUEUE_LIST_LIMIT && (
                  <div className="lh-qb-queue-more">
                    仅显示前 {QUEUE_LIST_LIMIT} 项（共 {queue.length} 项）；用进度看板的搜索缩小范围。
                  </div>
                )}
              </div>
              <div className="lh-hint">快捷键：← 上一项 · → 下一项 · S 跳过（不改变进度；点击本面板后生效）。</div>
            </div>

            {renderReferenceSection()}

            <div className="lh-qb-section">
              <div className="lh-qb-section-head">
                <span className="lh-qb-section-title">3. 进度看板</span>
                <span className="lh-hint">
                  已完成 {summary.completed} / {summary.total} · {summary.percent}%
                </span>
                <div className="lh-toolbar-spacer" />
                <input
                  className="lh-qb-search"
                  placeholder="搜索队列路径…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <div className="lh-progress-track">
                <div className="lh-progress-fill" style={{ width: `${summary.percent}%` }} />
              </div>
              <div className="lh-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <div className="lh-chip-row" role="group" aria-label="按状态筛选队列">
                  <button
                    type="button"
                    className={`lh-chip ${stateFilter === 'all' ? 'active' : ''}`}
                    aria-pressed={stateFilter === 'all'}
                    onClick={() => setStateFilter('all')}
                    title="显示未开始 / 已修改 / 沿用原版，不含自动完成的「已完成」项"
                  >
                    全部 {activeCount}
                  </button>
                  <button
                    type="button"
                    className={`lh-chip ${stateFilter === 'todo' ? 'active' : ''}`}
                    aria-pressed={stateFilter === 'todo'}
                    onClick={() => setStateFilter('todo')}
                    title="仅显示既未标记、项目中也不存在的项"
                  >
                    未开始 {counts.todo}
                  </button>
                  <button
                    type="button"
                    className={`lh-chip ${stateFilter === 'done' ? 'active' : ''}`}
                    aria-pressed={stateFilter === 'done'}
                    onClick={() => setStateFilter('done')}
                    title="显示项目中已有该文件的项（自动完成，未标记）"
                  >
                    已完成 {counts.done}
                  </button>
                  <button
                    type="button"
                    className={`lh-chip ${stateFilter === 'modified' ? 'active' : ''}`}
                    aria-pressed={stateFilter === 'modified'}
                    onClick={() => setStateFilter('modified')}
                    title="显示已标记为已修改的项"
                  >
                    已修改 {counts.modified}
                  </button>
                  <button
                    type="button"
                    className={`lh-chip ${stateFilter === 'vanilla' ? 'active' : ''}`}
                    aria-pressed={stateFilter === 'vanilla'}
                    onClick={() => setStateFilter('vanilla')}
                    title="显示已标记为沿用原版的项"
                  >
                    沿用原版 {counts.vanilla}
                  </button>
                </div>
                <div className="lh-toolbar-spacer" />
                <button
                  className="lh-btn sm ghost"
                  disabled={batchTargets.length === 0 || Boolean(actionBusy)}
                  onClick={() => void handleBatch('todo')}
                  title={
                    batchTargets.length === 0
                      ? '当前筛选没有可批量标记的项目'
                      : `把当前筛选的 ${batchTargets.length} 项标记为未开始${
                          skippedDoneCount > 0 ? `（跳过 ${skippedDoneCount} 项已完成）` : ''
                        }`
                  }
                >
                  全部标记未开始
                </button>
                <button
                  className="lh-btn sm ghost"
                  disabled={batchTargets.length === 0 || Boolean(actionBusy)}
                  onClick={() => void handleBatch('vanilla')}
                  title={
                    batchTargets.length === 0
                      ? '当前筛选没有可批量标记的项目'
                      : `把当前筛选的 ${batchTargets.length} 项标记为沿用原版${
                          skippedDoneCount > 0 ? `（跳过 ${skippedDoneCount} 项已完成）` : ''
                        }`
                  }
                >
                  全部标记沿用原版
                </button>
              </div>
              <div className="lh-hint">
                计数：未开始 + 已完成 + 已修改 + 沿用原版 = 队列总数；「全部」不含「已完成」。进度摘要仍按
                completed / total 计算，已修改、沿用原版与项目内已有文件都算完成。
              </div>
              <ProgressTable
                items={filteredItems}
                activePath={activePath}
                onOpen={(path) => {
                  const position = queue.indexOf(path);
                  if (position >= 0) handleQueueOpen(position);
                  else {
                    setActivePath(path);
                    openEditorForPath(path);
                  }
                }}
                onChangeState={(path, state) => void setProgress(path, state)}
              />
            </div>
          </>
        )}
      </div>

      {customOpen && (
        <CustomScopeDialog
          textures={candidatePaths}
          selected={customSelected}
          texturesOnly={compareFolder.split('/')[0] === 'textures'}
          onApply={handleApplyCustom}
          onClose={() => setCustomOpen(false)}
        />
      )}
    </div>
  );
}

/** Short description of the reference source used for generation. */
function compareFolderHint(folder: string, hasReference: boolean): string {
  if (!hasReference) return '未导入原版包 · 仅用项目文件';
  return `原版包 · ${folder === 'textures' ? '仅 PNG' : '全部文件'}`;
}
