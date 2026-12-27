import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mergeGridMarqueeSelection, type GridMarqueeOperation } from '../../utils/gridSelection';

export interface GridMarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GridMarqueeOptions {
  /** CSS selector of the scroll/blank surface where a drag may start (e.g. '.lh-gallery', '.lh-atlas-grid'). */
  surfaceSelector: string;
  /** Selectable item selector inside the surface; default '[data-select-id]'. */
  itemSelector?: string;
  /** Full ordered IDs of the current selection scope (filtered result order). */
  orderIds: readonly string[];
  /** Current selected IDs at drag start; additive drags extend this. */
  getSelectedIds: () => readonly string[];
  /** Called for each marquee change (final=false during move, final=true on mouseup). */
  onChange(
    nextSelected: string[],
    info: { additive: boolean; final: boolean; operation: GridMarqueeOperation },
  ): void;
  /** Called when the user clicks blank space without dragging. */
  onBlankClick?(): void;
  /** Keep the existing selection for a plain (non-modifier) left drag. */
  additiveSelection?: boolean;
  /** Right-button drag removes hits from the selection instead of adding them. */
  rightDragDeselect?: boolean;
  /** Clear/blank-click behavior; persistent selection surfaces set this false. */
  clearOnBlankClick?: boolean;
  /** Optional Ctrl/Cmd+A handler while focus is inside the surface. */
  onSelectAll?(): void;
  disabled?: boolean;
}

/** Distance (px) the pointer must travel before a press becomes a marquee drag. */
const DRAG_THRESHOLD = 4;

const DEFAULT_ITEM_SELECTOR = '[data-select-id]';

/** Controls that keep their own click / drag behavior, even on the blank surface. */
const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [contenteditable="true"], [data-marquee-ignore]';

/** The synthetic click that follows a drag arrives immediately; block only that one. */
const CLICK_SUPPRESSION_MS = 300;

interface ActiveDrag {
  /** Removes the drag-time window listeners and detaches the drag from the hook. */
  detach(): void;
}

function rectFromPoints(startX: number, startY: number, endX: number, endY: number): GridMarqueeRect {
  return {
    left: Math.min(startX, endX),
    top: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY),
  };
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function findSurface(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null; // An empty or invalid selector simply has no surface.
  }
}

function closestMatch(target: Element, selector: string): Element | null {
  try {
    return target.closest(selector);
  } catch {
    return null;
  }
}

/**
 * IDs of selectable items whose boxes overlap the marquee by a positive area.
 * Hidden / collapsed items (no layout box) are ignored.
 */
function itemHits(surface: Element, rect: GridMarqueeRect, itemSelector: string): string[] {
  let items: Element[];
  try {
    items = Array.from(surface.querySelectorAll(itemSelector));
  } catch {
    return [];
  }
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  const hits: string[] = [];
  for (const item of items) {
    const id = item.getAttribute('data-select-id');
    if (id === null || id === '') continue;
    const box = item.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (box.right <= rect.left || box.left >= right || box.bottom <= rect.top || box.top >= bottom) {
      continue;
    }
    hits.push(id);
  }
  return hits;
}

/**
 * Windows-Explorer-style blank-area marquee selection shared by grid views.
 *
 * Drags may only start on blank space of the first element matching
 * `surfaceSelector`; tiles and interactive controls keep their native clicks
 * and drags. The returned rect is meant for `<GridMarqueeOverlay />`.
 */
