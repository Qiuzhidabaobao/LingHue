import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TREE_WIDTH,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  TREE_WIDTH_MAX,
  TREE_WIDTH_MIN,
  clampSidebarWidth,
  clampTreeWidth,
  useLayoutStore,
} from '../../store/layoutStore';
import './resizeSplitter.css';

/** Hovering the divider this long arms it and reveals the drag grip. */
export const HOVER_DELAY_MS = 500;

/** Keyboard resize steps; Shift accelerates. */
const KEY_STEP = 8;
const KEY_STEP_LARGE = 32;

const RESIZING_BODY_CLASS = 'is-resizing-columns';

/**
 * Optional source of widths for a splitter that drives a store other than the
 * creator layout store (for example the player workspace).
 */
export interface ResizeSplitterController {
  width: number;
  otherWidth: number;
  setWidth(value: number): void;
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  clampWidth(value: number): number;
}

/**
 * Vertical divider between the workspace columns.
 *
 * - `side="left"`  sits between the project tree and the editor (below the tab strip).
 * - `side="right"` sits between the editor and the right sidebar (full height).
 *
 * A 500 ms hover arms the splitter (col-resize cursor + grip icon). Pointer
 * capture keeps the drag alive outside the 8 px hit area; double-click restores
 * the default width; arrow keys resize from the keyboard.
 */
export function ResizeSplitter({
  side,
  label,
  controller,
}: {
  side: 'left' | 'right';
  label: string;
  controller?: ResizeSplitterController;
}): React.ReactElement {
  const isLeft = side === 'left';
  // The creator workspace reads the shared layout store. The hooks stay
  // unconditional; a controller-driven splitter (player workspace) overrides
  // those store values below so this component can serve both stores.
  const storeWidth = useLayoutStore((s) => (isLeft ? s.treeWidth : s.sidebarWidth));
  const storeOtherWidth = useLayoutStore((s) => (isLeft ? s.sidebarWidth : s.treeWidth));
  const storeSetWidth = useLayoutStore((s) => (isLeft ? s.setTreeWidth : s.setSidebarWidth));

  const width = controller ? controller.width : storeWidth;
  const otherWidth = controller ? controller.otherWidth : storeOtherWidth;
  const setWidth = controller ? controller.setWidth : storeSetWidth;

  const minWidth = controller ? controller.minWidth : (isLeft ? TREE_WIDTH_MIN : SIDEBAR_WIDTH_MIN);
  const maxWidth = controller ? controller.maxWidth : (isLeft ? TREE_WIDTH_MAX : SIDEBAR_WIDTH_MAX);
  const defaultWidth = controller ? controller.defaultWidth : (isLeft ? DEFAULT_TREE_WIDTH : DEFAULT_SIDEBAR_WIDTH);
  const clampWidth = controller ? controller.clampWidth : (isLeft ? clampTreeWidth : clampSidebarWidth);

  /** Leaves at least 240px for the editor when both side panels are wide. */
  const clampForLayout = (value: number): number => {
    const container = rootRef.current?.parentElement;
    const available = container?.clientWidth ?? window.innerWidth;
    const dynamicMax = Math.max(minWidth, Math.min(maxWidth, available - otherWidth - 240));
    return Math.max(minWidth, Math.min(clampWidth(value), dynamicMax));
  };

  const rootRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveringRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  const [armed, setArmed] = useState(false);
  const [dragging, setDragging] = useState(false);

  const clearHoverTimer = useCallback((): void => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const endDrag = useCallback(
    (pointerId: number): void => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== pointerId) return;
      dragRef.current = null;
      setDragging(false);
      document.body.classList.remove(RESIZING_BODY_CLASS);
      const el = rootRef.current;
      if (el && el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
      // Released while the pointer has already left: the grip should disappear.
      if (!hoveringRef.current) setArmed(false);
    },
    [],
  );

  // Timer cleanup + never leave the global resizing cursor behind on unmount.
  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      document.body.classList.remove(RESIZING_BODY_CLASS);
    };
  }, []);

  const handlePointerEnter = (): void => {
    hoveringRef.current = true;
    if (dragRef.current || armed) return;
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setArmed(true);
    }, HOVER_DELAY_MS);
  };

  const handlePointerLeave = (): void => {
    hoveringRef.current = false;
    clearHoverTimer();
    if (!dragRef.current) setArmed(false);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    clearHoverTimer();
    hoveringRef.current = true;
    setArmed(true);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
    };
    setDragging(true);
    document.body.classList.add(RESIZING_BODY_CLASS);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; moves over the element still work.
    }
    event.currentTarget.focus({ preventScroll: true });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = event.clientX - drag.startX;
    const next = isLeft ? drag.startWidth + delta : drag.startWidth - delta;
    setWidth(clampForLayout(next));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    endDrag(event.pointerId);
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>): void => {
    endDrag(event.pointerId);
  };

  const handleLostPointerCapture = (event: React.PointerEvent<HTMLDivElement>): void => {
    endDrag(event.pointerId);
  };

  const handleDoubleClick = (): void => {
    if (dragRef.current) return;
    setWidth(clampForLayout(defaultWidth));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    // The divider moves with the arrow: a right-edge drag grows the sidebar.
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const next = width + (isLeft ? direction : -direction) * step;
    setWidth(clampForLayout(next));
  };

  const className =
    `lh-resize-splitter ${isLeft ? 'is-left' : 'is-right'} ` +
    `${armed || dragging ? 'is-armed' : ''} ${dragging ? 'is-dragging' : ''}`;

  return (
    <div
      ref={rootRef}
      className={className}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
    >
      <span className="lh-resize-splitter-grip" aria-hidden="true">
        <svg
          width="14"
          height="36"
          viewBox="0 0 14 36"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          focusable="false"
        >
          <path
            d="M7 3.5 4 6.5M7 3.5l3 3"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M7 32.5 4 29.5M7 32.5l3-3"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5.2 13.5v9M8.8 13.5v9"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </div>
  );
}
