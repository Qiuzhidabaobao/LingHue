import { describe, expect, it } from 'vitest';
import {
  applyLinearGradient,
  gradientColorAt,
  gradientFromSettings,
  gradientVectorBetween,
  gradientVectorForArea,
  hexToRgba,
  lerpRgba,
  normalizeGradientAngle,
} from '../src/renderer/editors/texture/core/gradient';
import type { GradientVector } from '../src/renderer/editors/texture/core/gradient';
import { createImage, readPixel } from '../src/renderer/editors/texture/core/pixels';
import type {
  Rect,
  Rgba,
  RgbaImage,
  SelectionMask,
} from '../src/renderer/editors/texture/core/types';

const RED: Rgba = [255, 0, 0, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const CLEAR_RED: Rgba = [255, 0, 0, 0];

function pixelAt(image: RgbaImage, x: number, y: number): Rgba {
  const pixel = readPixel(image, x, y);
  if (!pixel) throw new Error(`pixel (${x}, ${y}) is outside the image`);
  return pixel;
}

function rowColors(image: RgbaImage, y: number): string[] {
  const colors: string[] = [];
  for (let x = 0; x < image.width; x++) colors.push(pixelAt(image, x, y).join(','));
  return colors;
}

function columnColors(image: RgbaImage, x: number): string[] {
  const colors: string[] = [];
  for (let y = 0; y < image.height; y++) colors.push(pixelAt(image, x, y).join(','));
  return colors;
}

function repeated(value: string, count: number): string[] {
  return new Array<string>(count).fill(value);
}

/** Builds a document-sized boolean mask covering exactly `allowed`. */
function selectionMask(width: number, height: number, allowed: Rect | null): SelectionMask {
  const data = new Uint8Array(width * height);
  if (allowed) {
    for (let y = allowed.y; y < allowed.y + allowed.h; y++) {
      for (let x = allowed.x; x < allowed.x + allowed.w; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        data[y * width + x] = 255;
      }
    }
  }
  return { width, height, data };
}

/** Raw (unclamped) axis projection, used to check corner coverage. */
function projectionT(vector: GradientVector, x: number, y: number): number {
  const dx = vector.x1 - vector.x0;
  const dy = vector.y1 - vector.y0;
  return ((x - vector.x0) * dx + (y - vector.y0) * dy) / (dx * dx + dy * dy);
}

describe('normalizeGradientAngle', () => {
  it('normalises any angle into [0, 360)', () => {
    expect(normalizeGradientAngle(0)).toBe(0);
    expect(normalizeGradientAngle(90)).toBe(90);
    expect(normalizeGradientAngle(359)).toBe(359);
    expect(normalizeGradientAngle(360)).toBe(0);
    expect(normalizeGradientAngle(720)).toBe(0);
    expect(normalizeGradientAngle(450)).toBe(90);
    expect(normalizeGradientAngle(-30)).toBe(330);
    expect(normalizeGradientAngle(-360)).toBe(0);
    expect(normalizeGradientAngle(-450)).toBe(270);
  });

  it('falls back to 0 for non-finite input and never returns -0', () => {
    expect(normalizeGradientAngle(Number.NaN)).toBe(0);
    expect(normalizeGradientAngle(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeGradientAngle(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(Object.is(normalizeGradientAngle(-0), 0)).toBe(true);
  });
});

describe('hexToRgba', () => {
  it('parses #rrggbb, #rgb, mixed case and a missing #', () => {
    expect(hexToRgba('#ff0000')).toEqual([255, 0, 0, 255]);
    expect(hexToRgba('#AFB1C2')).toEqual([175, 177, 194, 255]);
    expect(hexToRgba('ff8000')).toEqual([255, 128, 0, 255]);
    // Shorthand expands each nibble by doubling it.
    expect(hexToRgba('#f00')).toEqual([255, 0, 0, 255]);
    expect(hexToRgba('#0F8')).toEqual([0, 255, 136, 255]);
    expect(hexToRgba('abc')).toEqual([170, 187, 204, 255]);
    expect(hexToRgba('  #fff  ')).toEqual([255, 255, 255, 255]);
    // The result is always opaque.
    expect(hexToRgba('#000000')).toEqual([0, 0, 0, 255]);
  });

  it('returns opaque black for malformed input', () => {
    for (const bad of ['', '#', '#12', '#1234', '#12345', '#1234567', '#gggggg', 'red', '#ff00zz', '0x112233']) {
      expect(hexToRgba(bad)).toEqual([0, 0, 0, 255]);
    }
  });
});

describe('lerpRgba', () => {
  it('returns the exact endpoints and a rounded midpoint', () => {
    expect(lerpRgba(RED, BLUE, 0)).toEqual(RED);
    expect(lerpRgba(RED, BLUE, 1)).toEqual(BLUE);
    expect(lerpRgba([0, 0, 0, 255], [200, 100, 50, 255], 0.5)).toEqual([100, 50, 25, 255]);
  });

  it('clamps t outside 0..1', () => {
    expect(lerpRgba(RED, BLUE, -2)).toEqual(RED);
    expect(lerpRgba(RED, BLUE, 3)).toEqual(BLUE);
  });

  it('interpolates the alpha channel as well', () => {
    expect(lerpRgba(CLEAR_RED, BLUE, 0.5)).toEqual([128, 0, 128, 128]);
    expect(lerpRgba(CLEAR_RED, BLUE, 0.25)).toEqual([191, 0, 64, 64]);
    expect(lerpRgba(CLEAR_RED, BLUE, 0.75)).toEqual([64, 0, 191, 191]);
    expect(lerpRgba(CLEAR_RED, BLUE, 0)).toEqual([255, 0, 0, 0]);
    expect(lerpRgba(CLEAR_RED, BLUE, 1)).toEqual([0, 0, 255, 255]);
  });
});

describe('gradientVectorForArea', () => {
  const area: Rect = { x: 0, y: 0, w: 10, h: 4 };

  it('builds a left-to-right horizontal axis at 0°', () => {
    const axis = gradientVectorForArea(area, 0);
    expect(axis.x0).toBe(0);
    expect(axis.x1).toBe(10);
    expect(axis.x0).toBeLessThan(axis.x1);
    expect(axis.y0).toBe(2);
    expect(axis.y0).toBe(axis.y1);
  });

  it('builds a top-to-bottom vertical axis at 90°', () => {
    const axis = gradientVectorForArea(area, 90);
    expect(axis.y0).toBe(0);
    expect(axis.y1).toBe(4);
    expect(axis.y0).toBeLessThan(axis.y1);
    expect(axis.x0).toBeCloseTo(5, 10);
    expect(axis.x1).toBeCloseTo(5, 10);
  });

  it('reverses the axis at 180° and 270°', () => {
    const leftward = gradientVectorForArea(area, 180);
    expect(leftward.x0).toBeGreaterThan(leftward.x1);
    expect(leftward.x0).toBeCloseTo(10, 10);
    expect(leftward.x1).toBeCloseTo(0, 10);
    expect(leftward.y0).toBeCloseTo(2, 10);
    expect(leftward.y1).toBeCloseTo(2, 10);

    const upward = gradientVectorForArea(area, 270);
    expect(upward.y0).toBeGreaterThan(upward.y1);
    expect(upward.y0).toBeCloseTo(4, 10);
    expect(upward.y1).toBeCloseTo(0, 10);
    expect(upward.x0).toBeCloseTo(5, 10);
    expect(upward.x1).toBeCloseTo(5, 10);
  });

  it('is long enough to cover all four corners at 45°', () => {
    const tilted: Rect = { x: 3, y: 5, w: 10, h: 4 };
    const axis = gradientVectorForArea(tilted, 45);
    const length = Math.hypot(axis.x1 - axis.x0, axis.y1 - axis.y0);
    expect(length).toBeCloseTo((Math.SQRT2 * (tilted.w + tilted.h)) / 2, 6);

    const vector: GradientVector = { from: RED, to: BLUE, ...axis };
    const corners = [
      { x: tilted.x, y: tilted.y },
      { x: tilted.x + tilted.w, y: tilted.y },
      { x: tilted.x, y: tilted.y + tilted.h },
      { x: tilted.x + tilted.w, y: tilted.y + tilted.h },
    ];
    const values = corners.map((corner) => projectionT(vector, corner.x, corner.y));
    for (const t of values) {
      expect(t).toBeGreaterThanOrEqual(-1e-9);
      expect(t).toBeLessThanOrEqual(1 + 1e-9);
    }
    // Opposite corners land exactly on the axis ends.
    expect(Math.min(...values)).toBeCloseTo(0, 6);
    expect(Math.max(...values)).toBeCloseTo(1, 6);
  });
});

describe('gradientVectorBetween', () => {
  it('keeps the drag direction', () => {
    expect(gradientVectorBetween({ x: 1, y: 2 }, { x: 5, y: 6 })).toEqual({
      x0: 1,
      y0: 2,
      x1: 5,
      y1: 6,
    });
    expect(gradientVectorBetween({ x: 5, y: 6 }, { x: 1, y: 2 })).toEqual({
      x0: 5,
      y0: 6,
      x1: 1,
      y1: 2,
    });
  });

  it('produces a zero-length axis for coincident points', () => {
    const axis = gradientVectorBetween({ x: 3, y: 4 }, { x: 3, y: 4 });
    expect(axis).toEqual({ x0: 3, y0: 4, x1: 3, y1: 4 });
    const vector: GradientVector = { from: RED, to: BLUE, ...axis };
    expect(gradientColorAt(vector, 0, 0)).toEqual(BLUE);
  });
});

describe('gradientColorAt', () => {
  const horizontal: GradientVector = {
    from: [0, 0, 0, 255],
    to: [255, 255, 255, 255],
    x0: 0,
    y0: 0,
    x1: 10,
    y1: 0,
  };

  it('returns the endpoints and the midpoint on the axis', () => {
    expect(gradientColorAt(horizontal, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(gradientColorAt(horizontal, 10, 0)).toEqual([255, 255, 255, 255]);
    expect(gradientColorAt(horizontal, 5, 0)).toEqual([128, 128, 128, 255]);
  });

  it('is constant along the axis normal', () => {
    const middle = gradientColorAt(horizontal, 5, 0);
    expect(gradientColorAt(horizontal, 5, 17)).toEqual(middle);
    expect(gradientColorAt(horizontal, 5, -9)).toEqual(middle);
  });

  it('clamps the projection outside the axis', () => {
    expect(gradientColorAt(horizontal, -40, 0)).toEqual([0, 0, 0, 255]);
    expect(gradientColorAt(horizontal, 40, 0)).toEqual([255, 255, 255, 255]);
  });

  it('uses the projected position on a diagonal axis', () => {
    const diagonal: GradientVector = {
      from: [0, 0, 0, 255],
      to: [255, 255, 255, 255],
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 10,
    };
    expect(gradientColorAt(diagonal, 5, 5)).toEqual([128, 128, 128, 255]);
    // Projection of (5, 0) onto the diagonal is 0.25.
    expect(gradientColorAt(diagonal, 5, 0)).toEqual([64, 64, 64, 255]);
  });

  it('returns the end colour for a degenerate axis', () => {
    const point: GradientVector = { from: RED, to: BLUE, x0: 2, y0: 2, x1: 2, y1: 2 };
    expect(gradientColorAt(point, 9, -3)).toEqual(BLUE);
  });
});

describe('applyLinearGradient', () => {
  it('fills uniform columns with a horizontal gradient (0°)', () => {
    const image = createImage(8, 8);
    const area: Rect = { x: 0, y: 0, w: 8, h: 8 };
    const vector = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 0 });

    expect(applyLinearGradient(image, area, vector)).toEqual(area);
    // Every column shares one colour across all rows, and every row is the
    // same left-to-right ramp.
    for (let x = 0; x < 8; x++) expect(new Set(columnColors(image, x)).size).toBe(1);
    const referenceRow = rowColors(image, 0);
    for (let y = 1; y < 8; y++) expect(rowColors(image, y)).toEqual(referenceRow);
    // Sampling happens at pixel centres: column 0 is 1/16 of the way in and
    // column 7 is 15/16 of the way in.
    expect(columnColors(image, 0)).toEqual(repeated('239,0,16,255', 8));
    expect(columnColors(image, 7)).toEqual(repeated('16,0,239,255', 8));
    // Each pixel matches the shared projection helper.
    for (let x = 0; x < 8; x++) {
      expect(pixelAt(image, x, 3)).toEqual(gradientColorAt(vector, x + 0.5, 3.5));
    }
  });

  it('fills uniform rows with a vertical gradient (90°)', () => {
    const image = createImage(6, 8);
    const area: Rect = { x: 0, y: 0, w: 6, h: 8 };
    const vector = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 90 });

    expect(applyLinearGradient(image, area, vector)).toEqual(area);
    for (let y = 0; y < 8; y++) {
      expect(new Set(rowColors(image, y)).size).toBe(1);
      for (let x = 0; x < 6; x++) {
        expect(pixelAt(image, x, y)).toEqual(gradientColorAt(vector, x + 0.5, y + 0.5));
      }
    }
    expect(columnColors(image, 0)).toEqual([
      '239,0,16,255',
      '207,0,48,255',
      '175,0,80,255',
      '143,0,112,255',
      '112,0,143,255',
      '80,0,175,255',
      '48,0,207,255',
      '16,0,239,255',
    ]);
  });

  it('hits the exact end colours when the axis passes through pixel centres', () => {
    const image = createImage(8, 6);
    const area: Rect = { x: 0, y: 0, w: 8, h: 6 };
    const vector: GradientVector = {
      from: RED,
      to: BLUE,
      ...gradientVectorBetween({ x: 0.5, y: 3.5 }, { x: 7.5, y: 3.5 }),
    };

    expect(applyLinearGradient(image, area, vector)).toEqual(area);
    expect(pixelAt(image, 0, 0)).toEqual(RED);
    expect(pixelAt(image, 0, 5)).toEqual(RED);
    expect(pixelAt(image, 7, 0)).toEqual(BLUE);
    expect(pixelAt(image, 7, 5)).toEqual(BLUE);
    // x = 3.5 -> t = 3/7.
    expect(pixelAt(image, 3, 2)).toEqual([146, 0, 109, 255]);
    for (let y = 1; y < 6; y++) expect(rowColors(image, y)).toEqual(rowColors(image, 0));
  });

  it('writes only inside the area rectangle', () => {
    const image = createImage(10, 10, [7, 8, 9, 255]);
    const area: Rect = { x: 2, y: 2, w: 4, h: 4 };
    const vector = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 0 });

    expect(applyLinearGradient(image, area, vector)).toEqual(area);
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 10; x++) {
        const inside = x >= 2 && x < 6 && y >= 2 && y < 6;
        if (!inside) expect(pixelAt(image, x, y)).toEqual([7, 8, 9, 255]);
      }
    }
  });

  it('clamps the area to the image and reports the clamped rect', () => {
    const image = createImage(10, 10, [1, 2, 3, 255]);
    const area: Rect = { x: 6, y: 6, w: 6, h: 6 };
    const vector = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 0 });

    expect(applyLinearGradient(image, area, vector)).toEqual({ x: 6, y: 6, w: 4, h: 4 });
    expect(pixelAt(image, 5, 6)).toEqual([1, 2, 3, 255]);
    expect(pixelAt(image, 6, 5)).toEqual([1, 2, 3, 255]);
    expect(pixelAt(image, 9, 9)).not.toEqual([1, 2, 3, 255]);
  });

  it('writes only selection pixels and keeps the rest untouched', () => {
    const image = createImage(8, 8, [10, 20, 30, 255]);
    const area: Rect = { x: 0, y: 0, w: 8, h: 8 };
    const clip = selectionMask(8, 8, { x: 2, y: 3, w: 3, h: 3 });
    const vector = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 0 });

    expect(applyLinearGradient(image, area, vector, clip)).toEqual({ x: 2, y: 3, w: 3, h: 3 });
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const allowed = x >= 2 && x < 5 && y >= 3 && y < 6;
        if (!allowed) expect(pixelAt(image, x, y)).toEqual([10, 20, 30, 255]);
      }
    }
    // Clipped pixels use the same projection as an unclipped fill.
    expect(pixelAt(image, 2, 3)).toEqual(gradientColorAt(vector, 2.5, 3.5));
  });

  it('returns null when the area or the clip allows no pixel', () => {
    const image = createImage(8, 8, [0, 0, 0, 255]);
    const area: Rect = { x: 0, y: 0, w: 8, h: 8 };
    const vector = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 0 });

    expect(applyLinearGradient(image, { x: 20, y: 20, w: 4, h: 4 }, vector)).toBeNull();
    expect(applyLinearGradient(image, { x: 0, y: 0, w: 0, h: 0 }, vector)).toBeNull();
    const emptyClip = selectionMask(8, 8, null);
    expect(applyLinearGradient(image, area, vector, emptyClip)).toBeNull();
    expect(pixelAt(image, 0, 0)).toEqual([0, 0, 0, 255]);
  });

  it('fills the whole area with the end colour for a point axis', () => {
    const image = createImage(4, 4, [1, 2, 3, 255]);
    const area: Rect = { x: 0, y: 0, w: 4, h: 4 };
    const vector: GradientVector = { from: RED, to: [0, 0, 255, 128], x0: 2, y0: 2, x1: 2, y1: 2 };

    expect(applyLinearGradient(image, area, vector)).toEqual(area);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) expect(pixelAt(image, x, y)).toEqual([0, 0, 255, 128]);
    }
  });

  it('interpolates the alpha channel too', () => {
    const image = createImage(5, 3, [40, 40, 40, 255]);
    const area: Rect = { x: 0, y: 0, w: 5, h: 3 };
    const vector: GradientVector = {
      from: CLEAR_RED,
      to: BLUE,
      ...gradientVectorBetween({ x: 0.5, y: 1.5 }, { x: 4.5, y: 1.5 }),
    };

    expect(applyLinearGradient(image, area, vector)).toEqual(area);
    expect(columnColors(image, 0)).toEqual(repeated('255,0,0,0', 3));
    expect(columnColors(image, 1)).toEqual(repeated('191,0,64,64', 3));
    expect(columnColors(image, 2)).toEqual(repeated('128,0,128,128', 3));
    expect(columnColors(image, 3)).toEqual(repeated('64,0,191,191', 3));
    expect(columnColors(image, 4)).toEqual(repeated('0,0,255,255', 3));
  });
});

