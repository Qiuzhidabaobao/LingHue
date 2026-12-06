import { describe, expect, it } from 'vitest';
import {
  SELECTION_TOOL_IDS,
  SELECTION_TOOLS,
  buildSelection,
  cloneSelection,
  combineSelection,
  createSelection,
  ellipseSelectionMask,
  invertSelection,
  isSelectionEmpty,
  isSelectionTool,
  polygonSelectionMask,
  rectSelectionMask,
  selectionBoundarySegments,
  selectionBounds,
  selectionContains,
  selectionCoverage,
} from '../src/renderer/editors/texture/core/selection';
import { bresenham, ellipseFillPoints } from '../src/renderer/editors/texture/core/pixels';
import type { Point, SelectionMask } from '../src/renderer/editors/texture/core/types';

function cellKey(x: number, y: number): string {
  return `${x},${y}`;
}

/** Selected cells as sorted "x,y" keys (row-major order). */
function selectedCells(mask: SelectionMask): string[] {
  const cells: string[] = [];
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[y * mask.width + x] === 255) cells.push(cellKey(x, y));
    }
  }
  return cells;
}

function keySet(points: readonly Point[]): Set<string> {
  return new Set(points.map((point) => cellKey(point.x, point.y)));
}

function expectMasksEqual(actual: SelectionMask, expected: SelectionMask): void {
  expect(actual.width).toBe(expected.width);
  expect(actual.height).toBe(expected.height);
  expect(Array.from(actual.data)).toEqual(Array.from(expected.data));
}

const SQUARE: Point[] = [
  { x: 1, y: 1 },
  { x: 4, y: 1 },
  { x: 4, y: 4 },
  { x: 1, y: 4 },
];

describe('selection tool ids', () => {
  it('lists the selection tools in tool-rail order', () => {
    expect(SELECTION_TOOL_IDS).toEqual(['selectRect', 'selectEllipse', 'selectLasso']);
    expect(SELECTION_TOOLS.size).toBe(3);
    for (const id of SELECTION_TOOL_IDS) {
      expect(SELECTION_TOOLS.has(id)).toBe(true);
      expect(isSelectionTool(id)).toBe(true);
    }
  });

  it('rejects non-selection tools', () => {
    expect(isSelectionTool('pencil')).toBe(false);
    expect(isSelectionTool('rect')).toBe(false);
    expect(isSelectionTool('ellipse')).toBe(false);
    expect(isSelectionTool('')).toBe(false);
    expect(isSelectionTool('selectRect ')).toBe(false);
  });
});

