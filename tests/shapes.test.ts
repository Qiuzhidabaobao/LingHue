import { describe, expect, it } from 'vitest';
import {
  SHAPE_TOOLS,
  isShapeTool,
  shapeBounds,
  shapeModifiersFrom,
} from '../src/renderer/editors/texture/core/shapes';
import {
  ellipseFillPoints,
  ellipseOutlinePoints,
  rectFillPoints,
} from '../src/renderer/editors/texture/core/pixels';
import type { Point } from '../src/renderer/editors/texture/core/types';

const NONE = { center: false, regular: false };
const ALT = { center: true, regular: false };
const SHIFT = { center: false, regular: true };
const BOTH = { center: true, regular: true };

function keyOf(point: Point): string {
  return `${point.x},${point.y}`;
}

function spans(from: Point, to: Point): { w: number; h: number } {
  return { w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) };
}

describe('shape modifiers', () => {
  it('exposes only the shape tools as Alt/Shift consumers', () => {
    expect(SHAPE_TOOLS.has('rect')).toBe(true);
    expect(SHAPE_TOOLS.has('ellipse')).toBe(true);
    expect(isShapeTool('rect')).toBe(true);
    expect(isShapeTool('ellipse')).toBe(true);
    // Alt stays "pick colour" for these tools.
    expect(isShapeTool('line')).toBe(false);
    expect(isShapeTool('pencil')).toBe(false);
    expect(isShapeTool('picker')).toBe(false);
  });

  it('snapshots the modifier state of an event', () => {
    expect(shapeModifiersFrom({ altKey: false, shiftKey: false })).toEqual(NONE);
    expect(shapeModifiersFrom({ altKey: true, shiftKey: false })).toEqual(ALT);
    expect(shapeModifiersFrom({ altKey: false, shiftKey: true })).toEqual(SHIFT);
    expect(shapeModifiersFrom({ altKey: true, shiftKey: true })).toEqual(BOTH);
  });
});