describe('gradientFromSettings', () => {
  it('maps settings to colours and an area-spanning axis', () => {
    const area: Rect = { x: 2, y: 2, w: 4, h: 6 };
    const vector = gradientFromSettings(area, { from: '#00ff00', to: '#0000ff', angle: 90 });

    expect(vector.from).toEqual([0, 255, 0, 255]);
    expect(vector.to).toEqual([0, 0, 255, 255]);
    expect(vector.x0).toBeCloseTo(4, 10);
    expect(vector.x1).toBeCloseTo(4, 10);
    expect(vector.y0).toBe(2);
    expect(vector.y1).toBe(8);
  });

  it('normalises the angle and expands shorthand hex', () => {
    const area: Rect = { x: 0, y: 0, w: 10, h: 4 };
    const shorthand = gradientFromSettings(area, { from: '#f00', to: '#00f', angle: 450 });
    const wrapped = gradientFromSettings(area, { from: '#ff0000', to: '#0000ff', angle: 90 });

    expect(shorthand.from).toEqual([255, 0, 0, 255]);
    expect(shorthand.to).toEqual([0, 0, 255, 255]);
    expect(shorthand.x0).toBeCloseTo(wrapped.x0, 10);
    expect(shorthand.y0).toBeCloseTo(wrapped.y0, 10);
    expect(shorthand.x1).toBeCloseTo(wrapped.x1, 10);
    expect(shorthand.y1).toBeCloseTo(wrapped.y1, 10);
  });

  it('falls back to opaque black for malformed colours', () => {
    const vector = gradientFromSettings(
      { x: 0, y: 0, w: 2, h: 2 },
      { from: 'nope', to: '#zzz', angle: 0 },
    );
    expect(vector.from).toEqual([0, 0, 0, 255]);
    expect(vector.to).toEqual([0, 0, 0, 255]);
  });
});
