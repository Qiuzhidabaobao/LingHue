import { useState } from 'react';
import { useTextureEditorStore, type EditorTool } from '../state/editorStore';
import { reloadTextureFromDisk, saveTexture } from '../state/loadSave';
import { useUiStore } from '../../../store/uiStore';
import { useQueueStore } from '../../../store/queueStore';
import { navigateQueue } from '../../../queue/queueNavigation';
import { BrushCustomButton, BrushPresetButtons } from './BrushSizeControl';

interface ToolEntry {
  id: EditorTool;
  label: string;
  key?: string;
  hint?: string;
}

const TOOLS: ToolEntry[] = [
  { id: 'pencil', label: '铅笔', key: 'B' },
  { id: 'eraser', label: '橡皮', key: 'E' },
  { id: 'fill', label: '填充', key: 'G' },
  { id: 'picker', label: '取色', key: 'I' },
  { id: 'line', label: '直线', key: 'L' },
  { id: 'rect', label: '矩形', key: 'R', hint: '矩形：左键描边，右键填充' },
  { id: 'ellipse', label: '圆形', key: 'O', hint: '圆形：左键描边，右键填充' },
];

/**
 * Layer-transform commands (separate rail group). Move keeps its historical
 * V shortcut; rotate / scale are drag tools without a keyboard shortcut.
 * Every command applies to all selected layers, or the primary layer when the
 * selection is a single row.
 */
const TRANSFORM_TOOLS: ToolEntry[] = [
  { id: 'move', label: '移动', key: 'V', hint: '移动选中图层：拖动整幅像素（多选时同时移动）' },
  {
    id: 'rotate',
    label: '旋转',
    hint: '旋转选中图层：拖动水平距离，默认 15° 步进；按住 Shift 为 1°',
  },
  {
    id: 'scale',
    label: '缩放',
    hint: '缩放选中图层：拖动水平/垂直距离，默认 0.1 步进；按住 Shift 为 0.01',
  },
];

function toolTitle(tool: ToolEntry): string {
  const base = tool.hint ?? tool.label;
  return tool.key ? `${base} (${tool.key})` : base;
}

