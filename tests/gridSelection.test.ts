import { describe, expect, it } from 'vitest';
import * as gridSelection from '../src/renderer/utils/gridSelection';
import {
  EMPTY_GRID_SELECTION,
  applyGridClickSelection,
  mergeGridMarqueeSelection,
  selectAllGridSelection,
} from '../src/renderer/utils/gridSelection';
import type { RangeSelectionState, SelectionModifiers } from '../src/renderer/utils/rangeSelection';

const ORDER = ['a', 'b', 'c', 'd', 'e'] as const;

const PLAIN: SelectionModifiers = { shiftKey: false, ctrlKey: false, metaKey: false };
const CTRL: SelectionModifiers = { shiftKey: false, ctrlKey: true, metaKey: false };
const META: SelectionModifiers = { shiftKey: false, ctrlKey: false, metaKey: true };
const SHIFT: SelectionModifiers = { shiftKey: true, ctrlKey: false, metaKey: false };
const SHIFT_CTRL: SelectionModifiers = { shiftKey: true, ctrlKey: true, metaKey: false };

function state(selected: string[], anchor: string | null): RangeSelectionState {
  return { selected, anchor };
}

describe('gridSelection exports', () => {
  it('exposes exactly the documented runtime helpers', () => {
    expect(Object.keys(gridSelection).sort()).toEqual(
      [
        'EMPTY_GRID_SELECTION',
        'applyGridClickSelection',
        'mergeGridMarqueeSelection',
        'selectAllGridSelection',
      ].sort(),
    );
    expect(EMPTY_GRID_SELECTION).toEqual(state([], null));
  });
});

describe('applyGridClickSelection — plain click', () => {
  it('selects only the clicked item and moves the anchor to it', () => {
    expect(applyGridClickSelection(ORDER, state([], null), 'c', PLAIN)).toEqual(state(['c'], 'c'));
    expect(applyGridClickSelection(ORDER, state(['a', 'b'], 'a'), 'd', PLAIN)).toEqual(state(['d'], 'd'));
  });

  it('clicking the only selected item again clears the selection and anchor', () => {
    expect(applyGridClickSelection(ORDER, state(['c'], 'c'), 'c', PLAIN)).toEqual(EMPTY_GRID_SELECTION);
    // Duplicate selected IDs are pruned before the "only item" check.
    expect(applyGridClickSelection(ORDER, state(['c', 'c'], 'c'), 'c', PLAIN)).toEqual(
      EMPTY_GRID_SELECTION,
    );
  });

  it('clicking one item of a multi-selection collapses it to that item', () => {
    expect(applyGridClickSelection(ORDER, state(['a', 'c', 'e'], 'a'), 'c', PLAIN)).toEqual(
      state(['c'], 'c'),
    );
    expect(applyGridClickSelection(ORDER, state(['a', 'c', 'e'], 'a'), 'b', PLAIN)).toEqual(
      state(['b'], 'b'),
    );
  });
});

