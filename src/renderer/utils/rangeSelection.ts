// Reusable click-selection logic for virtualised lists (file tree, element list).
//
// The list itself owns the *visible* order: only ids that are currently rendered
// are passed in, so a range never crosses a filtered-out or collapsed item.
// Keeping this module free of React / DOM lets `tests/rangeSelection.test.ts`
// exercise it in the node vitest environment.

export interface RangeSelectionState {
  /** Selected ids, kept in visible order (`orderedIds`). */
  selected: string[];
  /** Last plain-click target; the start point of a Shift range. */
  anchor: string | null;
}

export interface SelectionModifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** De-duplicates ids while keeping the caller's (visible) order. */
function uniqueOrdered(orderedIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of orderedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Sorts `ids` by the visible order, dropping anything no longer visible. */
function orderSelected(ordered: readonly string[], ids: Iterable<string>): string[] {
  const wanted = new Set(ids);
  return ordered.filter((id) => wanted.has(id));
}

/**
 * Applies a click to a multi-selection.
 *
 * - plain click: selects only `target` and moves the anchor there;
 * - Ctrl/Cmd click: toggles `target`, keeps the existing anchor;
 * - Shift click: selects the inclusive visible range `[anchor … target]`;
 *   an anchor that is no longer visible degrades to a plain click;
 * - `selected` always follows `orderedIds` order, so batch operations see the
 *   same order as the rendered list and hidden items are never kept.
 *
 * A `target` that is not in `orderedIds` cannot be clicked; the state is
 * returned unchanged (same reference, so React state updates stay cheap).
 */
export function applyRangeSelection(
  orderedIds: readonly string[],
  state: RangeSelectionState,
  target: string,
  modifiers: SelectionModifiers,
): RangeSelectionState {
  const ordered = uniqueOrdered(orderedIds);
  const targetIndex = ordered.indexOf(target);
  if (targetIndex < 0) return state;

  if (modifiers.shiftKey) {
    const anchorIndex = state.anchor === null ? -1 : ordered.indexOf(state.anchor);
    if (anchorIndex < 0) {
      // The anchor scrolled out of the filter / was collapsed away: behave like
      // a plain click so the next Shift range starts from a visible row.
      return { selected: [target], anchor: target };
    }
    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    return { selected: ordered.slice(start, end + 1), anchor: state.anchor };
  }

  if (modifiers.ctrlKey || modifiers.metaKey) {
    const present = state.selected.includes(target);
    const next = new Set(state.selected);
    if (present) next.delete(target);
    else next.add(target);
    return { selected: orderSelected(ordered, next), anchor: state.anchor };
  }

  return { selected: [target], anchor: target };
}

/**
 * Keeps only the ids that are still visible (used when a filter, search or fold
 * changes) without changing the anchor unless it disappeared.
 */
export function pruneRangeSelection(
  orderedIds: readonly string[],
  state: RangeSelectionState,
): RangeSelectionState {
  const visible = new Set(uniqueOrdered(orderedIds));
  const selected = state.selected.filter((id) => visible.has(id));
  const anchor = state.anchor !== null && visible.has(state.anchor) ? state.anchor : null;
  if (selected.length === state.selected.length && anchor === state.anchor) return state;
  return { selected, anchor };
}
