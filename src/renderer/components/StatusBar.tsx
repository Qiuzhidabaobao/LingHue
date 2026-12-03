import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';

export function StatusBar(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const status = useUiStore((s) => s.status);

  return (
    <div className="lh-statusbar">
      <div className="lh-statusbar-item">
        <span className={`lh-status-dot ${info?.dirty ? 'warn' : ''}`} />
        <span>{info ? (info.dirty ? '已修改（实时落盘）' : '已同步') : '就绪'}</span>
      </div>
      <div className="sep" />
      <div className="lh-statusbar-item lh-statusbar-file" title={status.file ?? ''}>
        {status.file ?? (info ? '未选择文件' : '—')}
      </div>
      <div className="sep" />
      <div className="lh-statusbar-item">{status.size || '—'}</div>
      <div className="sep" />
      <div className="lh-statusbar-item">缩放 {status.zoom}</div>
      <div className="sep" />
      <div className="lh-statusbar-item lh-mono">{status.coords}</div>
      <div className="lh-toolbar-spacer" />
      <div className="lh-statusbar-item">{status.validation}</div>
      <div className="sep" />
      <div className="lh-statusbar-item">
        {info
          ? `pack_format ${info.packFormat} · ${info.files.length} 文件 · ${info.snapshotCount} 快照`
          : 'LingHue 0.1'}
      </div>
    </div>
  );
}