describe('createSelection / queries', () => {
  it('allocates a zeroed document-sized mask', () => {
    const mask = createSelection(4, 3);
    expect(mask.width).toBe(4);
    expect(mask.height).toBe(3);
    expect(mask.data).toHaveLength(12);
    expect(Array.from(mask.data)).toEqual(new Array<number>(12).fill(0));
    expect(isSelectionEmpty(mask)).toBe(true);
    expect(selectionCoverage(mask)).toBe(0);
    expect(selectionBounds(mask)).toBeNull();
    expect(selectionContains(mask, 0, 0)).toBe(false);
    expect(selectionBoundarySegments(mask)).toEqual([]);
  });

  it('clones into an independent buffer', () => {
    const mask = rectSelectionMask(4, 4, { x: 1, y: 1 }, { x: 2, y: 2 });
    const clone = cloneSelection(mask);
    expectMasksEqual(clone, mask);
    expect(clone.data).not.toBe(mask.data);
    clone.data[0] = 255;
    expect(mask.data[0]).toBe(0);
  });

  it('reports coverage, tight bounds and containment', () => {
    const mask = createSelection(6, 5);
    mask.data[2 * 6 + 1] = 255;
    mask.data[3 * 6 + 3] = 255;
    mask.data[3 * 6 + 4] = 255;
    expect(selectionCoverage(mask)).toBe(3);
    expect(selectionBounds(mask)).toEqual({ x: 1, y: 2, w: 4, h: 2 });
    expect(isSelectionEmpty(mask)).toBe(false);
    expect(selectionContains(mask, 1, 2)).toBe(true);
    expect(selectionContains(mask, 4, 3)).toBe(true);
    expect(selectionContains(mask, 2, 2)).toBe(false);
  });

  it('returns false for out-of-range containment', () => {
    const mask = rectSelectionMask(4, 4, { x: 0, y: 0 }, { x: 3, y: 3 });
    expect(selectionContains(mask, -1, 0)).toBe(false);
    expect(selectionContains(mask, 0, -1)).toBe(false);
    expect(selectionContains(mask, 4, 0)).toBe(false);
    expect(selectionContains(mask, 0, 4)).toBe(false);
    expect(selectionContains(mask, 3, 3)).toBe(true);
  });

  it('treats only 255 as selected', () => {
    const mask = createSelection(3, 3);
    mask.data[0] = 128;
    expect(isSelectionEmpty(mask)).toBe(true);
    expect(selectionCoverage(mask)).toBe(0);
    expect(selectionBounds(mask)).toBeNull();
    expect(selectionContains(mask, 0, 0)).toBe(false);
  });

  it('stays safe on invalid canvas sizes', () => {
    const sizes: Array<[number, number]> = [
      [0, 4],
      [-2, 4],
      [4, 0],
      [4, -3],
      [Number.NaN, 4],
      [4, Number.NaN],
      [Number.NaN, Number.NaN],
    ];
    for (const [width, height] of sizes) {
      const mask = createSelection(width, height);
      expect(mask.data).toHaveLength(0);
      expect(isSelectionEmpty(mask)).toBe(true);
      expect(selectionCoverage(mask)).toBe(0);
      expect(selectionBounds(mask)).toBeNull();
      expect(selectionContains(mask, 0, 0)).toBe(false);
      expect(selectionBoundarySegments(mask)).toEqual([]);
      expect(rectSelectionMask(width, height, { x: 0, y: 0 }, { x: 2, y: 2 }).data).toHaveLength(0);
      expect(ellipseSelectionMask(width, height, { x: 0, y: 0 }, { x: 2, y: 2 }).data).toHaveLength(0);
      expect(
        polygonSelectionMask(width, height, [
          { x: 0, y: 0 },
          { x: 2, y: 0 },
          { x: 2, y: 2 },
        ]).data,
      ).toHaveLength(0);
      expect(combineSelection(null, createSelection(width, height), 'replace')).toBeNull();
      expect(invertSelection(createSelection(width, height))).toBeNull();
    }
  });

  it('truncates fractional canvas sizes', () => {
    expect(createSelection(3.9, 2.2).data).toHaveLength(6);
  });
});

