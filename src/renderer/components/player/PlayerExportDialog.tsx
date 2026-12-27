import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlayerExportDefaults, PlayerExportPhase, PlayerExportProgress } from '@shared/player';
import type { JavaVersionEntry } from '@shared/types';
import { api, errorMessage } from '../../api';
import { notify } from '../../store/uiStore';
import { LaunchDialog } from '../launch/LaunchDialog';
import './playerWorkspace.css';

const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;

/** Strips Electron's `Error invoking remote method '…': Error: ` wrapper. */
function stripError(error: unknown): string {
  let message = errorMessage(error).trim();
  while (REMOTE_ERROR_PREFIX.test(message)) message = message.replace(REMOTE_ERROR_PREFIX, '').trim();
  return message || '未知错误';
}

function compactDetail(text: string, max = 300): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
}

/** Newest version first; ids break ties so the list order is stable. */
function newestFirst(a: JavaVersionEntry, b: JavaVersionEntry): number {
  if (a.order !== b.order) return b.order - a.order;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

function exportPhaseTitle(phase: PlayerExportPhase | undefined): string {
  switch (phase) {
    case 'reading':
      return '正在读取相关文件';
    case 'packing':
      return '正在压缩材质包';
    case 'writing':
      return '正在写入材质包';
    case 'done':
      return '导出完成';
    case 'canceled':
      return '已取消导出';
    default:
      return '正在整理导出内容';
  }
}

export interface PlayerExportDialogProps {
  onClose(): void;
}

/**
 * Exports the current player mix. The pack name is used both as the
 * pack.mcmeta description and as the ZIP file name; the chosen Minecraft
 * versions are merged by the backend into one compatibility format range.
 */
export function PlayerExportDialog({ onClose }: PlayerExportDialogProps): React.ReactElement {
  const [defaults, setDefaults] = useState<PlayerExportDefaults | null>(null);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set<string>());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<PlayerExportProgress | null>(null);
  const mounted = useRef(true);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusPending = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    setLoading(true);
    void api.player
      .exportDefaults()
      .then((loaded) => {
        if (cancelled) return;
        setDefaults(loaded);
        setName(loaded.packName);
        setSelected(new Set(loaded.versions));
        setError(loaded.canExport ? null : loaded.reason || '当前没有可导出的内容');
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(stripError(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, []);

  // Export progress is streamed from the main process. Keep the item list from
  // the plan event while later events report only the file counter.
  useEffect(() => {
    const unsubscribe = api.events.subscribe((event) => {
      if (event.type !== 'player:export-progress') return;
      if (!mounted.current) return;
      const incoming = event.progress;
      setProgress((previous) => {
        const items = incoming.items ?? previous?.items;
        return items ? { ...incoming, items } : incoming;
      });
    });
    return unsubscribe;
  }, []);

  // autoFocus cannot take effect while the input is disabled for the initial
  // fetch, so move focus there as soon as the export options are ready.
  useEffect(() => {
    if (!focusPending.current || loading || !defaults?.canExport) return;
    focusPending.current = false;
    nameInput.current?.focus();
  }, [loading, defaults]);

  const orderedVersions = useMemo(() => {
    if (!defaults) return [];
    return [...defaults.availableVersions].sort(newestFirst);
  }, [defaults]);

  const locked = loading || busy;
  const canExport =
    !locked &&
    defaults !== null &&
    defaults.canExport &&
    name.trim().length > 0 &&
    selected.size > 0;
  const defaultNameText = defaults?.packName || '（尚未生成）';

  function toggleVersion(id: string): void {
    if (loading || busy) return;
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVersions(): void {
    if (loading || busy || !defaults) return;
    setSelected(new Set(defaults.availableVersions.map((version) => version.id)));
  }

  function clearVersions(): void {
    if (loading || busy) return;
    setSelected(new Set<string>());
  }

  function restoreRecommended(): void {
    if (loading || busy || !defaults) return;
    setSelected(new Set(defaults.versions));
  }

  async function handleExport(): Promise<void> {
    if (loading || busy || !defaults || !defaults.canExport) return;
    const packName = name.trim();
    if (packName.length === 0 || selected.size === 0) return;
    setBusy(true);
    setError(null);
    setProgress({
      phase: 'preparing',
      message: '正在准备导出…',
      completed: 0,
      total: 0,
      percent: 0,
    });
    try {
      const result = await api.player.exportPack({ name: packName, versions: [...selected] });
      // The folder picker was cancelled: keep the dialog open without an error.
      if (result === null) return;
      if (!mounted.current) return;
      notify('success', '材质包已导出', `${result.zipFileName} · ${result.outputPath}`);
      onClose();
    } catch (err) {
      if (!mounted.current) return;
      const detail = stripError(err);
      setError(detail);
      notify('error', '导出材质包失败', compactDetail(detail));
    } finally {
      if (mounted.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  const progressItems = progress?.items ?? [];
  const progressPhase = progress?.phase;
  const progressPercent = Math.min(100, Math.max(0, progress?.percent ?? 0));
  const progressCompleted = progress?.completed ?? 0;
  const progressTotal = progress?.total ?? 0;
  const progressMessage = progress?.message ?? '正在准备导出…';

  const footer = (
    <>
      <button type="button" className="lh-btn ghost" disabled={busy} onClick={onClose}>
        取消
      </button>
      <button
        type="button"
        className="lh-btn primary"
        disabled={!canExport}
        onClick={() => void handleExport()}
      >
        {busy ? '正在导出…' : '导出'}
      </button>
    </>
  );

  return (
    <LaunchDialog
      title="导出材质包"
      width={720}
      closable={!busy}
      onClose={onClose}
      footer={footer}
    >
      {busy && (
        <section
          className="lh-player-export-progress"
          aria-label="导出进度"
          aria-busy={progressPhase !== 'done' && progressPhase !== 'canceled'}
          data-phase={progressPhase ?? 'preparing'}
        >
          <div className="lh-player-export-progress-head">
            <span className="lh-spinner" aria-hidden="true" />
            <div className="lh-player-export-progress-text">
              <strong>{exportPhaseTitle(progressPhase)}</strong>
              <span>{progressMessage}</span>
            </div>
            <span className="lh-player-export-progress-percent">{progressPercent}%</span>
          </div>
          <div
            className="lh-progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
            aria-label="文件导出进度"
          >
            <div className="lh-progress-fill" style={{ width: `${progressPercent}%` }} />
          </div>
          <div className="lh-player-export-progress-meta">
            <span>
              {progressTotal > 0
                ? `${progressCompleted} / ${progressTotal} 个文件`
                : '正在整理文件清单'}
            </span>
            {progressItems.length > 0 && <span>{progressItems.length} 个项目</span>}
          </div>
          {progress?.currentPath && (
            <div className="lh-player-export-current">
              <span>当前文件</span>
              <code title={progress.currentPath}>{progress.currentPath}</code>
            </div>
          )}
          {progressItems.length > 0 ? (
            <div className="lh-player-export-items">
              <div className="lh-player-export-items-head">
                <strong>导出项目</strong>
                <span>{progressItems.length} 项</span>
              </div>
              <ul className="lh-player-export-item-list">
                {progressItems.map((item) => {
                  const current = progress?.currentGroup === item.group;
                  return (
                    <li
                      key={item.group}
                      className={`lh-player-export-item${current ? ' is-current' : ''}`}
                      aria-current={current ? 'true' : undefined}
                      title={`${item.label} · ${item.group}`}
                    >
                      <span className="lh-player-export-item-label">{item.label || item.group}</span>
                      <span className="lh-player-export-item-pack" title={item.packName}>
                        {item.packName}
                      </span>
                      <span className="lh-player-export-item-count">{item.fileCount} 个文件</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="lh-player-export-progress-note">正在收集所选内容的全部相关文件…</p>
          )}
        </section>
      )}

      {!busy && (
        <>
          <div className="lh-player-export-field">
        <label className="lh-launch-dialog-label" htmlFor="lh-player-export-name">
          材质包名
        </label>
        <input
          id="lh-player-export-name"
          ref={nameInput}
          className="lh-launch-dialog-input"
          type="text"
          autoFocus
          maxLength={200}
          value={name}
          placeholder="例如：我的混搭材质包"
          disabled={locked}
          onChange={(event) => setName(event.target.value)}
        />
        <p className="lh-hint lh-player-export-summary">
          {`当前混搭：${defaultNameText}。此名称会写入 pack.mcmeta，并作为 ZIP 文件名。`}
        </p>
      </div>

      <section
        className="lh-player-export-versions"
        aria-labelledby="lh-player-export-versions-label"
      >
        <div className="lh-player-export-versions-head">
          <span id="lh-player-export-versions-label" className="lh-launch-dialog-label">
            兼容版本
          </span>
          <span className="lh-player-export-count">已选 {selected.size} 个</span>
        </div>
        <p className="lh-hint lh-player-export-note">
          使用 Minecraft 游戏版本号；会换算为 pack.mcmeta 的兼容格式范围。不会写入材质包版本号。
        </p>
        <p className="lh-hint lh-player-export-note">
          多选时按所选版本的最小/最大格式合并为一段兼容范围。
        </p>
        <div className="lh-player-version-actions">
          <button
            type="button"
            className="lh-btn ghost sm"
            disabled={locked || !defaults}
            onClick={selectAllVersions}
          >
            全选
          </button>
          <button
            type="button"
            className="lh-btn ghost sm"
            disabled={locked || !defaults}
            onClick={clearVersions}
          >
            清空
          </button>
          <button
            type="button"
            className="lh-btn ghost sm"
            disabled={locked || !defaults}
            onClick={restoreRecommended}
          >
            恢复推荐
          </button>
        </div>
        {loading ? (
          <p className="lh-player-export-note" role="status">
            正在读取材质包与版本信息…
          </p>
        ) : (
          <div className="lh-player-version-grid" role="group" aria-label="兼容版本选择">
            {orderedVersions.map((version) => (
              <label
                key={version.id}
                className={`lh-player-version${selected.has(version.id) ? ' is-selected' : ''}`}
                title={`${version.id} · pack_format ${version.packFormat}`}
              >
                <input
                  type="checkbox"
                  checked={selected.has(version.id)}
                  disabled={locked}
                  onChange={() => toggleVersion(version.id)}
                />
                <span>{version.id}</span>
              </label>
            ))}
            {orderedVersions.length === 0 && (
              <span className="lh-player-version-empty">没有可用的游戏版本。</span>
            )}
          </div>
        )}
      </section>

          {error && (
            <div className="lh-player-export-error" role="alert">
              {error}
            </div>
          )}
        </>
      )}
    </LaunchDialog>
  );
}
