import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProgressState, ReferenceSourceKind } from '@shared/types';
import { api, errorMessage, toBytes } from '../../api';
import {
  countProgress,
  displayTexturePath,
  filterBoardFiles,
  listTextureDirectories,
  normalizeDirectoryPrefix,
  type QueueScope,
} from '../../queue/buildQueue';
import { useProjectStore } from '../../store/projectStore';
import { useQueueStore } from '../../store/queueStore';
import { useUiStore } from '../../store/uiStore';
import { CustomScopeDialog } from './CustomScopeDialog';
import { ProgressTable } from './ProgressTable';
import './QueueBoard.css';

const SCOPE_OPTIONS: Array<[QueueScope, string]> = [
  ['all', '全部贴图'],
  ['todo', '只看未开始'],
  ['directory', '指定目录'],
  ['custom', '自定义勾选'],
];

const SCOPE_LABEL: Record<QueueScope, string> = {
  all: '全部贴图',
  todo: '只看未开始',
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

type StateFilter = 'all' | ProgressState;

function formatImportedAt(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/** Drawing queue + three-state progress board (§4.5). */
export function QueueBoard(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const activePath = useProjectStore((s) => s.activePath);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const setProgress = useProjectStore((s) => s.setProgress);
  const importReference = useProjectStore((s) => s.importReference);
  const refresh = useProjectStore((s) => s.refresh);

  const notify = useUiStore((s) => s.notify);
  const requestPanel = useUiStore((s) => s.requestPanel);

  const queue = useQueueStore((s) => s.queue);
  const index = useQueueStore((s) => s.index);
  const scope = useQueueStore((s) => s.scope);
  const directory = useQueueStore((s) => s.directory);
  const customSelected = useQueueStore((s) => s.customSelected);
  const build = useQueueStore((s) => s.build);
  const openQueueItem = useQueueStore((s) => s.open);
  const next = useQueueStore((s) => s.next);
  const prev = useQueueStore((s) => s.prev);
  const skip = useQueueStore((s) => s.skip);
  const setScope = useQueueStore((s) => s.setScope);
  const setDirectory = useQueueStore((s) => s.setDirectory);
  const setCustomSelected = useQueueStore((s) => s.setCustomSelected);
  const syncIndexToActive = useQueueStore((s) => s.syncIndexToActive);

  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [query, setQuery] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [importBusy, setImportBusy] = useState<{ kind: ReferenceSourceKind; startedAt: number } | null>(null);
  const [importElapsed, setImportElapsed] = useState(0);
  const [lastImport, setLastImport] = useState<{ ok: boolean; ms: number; count: number } | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const queueListRef = useRef<HTMLDivElement>(null);

  const textureFiles = useMemo(
    () => (info ? info.files.filter((file) => /\.png$/i.test(file.path)) : []),
    [info],
  );
  const texturePaths = useMemo(() => textureFiles.map((file) => file.path), [textureFiles]);
  const texturePathSet = useMemo(() => new Set(texturePaths), [texturePaths]);
  const progress = info?.config.progress ?? {};
  const counts = useMemo(() => countProgress(textureFiles, progress), [textureFiles, progress]);
  const total = textureFiles.length;
  const handled = counts.modified + counts.vanilla;
  const percent = total === 0 ? 0 : Math.round((handled / total) * 100);
  const filteredFiles = useMemo(
    () => filterBoardFiles(textureFiles, progress, stateFilter, query),
    [textureFiles, progress, stateFilter, query],
  );
  const directoryOptions = useMemo(() => listTextureDirectories(texturePaths), [texturePaths]);
  const referencePaths = useMemo(
    () => new Set(referenceFiles.map((file) => file.path.toLowerCase())),
    [referenceFiles],
  );
  const reference = info?.reference ?? null;
  const currentQueuePath = queue[index] ?? null;
  const activeTexturePath = activePath && texturePathSet.has(activePath) ? activePath : null;
  const targetPath = activeTexturePath ?? currentQueuePath ?? null;
  const targetIsInReference = Boolean(targetPath && referencePaths.has(targetPath.toLowerCase()));
  const queuePosition = queue.length === 0 ? 0 : Math.min(index + 1, queue.length);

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
      notify('warning', '请先选择一张贴图');
      return;
    }
    if (!reference?.available) {
      notify('warning', '尚未导入原版包', '先导入原版 jar / zip / 文件夹，再复制同路径贴图');
      return;
    }
    if (!targetIsInReference) {
      notify('warning', '原版包中没有同路径文件', displayTexturePath(targetPath));
      return;
    }
    setActionBusy('copy');
    try {
      const bytes = toBytes(await api.reference.readFile(targetPath));
      await api.project.writeFile(targetPath, bytes);
      setActivePath(targetPath);
      await setProgress(targetPath, 'modified');
      notify('success', '已复制原版贴图', displayTexturePath(targetPath));
    } catch (err) {
      notify('error', '复制原版贴图失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleMarkVanilla = async (): Promise<void> => {
    if (!targetPath) {
      notify('warning', '请先选择一张贴图');
      return;
    }
    setActionBusy('vanilla');
    try {
      await setProgress(targetPath, 'vanilla');
      notify('success', '已标记沿用原版', displayTexturePath(targetPath));
    } catch (err) {
      notify('error', '标记失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleBatch = async (state: ProgressState): Promise<void> => {
    if (filteredFiles.length === 0) {
      notify('warning', '当前筛选没有贴图');
      return;
    }
    const label = STATE_LABEL[state];
    if (!window.confirm(`将当前筛选的 ${filteredFiles.length} 项全部标记为「${label}」？`)) return;
    setActionBusy(`batch:${state}`);
    try {
      await api.project.setProgressBulk(filteredFiles.map((file) => ({ path: file.path, state })));
      await refresh();
      notify('success', `已标记 ${filteredFiles.length} 项`, label);
    } catch (err) {
      notify('error', '批量标记失败', errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const handleOpenCustom = (): void => {
    setScope('custom');
    if (customSelected.length === 0 && texturePaths.length > 0) setCustomSelected(texturePaths);
    setCustomOpen(true);
  };

  const handleApplyCustom = (paths: string[]): void => {
    setCustomSelected(paths);
    setScope('custom');
    setCustomOpen(false);
  };

  const handleGenerate = (): void => {
    if (!info) return;
    if (scope === 'directory' && !normalizeDirectoryPrefix(directory)) {
      notify('warning', '请先输入目录前缀', '例如：assets/minecraft/textures/block/');
      return;
    }
    if (scope === 'custom' && customSelected.length === 0) {
      notify('warning', '请先在自定义勾选中选择贴图');
      return;
    }
    build(scope, directory, customSelected);
    const state = useQueueStore.getState();
    if (state.queue.length === 0) {
      notify('warning', '该范围没有可绘制的贴图');
      return;
    }
    if (!activePath || !state.queue.includes(activePath)) {
      state.open(0);
      // Keep the board visible while stepping through the queue; the canvas
      // still receives the active file through setActivePath.
      requestPanel('queue');
    }
    notify('success', '绘制队列已生成', `${state.queue.length} 张 · ${SCOPE_LABEL[scope]}`);
  };

  const handleQueueOpen = (position: number): void => {
    openQueueItem(position);
    requestPanel('queue');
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
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (queue.length === 0) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      handlePrev();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      handleNext();
    } else if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      handleSkip();
    }
  };

  const renderReferenceSection = (): React.ReactElement => (
    <div className="lh-qb-section">
      <div className="lh-qb-section-head">
        <span className="lh-qb-section-title">原版包</span>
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
          title="检查原版包索引是否仍可读"
        >
          {actionBusy === 'rescan' ? '扫描中…' : '重新扫描原版'}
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
          尚未导入原版包。导入后可按同路径复制原版贴图，或用「标记沿用原版」跳过重绘。
        </div>
      )}
      <div className="lh-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <button
          className="lh-btn sm primary"
          disabled={!targetPath || Boolean(actionBusy)}
          onClick={() => void handleCopyFromReference()}
          title="把原版包中同路径的贴图字节复制到项目，并标记为已修改"
        >
          {actionBusy === 'copy' ? '复制中…' : '从原版新建当前贴图'}
        </button>
        <button
          className="lh-btn sm ghost"
          disabled={!targetPath || Boolean(actionBusy)}
          onClick={() => void handleMarkVanilla()}
          title="标记为沿用原版，无需重绘"
        >
          标记沿用原版
        </button>
        <span className="lh-hint">
          当前：{targetPath ? displayTexturePath(targetPath) : '未选择'}
          {targetPath && reference ? (targetIsInReference ? ' · 原版包内有同路径文件' : ' · 原版包内无同路径文件') : ''}
        </span>
      </div>
    </div>
  );

  return (
    <div className="lh-panel lh-qb" tabIndex={0} onKeyDown={handleKeyDown}>
      <div className="lh-panel-toolbar">
        <span className="lh-hint" style={{ color: 'var(--text-dim)' }}>
          绘制队列
        </span>
        <span className="lh-qb-counter">{queue.length > 0 ? `${queuePosition} / ${queue.length}` : '—'}</span>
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
        ) : textureFiles.length === 0 ? (
          <>
            <div className="lh-empty-note">
              项目里还没有贴图。
              <br />
              导入原版包后，可用「从原版新建当前贴图」把原版贴图复制到项目；也可以在文件树中新建贴图后再回到队列。
            </div>
            {renderReferenceSection()}
          </>
        ) : (
          <>
            <div className="lh-qb-section">
              <div className="lh-qb-section-head">
                <span className="lh-qb-section-title">1. 绘制范围</span>
                <span className="lh-hint">共 {total} 张贴图</span>
                <div className="lh-toolbar-spacer" />
                <button className="lh-btn sm primary" onClick={handleGenerate}>
                  生成队列
                </button>
              </div>
              <div className="lh-row" style={{ flexWrap: 'wrap' }}>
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
                {scope === 'directory' && (
                  <input
                    className="lh-qb-directory-input"
                    list="lh-qb-directory-options"
                    placeholder="assets/minecraft/textures/block/"
                    value={directory}
                    onChange={(event) => setDirectory(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') handleGenerate();
                    }}
                  />
                )}
                {scope === 'custom' && (
                  <button className="lh-btn sm ghost" onClick={handleOpenCustom}>
                    编辑勾选（{customSelected.length}）
                  </button>
                )}
              </div>
              {scope === 'todo' && <div className="lh-hint">队列只包含尚未标记的贴图，已修改 / 沿用原版会被排除。</div>}
              {scope === 'directory' && (
                <div className="lh-hint">
                  按路径前缀匹配（自动补成以 / 结尾）；可直接从下拉建议选择目录，如 block / item / gui。
                </div>
              )}
              <datalist id="lh-qb-directory-options">
                {directoryOptions.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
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
              <div className="lh-qb-queue-list" ref={queueListRef}>
                {queue.length === 0 ? (
                  <div className="lh-empty-note">选择上方范围后点击「生成队列」。</div>
                ) : (
                  queue.map((path, position) => {
                    const state = progress[path]?.state ?? 'todo';
                    return (
                      <button
                        key={path}
                        className={`lh-qb-queue-item ${position === index ? 'current' : ''}`}
                        onClick={() => handleQueueOpen(position)}
                        title={`${path}\n${STATE_LABEL[state]}`}
                      >
                        <span className="lh-qb-queue-num">
                          {position + 1}/{queue.length}
                        </span>
                        <span className="lh-qb-queue-path">{displayTexturePath(path)}</span>
                        <span className={`lh-qb-dot ${state}`} title={STATE_LABEL[state]} />
                      </button>
                    );
                  })
                )}
              </div>
              <div className="lh-hint">快捷键：← 上一项 · → 下一项 · S 跳过（不改变进度；点击本面板后生效）。</div>
            </div>

            {renderReferenceSection()}

            <div className="lh-qb-section">
              <div className="lh-qb-section-head">
                <span className="lh-qb-section-title">3. 进度看板</span>
                <span className="lh-hint">
                  已处理 {handled} / {total} · {percent}%
                </span>
                <div className="lh-toolbar-spacer" />
                <input
                  className="lh-qb-search"
                  placeholder="搜索贴图路径…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <div className="lh-progress-track">
                <div className="lh-progress-fill" style={{ width: `${percent}%` }} />
              </div>
              <div className="lh-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <div className="lh-chip-row">
                  <span
                    className={`lh-chip ${stateFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setStateFilter('all')}
                  >
                    全部 {total}
                  </span>
                  <span
                    className={`lh-chip ${stateFilter === 'todo' ? 'active' : ''}`}
                    onClick={() => setStateFilter('todo')}
                  >
                    未开始 {counts.todo}
                  </span>
                  <span
                    className={`lh-chip ${stateFilter === 'modified' ? 'active' : ''}`}
                    onClick={() => setStateFilter('modified')}
                  >
                    已修改 {counts.modified}
                  </span>
                  <span
                    className={`lh-chip ${stateFilter === 'vanilla' ? 'active' : ''}`}
                    onClick={() => setStateFilter('vanilla')}
                  >
                    沿用原版 {counts.vanilla}
                  </span>
                </div>
                <div className="lh-toolbar-spacer" />
                <button
                  className="lh-btn sm ghost"
                  disabled={filteredFiles.length === 0 || Boolean(actionBusy)}
                  onClick={() => void handleBatch('todo')}
                  title={`把当前筛选的 ${filteredFiles.length} 项标记为未开始`}
                >
                  全部标记未开始
                </button>
                <button
                  className="lh-btn sm ghost"
                  disabled={filteredFiles.length === 0 || Boolean(actionBusy)}
                  onClick={() => void handleBatch('vanilla')}
                  title={`把当前筛选的 ${filteredFiles.length} 项标记为沿用原版`}
                >
                  全部标记沿用原版
                </button>
              </div>
              <ProgressTable
                files={filteredFiles}
                progress={progress}
                activePath={activePath}
                onOpen={(path) => setActivePath(path)}
                onChangeState={(path, state) => void setProgress(path, state)}
              />
            </div>
          </>
        )}
      </div>

      {customOpen && (
        <CustomScopeDialog
          textures={texturePaths}
          selected={customSelected}
          onApply={handleApplyCustom}
          onClose={() => setCustomOpen(false)}
        />
      )}
    </div>
  );
}