describe('rectSelectionMask', () => {
  it('selects the inclusive closed rectangle', () => {
    const mask = rectSelectionMask(8, 8, { x: 1, y: 2 }, { x: 3, y: 4 });
    expect(selectionCoverage(mask)).toBe(9);
    expect(selectionBounds(mask)).toEqual({ x: 1, y: 2, w: 3, h: 3 });
    expect(selectedCells(mask)).toEqual([
      '1,2', '2,2', '3,2',
      '1,3', '2,3', '3,3',
      '1,4', '2,4', '3,4',
    ]);
  });

  it('normalises reverse drags', () => {
    const forward = rectSelectionMask(8, 8, { x: 1, y: 2 }, { x: 3, y: 4 });
    const backward = rectSelectionMask(8, 8, { x: 3, y: 4 }, { x: 1, y: 2 });
    const mixed = rectSelectionMask(8, 8, { x: 3, y: 2 }, { x: 1, y: 4 });
    expectMasksEqual(backward, forward);
    expectMasksEqual(mixed, forward);
  });

  it('matches rectFillPoints cell for cell', () => {
    const mask = rectSelectionMask(9, 7, { x: 5, y: 4 }, { x: 2, y: 1 });
    const expected: Point[] = [];
    for (let y = 1; y <= 4; y++) {
      for (let x = 2; x <= 5; x++) expected.push({ x, y });
    }
    expect(new Set(selectedCells(mask))).toEqual(keySet(expected));
    expect(selectionCoverage(mask)).toBe(expected.length);
  });

  it('clips to the canvas on every side', () => {
    const topLeft = rectSelectionMask(5, 5, { x: -3, y: -2 }, { x: 2, y: 1 });
    expect(selectionCoverage(topLeft)).toBe(6);
    expect(selectionBounds(topLeft)).toEqual({ x: 0, y: 0, w: 3, h: 2 });

    const bottomRight = rectSelectionMask(5, 5, { x: 3, y: 3 }, { x: 9, y: 9 });
    expect(selectionCoverage(bottomRight)).toBe(4);
    expect(selectionBounds(bottomRight)).toEqual({ x: 3, y: 3, w: 2, h: 2 });

    const straddle = rectSelectionMask(5, 5, { x: -10, y: 1 }, { x: 10, y: 2 });
    expect(selectionCoverage(straddle)).toBe(10);
    expect(selectionBounds(straddle)).toEqual({ x: 0, y: 1, w: 5, h: 2 });
  });

  it('is empty when the rectangle lies fully outside the canvas', () => {
    expect(isSelectionEmpty(rectSelectionMask(5, 5, { x: 10, y: 10 }, { x: 12, y: 12 }))).toBe(true);
    expect(isSelectionEmpty(rectSelectionMask(5, 5, { x: -12, y: -10 }, { x: -10, y: -9 }))).toBe(true);
    expect(isSelectionEmpty(rectSelectionMask(5, 5, { x: 5, y: 0 }, { x: 5, y: 4 }))).toBe(true);
  });

  it('keeps a zero-length drag as a single cell', () => {
    const mask = rectSelectionMask(6, 6, { x: 2, y: 3 }, { x: 2, y: 3 });
    expect(selectionCoverage(mask)).toBe(1);
    expect(selectedCells(mask)).toEqual(['2,3']);
  });

  it('truncates fractional drag coordinates to whole pixels', () => {
    const mask = rectSelectionMask(8, 8, { x: 1.9, y: 2.7 }, { x: 3.2, y: 2.1 });
    expect(selectedCells(mask)).toEqual(['1,2', '2,2', '3,2']);
    expect(selectionCoverage(mask)).toBe(3);

    const reversed = rectSelectionMask(8, 8, { x: 3.2, y: 2.1 }, { x: 1.9, y: 2.7 });
    expectMasksEqual(reversed, mask);
  });

  it('never throws on non-finite drag corners', () => {
    expect(isSelectionEmpty(rectSelectionMask(6, 6, { x: Number.NaN, y: 0 }, { x: 2, y: 2 }))).toBe(true);
    // Infinite corners are clamped to a valid (possibly empty) mask, never a throw.
    const huge = rectSelectionMask(6, 6, { x: -Infinity, y: -Infinity }, { x: Infinity, y: Infinity });
    expect(huge.width).toBe(6);
    expect(huge.height).toBe(6);
    expect(huge.data).toHaveLength(36);
  });
});

