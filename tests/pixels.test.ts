import { describe, expect, it } from 'vitest';
import {
  BRUSH_SIZE_MAX,
  BRUSH_SIZE_MIN,
  BRUSH_SIZE_PRESETS,
  blitImageOver,
  brushOffset,
  createImage,
  diffBounds,
  ellipseFillPoints,
  ellipseOutlinePoints,
  ellipsePreviewPoints,
  linePreviewPoints,
  normalizeBrushSize,
  paintEllipse,
  paintPoint,
  readPixel,
  rectPreviewPoints,
  rotateFrameRegion,
  scaleFrameRegion,
  stampBrush,
  writePixel,
} from '../src/renderer/editors/texture/core/pixels';
import type { PaintOptions, Point, Rgba, RgbaImage } from '../src/renderer/editors/texture/core/types';
import {
  COMPARE_SCALE_MAX,
  COMPARE_SCALE_MIN,
  compareGeometry,
  normalizeCompareScale,
  referenceSourceRect,
} from '../src/renderer/editors/texture/core/compare';

const RED: Rgba = [255, 0, 0, 255];

function painted(image: RgbaImage): number {
  let count = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] > 0) count += 1;
  return count;
}

function paintedPoints(image: RgbaImage): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] > 0) points.push({ x, y });
    }
  }
  return points;
}

function keyOf(point: { x: number; y: number }): string {
  return `${point.x},${point.y}`;
}

function keySet(points: ReadonlyArray<Point>): Set<string> {
  return new Set(points.map(keyOf));
}

function options(
  overrides: Partial<PaintOptions> = {},
  filled = false,
): PaintOptions & { filled: boolean } {
  return {
    area: { x: 0, y: 0, w: 16, h: 16 },
    size: 1,
    color: RED,
    mode: 'paint',
    symmetry: 'off',
    filled,
    ...overrides,
  };
}

