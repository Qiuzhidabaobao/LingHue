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

/**
 * Startup / manual update prompt. Offers "立即更新" (download + launch the NSIS
 * installer), "暂不更新" (ask again next launch) and "跳过此版本" (persisted).
 */
export function UpdateDialog(): React.ReactElement | null {
  const open = useUpdateStore((s) => s.open);
  const info = useUpdateStore((s) => s.info);
  const checking = useUpdateStore((s) => s.checking);
  const downloading = useUpdateStore((s) => s.downloading);
  const progress = useUpdateStore((s) => s.progress);
  const downloaded = useUpdateStore((s) => s.downloaded);
  const error = useUpdateStore((s) => s.error);
  const close = useUpdateStore((s) => s.closeDialog);
  const download = useUpdateStore((s) => s.download);
  const backgroundDownload = useUpdateStore((s) => s.backgroundDownload);
  const install = useUpdateStore((s) => s.install);
  const skip = useUpdateStore((s) => s.skip);
  const openRelease = useUpdateStore((s) => s.openRelease);

  if (!open) return null;

  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : 0;

  return (
    <Modal
      title={info ? `发现新版本 v${info.latestVersion}` : '检查更新'}
      width={680}
      onClose={close}
      footer={
        <>
          {downloaded ? (
            <>
              <button className="lh-btn ghost" onClick={close}>
                稍后
              </button>
              <button className="lh-btn primary" onClick={() => void install()}>
                安装并退出
              </button>
            </>
          ) : (
            <>
              <button className="lh-btn ghost" onClick={close}>
                暂不更新
              </button>
              <button className="lh-btn ghost" disabled={!info} onClick={() => void skip()}>
                跳过此版本
              </button>
              {info?.asset ? (
                <>
                  <button
                    className="lh-btn ghost"
                    disabled={downloading || checking}
                    onClick={() => void backgroundDownload()}
                    title="后台下载安装包，不退出当前软件；下次启动自动安装"
                  >
                    后台更新
                  </button>
                  <button className="lh-btn primary" disabled={downloading || checking} onClick={() => void download()}>
                    {downloading ? `下载中 ${percent}%` : '立即更新'}
                  </button>
                </>
              ) : (
                <button className="lh-btn primary" onClick={() => void openRelease()}>
                  打开发布页面
                </button>
              )}
            </>
          )}
        </>
      }
    >
      {!info ? (
        <div className="lh-hint">没有可用的更新信息。</div>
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

          <div className="lh-section-title" style={{ padding: 0 }}>
            更新内容
          </div>
          <div className="lh-update-notes">{info.notes ? formatNotes(info.notes) : '该版本没有提供更新说明。'}</div>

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
              <div style={{ color: 'var(--accent)', fontWeight: 600, marginBottom: 4 }}>安装包已下载完成</div>
              <div className="lh-mono" style={{ wordBreak: 'break-all' }}>
                {downloaded.filePath}
              </div>
              <div className="lh-hint" style={{ marginTop: 4 }}>
                SHA-256：{downloaded.sha256}
                {downloaded.checksumVerified ? '（已与 SHA256SUMS 核对）' : '（发布页没有校验文件）'}
              </div>
              <div className="lh-hint" style={{ marginTop: 6 }}>
                点击「安装并退出」会启动安装程序并关闭当前版本；安装完成后重新打开 LingHue 即可。
                安装包保存于用户数据目录的 <code>updates</code> 文件夹，下次启动会自动检测并安装。
              </div>
            </div>
          )}

          {error && <div className="lh-inline-error">{error}</div>}

          <div className="lh-hint">
            <button className="lh-btn ghost sm" onClick={() => void openRelease()}>
              在浏览器中打开发布页面
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