describe('ellipseSelectionMask', () => {
  it('matches ellipseFillPoints for a non-square bounding box', () => {
    const mask = ellipseSelectionMask(12, 10, { x: 2, y: 2 }, { x: 6, y: 5 });
    expect(new Set(selectedCells(mask))).toEqual(keySet(ellipseFillPoints(2, 2, 6, 5)));
    expect(selectionCoverage(mask)).toBeGreaterThan(0);
  });

  it('matches ellipseFillPoints for a normalised drag', () => {
    const forward = ellipseSelectionMask(12, 12, { x: 1, y: 2 }, { x: 8, y: 6 });
    const backward = ellipseSelectionMask(12, 12, { x: 8, y: 6 }, { x: 1, y: 2 });
    expectMasksEqual(backward, forward);
    expect(new Set(selectedCells(forward))).toEqual(keySet(ellipseFillPoints(1, 2, 8, 6)));
  });

  it('stays inside its inclusive bounding box', () => {
    const boxes: Array<[Point, Point]> = [
      [{ x: 0, y: 0 }, { x: 8, y: 5 }],
      [{ x: 3, y: 1 }, { x: 3, y: 1 }],
      [{ x: 1, y: 1 }, { x: 2, y: 2 }],
      [{ x: 2, y: 4 }, { x: 11, y: 4 }],
    ];
    for (const [from, to] of boxes) {
      const left = Math.min(from.x, to.x);
      const right = Math.max(from.x, to.x);
      const top = Math.min(from.y, to.y);
      const bottom = Math.max(from.y, to.y);
      const mask = ellipseSelectionMask(16, 16, from, to);
      expect(selectionCoverage(mask)).toBeGreaterThan(0);
      const bounds = selectionBounds(mask)!;
      expect(bounds.x).toBeGreaterThanOrEqual(left);
      expect(bounds.y).toBeGreaterThanOrEqual(top);
      expect(bounds.x + bounds.w).toBeLessThanOrEqual(right + 1);
      expect(bounds.y + bounds.h).toBeLessThanOrEqual(bottom + 1);
      for (const cell of selectedCells(mask)) {
        const [x, y] = cell.split(',').map(Number);
        expect(x).toBeGreaterThanOrEqual(left);
        expect(x).toBeLessThanOrEqual(right);
        expect(y).toBeGreaterThanOrEqual(top);
        expect(y).toBeLessThanOrEqual(bottom);
      }
    }
  });

  it('is left/right and top/bottom symmetric', () => {
    const boxes: Array<[Point, Point]> = [
      [{ x: 0, y: 0 }, { x: 7, y: 4 }],
      [{ x: 2, y: 1 }, { x: 8, y: 7 }],
      [{ x: 1, y: 1 }, { x: 5, y: 5 }],
      [{ x: 4, y: 4 }, { x: 5, y: 6 }],
    ];
    for (const [from, to] of boxes) {
      const left = Math.min(from.x, to.x);
      const right = Math.max(from.x, to.x);
      const top = Math.min(from.y, to.y);
      const bottom = Math.max(from.y, to.y);
      const mask = ellipseSelectionMask(16, 16, from, to);
      const cells = new Set(selectedCells(mask));
      for (const key of cells) {
        const [x, y] = key.split(',').map(Number);
        expect(cells.has(cellKey(left + right - x, y))).toBe(true);
        expect(cells.has(cellKey(x, top + bottom - y))).toBe(true);
      }
    }
  });

  it('keeps round shapes round and small boxes full', () => {
    const square = ellipseSelectionMask(10, 10, { x: 0, y: 0 }, { x: 8, y: 8 });
    // Pixel-centre ellipse in an odd box is symmetric around the centre cell.
    expect(selectionContains(square, 4, 4)).toBe(true);
    expect(selectionContains(square, 0, 0)).toBe(false);
    expect(selectionContains(square, 8, 8)).toBe(false);

    const tiny = ellipseSelectionMask(5, 5, { x: 1, y: 1 }, { x: 2, y: 2 });
    expect(selectionCoverage(tiny)).toBe(4);

    const single = ellipseSelectionMask(5, 5, { x: 2, y: 3 }, { x: 2, y: 3 });
    expect(selectedCells(single)).toEqual(['2,3']);
  });

  it('drops cells pushed outside the canvas', () => {
    const mask = ellipseSelectionMask(4, 4, { x: -3, y: -3 }, { x: 2, y: 2 });
    expect(selectionBounds(mask)).not.toBeNull();
    const bounds = selectionBounds(mask)!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.w).toBeLessThanOrEqual(4);
    expect(bounds.y + bounds.h).toBeLessThanOrEqual(4);
  });

  it('never throws on non-finite drag corners', () => {
    expect(isSelectionEmpty(ellipseSelectionMask(6, 6, { x: Infinity, y: 0 }, { x: 2, y: 2 }))).toBe(true);
    expect(isSelectionEmpty(ellipseSelectionMask(6, 6, { x: Number.NaN, y: 0 }, { x: 2, y: 2 }))).toBe(true);
  });
});