describe('applyGridClickSelection — Ctrl / Cmd click', () => {
  it('toggles items and keeps the selected list in display order', () => {
    const added = applyGridClickSelection(ORDER, state(['a'], 'a'), 'e', CTRL);
    expect(added).toEqual(state(['a', 'e'], 'a'));
    const addedMiddle = applyGridClickSelection(ORDER, added, 'c', CTRL);
    expect(addedMiddle).toEqual(state(['a', 'c', 'e'], 'a'));
    const removed = applyGridClickSelection(ORDER, addedMiddle, 'c', CTRL);
    expect(removed).toEqual(state(['a', 'e'], 'a'));
  });

  it('treats Cmd (metaKey) like Ctrl', () => {
    expect(applyGridClickSelection(ORDER, state(['a'], 'a'), 'b', META)).toEqual(state(['a', 'b'], 'a'));
  });

  it('keeps a visible anchor even when the anchor itself is toggled off', () => {
    expect(applyGridClickSelection(ORDER, state(['b'], 'b'), 'b', CTRL)).toEqual(state([], 'b'));
    expect(applyGridClickSelection(ORDER, state(['a', 'c'], 'a'), 'a', CTRL)).toEqual(state(['c'], 'a'));
  });

  it('uses the toggled target as anchor when the old anchor is not visible', () => {
    expect(applyGridClickSelection(ORDER, state(['a'], 'gone'), 'c', CTRL)).toEqual(
      state(['a', 'c'], 'c'),
    );
    expect(applyGridClickSelection(ORDER, state(['a'], 'gone'), 'a', CTRL)).toEqual(state([], 'a'));
    // The anchor was pruned because it is no longer in this filtered scope.
    expect(applyGridClickSelection(['a', 'c'], state(['a'], 'b'), 'c', CTRL)).toEqual(
      state(['a', 'c'], 'c'),
    );
  });

  it('drops selected IDs that are not in the current order', () => {
    expect(applyGridClickSelection(['a', 'c'], state(['a', 'b'], 'b'), 'c', CTRL)).toEqual(
      state(['a', 'c'], 'c'),
    );
  });
});

describe('applyGridClickSelection — Shift click', () => {
  it('selects the inclusive range forwards and backwards, keeping the anchor', () => {
    expect(applyGridClickSelection(ORDER, state(['b'], 'b'), 'd', SHIFT)).toEqual(
      state(['b', 'c', 'd'], 'b'),
    );
    expect(applyGridClickSelection(ORDER, state(['d'], 'd'), 'b', SHIFT)).toEqual(
      state(['b', 'c', 'd'], 'd'),
    );
  });

  it('replaces the previous selection with the new range', () => {
    expect(applyGridClickSelection(ORDER, state(['a', 'e'], 'c'), 'd', SHIFT)).toEqual(
      state(['c', 'd'], 'c'),
    );
  });

  it('keeps the anchor across consecutive Shift clicks', () => {
    const first = applyGridClickSelection(ORDER, state(['b'], 'b'), 'd', SHIFT);
    expect(applyGridClickSelection(ORDER, first, 'e', SHIFT)).toEqual(
      state(['b', 'c', 'd', 'e'], 'b'),
    );
  });

  it('falls back to a plain click when the anchor is null or no longer visible', () => {
    expect(applyGridClickSelection(ORDER, state([], null), 'c', SHIFT)).toEqual(state(['c'], 'c'));
    expect(applyGridClickSelection(ORDER, state(['b', 'c'], 'gone'), 'd', SHIFT)).toEqual(
      state(['d'], 'd'),
    );
    expect(applyGridClickSelection(['c', 'd', 'e'], state(['c'], 'a'), 'e', SHIFT)).toEqual(
      state(['e'], 'e'),
    );
    // The plain-click fallback keeps the "click the sole selected item again" rule.
    expect(applyGridClickSelection(ORDER, state(['c'], null), 'c', SHIFT)).toEqual(
      EMPTY_GRID_SELECTION,
    );
  });

  it('lets Shift win over Ctrl/Cmd when an anchor is visible', () => {
    expect(applyGridClickSelection(ORDER, state(['b'], 'b'), 'd', SHIFT_CTRL)).toEqual(
      state(['b', 'c', 'd'], 'b'),
    );
  });

  it('falls back to a plain click, not a Ctrl toggle, when Shift has no visible anchor', () => {
    expect(applyGridClickSelection(ORDER, state(['a'], null), 'c', SHIFT_CTRL)).toEqual(
      state(['c'], 'c'),
    );
  });

  it('selects only the anchor when Shift-clicking the anchor itself', () => {
    expect(applyGridClickSelection(ORDER, state(['a', 'c'], 'c'), 'c', SHIFT)).toEqual(
      state(['c'], 'c'),
    );
  });
});

