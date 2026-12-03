import { useState } from 'react';
import { Modal } from '../ui/Modal';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

export function SnapshotDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const snapshots = useProjectStore((s) => s.snapshots);
  const createSnapshot = useProjectStore((s) => s.createSnapshot);
  const refreshSnapshots = useProjectStore((s) => s.refreshSnapshots);
  const requestPanel = useUiStore((s) => s.requestPanel);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const handleCreate = async (): Promise<void> => {
    setBusy(true);
    const meta = await createSnapshot(note.trim());
    setBusy(false);
    if (meta) onClose();
  };

  return (
    <Modal
      title="快照"
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void handleCreate()}>
            {busy ? '创建中…' : '创建快照'}
          </button>
        </>
      }
    >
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

      <div className="lh-section-title" style={{ padding: '4px 0' }}>
        已有快照（{snapshots.length}）
      </div>
      <div style={{ maxHeight: 300, overflow: 'auto' }}>
        {snapshots.length === 0 ? (
          <div className="lh-empty-note">还没有快照。快照使用内容寻址存储，只在有变化时占用空间。</div>
        ) : (
          <table className="lh-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>备注</th>
                <th>文件</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {snapshots.map((snapshot) => (
                <tr key={snapshot.id}>
                  <td className="mono">{new Date(snapshot.createdAt).toLocaleString()}</td>
                  <td>{snapshot.note || '—'}</td>
                  <td>{snapshot.fileCount}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      className="lh-btn sm ghost"
                      onClick={() => {
                        onClose();
                        requestPanel('diff', { snapshotId: snapshot.id });
                      }}
                    >
                      对比
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="lh-hint">快照只记录哈希清单，瞬间完成。</span>
        <button className="lh-btn sm ghost" onClick={() => void refreshSnapshots()}>
          刷新
        </button>
      </div>
    </Modal>
  );
}
