// Draggable horizontal divider for the right workspace sidebars.
//
// The model sidebar and the texture sidebar are both a vertical stack of two
// panes. This component keeps the upper pane's height (the lower pane always
// fills the remaining space), makes the divider between them draggable,
// keyboard-resizable and double-click-resettable, and persists the chosen
// height in localStorage via `splitPrefs`.
//
// The upper pane starts at its content height unless a stored / default height
// exists. That keeps the model sidebar's texture picker fully visible on first
// open while still letting the texture library underneath fill the rest.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  HSPLIT_BAR_HEIGHT,
  clampSplitSize,
  clearSplitSize,
  readSplitSize,
  writeSplitSize,
} from '../../utils/splitPrefs';
import './horizontalSplit.css';

/** Keyboard resize steps; Shift accelerates. */
const KEY_STEP = 8;
const KEY_STEP_LARGE = 32;

const RESIZING_BODY_CLASS = 'is-resizing-rows';

export interface HorizontalSplitProps {
  /** localStorage key for the persisted upper-pane height. */
  storageKey: string;
  /** Accessible label for the divider. */
  label: string;
  /** Upper pane; its height is the resizable one. */
  top: React.ReactNode;
  /** Lower pane; always fills the remaining height. */
  bottom: React.ReactNode;
  /** Initial upper height in px. Omit (or null) to start at the content height. */
  defaultTop?: number | null;
  /** Smallest allowed upper height. */
  minTop?: number;
  /** Smallest height kept for the lower pane. */
  minBottom?: number;
  className?: string;
  topClassName?: string;
  bottomClassName?: string;
}

export function HorizontalSplit({
  storageKey,
  label,
  top,
  bottom,
  defaultTop = null,
  minTop = 120,
  minBottom = 120,
  className,
  topClassName,
  bottomClassName,
}: HorizontalSplitProps): React.ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const topRef = useRef<HTMLDivElement | null>(null);
  const [size, setSizeState] = useState<number | null>(() => {
    const stored = readSplitSize(storageKey);
    return stored ?? defaultTop ?? null;
  });
  const sizeRef = useRef<number | null>(size);
  const [dragging, setDragging] = useState(false);
  const [containerHeight, setContainerHeight] = useState(0);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startSize: number;
    originalSize: number | null;
    moved: boolean;
  } | null>(null);

  const applySize = useCallback((next: number | null): void => {
    sizeRef.current = next;
    setSizeState(next);
  }, []);

  // A different surface (or a reset default) gets a fresh stored height.
  useEffect(() => {
    const stored = readSplitSize(storageKey);
    const next = stored ?? defaultTop ?? null;
    sizeRef.current = next;
    setSizeState(next);
  }, [storageKey, defaultTop]);

  // Never leave the global row-resize cursor behind on unmount.
  useEffect(
    () => () => {
      document.body.classList.remove(RESIZING_BODY_CLASS);
    },
    [],
  );

  // Track the split's height so the divider's ARIA range stays accurate after
  // the window / sidebar is resized.
  useLayoutEffect(() => {
    const host = rootRef.current;
    if (!host) return undefined;
    const update = (): void => setContainerHeight(host.clientHeight);
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const measureTop = (): number => topRef.current?.getBoundingClientRect().height ?? 0;
  const measureContainer = (): number => rootRef.current?.clientHeight ?? 0;

  const clamp = useCallback(
    (value: number): number =>
      clampSplitSize(value, measureContainer(), minTop, minBottom, HSPLIT_BAR_HEIGHT),
    [minBottom, minTop],
  );

  const endDrag = (pointerId: number): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;
    setDragging(false);
    document.body.classList.remove(RESIZING_BODY_CLASS);
    const bar = rootRef.current?.querySelector<HTMLElement>('.lh-hsplit-bar');
    if (bar?.hasPointerCapture(pointerId)) bar.releasePointerCapture(pointerId);
    if (!drag.moved) {
      // A plain click on the divider must not freeze a content-derived height.
      applySize(drag.originalSize);
      return;
    }
    // Persist once, at the end of the gesture (the setter runs per move).
    const current = sizeRef.current;
    if (current !== null) writeSplitSize(storageKey, current);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    // Freeze the current (possibly content-derived) height so the divider
    // starts exactly where the user grabbed it.
    const startSize = clamp(measureTop());
    const originalSize = sizeRef.current;
    applySize(startSize);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startSize,
      originalSize,
      moved: false,
    };
    setDragging(true);
    document.body.classList.add(RESIZING_BODY_CLASS);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; moves over the bar still arrive.
    }
    event.currentTarget.focus({ preventScroll: true });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = event.clientY - drag.startY;
    if (Math.abs(delta) < 2) return;
    drag.moved = true;
    applySize(clamp(drag.startSize + delta));
  };

  const handleDoubleClick = (): void => {
    if (dragRef.current) return;
    clearSplitSize(storageKey);
    applySize(defaultTop ?? null);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = clamp(measureTop() + direction * step);
    applySize(next);
    writeSplitSize(storageKey, next);
  };

  const maxTop =
    containerHeight > 0
      ? Math.max(minTop, containerHeight - minBottom - HSPLIT_BAR_HEIGHT)
      : undefined;

  return (
    <div
      ref={rootRef}
      className={`lh-hsplit${className ? ` ${className}` : ''}`}
      style={{ minHeight: `${minTop + minBottom + HSPLIT_BAR_HEIGHT}px` }}
    >
      <div
        ref={topRef}
        className={`lh-hsplit-top${topClassName ? ` ${topClassName}` : ''}`}
        style={{
          height: size !== null ? `${size}px` : undefined,
          flex: size !== null ? '0 0 auto' : undefined,
          minHeight: `${minTop}px`,
          maxHeight: `calc(100% - ${minBottom + HSPLIT_BAR_HEIGHT}px)`,
        }}
      >
        {top}
      </div>

      <div
        className={`lh-hsplit-bar${dragging ? ' is-dragging' : ''}`}
        role="separator"
        aria-orientation="horizontal"
        aria-label={label}
        aria-valuemin={minTop}
        aria-valuemax={maxTop}
        aria-valuenow={size !== null ? Math.round(size) : undefined}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => endDrag(event.pointerId)}
        onPointerCancel={(event) => endDrag(event.pointerId)}
        onLostPointerCapture={(event) => endDrag(event.pointerId)}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        title={`${label}（拖动调整高度，双击恢复默认）`}
      >
        <span className="lh-hsplit-grip" aria-hidden="true">
          <svg width="36" height="14" viewBox="0 0 36 14" fill="none" focusable="false">
            <path
              d="M10 4.5h16M10 9.5h16"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </span>
      </div>

      <div
        className={`lh-hsplit-bottom${bottomClassName ? ` ${bottomClassName}` : ''}`}
        style={{ minHeight: `${minBottom}px` }}
      >
        {bottom}
      </div>
    </div>
  );
}