function RailIcon({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const TOOL_ICONS: Record<EditorTool, React.ReactNode> = {
  pencil: (
    <>
      <path d="M4 20h4L20 8l-4-4L4 16v4Z" />
      <path d="m14 6 4 4" />
    </>
  ),
  eraser: (
    <>
      <path d="m6 15 8-8a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3l-5 5H9l-3-2Z" />
      <path d="M10 21h10" />
    </>
  ),
  fill: (
    <>
      <path d="m4 12 8-8 8 8-8 8-8-8Z" />
      <path d="M12 4v16" />
      <path d="M19 16c1.2 1.8 1.2 3.2 0 3.2s-1.2-1.4 0-3.2Z" />
    </>
  ),
  picker: (
    <>
      <path d="m19 4-3-3-2 2 1 1-8 8-1 4 4-1 8-8 1 1 2-2-2-2Z" />
      <path d="M4 21h3" />
    </>
  ),
  line: (
    <>
      <path d="M5 19 19 5" />
      <circle cx="5" cy="19" r="1.3" />
      <circle cx="19" cy="5" r="1.3" />
    </>
  ),
  rect: <rect x="4" y="5" width="16" height="14" rx="1" />,
  ellipse: <circle cx="12" cy="12" r="8" />,
  move: (
    <>
      <path d="M12 3v18M3 12h18" />
      <path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />
    </>
  ),
  rotate: (
    <>
      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
      <path d="M20 4v5h-5" />
      <rect x="9" y="9" width="6" height="6" rx="0.5" />
    </>
  ),
  scale: (
    <>
      <rect x="3" y="13" width="6" height="6" rx="0.5" />
      <rect x="13" y="5" width="8" height="8" rx="0.5" />
      <path d="M10.5 14.5 18 7M14 7h4v4" />
    </>
  ),
};

/**
 * Vertical tool rail on the left of the canvas (§ design image 1). Brush,
 * symmetry, compare… settings live in the workspace sidebar's 属性 tab.
 */
export function EditorToolbar(): React.ReactElement {
  const doc = useTextureEditorStore((s) => s.doc);
  const dirty = useTextureEditorStore((s) => s.doc?.dirty ?? false);
  const historyInfo = useTextureEditorStore((s) => s.historyInfo);
  const grid = useTextureEditorStore((s) => s.grid);
  const tilePreview = useTextureEditorStore((s) => s.tilePreview);
  const activeTool = useUiStore((s) => s.activeTool);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const notify = useUiStore((s) => s.notify);
  const queueLength = useQueueStore((s) => s.queue.length);
  const queueIndex = useQueueStore((s) => s.index);
  const [saving, setSaving] = useState(false);
  const state = useTextureEditorStore.getState;
  const queuePosition = queueLength === 0 ? 0 : Math.min(queueIndex + 1, queueLength);
  const hasQueue = queueLength > 0;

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
    <div className="lh-tex-rail" role="toolbar" aria-label="贴图工具" aria-orientation="vertical">
      <div className="lh-tex-rail-group">
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className={`lh-tex-rail-btn ${activeTool === tool.id ? 'active' : ''}`}
            title={toolTitle(tool)}
            aria-label={tool.label}
            aria-pressed={activeTool === tool.id}
            onClick={() => setActiveTool(tool.id)}
          >
            <RailIcon>{TOOL_ICONS[tool.id]}</RailIcon>
          </button>
        ))}
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group" role="group" aria-label="图层变换">
        <span className="lh-tex-rail-group-cap" aria-hidden="true">
          变换
        </span>
        {TRANSFORM_TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className={`lh-tex-rail-btn ${activeTool === tool.id ? 'active' : ''}`}
            title={toolTitle(tool)}
            aria-label={tool.label}
            aria-pressed={activeTool === tool.id}
            onClick={() => setActiveTool(tool.id)}
          >
            <RailIcon>{TOOL_ICONS[tool.id]}</RailIcon>
          </button>
        ))}
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group lh-tex-rail-brush-group" role="group" aria-label="画笔粗细">
        <span className="lh-tex-rail-group-cap" aria-hidden="true">
          粗细
        </span>
        <BrushPresetButtons direction="column" />
        <BrushCustomButton />
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group">
        <button
          type="button"
          className="lh-tex-rail-btn"
          title={`撤销${historyInfo.undoLabel ? `：${historyInfo.undoLabel}` : ''} (Ctrl+Z)`}
          aria-label="撤销"
          disabled={!historyInfo.canUndo}
          onClick={() => state().undo()}
        >
          <RailIcon>
            <path d="M9 7 4 12l5 5" />
            <path d="M4 12h10a5 5 0 0 1 0 10H8" />
          </RailIcon>
        </button>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title={`重做${historyInfo.redoLabel ? `：${historyInfo.redoLabel}` : ''} (Ctrl+Shift+Z)`}
          aria-label="重做"
          disabled={!historyInfo.canRedo}
          onClick={() => state().redo()}
        >
          <RailIcon>
            <path d="m15 7 5 5-5 5" />
            <path d="M20 12H10a5 5 0 0 0 0 10h6" />
          </RailIcon>
        </button>
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group">
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="适应窗口 (F)"
          aria-label="适应窗口"
          onClick={() => state().requestFit()}
        >
          <RailIcon>
            <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
          </RailIcon>
        </button>
        <button
          type="button"
          className={`lh-tex-rail-btn ${grid ? 'active' : ''}`}
          title="像素网格"
          aria-label="像素网格"
          aria-pressed={grid}
          onClick={() => state().setGrid(!grid)}
        >
          <RailIcon>
            <rect x="4" y="4" width="16" height="16" />
            <path d="M9.3 4v16M14.6 4v16M4 9.3h16M4 14.6h16" />
          </RailIcon>
        </button>
        <button
          type="button"
          className={`lh-tex-rail-btn ${tilePreview ? 'active' : ''}`}
          title="连续贴图视图（3×3，中间方块可绘制）"
          aria-label="连续贴图视图"
          aria-pressed={tilePreview}
          onClick={() => state().setTilePreview(!tilePreview)}
        >
          <RailIcon>
            <rect x="3" y="3" width="18" height="18" />
            <path d="M9 3v18M15 3v18M3 9h18M3 15h18" />
            <rect x="9" y="9" width="6" height="6" />
          </RailIcon>
        </button>
      </div>

      <div className="lh-tex-rail-spacer" />

      {/* Drawing-queue pagination: saves the active texture before switching. */}
      <div className="lh-tex-rail-group lh-tex-rail-queue">
        <span className="lh-tex-rail-counter" title={hasQueue ? `绘制队列 ${queuePosition} / ${queueLength}` : '尚未生成绘制队列'}>
          {hasQueue ? `${queuePosition}/${queueLength}` : '—'}
        </span>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="上一项（保存当前贴图后翻页）"
          aria-label="上一项"
          disabled={!hasQueue || queueIndex <= 0}
          onClick={() => void navigateQueue('prev')}
        >
          <RailIcon>
            <path d="m6 14 6-6 6 6" />
          </RailIcon>
        </button>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="下一项（保存当前贴图后翻页）"
          aria-label="下一项"
          disabled={!hasQueue || queueIndex + 1 >= queueLength}
          onClick={() => void navigateQueue('next')}
        >
          <RailIcon>
            <path d="m6 10 6 6 6-6" />
          </RailIcon>
        </button>
      </div>

      <div className="lh-tex-rail-group">
        <button
          type="button"
          className="lh-tex-rail-btn lh-tex-rail-save"
          title={dirty ? '写回项目（有未保存修改）' : '写回项目'}
          aria-label="写回项目"
          disabled={!doc || saving}
          onClick={() => void handleSave()}
        >
          <RailIcon>
            <path d="M5 4h11l3 3v13H5z" />
            <path d="M9 4v6h6V4" />
            <path d="M9 20v-6h6v6" />
          </RailIcon>
          {dirty ? <span className="lh-tex-rail-dirty" aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="还原磁盘（丢弃修改并重新读取）"
          aria-label="还原磁盘"
          disabled={!doc}
          onClick={() => void handleReload()}
        >
          <RailIcon>
            <path d="M20 11a8 8 0 1 0-2.3 6.4" />
            <path d="M20 4v7h-7" />
          </RailIcon>
        </button>
      </div>
    </div>
  );
}
