// Windows-Explorer-style click and marquee selection for thumbnail/grid views.
//
// `orderedIds` is the complete display order of the current scope, after
// filtering and collapsed groups. Only IDs that are currently visible are
// passed in, so a selection never keeps hidden items. This module is
// React-free so `tests/gridSelection.test.ts` can exercise it in the node
// vitest environment.

import type { RangeSelectionState, SelectionModifiers } from './rangeSelection';

/** Shared empty selection; safe to reuse because selection states are replaced, never mutated. */
export const EMPTY_GRID_SELECTION: RangeSelectionState = { selected: [], anchor: null };

/** De-duplicates IDs while keeping the caller's (display) order. */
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

/** Keeps only the wanted IDs, in display order. */
function orderSelected(ordered: readonly string[], ids: Iterable<string>): string[] {
  const wanted = new Set(ids);
  return ordered.filter((id) => wanted.has(id));
}

/** Result of a plain click (and of a Shift click without a visible anchor). */
function plainClick(selected: readonly string[], target: string): RangeSelectionState {
  // Clicking the only selected item again cancels the selection entirely.
  if (selected.length === 1 && selected[0] === target) return EMPTY_GRID_SELECTION;
  return { selected: [target], anchor: target };
}

/**
 * Applies a Windows-Explorer-style click to a grid selection.
 *
 * - plain click: selects only `target` and moves the anchor there; clicking the
 *   sole selected item again clears the selection and its anchor;
 * - Ctrl/Cmd click: toggles `target`, keeping a still-visible anchor (or making
 *   `target` the anchor when the old one is gone);
 * - Shift click: selects the inclusive range from the anchor to `target` and
 *   keeps the anchor; without a visible anchor it behaves like a plain click;
 * - `selected` always follows `orderedIds` order, and selected IDs / the anchor
 *   that are no longer in `orderedIds` are dropped.
 *
 * A `target` outside `orderedIds` cannot be clicked: the original state is
 * returned unchanged (same reference, so React state updates stay cheap).
 */
export function applyGridClickSelection(
  orderedIds: readonly string[],
  state: RangeSelectionState,
  target: string,
  modifiers: SelectionModifiers,
  persistSelection = false,
): RangeSelectionState {
  const ordered = uniqueOrdered(orderedIds);
  const targetIndex = ordered.indexOf(target);
  if (targetIndex < 0) return state;

  const selected = orderSelected(ordered, state.selected);
  const anchor = state.anchor !== null && ordered.includes(state.anchor) ? state.anchor : null;

  if (persistSelection) {
    let next: Set<string>;
    if (modifiers.shiftKey && anchor !== null) {
      const anchorIndex = ordered.indexOf(anchor);
      const start = Math.min(anchorIndex, targetIndex);
      const end = Math.max(anchorIndex, targetIndex);
      next = new Set([...selected, ...ordered.slice(start, end + 1)]);
    } else {
      next = new Set(selected);
      if (next.has(target)) next.delete(target);
      else next.add(target);
    }
    // Persistent multi-select chains from the last click: every click becomes
    // the next Shift anchor, never the first selected item.
    return { selected: orderSelected(ordered, next), anchor: target };
  }

  if (modifiers.shiftKey) {
    if (anchor !== null) {
      const anchorIndex = ordered.indexOf(anchor);
      const start = Math.min(anchorIndex, targetIndex);
      const end = Math.max(anchorIndex, targetIndex);
      const range = ordered.slice(start, end + 1);
      return { selected: range, anchor };
    }
    // A Shift click whose anchor is not visible is just a plain click.
    return plainClick(selected, target);
  }

  if (modifiers.ctrlKey || modifiers.metaKey) {
    const next = new Set(selected);
    if (next.has(target)) next.delete(target);
    else next.add(target);
    return {
      selected: orderSelected(ordered, next),
      // Keep the anchor while it is still visible; otherwise the toggled item
      // becomes the start of the next Shift range.
      anchor: anchor ?? target,
    };
  }

  return plainClick(selected, target);
}

export type GridMarqueeOperation = 'select' | 'deselect';

/**
 * Applies a marquee preview or commit.
 *
 * Additive gestures keep the base selection and add `hitIds`; non-additive ones
 * replace the selection with `hitIds`. The result is always in `orderedIds`
 * order, dropping duplicates and IDs outside the scope. An additive marquee
 * keeps the supplied anchor while it stays selected; otherwise the anchor
 * becomes the first selected item (or null when nothing is selected).
 */
export function mergeGridMarqueeSelection(
  orderedIds: readonly string[],
  baseSelected: readonly string[],
  hitIds: readonly string[],
  additive: boolean,
  anchor: string | null,
  operation: GridMarqueeOperation = 'select',
): RangeSelectionState {
  const ordered = uniqueOrdered(orderedIds);
  let wanted: Set<string>;
  if (operation === 'deselect') {
    const hits = new Set(hitIds);
    wanted = new Set(baseSelected.filter((id) => !hits.has(id)));
  } else {
    wanted = additive ? new Set<string>([...baseSelected, ...hitIds]) : new Set<string>(hitIds);
  }
  const selected = ordered.filter((id) => wanted.has(id));
  const keepAnchor =
    anchor !== null && selected.includes(anchor) && (additive || operation === 'deselect');
  return { selected, anchor: keepAnchor ? anchor : (selected[0] ?? null) };
}

/** Selects every unique ID in scope, anchoring at the first item (or null). */
export function selectAllGridSelection(orderedIds: readonly string[]): RangeSelectionState {
  const selected = uniqueOrdered(orderedIds);
  if (selected.length === 0) return EMPTY_GRID_SELECTION;
  return { selected, anchor: selected[0] };
}