describe('applyGridClickSelection — persistent player selection', () => {
  it('adds a plain click to the existing selection instead of replacing it', () => {
    expect(applyGridClickSelection(ORDER, state(['a', 'c'], 'a'), 'e', PLAIN, true)).toEqual(
      state(['a', 'c', 'e'], 'e'),
    );
  });

  it('clicking a selected card again removes only that card', () => {
    expect(applyGridClickSelection(ORDER, state(['a', 'c'], 'a'), 'c', PLAIN, true)).toEqual(
      state(['a'], 'c'),
    );
    expect(applyGridClickSelection(ORDER, state(['c'], 'c'), 'c', PLAIN, true)).toEqual(
      state([], 'c'),
    );
  });

  it('keeps Shift-range additions alongside the current selection', () => {
    expect(applyGridClickSelection(ORDER, state(['a', 'e'], 'c'), 'd', SHIFT, true)).toEqual(
      state(['a', 'c', 'd', 'e'], 'd'),
    );
  });

  it('chains Shift ranges from the last clicked position, not the first selected item', () => {
    let current = state(['a'], 'a');
    current = applyGridClickSelection(ORDER, current, 'c', PLAIN, true);
    expect(current).toEqual(state(['a', 'c'], 'c'));
    current = applyGridClickSelection(ORDER, current, 'e', SHIFT, true);
    expect(current).toEqual(state(['a', 'c', 'd', 'e'], 'e'));
    current = applyGridClickSelection(ORDER, current, 'b', SHIFT, true);
    expect(current).toEqual(state(['a', 'b', 'c', 'd', 'e'], 'b'));
  });
});

describe('applyGridClickSelection — target outside the order', () => {
  it('returns the original state unchanged for every modifier', () => {
    const current = state(['a', 'b'], 'a');
    expect(applyGridClickSelection(ORDER, current, 'z', PLAIN)).toBe(current);
    expect(applyGridClickSelection(ORDER, current, 'z', CTRL)).toBe(current);
    expect(applyGridClickSelection(ORDER, current, 'z', META)).toBe(current);
    expect(applyGridClickSelection(ORDER, current, 'z', SHIFT)).toBe(current);
  });

  it('returns the original state unchanged even when it holds stale IDs', () => {
    const current = state(['b', 'gone'], 'gone');
    expect(applyGridClickSelection(['a', 'b'], current, 'z', PLAIN)).toBe(current);
  });
});

describe('applyGridClickSelection — pruning against the order', () => {
  it('drops selected IDs that are no longer in the order', () => {
    expect(applyGridClickSelection(['a', 'c'], state(['a', 'b'], 'b'), 'c', CTRL)).toEqual(
      state(['a', 'c'], 'c'),
    );
    expect(applyGridClickSelection(['a', 'c'], state(['a', 'b'], 'a'), 'a', PLAIN)).toEqual(
      EMPTY_GRID_SELECTION,
    );
  });

  it('drops an anchor that is no longer in the order', () => {
    expect(applyGridClickSelection(['b', 'c'], state(['b'], 'a'), 'c', PLAIN)).toEqual(
      state(['c'], 'c'),
    );
    expect(applyGridClickSelection(['b', 'c'], state(['b', 'a'], 'a'), 'c', SHIFT)).toEqual(
      state(['c'], 'c'),
    );
  });

  it('returns selected IDs in display order even if the previous selection was not', () => {
    expect(applyGridClickSelection(ORDER, state(['e', 'a'], 'e'), 'c', CTRL)).toEqual(
      state(['a', 'c', 'e'], 'e'),
    );
  });

  it('de-duplicates the order by first occurrence', () => {
    const first = applyGridClickSelection(['a', 'b', 'a'], state([], null), 'a', PLAIN);
    expect(applyGridClickSelection(['a', 'b', 'a'], first, 'b', SHIFT)).toEqual(
      state(['a', 'b'], 'a'),
    );
  });
});

