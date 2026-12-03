import { useState } from 'react';
import { useTextureEditorStore, type EditorTool } from '../state/editorStore';
import { reloadTextureFromDisk, saveTexture } from '../state/loadSave';
import { useUiStore } from '../../../store/uiStore';

const TOOLS: Array<{ id: EditorTool; label: string; icon: string; key: string }> = [
  { id: 'pencil', label: '铅笔', icon: '✎', key: 'B' },
  { id: 'eraser', label: '橡皮', icon: '⌫', key: 'E' },
  { id: 'fill', label: '填充', icon: '▩', key: 'G' },
  { id: 'picker', label: '取色', icon: '◉', key: 'I' },
  { id: 'line', label: '直线', icon: '╱', key: 'L' },
  { id: 'rect', label: '矩形', icon: '▭', key: 'R' },
  { id: 'move', label: '移动', icon: '✥', key: 'V' },
];

export function EditorToolbar(): React.ReactElement {
  const doc = useTextureEditorStore((s) => s.doc);
  const dirty = useTextureEditorStore((s) => s.doc?.dirty ?? false);
  const historyInfo = useTextureEditorStore((s) => s.historyInfo);
  const brushSize = useTextureEditorStore((s) => s.brushSize);
  const symmetry = useTextureEditorStore((s) => s.symmetry);
  const rectFilled = useTextureEditorStore((s) => s.rectFilled);
  const moveTarget = useTextureEditorStore((s) => s.moveTarget);
  const grid = useTextureEditorStore((s) => s.grid);
  const magnifier = useTextureEditorStore((s) => s.magnifier);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const referenceReady = useTextureEditorStore((s) => s.referenceState === 'ready');
  const activeTool = useUiStore((s) => s.activeTool);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const notify = useUiStore((s) => s.notify);
  const [saving, setSaving] = useState(false);

  const state = useTextureEditorStore.getState;
  const zoomBy = (factor: number): void => state().setZoom(state().zoom * factor);

  const handleSave = async (): Promise<void> => {
    if (!doc || saving) return;
    setSaving(true);
    try {
      await saveTexture();
    } finally {
      setSaving(false);
    }
  };

  const handleReload = async (): Promise<void> => {
    if (!doc) return;
    if (doc.dirty && !window.confirm('放弃当前未保存的修改并重新读取磁盘上的贴图？')) return;
    await reloadTextureFromDisk();
    notify('info', '已重新读取磁盘贴图', doc.path);
  };

  return (
    <div className="lh-tex-toolbar">
      <div className="lh-tex-toolbar-row">
        <div className="lh-tex-file" title={doc?.path ?? ''}>
          <span className={`lh-tex-dirty-dot ${dirty ? 'on' : ''}`} />
          <span className="lh-mono">{doc?.path ?? ''}</span>
        </div>
        <button className="lh-btn sm primary" onClick={() => void handleSave()} disabled={!doc || saving}>
          {saving ? '写入中…' : '写回项目'}
        </button>
        <button className="lh-btn sm ghost" onClick={() => void handleReload()} disabled={!doc} title="丢弃修改并重新读取磁盘">
          还原磁盘
        </button>
        <div className="lh-toolbar-spacer" />
        <span className="lh-hint" title="对照读取状态">
          {referenceState === 'ready'
            ? '原版对照可用'
            : referenceState === 'loading'
              ? '原版读取中…'
              : referenceState === 'unavailable'
                ? '原版不可读'
                : '无原版对照'}
        </span>
      </div>

      <div className="lh-tex-toolbar-row">
        <div className="lh-tex-group">
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              className={`lh-btn sm lh-tex-tool ${activeTool === tool.id ? 'active' : ''}`}
              title={`${tool.label} (${tool.key})`}
              onClick={() => setActiveTool(tool.id)}
            >
              <span className="lh-tex-tool-icon">{tool.icon}</span>
              {tool.label}
            </button>
          ))}
        </div>

        <div className="lh-tex-group">
          <button
            className="lh-btn sm icon"
            title={`撤销${historyInfo.undoLabel ? `：${historyInfo.undoLabel}` : ''} (Ctrl+Z)`}
            disabled={!historyInfo.canUndo}
            onClick={() => state().undo()}
          >
            ↶
          </button>
          <button
            className="lh-btn sm icon"
            title={`重做${historyInfo.redoLabel ? `：${historyInfo.redoLabel}` : ''} (Ctrl+Shift+Z)`}
            disabled={!historyInfo.canRedo}
            onClick={() => state().redo()}
          >
            ↷
          </button>
        </div>

        <div className="lh-tex-group">
          <span className="lh-tex-label">笔刷</span>
          <div className="lh-seg">
            {([1, 2, 4] as const).map((size) => (
              <button
                key={size}
                className={brushSize === size ? 'active' : ''}
                onClick={() => state().setBrushSize(size)}
                title={`${size}px 笔刷（[ / ] 调整）`}
              >
                {size}px
              </button>
            ))}
          </div>
        </div>

        <div className="lh-tex-group">
          <span className="lh-tex-label">对称</span>
          <select
            className="lh-select lh-tex-select"
            value={symmetry}
            onChange={(event) => state().setSymmetry(event.target.value as typeof symmetry)}
            title="绘制时同时镜像落点"
          >
            <option value="off">关闭</option>
            <option value="horizontal">水平（左右）</option>
            <option value="vertical">垂直（上下）</option>
            <option value="quad">四向</option>
          </select>
        </div>

        {activeTool === 'rect' ? (
          <div className="lh-tex-group">
            <label className="lh-check-row" title="左键为描边，右键始终为填充">
              <input
                type="checkbox"
                checked={rectFilled}
                onChange={(event) => state().setRectFilled(event.target.checked)}
              />
              填充矩形
            </label>
            <span className="lh-hint">右键=填充</span>
          </div>
        ) : null}

        {activeTool === 'move' ? (
          <div className="lh-tex-group">
            <span className="lh-tex-label">移动范围</span>
            <select
              className="lh-select lh-tex-select"
              value={moveTarget}
              onChange={(event) => state().setMoveTarget(event.target.value as 'all' | 'active')}
              title="拖拽移动的像素范围"
            >
              <option value="all">整幅（所有图层）</option>
              <option value="active">仅当前图层</option>
            </select>
          </div>
        ) : null}

        <div className="lh-tex-group">
          <button
            className={`lh-btn sm ${grid ? 'active' : ''}`}
            onClick={() => state().setGrid(!grid)}
            title="像素网格"
          >
            网格
          </button>
          <button
            className={`lh-btn sm ${magnifier ? 'active' : ''}`}
            onClick={() => state().setMagnifier(!magnifier)}
            title="放大镜 (M)"
          >
            放大镜
          </button>
        </div>

        <div className="lh-tex-group">
          <button className="lh-btn sm icon" title="缩小 (-)" onClick={() => zoomBy(1 / 1.2)}>
            −
          </button>
          <button
            className="lh-btn sm lh-mono lh-tex-zoom"
            title="适应窗口 (F)"
            onClick={() => state().requestFit()}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button className="lh-btn sm icon" title="放大 (+)" onClick={() => zoomBy(1.2)}>
            +
          </button>
          <button className="lh-btn sm" title="适应窗口 (F)" onClick={() => state().requestFit()}>
            适应
          </button>
        </div>
      </div>

      {referenceReady ? (
        <div className="lh-tex-toolbar-row lh-tex-compare-row">
          <span className="lh-tex-label">对照</span>
          <div className="lh-seg">
            <button
              className={compareMode === 'side-by-side' ? 'active' : ''}
              onClick={() => state().setCompareMode('side-by-side')}
              title="并排显示原版"
            >
              并排
            </button>
            <button
              className={compareMode === 'overlay' ? 'active' : ''}
              onClick={() => state().setCompareMode('overlay')}
              title="半透明叠加原版"
            >
              叠加
            </button>
            <button
              className={compareMode === 'blink' ? 'active' : ''}
              onClick={() => state().setCompareMode('blink')}
              title="与原版闪烁切换"
            >
              闪烁
            </button>
          </div>
          {compareMode === 'overlay' ? (
            <label className="lh-tex-inline-field">
              <span>不透明度</span>
              <input
                type="range"
                min={5}
                max={100}
                value={Math.round(compareOpacity * 100)}
                onChange={(event) => state().setCompareOpacity(Number(event.target.value) / 100)}
              />
              <span className="lh-mono">{Math.round(compareOpacity * 100)}%</span>
            </label>
          ) : null}
          {compareMode === 'blink' ? (
            <label className="lh-tex-inline-field">
              <span>间隔</span>
              <input
                type="range"
                min={100}
                max={2000}
                step={50}
                value={blinkMs}
                onChange={(event) => state().setBlinkMs(Number(event.target.value))}
              />
              <span className="lh-mono">{blinkMs}ms</span>
            </label>
          ) : null}
          <span className="lh-toolbar-spacer" />
          <span className="lh-hint">纯视觉对照，不产生差异记录</span>
        </div>
      ) : null}
    </div>
  );
}
