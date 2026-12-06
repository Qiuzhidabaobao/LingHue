import { describe, expect, it } from 'vitest';
import type { BrushMask, PaintOptions, Rgba } from '../src/renderer/editors/texture/core/types';
import {
  createImage,
  fillWithSymmetry,
  linePreviewPoints,
  paintLine,
  paintPoint,
  stampBrush,
} from '../src/renderer/editors/texture/core/pixels';
import {
  builtinBrushById,
  countOpaque,
  createCustomBrush,
  getBrushMask,
  type BrushDefinition,
} from '../src/renderer/editors/texture/core/brush';
import {
  rectSelectionMask,
} from '../src/renderer/editors/texture/core/selection';

const RED: Rgba = [255, 0, 0, 255];
const AREA = { x: 0, y: 0, w: 16, h: 16 };

function paintedPoints(
  image: ReturnType<typeof createImage>,
): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] > 0) points.push({ x, y });
    }
  }
  return points;
}

function keys(points: ReadonlyArray<{ x: number; y: number }>): Set<string> {
  return new Set(points.map((point) => `${point.x},${point.y}`));
}

function brush(id: string): BrushDefinition {
  const found = builtinBrushById(id);
  if (!found) throw new Error(`missing builtin ${id}`);
  return found;
}

function options(overrides: Partial<PaintOptions> = {}): PaintOptions {
  return {
    area: AREA,
    size: 1,
    color: RED,
    mode: 'paint',
    symmetry: 'off',
    ...overrides,
  };
}

describe('shaped brush stamping', () => {
  it('matches the historical square stamp for the square built-in', () => {
    for (const size of [1, 2, 4, 7]) {
      const plain = createImage(16, 16);
      const shaped = createImage(16, 16);
      stampBrush(plain, 8, 8, size, RED, 'paint', AREA);
      stampBrush(shaped, 8, 8, size, RED, 'paint', AREA, getBrushMask(brush('builtin-square'), size));
      expect(keys(paintedPoints(shaped))).toEqual(keys(paintedPoints(plain)));
    }
  });

  it('stamps fewer, symmetric pixels with the circle brush', () => {
    const size = 7;
    const image = createImage(16, 16);
    stampBrush(image, 8, 8, size, RED, 'paint', AREA, getBrushMask(brush('builtin-circle'), size));
    const points = paintedPoints(image);
    expect(points.length).toBeGreaterThan(0);
    expect(points.length).toBeLessThan(size * size);
    const set = keys(points);
    for (const point of points) {
      expect(set.has(`${16 - point.x},${point.y}`)).toBe(true);
      expect(set.has(`${point.x},${16 - point.y}`)).toBe(true);
    }
  });

  it('clips painting to the selection mask', () => {
    const selection = rectSelectionMask(16, 16, { x: 0, y: 0 }, { x: 5, y: 15 });
    const image = createImage(16, 16);
    paintPoint(image, 8, 8, options({ size: 7, clip: selection }));
    const points = paintedPoints(image);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((point) => point.x <= 5)).toBe(true);
  });

  it('does not paint when the stamp lies fully outside the selection', () => {
    const selection = rectSelectionMask(16, 16, { x: 0, y: 0 }, { x: 2, y: 2 });
    const image = createImage(16, 16);
    expect(paintPoint(image, 12, 12, options({ size: 2, clip: selection }))).toBeNull();
    expect(paintedPoints(image)).toHaveLength(0);
  });

  it('restricts flood fill to the selection', () => {
    const selection = rectSelectionMask(8, 8, { x: 0, y: 0 }, { x: 3, y: 7 });
    const image = createImage(8, 8);
    fillWithSymmetry(image, 0, 0, RED, { x: 0, y: 0, w: 8, h: 8 }, 'off', selection);
    const points = paintedPoints(image);
    expect(points).toHaveLength(4 * 8);
    expect(points.every((point) => point.x <= 3)).toBe(true);
  });

  it('alpha-composites soft brush pixels instead of hard holes', () => {
    const mask: BrushMask = { size: 2, alpha: Uint8Array.from([255, 0, 128, 0]) };
    const image = createImage(4, 4);
    stampBrush(image, 1, 1, 2, RED, 'paint', { x: 0, y: 0, w: 4, h: 4 }, mask);
    const full = (1 * 4 + 1) * 4;
    const soft = (2 * 4 + 1) * 4;
    expect([...image.data.slice(full, full + 4)]).toEqual([255, 0, 0, 255]);
    expect(image.data[soft + 3]).toBeGreaterThan(0);
    expect(image.data[soft + 3]).toBeLessThan(255);
    // The transparent half of the mask leaves its cells untouched.
    expect(image.data[(2 * 4 + 2) * 4 + 3]).toBe(0);
  });

  it('keeps a 1px diagonal stroke thin when scaled 32→31', () => {
    const alpha = new Uint8Array(32 * 32);
    for (let index = 0; index < 32; index++) alpha[index * 32 + index] = 255;
    const brush = createCustomBrush('diag', 'diag', alpha);
    const mask = getBrushMask(brush, 31);
    const opaque = countOpaque(mask.alpha);
    // Near-1:1 scaling must not double the line's thickness (the old
    // floor/ceil max-pool produced two cells per source cell here).
    expect(opaque).toBeGreaterThanOrEqual(25);
    expect(opaque).toBeLessThanOrEqual(32);
    for (let y = 0; y < 31; y++) {
      let row = 0;
      for (let x = 0; x < 31; x++) if (mask.alpha[y * 31 + x] > 0) row += 1;
      expect(row).toBeLessThanOrEqual(2);
    }
  });

  it('erases only the covered brush cells', () => {    const image = createImage(8, 8, RED);
    const mask = getBrushMask(brush('builtin-cross'), 7);
    stampBrush(image, 4, 4, 7, RED, 'erase', AREA, mask);
    const painted = paintedPoints(image);
    const erased = 64 - painted.length;
    expect(erased).toBeGreaterThan(0);
    expect(erased).toBeLessThan(49);
    // Remaining pixels are exactly those the mask does not cover.
    for (const point of painted) {
      const bx = point.x - (4 + Math.floor(-(7 - 1) / 2));
      const by = point.y - (4 + Math.floor(-(7 - 1) / 2));
      if (bx < 0 || by < 0 || bx >= 7 || by >= 7) continue;
      expect(mask.alpha[by * 7 + bx]).toBe(0);
    }
  });
});

describe('brush-aware previews', () => {
  it('previews exactly the cells a masked + clipped line paints', () => {
    const mask = getBrushMask(brush('builtin-noise'), 5);
    const clip = rectSelectionMask(16, 16, { x: 2, y: 2 }, { x: 13, y: 13 });
    const image = createImage(16, 16);
    paintLine(image, { x: 3, y: 4 }, { x: 12, y: 11 }, options({ size: 5, brush: mask, clip }));
    const preview = linePreviewPoints(
      16,
      { x: 3, y: 4 },
      { x: 12, y: 11 },
      5,
      AREA,
      'off',
      mask,
      clip,
    );
    expect(keys(preview)).toEqual(keys(paintedPoints(image)));
    expect(preview.every((point) => point.x >= 2 && point.x <= 13)).toBe(true);
  });
});
