import { useCallback, useEffect, useRef, useState } from 'react';
import './brushEditor.css';
import {
  BRUSH_MAX_SIZE,
  BRUSH_MIN_SIZE,
  countOpaque,
  normalizeBrushSize,
} from '../texture/core/brush';
import { useBrushEditorStore } from '../texture/state/brushEditorStore';
import { useBrushStore } from '../texture/state/brushStore';
import { useUiStore } from '../../store/uiStore';

/** Canvas area edge in CSS pixels; the pixel scale is derived from it. */
const WORK_AREA = 420;

type BrushTool = 'pencil' | 'eraser' | 'fill';

/**
 * 画笔 workspace area: a square, black-only bitmap editor for brush shapes.
 * Saved shapes join the brush library and can be picked from the brush-tool
 * right-click window while painting a texture.
 */
export function BrushEditor(): React.ReactElement {
  const draft = useBrushEditorStore((s) => s.draft);
  const revision = useBrushEditorStore((s) => s.revision);
  const dirty = useBrushEditorStore((s) => s.dirty);
  const store = useBrushEditorStore.getState;
  const brushes = useBrushStore((s) => s.brushes);
  const notify = useUiStore((s) => s.notify);
  const closeEditor = useUiStore((s) => s.closeEditor);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ erase: boolean; last: { x: number; y: number } } | null>(null);
  const [tool, setTool] = useState<BrushTool>('pencil');
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [sizeDraft, setSizeDraft] = useState(draft?.size ?? 32);

  // The area always has a draft; create a blank one when first opened.
  useEffect(() => {
    if (!draft) store().openNew();
  }, [draft, store]);

  useEffect(() => {
    if (draft) setSizeDraft(draft.size);
  }, [draft?.size]);

  const size = draft?.size ?? 32;
  const scale = Math.max(1, Math.floor(WORK_AREA / size));
  const display = size * scale;

  // ---- paint the draft ----------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !draft) return;
    const dpr = window.devicePixelRatio || 1;
    const backing = Math.max(1, Math.round(display * dpr));
    if (canvas.width !== backing || canvas.height !== backing) {
      canvas.width = backing;
      canvas.height = backing;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, display, display);

    // Transparency checkerboard (8px cells).
    ctx.fillStyle = '#171b22';
    ctx.fillRect(0, 0, display, display);
    ctx.fillStyle = '#20262f';
    const checker = 8;
    for (let y = 0; y < display; y += checker) {
      for (let x = 0; x < display; x += checker) {
        if ((Math.floor(x / checker) + Math.floor(y / checker)) % 2 === 1) continue;
        ctx.fillRect(x, y, checker, checker);
      }
    }

    // Brush pixels: pure black only.
    ctx.fillStyle = '#000000';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (draft.alpha[y * size + x] === 0) continue;
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }

    // Pixel grid once cells are large enough to read.
    if (scale >= 6) {
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < size; i++) {
        const p = i * scale + 0.5;
        ctx.moveTo(p, 0);
        ctx.lineTo(p, display);
        ctx.moveTo(0, p);
        ctx.lineTo(display, p);
      }
      ctx.stroke();
    }

    if (hover) {
      ctx.strokeStyle = 'rgba(123,143,140,0.95)';
      ctx.lineWidth = 1;
      ctx.strokeRect(hover.x * scale + 0.5, hover.y * scale + 0.5, scale - 1, scale - 1);
    }
  }, [draft, revision, display, scale, size, hover]);

  const cellAt = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const x = Math.floor(((event.clientX - rect.left) / rect.width) * size);
      const y = Math.floor(((event.clientY - rect.top) / rect.height) * size);
      if (x < 0 || y < 0 || x >= size || y >= size) return null;
      return { x, y };
    },
    [size],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!draft) return;
    if (event.button !== 0 && event.button !== 2) return;
    event.preventDefault();
    const cell = cellAt(event);
    if (!cell) return;
    const erase = event.button === 2 || tool === 'eraser';
    if (tool === 'fill') {
      store().fillAt(cell.x, cell.y, !erase);
      return;
    }
    store().setPixel(cell.x, cell.y, !erase);
    dragRef.current = { erase, last: cell };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const cell = cellAt(event);
    setHover(cell);
    const drag = dragRef.current;
    if (!drag || !cell) return;
    if (drag.last.x === cell.x && drag.last.y === cell.y) return;
    store().paintLine(drag.last, cell, !drag.erase);
    drag.last = cell;
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // ---- size controls ------------------------------------------------------
  const commitSize = (): void => {
    const next = normalizeBrushSize(sizeDraft);
    setSizeDraft(next);
    if (draft && next !== draft.size) store().resize(next);
  };

  const handleSave = (): void => {
    const result = store().save();
    if (!result.ok) {
      notify('warning', '画笔未保存', result.error);
      return;
    }
    notify('success', '画笔已保存', `${result.brush.name} · ${result.brush.size}×${result.brush.size}`);
  };

  const customBrushes = brushes.filter((brush) => !brush.builtin);
  const coverage = draft ? countOpaque(draft.alpha) : 0;
  const empty = !draft || coverage === 0;

  return (
    <div className="lh-brush-editor">
      <div className="lh-brush-editor-head">
        <div className="lh-brush-editor-title">
          画笔
          <span className="lh-brush-editor-subtitle">仅支持黑色绘制 · 方形画布</span>
        </div>
        <div className="lh-brush-editor-actions">
          <button
            type="button"
            className="lh-btn sm"
            title="新建一个空白画笔"
            onClick={() => {
              if (dirty && !window.confirm('当前画笔有未保存的修改，新建会丢弃它。继续？')) return;
              store().openNew(draft?.size ?? 32);
            }}
          >
            新建
          </button>
          <button
            type="button"
            className="lh-btn sm"
            title="清空当前画布"
            disabled={!draft || empty}
            onClick={() => store().clearMask()}
          >
            清空
          </button>
          <button
            type="button"
            className="lh-btn sm primary"
            title="保存到画笔库并设为当前画笔"
            disabled={!draft || empty}
            onClick={handleSave}
          >
            保存画笔
          </button>
          <button
            type="button"
            className="lh-btn sm ghost"
            title="关闭画笔操作区"
            onClick={() => closeEditor('brush')}
          >
            关闭
          </button>
        </div>
      </div>

      <div className="lh-brush-editor-body">
        <aside className="lh-brush-editor-side">
          <label className="lh-brush-editor-field">
            <span>名称</span>
            <input
              className="lh-brush-editor-input"
              type="text"
              value={draft?.name ?? ''}
              maxLength={40}
              placeholder="画笔名称"
              disabled={!draft}
              onChange={(event) => store().setName(event.target.value)}
            />
          </label>

          <div className="lh-brush-editor-field">
            <span>画布尺寸</span>
            <div className="lh-brush-editor-size">
              <input
                className="lh-ws-range"
                type="range"
                min={BRUSH_MIN_SIZE}
                max={BRUSH_MAX_SIZE}
                step={1}
                value={sizeDraft}
                disabled={!draft}
                onChange={(event) => setSizeDraft(Number(event.target.value))}
                onPointerUp={commitSize}
                onKeyUp={commitSize}
                onBlur={commitSize}
                aria-label="画笔画布尺寸"
              />
              <input
                className="lh-brush-editor-number"
                type="number"
                min={BRUSH_MIN_SIZE}
                max={BRUSH_MAX_SIZE}
                value={sizeDraft}
                disabled={!draft}
                onChange={(event) => setSizeDraft(Number(event.target.value))}
                onBlur={commitSize}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  commitSize();
                  event.currentTarget.blur();
                }}
                aria-label="画笔画布尺寸数值"
              />
              <span className="lh-brush-editor-unit">px</span>
            </div>
          </div>

          <div className="lh-brush-editor-field">
            <span>工具</span>
            <div className="lh-brush-editor-tools" role="group" aria-label="画笔绘制工具">
              <button
                type="button"
                className={`lh-btn sm ${tool === 'pencil' ? 'active' : ''}`}
                onClick={() => setTool('pencil')}
                title="铅笔：左键画黑色，右键擦除"
              >
                铅笔
              </button>
              <button
                type="button"
                className={`lh-btn sm ${tool === 'eraser' ? 'active' : ''}`}
                onClick={() => setTool('eraser')}
                title="橡皮：擦除画笔像素"
              >
                橡皮
              </button>
              <button
                type="button"
                className={`lh-btn sm ${tool === 'fill' ? 'active' : ''}`}
                onClick={() => setTool('fill')}
                title="填充：左键填满黑色区域，右键清空连通区域"
              >
                填充
              </button>
            </div>
          </div>

          <label className="lh-brush-editor-field">
            <span>编辑已有</span>
            <select
              className="lh-ws-select sm"
              value=""
              disabled={!draft || customBrushes.length === 0}
              onChange={(event) => {
                const id = event.target.value;
                if (!id) return;
                if (dirty && !window.confirm('当前画笔有未保存的修改，切换后会被丢弃。继续？')) return;
                store().openExisting(id);
              }}
            >
              <option value="">
                {customBrushes.length === 0 ? '还没有自定义画笔' : '选择要编辑的画笔…'}
              </option>
              {customBrushes.map((brush) => (
                <option key={brush.id} value={brush.id}>
                  {brush.name} · {brush.size}px
                </option>
              ))}
            </select>
          </label>

          <div className="lh-brush-editor-note">
            画布固定为正方形，可随时调整尺寸（会按画笔遮罩自动重采样）。画笔像素使用纯黑色；绘制贴图时按当前颜色上色。
          </div>
          <div className="lh-brush-editor-note">
            保存后在「粗细」组中的画笔按钮上点右键，即可从窗口中选择已创建的画笔。
          </div>
        </aside>

        <div className="lh-brush-editor-canvas-wrap">
          <div className="lh-brush-editor-canvas" style={{ width: display, height: display }}>
            <canvas
              ref={canvasRef}
              className="lh-brush-editor-canvas-el"
              style={{ width: display, height: display, cursor: 'crosshair' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onPointerLeave={() => {
                setHover(null);
                dragRef.current = null;
              }}
              onContextMenu={(event) => event.preventDefault()}
            />
          </div>
          <div className="lh-brush-editor-meta">
            {size}×{size}px · 着色 {coverage} 格
            {empty ? ' · 画一点内容后才能保存' : ''}
            {dirty ? ' · 未保存' : ''}
          </div>
        </div>
      </div>
    </div>
  );
}
