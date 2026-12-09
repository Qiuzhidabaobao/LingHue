import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './brushEditor.css';
import {
  BRUSH_MAX_SIZE,
  BRUSH_MIN_SIZE,
  countOpaque,
  normalizeBrushSize,
} from '../texture/core/brush';
import { compositeBrushLayers, useBrushEditorStore } from '../texture/state/brushEditorStore';
import { useBrushStore } from '../texture/state/brushStore';
import { BrushDrawingToolbar, type BrushDrawingTool } from '../texture/components/EditorToolbar';
import { bresenham, ellipseFillPoints, ellipseOutlinePoints, rectFillPoints, rectOutlinePoints } from '../texture/core/pixels';
import type { Point } from '../texture/core/types';
import { useUiStore } from '../../store/uiStore';

/** Canvas area edge in CSS pixels; the pixel scale is derived from it. */
const WORK_AREA = 420;

type ShapeDrag = { tool: 'line' | 'rect' | 'ellipse'; from: Point; to: Point; alternate: boolean };

function shapePoints({ tool, from, to, alternate }: ShapeDrag): Point[] {
  if (tool === 'line') return bresenham(from.x, from.y, to.x, to.y);
  const points = tool === 'rect'
    ? (alternate ? rectFillPoints : rectOutlinePoints)
    : (alternate ? ellipseFillPoints : ellipseOutlinePoints);
  return points(from.x, from.y, to.x, to.y);
}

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
  const layers = useBrushEditorStore((s) => s.layers);
  const activeLayer = useBrushEditorStore((s) => s.activeLayer);
  const notify = useUiStore((s) => s.notify);
  const closeEditor = useUiStore((s) => s.closeEditor);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ erase: boolean; last: { x: number; y: number } } | null>(null);
  const [tool, setTool] = useState<BrushDrawingTool>('pencil');
  const [shape, setShape] = useState<ShapeDrag | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);

  // The area always has a draft; create a blank one when first opened.
  useEffect(() => {
    if (!draft) store().openNew();
  }, [draft, store]);

  const size = draft?.size ?? 32;
  const scale = Math.max(1, Math.floor(WORK_AREA / size));
  const display = size * scale;
  const composite = useMemo(() => compositeBrushLayers(layers, size), [layers, size, revision]);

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
        const alpha = composite[y * size + x];
        if (!alpha) continue;
        ctx.globalAlpha = alpha / 255;
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }

    ctx.globalAlpha = 1;
    if (shape) {
      ctx.fillStyle = 'rgba(108,192,125,0.6)';
      for (const { x, y } of shapePoints(shape)) ctx.fillRect(x * scale, y * scale, scale, scale);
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
  }, [draft, composite, display, scale, size, hover, shape]);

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
    if (!draft || !layers[activeLayer]?.visible) return;
    if (event.button !== 0 && event.button !== 2) return;
    event.preventDefault();
    const cell = cellAt(event);
    if (!cell) return;
    const erase = event.button === 2 || tool === 'eraser';
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') {
      setShape({ tool, from: cell, to: cell, alternate: event.button === 2 });
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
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
    if (shape && cell) setShape({ ...shape, to: cell });
    const drag = dragRef.current;
    if (!drag || !cell) return;
    if (drag.last.x === cell.x && drag.last.y === cell.y) return;
    store().paintLine(drag.last, cell, !drag.erase);
    drag.last = cell;
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    dragRef.current = null;
    if (shape && event.type === 'pointerup') {
      const finalShape = { ...shape, to: cellAt(event) ?? shape.to };
      for (const point of shapePoints(finalShape)) {
        store().setPixel(point.x, point.y, !(shape.tool === 'line' && shape.alternate));
      }
    }
    setShape(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleSave = (): void => {
    const result = store().save();
    if (!result.ok) {
      notify('warning', '画笔未保存', result.error);
      return;
    }
    notify('success', '画笔已保存', `${result.brush.name} · ${result.brush.size}×${result.brush.size}`);
  };

  const coverage = countOpaque(composite);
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
            title="清空当前图层"
            disabled={!draft || countOpaque(draft.alpha) === 0}
            onClick={() => store().clearMask()}
          >
            清空图层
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
        <BrushDrawingToolbar tool={tool} onSelect={setTool} />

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

export function BrushProperties(): React.ReactElement {
  const draft = useBrushEditorStore((s) => s.draft);
  const dirty = useBrushEditorStore((s) => s.dirty);
  const store = useBrushEditorStore.getState;
  const brushes = useBrushStore((s) => s.brushes);
  const [sizeDraft, setSizeDraft] = useState(draft?.size ?? 32);
  useEffect(() => setSizeDraft(draft?.size ?? 32), [draft?.size]);

  const commitSize = (): void => {
    const next = normalizeBrushSize(sizeDraft);
    setSizeDraft(next);
    if (draft && next !== draft.size) store().resize(next);
  };

  const customBrushes = brushes.filter((brush) => !brush.builtin);
  return (
    <section className="lh-ws-group lh-brush-properties" aria-label="画笔属性">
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

      <label className="lh-brush-editor-field">
        <span>编辑已有</span>
        <select
          className="lh-ws-select sm"
          value={draft?.id ?? ''}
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
      <div className="lh-ws-note">保存时将可见图层合成为一个画笔笔尖。</div>
    </section>
  );
}
