import { useState } from 'react';
import { nextPackVersion } from '@shared/packVersion';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

function formatBytes(size: number): string {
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

export function SnapshotDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const snapshots = useProjectStore((s) => s.snapshots);
  const info = useProjectStore((s) => s.info);
  const createSnapshot = useProjectStore((s) => s.createSnapshot);
  const refreshSnapshots = useProjectStore((s) => s.refreshSnapshots);
  const requestPanel = useUiStore((s) => s.requestPanel);
  const notify = useUiStore((s) => s.notify);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const latest = snapshots[0] ?? null;
  const currentPackVersion = info?.config.packVersion ?? 'v1.0';
  const upcomingPackVersion = nextPackVersion(currentPackVersion);

  const handleCreate = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const meta = await createSnapshot(note.trim());
    setBusy(false);
    if (meta) onClose();
  };

  const handleDelete = async (): Promise<void> => {
    if (!latest) return;
    const confirmed =
      typeof window.confirm === 'function'
        ? window.confirm('删除当前快照？删除后增量导出的对比基准会回到原版哈希；项目文件不会被删除。')
        : true;
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.snapshot.delete(latest.id);
      await refreshSnapshots();
      const current = useProjectStore.getState().info;
      if (current) useProjectStore.setState({ info: { ...current, snapshotCount: 0 } });
      notify('info', '快照已删除');
    } catch (err) {
      notify('error', '删除快照失败', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="快照（仅保留最新）"
      width={640}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void handleCreate()}>
            {busy ? '处理中…' : latest ? '更新快照' : '创建快照'}
          </button>
        </>
      }
    >
      <div className="lh-dialog-note">
        快照是增量导出与「文件对比」的基准。为控制磁盘占用，项目
        <strong> 只保留最新一份快照</strong>：创建或更新时会用当前文件哈希清单替换旧快照，并自动回收旧内容块。
      </div>

      <div className="lh-dialog-note">
        当前材质包版本 <strong>{currentPackVersion}</strong>；创建或更新快照后自动升级为{' '}
        <strong>{upcomingPackVersion}</strong>，并同步写入 <code>pack.mcmeta</code> 的{' '}
        <code>version</code> / <code>game_version</code> 字段。
      </div>

      <div className="lh-field">
        <span>备注（可选）</span>
        <input
          autoFocus
          placeholder="例如：完成石头与木板贴图"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleCreate();
          }}
        />
        <span className="lh-hint">
          {latest
            ? '更新后将用当前项目状态覆盖现有快照；如需保留旧状态，请先导出材质包。'
            : '还没有快照。建议在导入项目或开始大改前先创建一份。'}
        </span>
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        当前快照
      </div>
      {!latest ? (
        <div className="lh-empty-note">还没有快照。</div>
      ) : (
        <div className="lh-dialog-note" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="lh-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <span className="lh-mono" style={{ color: 'var(--text)' }}>
              {latest.id}
            </span>
            <span className="lh-hint">{new Date(latest.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
            <span className="lh-toolbar-spacer" />
            <span className="lh-hint">
              {latest.fileCount} 个文件 · {formatBytes(latest.totalBytes)}
            </span>
          </div>
          <div className="lh-hint">备注：{latest.note || '—'}</div>
          <div className="lh-row" style={{ gap: 8, marginTop: 2 }}>
            <button
              className="lh-btn ghost sm"
              onClick={() => {
                onClose();
                requestPanel('diff', { snapshotId: latest.id });
              }}
            >
              与当前项目对比
            </button>
            <button className="lh-btn ghost sm" onClick={() => void refreshSnapshots()} disabled={busy}>
              刷新
            </button>
            <span className="lh-toolbar-spacer" />
            <button className="lh-btn danger sm" onClick={() => void handleDelete()} disabled={busy}>
              删除快照
            </button>
          </div>
        </div>
      )}

      <div className="lh-hint">
        快照存放于项目内 <code>.linghue/snapshots/</code>，只记录内容哈希与去重后的内容块；游戏会忽略该目录。
      </div>
    </Modal>
  );
}