describe('polygonSelectionMask', () => {
  it('selects the interior cells of a square lasso', () => {
    const mask = polygonSelectionMask(8, 8, SQUARE);
    // Cell centres inside (1..4, 1..4) are x/y = 1..3.
    expect(selectionCoverage(mask)).toBe(9);
    expect(selectionBounds(mask)).toEqual({ x: 1, y: 1, w: 3, h: 3 });
    expect(selectionContains(mask, 1, 1)).toBe(true);
    expect(selectionContains(mask, 3, 3)).toBe(true);
    // Vertices themselves sit on cell corners, not inside.
    expect(selectionContains(mask, 4, 4)).toBe(false);
    expect(selectionContains(mask, 0, 0)).toBe(false);
  });

  it('selects a right triangle with the expected cell count', () => {
    const mask = polygonSelectionMask(10, 10, [
      { x: 0, y: 0 },
      { x: 6, y: 0 },
      { x: 0, y: 6 },
    ]);
    // Cell centres satisfy x + y < 5, i.e. 15 integer pairs with x + y <= 4.
    expect(selectionCoverage(mask)).toBe(15);
    expect(selectionContains(mask, 0, 0)).toBe(true);
    expect(selectionContains(mask, 4, 0)).toBe(true);
    expect(selectionContains(mask, 5, 0)).toBe(false);
    expect(selectionContains(mask, 0, 5)).toBe(false);
    expect(selectionContains(mask, 3, 3)).toBe(false);
  });

  it('handles a single point', () => {
    const mask = polygonSelectionMask(5, 5, [{ x: 2, y: 3 }]);
    expect(selectedCells(mask)).toEqual(['2,3']);

    const fractional = polygonSelectionMask(5, 5, [{ x: 2.9, y: 3.7 }]);
    expect(selectedCells(fractional)).toEqual(['2,3']);

    expect(isSelectionEmpty(polygonSelectionMask(5, 5, [{ x: 10, y: 10 }]))).toBe(true);
    expect(isSelectionEmpty(polygonSelectionMask(5, 5, []))).toBe(true);
    expect(isSelectionEmpty(polygonSelectionMask(5, 5, [{ x: Number.NaN, y: 0 }]))).toBe(true);
  });

  it('traces a straight line for two points', () => {
    const mask = polygonSelectionMask(8, 8, [
      { x: 1, y: 1 },
      { x: 6, y: 4 },
    ]);
    expect(new Set(selectedCells(mask))).toEqual(keySet(bresenham(1, 1, 6, 4)));
    expect(selectionCoverage(mask)).toBeGreaterThanOrEqual(6);
  });

  it('treats repeated points as one cell', () => {
    const mask = polygonSelectionMask(5, 5, [
      { x: 2, y: 2 },
      { x: 2, y: 2 },
      { x: 2, y: 2 },
    ]);
    expect(selectedCells(mask)).toEqual(['2,2']);
  });

  it('falls back to the outline for a degenerate (collinear) lasso', () => {
    const mask = polygonSelectionMask(8, 8, [
      { x: 1, y: 1 },
      { x: 5, y: 1 },
      { x: 3, y: 1 },
    ]);
    expect(selectedCells(mask)).toEqual(['1,1', '2,1', '3,1', '4,1', '5,1']);
  });

  it('does not throw on a self-intersecting (bow-tie) lasso', () => {
    const points: Point[] = [
      { x: 1, y: 1 },
      { x: 6, y: 6 },
      { x: 6, y: 1 },
      { x: 1, y: 6 },
    ];
    const first = polygonSelectionMask(8, 8, points);
    const second = polygonSelectionMask(8, 8, points);
    expect(Array.from(first.data)).toEqual(Array.from(second.data));
    expect(selectionCoverage(first)).toBeGreaterThan(0);
    expect(selectionBounds(first)).not.toBeNull();
  });

  it('clips a lasso that extends past the canvas', () => {
    const mask = polygonSelectionMask(5, 5, [
      { x: -2, y: -2 },
      { x: 2, y: -2 },
      { x: 2, y: 2 },
      { x: -2, y: 2 },
    ]);
    expect(selectionCoverage(mask)).toBe(4);
    expect(selectionBounds(mask)).toEqual({ x: 0, y: 0, w: 2, h: 2 });
    for (const cell of selectedCells(mask)) {
      const [x, y] = cell.split(',').map(Number);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(5);
      expect(y).toBeLessThan(5);
    }
  });

  it('tolerates a repeated closing vertex', () => {
    const closed = polygonSelectionMask(8, 8, [...SQUARE, { x: 1, y: 1 }]);
    expectMasksEqual(closed, polygonSelectionMask(8, 8, SQUARE));
  });

  it('is symmetric for a trapezoid whose edges avoid cell centres', () => {
    // Vertices span x = 0..6; cell centres are x = 0.5..5.5, so the mirror is
    // x -> 5 - x (the slanted sides never pass through a cell centre).
    const mask = polygonSelectionMask(8, 8, [
      { x: 0, y: 0 },
      { x: 6, y: 0 },
      { x: 5, y: 4 },
      { x: 1, y: 4 },
    ]);
    expect(selectionCoverage(mask)).toBeGreaterThan(0);
    const cells = new Set(selectedCells(mask));
    for (const key of cells) {
      const [x, y] = key.split(',').map(Number);
      expect(cells.has(cellKey(5 - x, y))).toBe(true);
    }
    // The wide top row and the narrow bottom row prove the outline is followed.
    expect(cells.has(cellKey(0, 0))).toBe(true);
    expect(cells.has(cellKey(5, 0))).toBe(true);
    expect(cells.has(cellKey(0, 3))).toBe(false);
    expect(cells.has(cellKey(5, 3))).toBe(false);
  });
});

