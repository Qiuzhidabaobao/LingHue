import { useUpdateStore } from '../../store/updateStore';
import { Modal } from '../ui/Modal';

function formatTime(value: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '—';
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

function formatNotes(notes: string): string {
  return notes
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s*/, '').replace(/^[-*]\s+/, '• '))
    .join('\n')
    .trim();
}

export function UpdateDialog(): React.ReactElement | null {
  const open = useUpdateStore((s) => s.open);
  const info = useUpdateStore((s) => s.info);
  const checking = useUpdateStore((s) => s.checking);
  const downloading = useUpdateStore((s) => s.downloading);
  const progress = useUpdateStore((s) => s.progress);
  const downloaded = useUpdateStore((s) => s.downloaded);
  const error = useUpdateStore((s) => s.error);
  const close = useUpdateStore((s) => s.closeDialog);
  const restarting = useUpdateStore((s) => s.restarting);
  const backgroundDownload = useUpdateStore((s) => s.backgroundDownload);
  const install = useUpdateStore((s) => s.install);
  const skip = useUpdateStore((s) => s.skip);
  const openRelease = useUpdateStore((s) => s.openRelease);

  if (!open) return null;

  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : 0;

  return (
    <Modal
      title={downloaded ? `v${downloaded.version} 更新已就绪` : info ? `发现新版本 v${info.latestVersion}` : '检查更新'}
      width={680}
      onClose={() => { if (!restarting) close(); }}
      footer={
        <>
          {downloaded ? (
            <>
              <button className="lh-btn ghost" disabled={restarting} onClick={close}>稍后重启</button>
              <button className="lh-btn primary" disabled={restarting} onClick={() => void install()}>
                {restarting ? '正在重启…' : '立即重启'}
              </button>
            </>
          ) : (
            <>
              <button className="lh-btn ghost" onClick={close}>{downloading ? '继续后台下载' : '关闭'}</button>
              {!downloading && info?.available && (
                <button className="lh-btn ghost" onClick={() => void skip()}>跳过此版本</button>
              )}
              {!downloading && info?.asset && info.checksumAsset && (
                <button className="lh-btn primary" disabled={checking} onClick={() => void backgroundDownload()}>后台下载更新</button>
              )}
            </>
          )}
        </>
      }
    >
      {!info ? (
        <div className="lh-hint">暂无更新信息</div>
      ) : (
        <>
          <div className="lh-dialog-note">
            <div className="lh-update-versions">
              <span className="current">当前 v{info.currentVersion}</span>
              <span className="lh-update-arrow">→</span>
              <span className="latest">v{info.latestVersion}</span>
            </div>
            <div className="lh-hint" style={{ marginTop: 6 }}>
              发布于 {formatTime(info.publishedAt)}
              {info.asset ? ` · 安装包 ${formatBytes(info.asset.size)}` : ' · 该版本没有 Windows 安装包'}
            </div>
          </div>

          {info.notes?.trim() && (
            <>
              <div className="lh-section-title" style={{ padding: 0 }}>更新内容</div>
              <div className="lh-update-notes">{formatNotes(info.notes)}</div>
            </>
          )}

          {(downloading || progress) && (
            <div className="lh-field">
              <span>{progress?.message ?? '正在下载更新…'}</span>
              <div className="lh-progress-track">
                <div className="lh-progress-fill" style={{ width: `${percent}%` }} />
              </div>
              <span className="lh-hint">
                {formatBytes(progress?.received ?? 0)}
                {progress && progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''}
              </span>
            </div>
          )}

          {downloaded && (
            <div className="lh-dialog-note">
              安装包已验证。选择「稍后重启」将在退出时安装。
            </div>
          )}

          {error && <div className="lh-inline-error">{error}</div>}

          <div className="lh-hint">
            <button className="lh-btn ghost sm" onClick={() => void openRelease()}>
              查看发布页
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