export function useGridMarquee(options: GridMarqueeOptions): { rect: GridMarqueeRect | null } {
  const [rect, setRect] = useState<GridMarqueeRect | null>(null);
  const optionsRef = useRef(options);
  const dragRef = useRef<ActiveDrag | null>(null);

  // Window handlers read the latest options/callbacks without re-subscribing
  // on every render.
  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  // Disabling the hook while a drag is in flight aborts that gesture.
  useEffect(() => {
    if (!options.disabled) return;
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.detach();
    setRect(null);
  }, [options.disabled]);

  useEffect(() => {
    let suppressClick: ((event: MouseEvent) => void) | null = null;
    let suppressTimer: number | null = null;

    const releaseClickSuppressor = (): void => {
      if (suppressTimer !== null) {
        window.clearTimeout(suppressTimer);
        suppressTimer = null;
      }
      if (suppressClick !== null) {
        window.removeEventListener('click', suppressClick, true);
        suppressClick = null;
      }
    };

    // The browser dispatches a click right after mouseup. Swallow exactly that
    // click so a parent's blank-area clear handler cannot undo the marquee.
    const suppressNextClick = (): void => {
      releaseClickSuppressor();
      suppressClick = (event: MouseEvent): void => {
        event.preventDefault();
        event.stopPropagation();
        releaseClickSuppressor();
      };
      window.addEventListener('click', suppressClick, true);
      suppressTimer = window.setTimeout(releaseClickSuppressor, CLICK_SUPPRESSION_MS);
    };

    const onMouseDown = (event: MouseEvent): void => {
      // A new press is a new gesture; the click it produces is legitimate.
      releaseClickSuppressor();

      // A previous drag whose mouseup was lost (e.g. released outside the
      // window) must not keep following the pointer.
      const previous = dragRef.current;
      if (previous) {
        dragRef.current = null;
        previous.detach();
        setRect(null);
      }

      const current = optionsRef.current;
      if (current.disabled) return;
      const deselecting = event.button === 2 && current.rightDragDeselect === true;
      if (event.button !== 0 && !deselecting) return;

      const target = event.target;
      if (!(target instanceof Element)) return;

      const surface = findSurface(current.surfaceSelector);
      if (!surface || !surface.contains(target)) return;

      // Left drags start on blank space so tiles keep their native click/drag
      // behavior. Right-drag deselection may start on a tile/blank space, but
      // not on unrelated form controls.
      const itemSelector = current.itemSelector ?? DEFAULT_ITEM_SELECTOR;
      const isItem = closestMatch(target, itemSelector) !== null;
      const isInteractive = closestMatch(target, INTERACTIVE_SELECTOR) !== null;
      if (deselecting) {
        if (isInteractive && !isItem) return;
      } else if (isItem || isInteractive) {
        return;
      }

      event.preventDefault();

      const startX = event.clientX;
      const startY = event.clientY;
      const additive =
        current.additiveSelection === true || event.ctrlKey || event.metaKey || event.shiftKey;
      const currentSelected = [...current.getSelectedIds()];
      const base = additive || deselecting ? currentSelected : [];
      // The last list starts as the normalized current selection, so a
      // non-additive drag clears it as soon as it crosses the threshold, and
      // an additive drag does not report a change until it actually adds items.
      let last = deselecting
        ? [...currentSelected]
        : mergeGridMarqueeSelection(
            current.orderIds,
            additive ? currentSelected : [],
            currentSelected,
            additive,
            null,
            'select',
          ).selected;
      let active = false;
      let drag: ActiveDrag | null = null;

      function cleanup(): void {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('mouseup', onUp, true);
        window.removeEventListener('blur', onBlur);
        if (dragRef.current === drag) dragRef.current = null;
      }

      const onMove = (moveEvent: MouseEvent): void => {
        const moveOptions = optionsRef.current;
        if (moveOptions.disabled) {
          cleanup();
          setRect(null);
          return;
        }
        if (!active) {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
          active = true;
        }

        const nextRect = rectFromPoints(startX, startY, moveEvent.clientX, moveEvent.clientY);
        setRect(nextRect);

        const hits = itemHits(surface, nextRect, itemSelector);
        const next = mergeGridMarqueeSelection(
          moveOptions.orderIds,
          base,
          hits,
          additive,
          null,
          deselecting ? 'deselect' : 'select',
        ).selected;
        if (sameIds(next, last)) return;
        last = next;
        moveOptions.onChange([...next], {
          additive: additive && !deselecting,
          final: false,
          operation: deselecting ? 'deselect' : 'select',
        });
      };

      const onUp = (upEvent: MouseEvent): void => {
        if (upEvent.button !== (deselecting ? 2 : 0)) return;
        cleanup();
        setRect(null);
        const upOptions = optionsRef.current;
        if (upOptions.disabled) return;
        if (active) {
          if (!deselecting) suppressNextClick();
          // Always commit, even when the final list equals the last preview.
          upOptions.onChange([...last], {
            additive: additive && !deselecting,
            final: true,
            operation: deselecting ? 'deselect' : 'select',
          });
        } else if (!deselecting && upOptions.clearOnBlankClick !== false) {
          upOptions.onBlankClick?.();
        }
      };

      const onBlur = (): void => {
        // Losing window focus cancels the gesture without firing callbacks.
        cleanup();
        setRect(null);
      };

      drag = { detach: cleanup };
      dragRef.current = drag;
      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('mouseup', onUp, true);
      window.addEventListener('blur', onBlur);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      const current = optionsRef.current;
      const onSelectAll = current.onSelectAll;
      if (current.disabled || !onSelectAll) return;
      if (event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== 'a') return;

      const surface = findSurface(current.surfaceSelector);
      if (!surface) return;

      const inSurface = (node: EventTarget | null): boolean =>
        node instanceof Node && surface.contains(node);
      // Inputs outside the grid (search boxes, the texture editor, ...) keep
      // their native Ctrl/Cmd+A behavior.
      if (!inSurface(event.target) && !inSurface(document.activeElement)) return;

      event.preventDefault();
      event.stopPropagation();
      onSelectAll();
    };

    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown);
      const drag = dragRef.current;
      if (drag) {
        dragRef.current = null;
        drag.detach();
      }
      releaseClickSuppressor();
    };
  }, []);

  return { rect };
}