describe('brush size', () => {
  it('clamps to an integer edge in 1..64', () => {
    expect(BRUSH_SIZE_PRESETS).toEqual([1, 2, 4]);
    expect(normalizeBrushSize(0)).toBe(BRUSH_SIZE_MIN);
    expect(normalizeBrushSize(-9)).toBe(1);
    expect(normalizeBrushSize(1)).toBe(1);
    expect(normalizeBrushSize(2.4)).toBe(2);
    expect(normalizeBrushSize(4.6)).toBe(5);
    expect(normalizeBrushSize(7)).toBe(7);
    expect(normalizeBrushSize(64)).toBe(BRUSH_SIZE_MAX);
    expect(normalizeBrushSize(65)).toBe(64);
    expect(normalizeBrushSize(Number.NaN)).toBe(1);
    expect(normalizeBrushSize(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('anchors odd brushes centred and even brushes on the top-left cell', () => {
    expect(brushOffset(1)).toBe(0);
    expect(brushOffset(2)).toBe(0);
    expect(brushOffset(3)).toBe(-1);
    expect(brushOffset(4)).toBe(-1);
    expect(brushOffset(7)).toBe(-3);
    expect(brushOffset(8)).toBe(-3);
  });
});

describe('square brush stamping', () => {
  it.each([
    { size: 1, expected: { x: 8, y: 8, w: 1, h: 1 } },
    { size: 2, expected: { x: 8, y: 8, w: 2, h: 2 } },
    { size: 4, expected: { x: 7, y: 7, w: 4, h: 4 } },
    { size: 7, expected: { x: 5, y: 5, w: 7, h: 7 } },
  ])('stamps an exact $size×$size square', ({ size, expected }) => {
    const image = createImage(16, 16);
    const area = { x: 0, y: 0, w: 16, h: 16 };
    const rect = stampBrush(image, 8, 8, size, RED, 'paint', area);
    expect(rect).toEqual(expected);
    expect(painted(image)).toBe(size * size);

    const points = paintedPoints(image);
    expect(new Set(points.map((p) => p.x)).size).toBe(size);
    expect(new Set(points.map((p) => p.y)).size).toBe(size);
    const minX = Math.min(...points.map((p) => p.x));
    const minY = Math.min(...points.map((p) => p.y));
    const maxX = Math.max(...points.map((p) => p.x));
    const maxY = Math.max(...points.map((p) => p.y));
    expect(maxX - minX + 1).toBe(size);
    expect(maxY - minY + 1).toBe(size);
    expect(points.every((p) => p.x >= area.x && p.y >= area.y)).toBe(true);
  });

  it('clips a large square against the image bounds without rounding corners', () => {
    const image = createImage(8, 8);
    const area = { x: 0, y: 0, w: 8, h: 8 };
    expect(stampBrush(image, 0, 0, 7, RED, 'paint', area)).toEqual({
      x: 0,
      y: 0,
      w: 4,
      h: 4,
    });
    expect(painted(image)).toBe(16);

    const four = createImage(8, 8);
    expect(stampBrush(four, 0, 0, 4, RED, 'paint', area)).toEqual({
      x: 0,
      y: 0,
      w: 3,
      h: 3,
    });
    expect(painted(four)).toBe(9);
  });

  it('clips to an animation frame band (area) on every edge', () => {
    const image = createImage(8, 12);
    const area = { x: 0, y: 8, w: 8, h: 4 };
    expect(stampBrush(image, 4, 8, 7, RED, 'paint', area)).toEqual({
      x: 1,
      y: 8,
      w: 7,
      h: 4,
    });
    expect(painted(image)).toBe(28);
    expect(paintedPoints(image).every((p) => p.y >= 8)).toBe(true);

    const inset = createImage(12, 12);
    const insetArea = { x: 4, y: 4, w: 4, h: 4 };
    expect(stampBrush(inset, 5, 5, 7, RED, 'paint', insetArea)).toEqual({
      x: 4,
      y: 4,
      w: 4,
      h: 4,
    });
    expect(painted(inset)).toBe(16);
  });

  it('erases the same square region', () => {
    const image = createImage(16, 16);
    const area = { x: 0, y: 0, w: 16, h: 16 };
    stampBrush(image, 8, 8, 7, RED, 'paint', area);
    const rect = stampBrush(image, 8, 8, 7, RED, 'erase', area);
    expect(rect).toEqual({ x: 5, y: 5, w: 7, h: 7 });
    expect(painted(image)).toBe(0);
  });

  it('mirrors a 4px square without producing round stamps', () => {
    const image = createImage(20, 20);
    const area = { x: 0, y: 0, w: 20, h: 20 };
    paintPoint(image, 4, 4, options({ area, size: 4, symmetry: 'quad' }));
    expect(painted(image)).toBe(64);
    expect(paintedPoints(image).every((p) => p.x >= 3 && p.x <= 17 && p.y >= 3 && p.y <= 17)).toBe(
      true,
    );
    // Each of the four stamps is a solid 4×4 block: 64 pixels over 4 copies.
    expect(painted(image) % 16).toBe(0);
  });
});

describe('preview geometry', () => {
  it('uses the same N×N square for a single-point line preview', () => {
    const area = { x: 0, y: 0, w: 16, h: 16 };
    for (const size of [1, 2, 4, 7]) {
      const points = linePreviewPoints(16, { x: 8, y: 8 }, { x: 8, y: 8 }, size, area, 'off');
      expect(points).toHaveLength(size * size);
      const xs = new Set(points.map((p) => p.x));
      const ys = new Set(points.map((p) => p.y));
      expect(xs.size).toBe(size);
      expect(ys.size).toBe(size);
    }
  });

  it('clips preview points to the frame area', () => {
    const area = { x: 0, y: 4, w: 8, h: 4 };
    const points = linePreviewPoints(8, { x: 0, y: 4 }, { x: 0, y: 4 }, 7, area, 'off');
    expect(points).toHaveLength(4 * 4);
    expect(points.every((p) => p.x >= 0 && p.x < 8 && p.y >= 4 && p.y < 8)).toBe(true);

    const filled = rectPreviewPoints(
      8,
      { x: 0, y: 4 },
      { x: 2, y: 6 },
      2,
      true,
      area,
      'off',
    );
    expect(filled.every((p) => p.y >= 4 && p.y < 8)).toBe(true);
    expect(new Set(filled.map((p) => `${p.x},${p.y}`)).size).toBe(filled.length);
  });
});

describe('ellipse rasterisation', () => {
  const box = { left: 2, top: 3, right: 10, bottom: 9 };

  it('fills and outlines strictly inside the bounding box without duplicates', () => {
    const fill = ellipseFillPoints(box.left, box.top, box.right, box.bottom);
    const outline = ellipseOutlinePoints(box.left, box.top, box.right, box.bottom);
    expect(fill.length).toBeGreaterThan(0);
    expect(outline.length).toBeGreaterThan(0);
    for (const point of [...fill, ...outline]) {
      expect(point.x).toBeGreaterThanOrEqual(box.left);
      expect(point.x).toBeLessThanOrEqual(box.right);
      expect(point.y).toBeGreaterThanOrEqual(box.top);
      expect(point.y).toBeLessThanOrEqual(box.bottom);
    }
    expect(keySet(fill).size).toBe(fill.length);
    expect(keySet(outline).size).toBe(outline.length);
    // A one-pixel ring is always smaller than the filled shape.
    expect(outline.length).toBeLessThan(fill.length);
  });

  it('is symmetric left/right and top/bottom', () => {
    const fill = ellipseFillPoints(box.left, box.top, box.right, box.bottom);
    const outline = ellipseOutlinePoints(box.left, box.top, box.right, box.bottom);
    const fillKeys = keySet(fill);
    const outlineKeys = keySet(outline);
    const mirrorX = (point: Point): Point => ({ x: box.left + box.right - point.x, y: point.y });
    const mirrorY = (point: Point): Point => ({ x: point.x, y: box.top + box.bottom - point.y });
    for (const point of fill) {
      expect(fillKeys.has(keyOf(mirrorX(point)))).toBe(true);
      expect(fillKeys.has(keyOf(mirrorY(point)))).toBe(true);
    }
    for (const point of outline) {
      expect(outlineKeys.has(keyOf(mirrorX(point)))).toBe(true);
      expect(outlineKeys.has(keyOf(mirrorY(point)))).toBe(true);
    }
  });

  it('supports non-square bounding boxes', () => {
    // 12×5: every row is used, the middle row spans the full width, and the
    // rows shrink symmetrically towards the top / bottom edges.
    const fill = ellipseFillPoints(0, 0, 11, 4);
    const outline = ellipseOutlinePoints(0, 0, 11, 4);
    const rows = new Map<number, number>();
    for (const point of fill) rows.set(point.y, (rows.get(point.y) ?? 0) + 1);
    expect([...rows.keys()].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    expect(rows.get(2)).toBe(12);
    expect(rows.get(0)).toBe(rows.get(4));
    expect(rows.get(1)).toBe(rows.get(3));
    expect(rows.get(0) ?? 0).toBeLessThan(rows.get(1) ?? 0);
    expect(rows.get(1) ?? 0).toBeLessThan(rows.get(2) ?? 0);
    expect(outline.length).toBeLessThan(fill.length);
    expect(Math.min(...outline.map((point) => point.x))).toBe(0);
    expect(Math.max(...outline.map((point) => point.x))).toBe(11);
    expect(Math.min(...outline.map((point) => point.y))).toBe(0);
    expect(Math.max(...outline.map((point) => point.y))).toBe(4);
  });

  it('stays symmetric for even-sized bounding boxes', () => {
    // 10×8 even box: integer rasterisation must not drift by one pixel.
    const fill = ellipseFillPoints(1, 2, 10, 9);
    const keys = keySet(fill);
    for (const point of fill) {
      expect(keys.has(`${11 - point.x},${point.y}`)).toBe(true);
      expect(keys.has(`${point.x},${11 - point.y}`)).toBe(true);
    }
  });

  it('clips painted and previewed ellipses to the animation frame area', () => {
    const image = createImage(16, 16);
    const area = { x: 0, y: 8, w: 16, h: 8 };
    const from = { x: 2, y: 6 };
    const to = { x: 13, y: 13 };
    const rect = paintEllipse(image, from, to, options({ area, size: 1 }, true));
    expect(rect).not.toBeNull();
    const painted = paintedPoints(image);
    expect(painted.length).toBeGreaterThan(0);
    expect(painted.every((point) => point.y >= area.y && point.y < area.y + area.h)).toBe(true);
    expect(
      painted.every(
        (point) =>
          point.y >= from.y && point.y <= to.y && point.x >= from.x && point.x <= to.x,
      ),
    ).toBe(true);

    const preview = ellipsePreviewPoints(16, from, to, 1, true, area, 'off');
    expect(preview.length).toBeGreaterThan(0);
    expect(preview.every((point) => point.y >= area.y && point.y < area.y + area.h)).toBe(true);
    expect(keySet(preview)).toEqual(keySet(painted));
  });

  it('previews exactly the pixels that paint writes', () => {
    const area = { x: 0, y: 0, w: 32, h: 32 };
    for (const filled of [true, false]) {
      const image = createImage(32, 32);
      paintEllipse(image, { x: 4, y: 6 }, { x: 27, y: 25 }, options({ area, size: 1 }, filled));
      const painted = paintedPoints(image);
      const preview = ellipsePreviewPoints(
        32,
        { x: 4, y: 6 },
        { x: 27, y: 25 },
        1,
        filled,
        area,
        'off',
      );
      expect(keySet(preview).size).toBe(preview.length);
      expect(keySet(preview)).toEqual(keySet(painted));
    }
    const fill = ellipseFillPoints(4, 6, 27, 25);
    const outline = ellipseOutlinePoints(4, 6, 27, 25);
    expect(outline.length).toBeLessThan(fill.length);
  });
});

describe('layer transforms', () => {
  const band = { x: 0, y: 0, w: 4, h: 4 };
  const BLUE: Rgba = [0, 0, 255, 255];
  const GREEN: Rgba = [0, 255, 0, 255];
  const YELLOW: Rgba = [255, 255, 0, 255];

  it('rotates a frame 90° clockwise by exact pixel mapping', () => {
    const image = createImage(4, 4);
    writePixel(image, 0, 0, RED);
    writePixel(image, 3, 0, BLUE);
    writePixel(image, 3, 3, GREEN);
    writePixel(image, 0, 3, YELLOW);

    const rotated = rotateFrameRegion(image, band, 90);
    expect(painted(rotated)).toBe(4);
    expect(readPixel(rotated, 3, 0)).toEqual(RED);
    expect(readPixel(rotated, 3, 3)).toEqual(BLUE);
    expect(readPixel(rotated, 0, 3)).toEqual(GREEN);
    expect(readPixel(rotated, 0, 0)).toEqual(YELLOW);

    let roundTrip: RgbaImage = image;
    for (let i = 0; i < 4; i++) roundTrip = rotateFrameRegion(roundTrip, band, 90);
    expect(diffBounds(image, roundTrip)).toBeNull();
  });

  it('rotates 45° with nearest-neighbour sampling and clips the corners', () => {
    const image = createImage(8, 8, RED);
    const area = { x: 0, y: 0, w: 8, h: 8 };
    const rotated = rotateFrameRegion(image, area, 45);
    const count = painted(rotated);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(64);
    // The rotated square no longer covers the original corners.
    expect(readPixel(rotated, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(diffBounds(image, rotateFrameRegion(image, area, 360))).toBeNull();
  });

  it('scales around the frame centre with nearest-neighbour sampling', () => {
    const image = createImage(4, 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) writePixel(image, x, y, [x * 50, y * 50, (x + y) * 10, 255]);
    }

    const half = scaleFrameRegion(image, band, 0.5);
    expect(painted(half)).toBe(4);
    expect(readPixel(half, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(readPixel(half, 1, 1)).toEqual(readPixel(image, 1, 1));
    expect(readPixel(half, 2, 2)).toEqual(readPixel(image, 3, 3));

    const doubled = scaleFrameRegion(image, band, 2);
    expect(painted(doubled)).toBe(16);
    expect(readPixel(doubled, 0, 0)).toEqual(readPixel(image, 1, 1));
    expect(readPixel(doubled, 3, 3)).toEqual(readPixel(image, 2, 2));
    expect(diffBounds(image, scaleFrameRegion(image, band, 1))).toBeNull();
  });

  it('never transforms rows outside the animation band', () => {
    const sheet = createImage(4, 8);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) writePixel(sheet, x, y, RED);
    for (let y = 4; y < 8; y++) for (let x = 0; x < 4; x++) writePixel(sheet, x, y, BLUE);
    const upper = { x: 0, y: 0, w: 4, h: 4 };
    const lower = { x: 0, y: 4, w: 4, h: 4 };

    const rotated = rotateFrameRegion(sheet, upper, 45);
    for (let y = 4; y < 8; y++) {
      for (let x = 0; x < 4; x++) expect(readPixel(rotated, x, y)).toEqual(BLUE);
    }
    const rotatedUpper = paintedPoints(rotated).filter((point) => point.y < 4);
    expect(rotatedUpper.length).toBeGreaterThan(0);
    // The upper band only ever samples upper-band pixels (red), never the blue
    // frame below it.
    for (const point of rotatedUpper) expect(readPixel(rotated, point.x, point.y)).toEqual(RED);

    const scaled = scaleFrameRegion(sheet, lower, 0.5);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) expect(readPixel(scaled, x, y)).toEqual(RED);
    }
    const scaledLower = paintedPoints(scaled).filter((point) => point.y >= 4);
    expect(scaledLower.length).toBeGreaterThan(0);
    expect(scaledLower.every((point) => point.x >= 1 && point.x <= 2 && point.y >= 5 && point.y <= 6)).toBe(
      true,
    );
  });
});

describe('image paste blit', () => {
  it('alpha-composites the source and clips it to the frame band', () => {
    const BLUE: Rgba = [0, 0, 255, 255];
    const target = createImage(4, 6, BLUE);
    const source = createImage(2, 2, [255, 0, 0, 128]);
    const rect = blitImageOver(target, source, 1, 3, { x: 0, y: 2, w: 4, h: 4 });
    expect(rect).toEqual({ x: 1, y: 3, w: 2, h: 2 });
    // Source-over at 50%: red 128 / blue 127, fully opaque.
    const pixel = (3 * 4 + 1) * 4;
    expect([...target.data.slice(pixel, pixel + 4)]).toEqual([128, 0, 127, 255]);
    // Rows outside the area keep their original pixels.
    const outside = (2 * 4 + 0) * 4;
    expect([...target.data.slice(outside, outside + 4)]).toEqual([0, 0, 255, 255]);

    const empty = blitImageOver(target, createImage(2, 2), 0, 0, { x: 0, y: 0, w: 4, h: 6 });
    expect(empty).toBeNull();
  });
});

describe('comparison geometry', () => {
  const base = {
    docWidth: 16,
    docHeight: 16,
    frameHeight: 16,
    frameIndex: 0,
    referenceWidth: 16,
    referenceHeight: 16,
    zoom: 2,
    compareScale: 1,
    compareEnabled: true,
    sideBySide: true,
    tilePreview: false,
    gap: 18,
  };

  it('does not reserve space when the comparison is closed', () => {
    const geometry = compareGeometry({ ...base, compareEnabled: false });
    expect(geometry.compare).toBe(false);
    expect(geometry.side).toBe(false);
    expect(geometry.refSource).toBeNull();
    expect(geometry.mainW).toBe(32);
    expect(geometry.mainH).toBe(32);
    expect(geometry.totalW).toBe(32);
    expect(geometry.totalH).toBe(32);
  });

  it('sizes the side-by-side reference by compareScale', () => {
    const same = compareGeometry(base);
    expect(same.side).toBe(true);
    expect(same.refW).toBe(32);
    expect(same.refH).toBe(32);
    expect(same.totalW).toBe(32 + 18 + 32);
    expect(same.totalH).toBe(32);

    const doubled = compareGeometry({ ...base, compareScale: 2 });
    expect(doubled.refW).toBe(64);
    expect(doubled.refH).toBe(64);
    expect(doubled.totalW).toBe(32 + 18 + 64);
    expect(doubled.totalH).toBe(64);
  });

  it('keeps overlay / blink references aligned with the editable canvas', () => {
    const overlay = compareGeometry({ ...base, sideBySide: false });
    expect(overlay.compare).toBe(true);
    expect(overlay.side).toBe(false);
    expect(overlay.refSource).toEqual({ x: 0, y: 0, w: 16, h: 16 });
    expect(overlay.totalW).toBe(32);
    expect(overlay.totalH).toBe(32);
  });

  it('slices the matching animation frame from the reference sheet', () => {
    const animated = {
      docHeight: 64,
      frameHeight: 16,
      frameIndex: 2,
      referenceWidth: 16,
      referenceHeight: 64,
    };
    expect(referenceSourceRect(animated)).toEqual({ x: 0, y: 32, w: 16, h: 16 });
    expect(
      referenceSourceRect({ ...animated, referenceHeight: 16, frameIndex: 2 }),
    ).toEqual({ x: 0, y: 0, w: 16, h: 16 });
    expect(
      referenceSourceRect({ ...animated, referenceHeight: 48 }),
    ).toEqual({ x: 0, y: 32, w: 16, h: 16 });
    expect(
      referenceSourceRect({ ...animated, referenceHeight: 40 }),
    ).toEqual({ x: 0, y: 0, w: 16, h: 40 });
  });

  it('normalises compareScale to 0.25..4', () => {
    expect(COMPARE_SCALE_MIN).toBe(0.25);
    expect(COMPARE_SCALE_MAX).toBe(4);
    expect(normalizeCompareScale(1)).toBe(1);
    expect(normalizeCompareScale(0.1)).toBe(0.25);
    expect(normalizeCompareScale(9)).toBe(4);
    expect(normalizeCompareScale(1.333)).toBe(1.33);
    expect(normalizeCompareScale(Number.NaN)).toBe(1);
  });
});