describe('combineSelection', () => {
  const base = rectSelectionMask(10, 10, { x: 1, y: 1 }, { x: 3, y: 3 });

  it('replace returns a copy of the new mask and ignores the base', () => {
    const next = rectSelectionMask(10, 10, { x: 5, y: 5 }, { x: 6, y: 6 });
    const combined = combineSelection(base, next, 'replace')!;
    expect(selectionCoverage(combined)).toBe(4);
    expect(selectionBounds(combined)).toEqual({ x: 5, y: 5, w: 2, h: 2 });
    expect(selectionContains(combined, 1, 1)).toBe(false);
    expect(combined).not.toBe(next);
    next.data[0] = 255;
    expect(selectionContains(combined, 0, 0)).toBe(false);

    expect(combineSelection(base, createSelection(10, 10), 'replace')).toBeNull();
    expect(combineSelection(null, next, 'replace')).not.toBeNull();
  });

  it('add unions the masks (overlap counted once)', () => {
    const next = rectSelectionMask(10, 10, { x: 3, y: 3 }, { x: 4, y: 4 });
    const combined = combineSelection(base, next, 'add')!;
    expect(selectionCoverage(combined)).toBe(9 + 4 - 1);
    expect(selectionContains(combined, 1, 1)).toBe(true);
    expect(selectionContains(combined, 4, 4)).toBe(true);
    expect(selectionBounds(combined)).toEqual({ x: 1, y: 1, w: 4, h: 4 });
  });

  it('add starts from the new mask when there is no base', () => {
    const next = rectSelectionMask(10, 10, { x: 2, y: 2 }, { x: 3, y: 3 });
    expectMasksEqual(combineSelection(null, next, 'add')!, next);
    expect(combineSelection(null, createSelection(10, 10), 'add')).toBeNull();
  });

  it('subtract removes the new mask from the base', () => {
    const combined = combineSelection(
      base,
      rectSelectionMask(10, 10, { x: 2, y: 2 }, { x: 2, y: 2 }),
      'subtract',
    )!;
    expect(selectionCoverage(combined)).toBe(8);
    expect(selectionContains(combined, 2, 2)).toBe(false);
    expect(selectionContains(combined, 1, 1)).toBe(true);
  });

  it('subtract returns null once nothing is left', () => {
    expect(combineSelection(base, base, 'subtract')).toBeNull();
    expect(
      combineSelection(base, rectSelectionMask(10, 10, { x: 0, y: 0 }, { x: 9, y: 9 }), 'subtract'),
    ).toBeNull();
    expect(combineSelection(null, base, 'subtract')).toBeNull();
    // Subtracting nothing keeps the base.
    expectMasksEqual(combineSelection(base, createSelection(10, 10), 'subtract')!, base);
  });
});