describe('shapeBounds', () => {
  it('uses the raw drag corners without modifiers', () => {
    const anchor = { x: 10, y: 10 };
    expect(shapeBounds(anchor, { x: 14, y: 7 }, NONE)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 14, y: 7 },
    });
    // Negative / mixed drags keep their direction; the rasteriser normalises.
    expect(shapeBounds(anchor, { x: 3, y: 16 }, NONE)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 3, y: 16 },
    });
  });

  it('mirrors the drag around the anchor with Alt', () => {
    const anchor = { x: 10, y: 10 };
    const bounds = shapeBounds(anchor, { x: 14, y: 7 }, ALT);
    expect(bounds).toEqual({ from: { x: 6, y: 13 }, to: { x: 14, y: 7 } });
    // The anchor is exactly the centre of the two corners.
    expect((bounds.from.x + bounds.to.x) / 2).toBe(anchor.x);
    expect((bounds.from.y + bounds.to.y) / 2).toBe(anchor.y);
    // The extent is doubled compared with the plain drag.
    expect(spans(bounds.from, bounds.to)).toEqual({ w: 8, h: 6 });
  });

  it('turns the drag into a square with Shift', () => {
    const anchor = { x: 10, y: 10 };
    expect(shapeBounds(anchor, { x: 16, y: 13 }, SHIFT)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 16, y: 16 },
    });
    // Negative x keeps the drag direction instead of folding to the right.
    expect(shapeBounds(anchor, { x: 4, y: 13 }, SHIFT)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 4, y: 16 },
    });
    const negative = shapeBounds(anchor, { x: 4, y: 13 }, SHIFT);
    expect(spans(negative.from, negative.to)).toEqual({ w: 6, h: 6 });
  });

  it('combines Alt + Shift into a centred square / circle', () => {
    const anchor = { x: 10, y: 10 };
    const downRight = shapeBounds(anchor, { x: 14, y: 13 }, BOTH);
    expect(downRight).toEqual({ from: { x: 6, y: 6 }, to: { x: 14, y: 14 } });
    expect(spans(downRight.from, downRight.to)).toEqual({ w: 8, h: 8 });
    expect((downRight.from.x + downRight.to.x) / 2).toBe(anchor.x);
    expect((downRight.from.y + downRight.to.y) / 2).toBe(anchor.y);

    const upRight = shapeBounds(anchor, { x: 14, y: 7 }, BOTH);
    expect(upRight).toEqual({ from: { x: 6, y: 14 }, to: { x: 14, y: 6 } });
    expect(spans(upRight.from, upRight.to)).toEqual({ w: 8, h: 8 });
  });

  it('extends along the other axis when one axis has no drag', () => {
    const anchor = { x: 10, y: 10 };
    // Downwards drag, x = 0: the square extends to the right of the anchor.
    expect(shapeBounds(anchor, { x: 10, y: 16 }, SHIFT)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 16, y: 16 },
    });
    // Upwards drag, x = 0: it mirrors to the same (negative) side.
    expect(shapeBounds(anchor, { x: 10, y: 4 }, SHIFT)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 4, y: 4 },
    });
    // Rightwards drag, y = 0.
    expect(shapeBounds(anchor, { x: 16, y: 10 }, SHIFT)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 16, y: 16 },
    });
    // Leftwards drag, y = 0.
    expect(shapeBounds(anchor, { x: 4, y: 10 }, SHIFT)).toEqual({
      from: { x: 10, y: 10 },
      to: { x: 4, y: 4 },
    });
    // Alt + Shift stays centred while still producing a square.
    expect(shapeBounds(anchor, { x: 10, y: 16 }, BOTH)).toEqual({
      from: { x: 4, y: 4 },
      to: { x: 16, y: 16 },
    });
    // Alt alone keeps the zero extent on the unchanged axis.
    expect(shapeBounds(anchor, { x: 10, y: 16 }, ALT)).toEqual({
      from: { x: 10, y: 4 },
      to: { x: 10, y: 16 },
    });
  });

  it('keeps a zero-length drag at the anchor for every modifier state', () => {
    const anchor = { x: 7, y: 9 };
    for (const modifiers of [NONE, ALT, SHIFT, BOTH]) {
      expect(shapeBounds(anchor, { ...anchor }, modifiers)).toEqual({
        from: { x: 7, y: 9 },
        to: { x: 7, y: 9 },
      });
    }
  });

  it('keeps odd and even square extents exact when rasterised', () => {
    // dx = 6, dy = 2 → extent 6 → a 7×7 inclusive footprint (odd).
    const six = shapeBounds({ x: 4, y: 4 }, { x: 10, y: 6 }, SHIFT);
    expect(rectFillPoints(six.from.x, six.from.y, six.to.x, six.to.y)).toHaveLength(49);
    // dx = 7, dy = 2 → extent 7 → an 8×8 inclusive footprint (even).
    const seven = shapeBounds({ x: 4, y: 4 }, { x: 11, y: 6 }, SHIFT);
    expect(rectFillPoints(seven.from.x, seven.from.y, seven.to.x, seven.to.y)).toHaveLength(64);
  });

  it('rasterises a circle strictly inside the Shift bounding box', () => {
    for (let magnitude = 1; magnitude <= 8; magnitude++) {
      const anchor = { x: 10, y: 10 };
      const bounds = shapeBounds(anchor, { x: 10 + magnitude, y: 10 + magnitude }, SHIFT);
      const left = Math.min(bounds.from.x, bounds.to.x);
      const right = Math.max(bounds.from.x, bounds.to.x);
      const top = Math.min(bounds.from.y, bounds.to.y);
      const bottom = Math.max(bounds.from.y, bounds.to.y);
      expect({ w: right - left + 1, h: bottom - top + 1 }).toEqual({
        w: magnitude + 1,
        h: magnitude + 1,
      });

      const fill = ellipseFillPoints(left, top, right, bottom);
      const outline = ellipseOutlinePoints(left, top, right, bottom);
      expect(fill.length).toBeGreaterThan(0);
      expect(outline.length).toBeGreaterThan(0);
      const fillKeys = new Set(fill.map(keyOf));
      expect(fillKeys.size).toBe(fill.length);

      for (const point of [...fill, ...outline]) {
        expect(point.x).toBeGreaterThanOrEqual(left);
        expect(point.x).toBeLessThanOrEqual(right);
        expect(point.y).toBeGreaterThanOrEqual(top);
        expect(point.y).toBeLessThanOrEqual(bottom);
        expect(fillKeys.has(keyOf(point))).toBe(true);
      }
      // Perfect left/right and top/bottom symmetry for odd and even boxes.
      for (const point of fill) {
        expect(fillKeys.has(`${left + right - point.x},${point.y}`)).toBe(true);
        expect(fillKeys.has(`${point.x},${top + bottom - point.y}`)).toBe(true);
      }
    }
  });

  it('centres an odd-sized circle exactly on the anchor', () => {
    const anchor = { x: 10, y: 10 };
    const bounds = shapeBounds(anchor, { x: 14, y: 13 }, BOTH);
    const left = Math.min(bounds.from.x, bounds.to.x);
    const right = Math.max(bounds.from.x, bounds.to.x);
    const top = Math.min(bounds.from.y, bounds.to.y);
    const bottom = Math.max(bounds.from.y, bounds.to.y);
    const fill = ellipseFillPoints(left, top, right, bottom);
    const fillKeys = new Set(fill.map(keyOf));
    // 2 × 4 + 1 = 9 pixels wide, so the anchor itself is the centre pixel.
    expect({ w: right - left + 1, h: bottom - top + 1 }).toEqual({ w: 9, h: 9 });
    expect(fillKeys.has(keyOf(anchor))).toBe(true);
    for (const point of fill) {
      expect(fillKeys.has(`${anchor.x * 2 - point.x},${point.y}`)).toBe(true);
      expect(fillKeys.has(`${point.x},${anchor.y * 2 - point.y}`)).toBe(true);
    }
  });
});
