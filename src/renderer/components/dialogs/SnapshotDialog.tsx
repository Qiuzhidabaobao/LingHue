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

  const [selectedId, setSelectedId] = useState(snapshots[0]?.id);
  const selected = snapshots.find((snapshot) => snapshot.id === selectedId) ?? snapshots[0];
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
    if (!selected) return;
    const confirmed =
      typeof window.confirm === 'function'
        ? window.confirm('删除所选快照？其他快照和项目文件会保留。')
        : true;
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.snapshot.delete(selected.id);
      await refreshSnapshots();
      notify('info', '快照已删除');
    } catch (err) {
      notify('error', '删除快照失败', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="项目快照"
      width={640}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void handleCreate()}>
            {busy ? '处理中…' : '创建快照'}
          </button>
        </>
      }
    >
      <div className="lh-dialog-note">
        每次创建都会新增一份历史快照。增量导出使用最新快照作为基准。
      </div>

      <div className="lh-dialog-note">
        当前材质包版本 <strong>{currentPackVersion}</strong>；创建快照后自动升级为{' '}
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
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        已保存的快照
      </div>
      {!selected ? (
        <div className="lh-empty-note">还没有快照。</div>
      ) : (
        <div className="lh-dialog-note" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <select className="lh-select" aria-label="已保存的快照" value={selected.id}
            disabled={busy} onChange={(event) => setSelectedId(event.target.value)}>
            {snapshots.map((snapshot) => (
              <option key={snapshot.id} value={snapshot.id}>
                {snapshot.packVersion ?? ''} · {new Date(snapshot.createdAt).toLocaleString('zh-CN')} · {snapshot.note || '无备注'}
              </option>
            ))}
          </select>
          <div className="lh-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <span className="lh-mono" style={{ color: 'var(--text)' }}>
              {selected.id}
            </span>
            <span className="lh-hint">{new Date(selected.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
            <span className="lh-toolbar-spacer" />
            <span className="lh-hint">
              {selected.fileCount} 个文件 · {formatBytes(selected.totalBytes)}
            </span>
          </div>
          <div className="lh-hint">备注：{selected.note || '—'}</div>
          <div className="lh-row" style={{ gap: 8, marginTop: 2 }}>
            <button
              className="lh-btn ghost sm"
              onClick={() => {
                onClose();
                requestPanel('diff', { snapshotId: selected.id });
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