describe('invertSelection', () => {
  it('flips the selected cells', () => {
    const rect = rectSelectionMask(4, 4, { x: 0, y: 0 }, { x: 1, y: 1 });
    const inverted = invertSelection(rect)!;
    expect(selectionCoverage(inverted)).toBe(12);
    expect(selectionContains(inverted, 0, 0)).toBe(false);
    expect(selectionContains(inverted, 2, 2)).toBe(true);
    expect(selectionBounds(inverted)).toEqual({ x: 0, y: 0, w: 4, h: 4 });
  });

  it('inverts an empty mask to a full one and the reverse to null', () => {
    const empty = createSelection(4, 3);
    const full = invertSelection(empty)!;
    expect(selectionCoverage(full)).toBe(12);
    expect(isSelectionEmpty(full)).toBe(false);
    expect(invertSelection(full)).toBeNull();
    expect(invertSelection(rectSelectionMask(4, 3, { x: 0, y: 0 }, { x: 3, y: 2 }))).toBeNull();
  });

  it('keeps a zero-sized mask empty', () => {
    expect(invertSelection(createSelection(0, 4))).toBeNull();
  });
});

describe('selectionBoundarySegments', () => {
  function segmentKeys(mask: SelectionMask): Set<string> {
    return new Set(selectionBoundarySegments(mask).map((segment) => segment.join(',')));
  }

  it('emits four edges for a 1x1 selection', () => {
    const mask = rectSelectionMask(5, 5, { x: 2, y: 3 }, { x: 2, y: 3 });
    const segments = selectionBoundarySegments(mask);
    expect(segments).toHaveLength(4);
    expect(new Set(segments.map((segment) => segment.join(',')))).toEqual(
      new Set(['2,3,3,3', '2,4,3,4', '2,3,2,4', '3,3,3,4']),
    );
  });

  it('emits the canvas perimeter for a fully selected canvas', () => {
    expect(selectionBoundarySegments(rectSelectionMask(4, 3, { x: 0, y: 0 }, { x: 3, y: 2 }))).toHaveLength(
      2 * (4 + 3),
    );
    expect(selectionBoundarySegments(createSelection(4, 3))).toEqual([]);
  });

  it('counts the outer perimeter of a rectangle', () => {
    for (let w = 1; w <= 4; w++) {
      for (let h = 1; h <= 3; h++) {
        const mask = rectSelectionMask(w + 3, h + 3, { x: 1, y: 1 }, { x: w, y: h });
        expect(selectionBoundarySegments(mask)).toHaveLength(2 * (w + h));
      }
    }
  });

  it('outlines a selection anchored to the canvas border', () => {
    // A selection touching the top-left corner still gets a full outline: the
    // canvas edge is a real selection boundary for the marching ants.
    const corner = rectSelectionMask(5, 5, { x: 0, y: 0 }, { x: 2, y: 2 });
    const segments = selectionBoundarySegments(corner);
    expect(segments).toHaveLength(12);
  });

  it('never repeats an edge', () => {
    const shape = polygonSelectionMask(10, 10, [
      { x: 1, y: 1 },
      { x: 6, y: 1 },
      { x: 6, y: 3 },
      { x: 3, y: 3 },
      { x: 3, y: 6 },
      { x: 1, y: 6 },
    ]);
    const segments = selectionBoundarySegments(shape);
    const keys = new Set(segments.map((segment) => segment.join(',')));
    expect(keys.size).toBe(segments.length);
    // Diagonal neighbours share no edge, so two separate cells have 8 edges.
    const diagonal = createSelection(4, 4);
    diagonal.data[1 * 4 + 1] = 255;
    diagonal.data[2 * 4 + 2] = 255;
    expect(selectionBoundarySegments(diagonal)).toHaveLength(8);
  });

  it('outlines holes as well as the outer border', () => {
    const donut = rectSelectionMask(5, 5, { x: 1, y: 1 }, { x: 3, y: 3 });
    donut.data[2 * 5 + 2] = 0;
    const segments = selectionBoundarySegments(donut);
    expect(segments).toHaveLength(12 + 4);
    expect(segmentKeys(donut).size).toBe(segments.length);
    // The hole contributes exactly its four sides, pointing into the hole.
    const holeEdges = segments.filter(
      (segment) => segment[0] >= 2 && segment[0] <= 3 && segment[1] >= 2 && segment[1] <= 3,
    );
    expect(holeEdges).toHaveLength(4);
  });
});