describe('mergeGridMarqueeSelection', () => {
  it('non-additive marquee selects only hits in display order', () => {
    expect(mergeGridMarqueeSelection(ORDER, ['a', 'e'], ['d', 'b', 'd'], false, 'a')).toEqual(
      state(['b', 'd'], 'b'),
    );
  });

  it('non-additive marquee clears the selection when nothing is hit', () => {
    expect(mergeGridMarqueeSelection(ORDER, ['a', 'e'], [], false, 'e')).toEqual(
      EMPTY_GRID_SELECTION,
    );
  });

  it('additive marquee unions the base selection and the hits', () => {
    expect(mergeGridMarqueeSelection(ORDER, ['a', 'e'], ['c', 'c'], true, 'e')).toEqual(
      state(['a', 'c', 'e'], 'e'),
    );
  });

  it('additive marquee keeps the supplied anchor only when it stays selected', () => {
    expect(mergeGridMarqueeSelection(ORDER, ['a', 'e'], ['c'], true, 'a')).toEqual(
      state(['a', 'c', 'e'], 'a'),
    );
    expect(mergeGridMarqueeSelection(ORDER, ['a', 'e'], ['c'], true, 'b')).toEqual(
      state(['a', 'c', 'e'], 'a'),
    );
    expect(mergeGridMarqueeSelection(ORDER, ['a', 'e'], ['c'], true, null)).toEqual(
      state(['a', 'c', 'e'], 'a'),
    );
  });

  it('additive marquee with an empty base selects hits and anchors the first hit', () => {
    expect(mergeGridMarqueeSelection(ORDER, [], ['c'], true, 'e')).toEqual(state(['c'], 'c'));
  });

  it('additive marquee with no hits keeps the base selection', () => {
    expect(mergeGridMarqueeSelection(ORDER, ['b', 'd'], [], true, 'b')).toEqual(
      state(['b', 'd'], 'b'),
    );
  });

  it('drops base IDs and hits that are outside the current order', () => {
    expect(
      mergeGridMarqueeSelection(['a', 'c', 'e'], ['a', 'gone'], ['c', 'gone', 'z'], true, 'gone'),
    ).toEqual(state(['a', 'c'], 'a'));
    expect(mergeGridMarqueeSelection(['a', 'c', 'e'], ['a', 'e'], ['e', 'z'], false, 'a')).toEqual(
      state(['e'], 'e'),
    );
  });

  it('de-duplicates and orders the passed order by first occurrence', () => {
    expect(mergeGridMarqueeSelection(['c', 'a', 'c'], [], ['a', 'c', 'a'], false, null)).toEqual(
      state(['c', 'a'], 'c'),
    );
  });
});

describe('mergeGridMarqueeSelection — right-drag deselection', () => {
  it('removes hit IDs from the existing selection', () => {
    expect(
      mergeGridMarqueeSelection(ORDER, ['a', 'e'], ['c', 'e'], true, 'a', 'deselect'),
    ).toEqual(state(['a'], 'a'));
    expect(
      mergeGridMarqueeSelection(ORDER, ['a', 'b', 'e'], ['b', 'e'], true, 'a', 'deselect'),
    ).toEqual(state(['a'], 'a'));
  });

  it('leaves the selection intact when nothing selected is hit', () => {
    expect(
      mergeGridMarqueeSelection(ORDER, ['b', 'd'], ['a', 'c'], true, 'b', 'deselect'),
    ).toEqual(state(['b', 'd'], 'b'));
  });

  it('clears the anchor when the last selected item is removed', () => {
    expect(mergeGridMarqueeSelection(ORDER, ['c'], ['c'], true, 'c', 'deselect')).toEqual(
      EMPTY_GRID_SELECTION,
    );
  });
});

describe('selectAllGridSelection', () => {
  it('selects every unique ID and anchors the first', () => {
    expect(selectAllGridSelection(ORDER)).toEqual(state(['a', 'b', 'c', 'd', 'e'], 'a'));
    expect(selectAllGridSelection(['b', 'a', 'b'])).toEqual(state(['b', 'a'], 'b'));
  });

  it('returns an empty selection without an anchor for an empty order', () => {
    expect(selectAllGridSelection([])).toEqual(EMPTY_GRID_SELECTION);
  });
});
