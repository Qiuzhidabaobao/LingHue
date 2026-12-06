import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BRUSH_SIZE_MAX,
  BRUSH_SIZE_MIN,
  BRUSH_SIZE_PRESETS,
  normalizeBrushSize,
} from '../core/pixels';
import { useTextureEditorStore } from '../state/editorStore';

/**
 * Brush controls used by the left tool rail (presets + custom popover). Preset
 * swatches are rendered as round dots; the actual brush still stamps a strict
 * N×N square and every control reads/writes the same `brushSize` store value.
 */

const PRESET_SIZES: readonly number[] = BRUSH_SIZE_PRESETS;
const POPOVER_WIDTH = 252;
/** Generous estimate; the popover is also capped by `max-height`/`overflow`. */
const POPOVER_HEIGHT = 240;
const POPOVER_MARGIN = 8;

/** Visual diameter for the 1 / 2 / 4 preset dots. */
function swatchPixels(size: number): number {
  if (size <= 1) return 4;
  if (size === 2) return 7;
  return 11;
}

export function BrushPresetButtons({
  direction = 'row',
}: {
  direction?: 'row' | 'column';
}): React.ReactElement {
  const brushSize = useTextureEditorStore((s) => s.brushSize);
  const setBrushSize = useTextureEditorStore((s) => s.setBrushSize);

  return (
    <div
      className={`lh-tex-brush-presets ${direction}`}
      role="group"
      aria-label="画笔粗细预设"
    >
      {BRUSH_SIZE_PRESETS.map((size) => (
        <button
          key={size}
          type="button"
          className={`lh-tex-brush-preset ${brushSize === size ? 'active' : ''}`}
          title={`${size}px 笔刷粗细（快捷键 [ / ] 每次 ±1，可覆盖 1–64 全部数值）`}
          aria-label={`${size}px 笔刷粗细`}
          aria-pressed={brushSize === size}
          onClick={() => setBrushSize(size)}
        >
          <span
            className="lh-tex-brush-square"
            style={{ width: swatchPixels(size), height: swatchPixels(size) }}
          />
          {direction === 'row' ? (
            <span className="lh-tex-brush-preset-label">{size}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** Slider + number input, kept in sync with the store and clamped to 1..64. */
export function BrushSizeFields(): React.ReactElement {
  const brushSize = useTextureEditorStore((s) => s.brushSize);
  const setBrushSize = useTextureEditorStore((s) => s.setBrushSize);
  const [draft, setDraft] = useState(String(brushSize));

  useEffect(() => {
    setDraft(String(brushSize));
  }, [brushSize]);

  const commit = (raw: string): void => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(String(brushSize));
      return;
    }
    const next = normalizeBrushSize(parsed);
    setBrushSize(next);
    setDraft(String(next));
  };

  return (
    <div className="lh-tex-brush-fields">
      <input
        className="lh-ws-range"
        type="range"
        min={BRUSH_SIZE_MIN}
        max={BRUSH_SIZE_MAX}
        step={1}
        value={brushSize}
        aria-label="画笔粗细"
        onChange={(event) => setBrushSize(Number(event.target.value))}
      />
      <input
        className="lh-tex-brush-number"
        type="number"
        min={BRUSH_SIZE_MIN}
        max={BRUSH_SIZE_MAX}
        step={1}
        value={draft}
        aria-label="画笔粗细数值"
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed) && parsed >= BRUSH_SIZE_MIN && parsed <= BRUSH_SIZE_MAX) {
            setBrushSize(parsed);
          }
        }}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit(draft);
          event.currentTarget.blur();
        }}
      />
      <span className="lh-tex-brush-unit">px</span>
    </div>
  );
}

/** Rail button opening a viewport-clamped custom brush popover. */
export function BrushCustomButton(): React.ReactElement {
  const brushSize = useTextureEditorStore((s) => s.brushSize);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const custom = !PRESET_SIZES.includes(brushSize);

  useEffect(() => {
    if (!open) return;
    const isInside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(
        popoverRef.current?.contains(target) || buttonRef.current?.contains(target),
      );
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (!isInside(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    const close = (): void => setOpen(false);
    const onScroll = (event: Event): void => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const toggle = (): void => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    let left = rect ? rect.right + 8 : POPOVER_MARGIN;
    let top = rect ? rect.top : POPOVER_MARGIN;
    left = Math.max(
      POPOVER_MARGIN,
      Math.min(left, window.innerWidth - POPOVER_WIDTH - POPOVER_MARGIN),
    );
    top = Math.max(POPOVER_MARGIN, top);
    if (rect && top + POPOVER_HEIGHT > window.innerHeight - POPOVER_MARGIN) {
      top = Math.max(POPOVER_MARGIN, window.innerHeight - POPOVER_HEIGHT - POPOVER_MARGIN);
    }
    setPosition({ left, top });
    setOpen(true);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`lh-tex-rail-btn lh-tex-rail-brush-custom ${custom ? 'active' : ''} ${
          open ? 'open' : ''
        }`}
        title={`自定义画笔粗细（当前 ${brushSize}px；[ / ] 每次 ±1，范围 1–64）`}
        aria-label="自定义画笔粗细"
        aria-pressed={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <span className="lh-tex-rail-brush-custom-label">自定</span>
      </button>
      {open && position
        ? createPortal(
            <div
              ref={popoverRef}
              className="lh-tex-brush-popover"
              style={{ left: position.left, top: position.top }}
              role="dialog"
              aria-label="自定义画笔粗细"
            >
              <div className="lh-tex-brush-popover-title">画笔粗细</div>
              <BrushSizeFields />
              <div className="lh-tex-brush-popover-hint">
                1–64 px · [ / ] 每次 ±1，可调到任意数值 · 笔刷形状请用下方「画笔」按钮
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