describe('buildSelection commit path', () => {
  it('commits a rect drag using only the first and last point', () => {
    const mask = buildSelection(
      8,
      8,
      'rect',
      [
        { x: 1, y: 1 },
        { x: 9, y: 9 },
        { x: 3, y: 2 },
      ],
      'replace',
      null,
    )!;
    expect(selectionCoverage(mask)).toBe(6);
    expectMasksEqual(mask, rectSelectionMask(8, 8, { x: 1, y: 1 }, { x: 3, y: 2 }));
  });

  it('clips a rect drag in the commit path', () => {
    const mask = buildSelection(8, 8, 'rect', [{ x: 1, y: 1 }, { x: 9, y: 9 }], 'replace', null)!;
    expect(selectionCoverage(mask)).toBe(49);
    expect(selectionBounds(mask)).toEqual({ x: 1, y: 1, w: 7, h: 7 });
  });

  it('commits an ellipse drag through ellipseSelectionMask', () => {
    const mask = buildSelection(10, 10, 'ellipse', [{ x: 2, y: 2 }, { x: 6, y: 4 }], 'replace', null)!;
    expectMasksEqual(mask, ellipseSelectionMask(10, 10, { x: 2, y: 2 }, { x: 6, y: 4 }));
  });

  it('commits a lasso drag through polygonSelectionMask', () => {
    const mask = buildSelection(8, 8, 'lasso', SQUARE, 'replace', null)!;
    expectMasksEqual(mask, polygonSelectionMask(8, 8, SQUARE));
    expect(selectionCoverage(mask)).toBe(9);
  });

  it('honours add / subtract / replace modes', () => {
    const base = rectSelectionMask(10, 10, { x: 1, y: 1 }, { x: 2, y: 2 });
    const added = buildSelection(10, 10, 'rect', [{ x: 4, y: 4 }, { x: 5, y: 5 }], 'add', base)!;
    expect(selectionCoverage(added)).toBe(8);

    const replaced = buildSelection(10, 10, 'rect', [{ x: 6, y: 6 }, { x: 7, y: 7 }], 'replace', base)!;
    expect(selectionCoverage(replaced)).toBe(4);
    expect(selectionContains(replaced, 1, 1)).toBe(false);

    const removed = buildSelection(10, 10, 'rect', [{ x: 1, y: 1 }, { x: 2, y: 2 }], 'subtract', base);
    expect(removed).toBeNull();
  });

  it('handles empty drags', () => {
    const base = rectSelectionMask(8, 8, { x: 1, y: 1 }, { x: 2, y: 2 });
    expect(buildSelection(8, 8, 'rect', [], 'replace', base)).toBeNull();
    expect(buildSelection(8, 8, 'ellipse', [], 'replace', null)).toBeNull();
    expect(buildSelection(8, 8, 'lasso', [], 'replace', null)).toBeNull();
    // Subtracting an empty drag keeps the base untouched.
    expectMasksEqual(buildSelection(8, 8, 'rect', [], 'subtract', base)!, base);
    expectMasksEqual(buildSelection(8, 8, 'lasso', [], 'add', base)!, base);
  });

  it('returns null for empty canvases', () => {
    expect(buildSelection(0, 8, 'rect', [{ x: 0, y: 0 }, { x: 1, y: 1 }], 'replace', null)).toBeNull();
    expect(buildSelection(Number.NaN, 8, 'lasso', SQUARE, 'replace', null)).toBeNull();
  });
});
