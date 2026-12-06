import { describe, expect, it } from 'vitest';
import {
  BRUSH_LIBRARY_FORMAT,
  BRUSH_LIBRARY_VERSION,
  BRUSH_MAX_SIZE,
  BRUSH_MIN_SIZE,
  BUILTIN_BRUSHES,
  DEFAULT_BRUSH_ID,
  DEFAULT_BRUSH_SIZE,
  brushBoundarySegments,
  builtinBrushById,
  countOpaque,
  createCustomBrush,
  createEmptyBrushAlpha,
  decodeBrushAlpha,
  encodeBrushAlpha,
  getBrushMask,
  isBrushAlphaEmpty,
  normalizeBrushSize,
  parseBrushLibrary,
  resampleBrushAlpha,
  serializeBrushLibrary,
} from '../src/renderer/editors/texture/core/brush';

const BUILTIN_SIZE = 32;

function alphaAt(alpha: Uint8Array, size: number, x: number, y: number): number {
  return alpha[y * size + x];
}

function squareAlpha(size: number, value = 255): Uint8Array {
  return new Uint8Array(size * size).fill(value);
}

function expectParseError(text: string, fragment: string): void {
  const result = parseBrushLibrary(text);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error).toContain(fragment);
}

const GOOD_ALPHA = encodeBrushAlpha(squareAlpha(4));

function libraryJson(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: BRUSH_LIBRARY_FORMAT,
    version: BRUSH_LIBRARY_VERSION,
    brushes: [{ name: '笔刷', size: 4, alpha: GOOD_ALPHA }],
    ...patch,
  });
}

describe('brush size helpers', () => {
  it('exposes the author-canvas constants', () => {
    expect(BRUSH_MIN_SIZE).toBe(4);
    expect(BRUSH_MAX_SIZE).toBe(128);
    expect(DEFAULT_BRUSH_SIZE).toBe(32);
    expect(DEFAULT_BRUSH_ID).toBe('builtin-square');
  });

  it('clamps to an integer edge in 4..128', () => {
    expect(normalizeBrushSize(0)).toBe(BRUSH_MIN_SIZE);
    expect(normalizeBrushSize(3)).toBe(4);
    expect(normalizeBrushSize(4)).toBe(4);
    expect(normalizeBrushSize(4.4)).toBe(4);
    expect(normalizeBrushSize(4.6)).toBe(5);
    expect(normalizeBrushSize(63.7)).toBe(64);
    expect(normalizeBrushSize(127)).toBe(127);
    expect(normalizeBrushSize(128)).toBe(128);
    expect(normalizeBrushSize(500)).toBe(BRUSH_MAX_SIZE);
    expect(normalizeBrushSize(-20)).toBe(BRUSH_MIN_SIZE);
    expect(normalizeBrushSize(Number.NaN)).toBe(BRUSH_MIN_SIZE);
    expect(normalizeBrushSize(Number.POSITIVE_INFINITY)).toBe(BRUSH_MIN_SIZE);
  });

  it('creates an all-zero alpha array of the normalised size', () => {
    const empty = createEmptyBrushAlpha(6);
    expect(empty).toHaveLength(36);
    expect(isBrushAlphaEmpty(empty)).toBe(true);
    expect(countOpaque(empty)).toBe(0);
    // Below the author-canvas minimum the request is clamped, not truncated.
    expect(createEmptyBrushAlpha(2)).toHaveLength(BRUSH_MIN_SIZE * BRUSH_MIN_SIZE);
    expect(isBrushAlphaEmpty(new Uint8Array(0))).toBe(true);
  });

  it('counts covered cells', () => {
    expect(countOpaque(Uint8Array.from([0, 1, 2, 255]))).toBe(3);
    expect(countOpaque(Uint8Array.from([255, 255, 255, 255]))).toBe(4);
    expect(countOpaque(new Uint8Array(0))).toBe(0);
  });
});

describe('built-in brushes', () => {
  it('lists the shapes in picker order with unique ids', () => {
    expect(BUILTIN_BRUSHES.map((brush) => brush.id)).toEqual([
      'builtin-square',
      'builtin-circle',
      'builtin-noise',
      'builtin-ring',
      'builtin-cross',
      'builtin-star',
      'builtin-diagonal',
      'builtin-triangle',
    ]);
    expect(BUILTIN_BRUSHES.map((brush) => brush.name)).toEqual([
      '方形',
      '圆形',
      '杂色',
      '圆环',
      '十字',
      '星形',
      '斜线',
      '三角形',
    ]);
    expect(BUILTIN_BRUSHES).toHaveLength(8);
    expect(new Set(BUILTIN_BRUSHES.map((brush) => brush.id)).size).toBe(BUILTIN_BRUSHES.length);
    expect(BUILTIN_BRUSHES[0].id).toBe(DEFAULT_BRUSH_ID);
  });

  it('ships 32x32 hard-edged, non-empty bitmaps with Chinese hints', () => {
    for (const brush of BUILTIN_BRUSHES) {
      expect(brush.builtin).toBe(true);
      expect(brush.size).toBe(BUILTIN_SIZE);
      expect(brush.alpha).toBeInstanceOf(Uint8Array);
      expect(brush.alpha).toHaveLength(BUILTIN_SIZE * BUILTIN_SIZE);
      expect(countOpaque(brush.alpha)).toBeGreaterThan(0);
      expect(brush.name.length).toBeGreaterThan(0);
      expect(typeof brush.hint).toBe('string');
      expect((brush.hint ?? '').length).toBeGreaterThan(0);
      // Hard edges only (the historical brushes are 0 / 255).
      for (const value of brush.alpha) expect(value === 0 || value === 255).toBe(true);
    }
  });

  it('looks up built-ins by id', () => {
    expect(builtinBrushById(DEFAULT_BRUSH_ID)).toBe(BUILTIN_BRUSHES[0]);
    expect(builtinBrushById('builtin-star')?.name).toBe('星形');
    expect(builtinBrushById('builtin-missing')).toBeUndefined();
  });

  it('makes the default square fully solid', () => {
    const square = builtinBrushById(DEFAULT_BRUSH_ID);
    expect(square).toBeDefined();
    if (!square) return;
    expect(square.alpha.every((value) => value === 255)).toBe(true);
    expect(countOpaque(square.alpha)).toBe(BUILTIN_SIZE * BUILTIN_SIZE);
  });

  it('rasterises a smooth, mirror-symmetric circle', () => {
    const circle = builtinBrushById('builtin-circle');
    expect(circle).toBeDefined();
    if (!circle) return;
    const { alpha } = circle;
    for (let y = 0; y < BUILTIN_SIZE; y++) {
      for (let x = 0; x < BUILTIN_SIZE; x++) {
        const value = alphaAt(alpha, BUILTIN_SIZE, x, y);
        expect(value).toBe(alphaAt(alpha, BUILTIN_SIZE, BUILTIN_SIZE - 1 - x, y));
        expect(value).toBe(alphaAt(alpha, BUILTIN_SIZE, x, BUILTIN_SIZE - 1 - y));
      }
    }
    // The circle is inscribed in the square: corners empty, edge midpoints full.
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 0)).toBe(0);
    expect(alphaAt(alpha, BUILTIN_SIZE, BUILTIN_SIZE - 1, 0)).toBe(0);
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, BUILTIN_SIZE / 2)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, BUILTIN_SIZE / 2, 0)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, BUILTIN_SIZE / 2, BUILTIN_SIZE / 2)).toBe(255);
  });

  it('leaves a hole in the ring and keeps a hollow centre', () => {
    const circle = builtinBrushById('builtin-circle');
    const ring = builtinBrushById('builtin-ring');
    expect(circle).toBeDefined();
    expect(ring).toBeDefined();
    if (!circle || !ring) return;
    expect(alphaAt(ring.alpha, BUILTIN_SIZE, 15, 15)).toBe(0);
    expect(alphaAt(ring.alpha, BUILTIN_SIZE, 16, 16)).toBe(0);
    expect(alphaAt(circle.alpha, BUILTIN_SIZE, 15, 15)).toBe(255);
    // The band reaches the outer edge.
    expect(alphaAt(ring.alpha, BUILTIN_SIZE, 16, 0)).toBe(255);
    expect(countOpaque(ring.alpha)).toBeLessThan(countOpaque(circle.alpha));
  });

  it('draws two centred cross arms', () => {
    const cross = builtinBrushById('builtin-cross');
    expect(cross).toBeDefined();
    if (!cross) return;
    const { alpha } = cross;
    expect(alphaAt(alpha, BUILTIN_SIZE, 15, 0)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 15)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 0)).toBe(0);
    expect(alphaAt(alpha, BUILTIN_SIZE, 31, 31)).toBe(0);
    expect(alphaAt(alpha, BUILTIN_SIZE, 16, 16)).toBe(255);
  });

  it('draws a four-point sparkle that is not a circle or a cross', () => {
    const star = builtinBrushById('builtin-star');
    const circle = builtinBrushById('builtin-circle');
    const cross = builtinBrushById('builtin-cross');
    expect(star).toBeDefined();
    expect(circle).toBeDefined();
    expect(cross).toBeDefined();
    if (!star || !circle || !cross) return;
    expect(star.alpha).not.toEqual(circle.alpha);
    expect(star.alpha).not.toEqual(cross.alpha);
    // Four tips reach the canvas edges, corners of the bounding box do not.
    expect(alphaAt(star.alpha, BUILTIN_SIZE, 0, 15)).toBe(255);
    expect(alphaAt(star.alpha, BUILTIN_SIZE, 0, 16)).toBe(255);
    expect(alphaAt(star.alpha, BUILTIN_SIZE, 15, 0)).toBe(255);
    expect(alphaAt(star.alpha, BUILTIN_SIZE, 31, 0)).toBe(0);
    expect(alphaAt(star.alpha, BUILTIN_SIZE, 0, 0)).toBe(0);
    expect(alphaAt(star.alpha, BUILTIN_SIZE, 16, 16)).toBe(255);
  });

  it('draws a 45 degree diagonal band from the top-left to the bottom-right', () => {
    const diagonal = builtinBrushById('builtin-diagonal');
    expect(diagonal).toBeDefined();
    if (!diagonal) return;
    const { alpha } = diagonal;
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 0)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 31, 31)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 31, 0)).toBe(0);
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 31)).toBe(0);
    // Every filled cell sits within (roughly) size/6 of the diagonal.
    for (let y = 0; y < BUILTIN_SIZE; y++) {
      for (let x = 0; x < BUILTIN_SIZE; x++) {
        if (alphaAt(alpha, BUILTIN_SIZE, x, y) === 0) continue;
        expect(Math.abs(x - y)).toBeLessThanOrEqual(4);
      }
    }
  });

  it('draws a bottom-based triangle with a centred apex', () => {
    const triangle = builtinBrushById('builtin-triangle');
    expect(triangle).toBeDefined();
    if (!triangle) return;
    const { alpha } = triangle;
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 0)).toBe(0);
    expect(alphaAt(alpha, BUILTIN_SIZE, 15, 0)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 16, 0)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 0, 31)).toBe(255);
    expect(alphaAt(alpha, BUILTIN_SIZE, 31, 31)).toBe(255);
    // Rows keep growing towards the base.
    let previous = -1;
    for (let y = 0; y < BUILTIN_SIZE; y++) {
      let count = 0;
      for (let x = 0; x < BUILTIN_SIZE; x++) if (alphaAt(alpha, BUILTIN_SIZE, x, y) > 0) count += 1;
      expect(count).toBeGreaterThanOrEqual(previous);
      previous = count;
    }
  });

  it('generates deterministic noise covering roughly half the canvas', () => {
    const noise = builtinBrushById('builtin-noise');
    expect(noise).toBeDefined();
    if (!noise) return;
    const covered = countOpaque(noise.alpha);
    expect(covered).toBeGreaterThanOrEqual(Math.floor(BUILTIN_SIZE * BUILTIN_SIZE * 0.45));
    expect(covered).toBeLessThanOrEqual(Math.ceil(BUILTIN_SIZE * BUILTIN_SIZE * 0.6));
    // Neither empty nor solid.
    expect(covered).toBeGreaterThan(0);
    expect(covered).toBeLessThan(BUILTIN_SIZE * BUILTIN_SIZE);
    expect(noise.alpha.includes(0)).toBe(true);
    expect(noise.alpha.includes(255)).toBe(true);
    // Same object / same bytes on repeated lookups (deterministic seed).
    expect(builtinBrushById('builtin-noise')).toBe(noise);
    expect(builtinBrushById('builtin-noise')?.alpha).toBe(noise.alpha);
    expect([...noise.alpha].filter((value) => value === 255)).toHaveLength(covered);
  });
});

describe('custom brushes', () => {
  it('derives the square size from the alpha length and trims the name', () => {
    const alpha = new Uint8Array(64).fill(255);
    const brush = createCustomBrush('custom-7', '  我的画笔  ', alpha);
    expect(brush.id).toBe('custom-7');
    expect(brush.name).toBe('我的画笔');
    expect(brush.size).toBe(8);
    expect(brush.builtin).toBe(false);
    expect(brush.alpha).toBe(alpha);
  });

  it('accepts any perfect-square bitmap', () => {
    expect(createCustomBrush('custom-a', 'a', new Uint8Array(16)).size).toBe(4);
    expect(createCustomBrush('custom-b', 'b', new Uint8Array(9)).size).toBe(3);
    expect(createCustomBrush('custom-c', 'c', new Uint8Array(1)).size).toBe(1);
  });

  it('rejects non-square bitmaps', () => {
    expect(() => createCustomBrush('custom-1', 'bad', new Uint8Array(0))).toThrow('画笔数据不是方形');
    expect(() => createCustomBrush('custom-1', 'bad', new Uint8Array(10))).toThrow('画笔数据不是方形');
    expect(() => createCustomBrush('custom-1', 'bad', new Uint8Array(15))).toThrow('画笔数据不是方形');
    expect(() => createCustomBrush('custom-1', 'bad', new Uint8Array(65))).toThrow('画笔数据不是方形');
  });
});

describe('resampleBrushAlpha', () => {
  it('upscales with nearest-neighbour blocks', () => {
    const source = Uint8Array.from([0, 51, 102, 204]); // 2x2, row-major
    const upscaled = resampleBrushAlpha(source, 2, 4);
    expect(upscaled).toHaveLength(16);
    expect([...upscaled]).toEqual([
      0, 0, 51, 51,
      0, 0, 51, 51,
      102, 102, 204, 204,
      102, 102, 204, 204,
    ]);
  });

  it('downscales with maximum coverage so thin strokes survive', () => {
    const source = new Uint8Array(16);
    source[0 * 4 + 1] = 60; // (1, 0)
    source[2 * 4 + 2] = 200; // (2, 2)
    source[0 * 4 + 3] = 255; // (3, 0)
    source[3 * 4 + 0] = 128; // (0, 3)
    const downscaled = resampleBrushAlpha(source, 4, 2);
    expect(downscaled).toHaveLength(4);
    expect([...downscaled]).toEqual([60, 255, 128, 200]);
  });

  it('keeps a single pixel when collapsing to 1x1', () => {
    const source = new Uint8Array(8 * 8);
    source[2 * 8 + 6] = 255; // (6, 2)
    const collapsed = resampleBrushAlpha(source, 8, 1);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]).toBe(255);

    source[5 * 8 + 0] = 128;
    expect(resampleBrushAlpha(source, 8, 1)[0]).toBe(255);
  });

  it('returns arrays of exactly targetSize squared', () => {
    const source = squareAlpha(32);
    for (const target of [1, 3, 7, 32, 33, 64]) {
      const result = resampleBrushAlpha(source, 32, target);
      expect(result).toHaveLength(target * target);
      expect(result.every((value) => value === 255)).toBe(true);
    }
    // A non-positive target still clamps to one cell.
    expect(resampleBrushAlpha(source, 32, 0)).toHaveLength(1);
    expect(resampleBrushAlpha(source, 32, -5)).toHaveLength(1);
  });
});

describe('getBrushMask', () => {
  it('scales a built-in brush and keeps every cell solid for the square', () => {
    const square = builtinBrushById(DEFAULT_BRUSH_ID);
    expect(square).toBeDefined();
    if (!square) return;
    const mask = getBrushMask(square, 16);
    expect(mask.size).toBe(16);
    expect(mask.alpha).toHaveLength(256);
    expect(mask.alpha.every((value) => value === 255)).toBe(true);
  });

  it('clamps the target size to 1..BRUSH_MAX_SIZE', () => {
    const circle = builtinBrushById('builtin-circle');
    expect(circle).toBeDefined();
    if (!circle) return;
    expect(getBrushMask(circle, 0).size).toBe(1);
    expect(getBrushMask(circle, -3).size).toBe(1);
    expect(getBrushMask(circle, Number.NaN).size).toBe(1);
    expect(getBrushMask(circle, 5.4).size).toBe(5);
    expect(getBrushMask(circle, 5.6).size).toBe(6);
    expect(getBrushMask(circle, 128).size).toBe(128);
    expect(getBrushMask(circle, 999).size).toBe(BRUSH_MAX_SIZE);
    expect(getBrushMask(circle, 999).alpha).toHaveLength(BRUSH_MAX_SIZE * BRUSH_MAX_SIZE);
  });

  it('caches built-in masks but returns a fresh wrapper each call', () => {
    const star = builtinBrushById('builtin-star');
    expect(star).toBeDefined();
    if (!star) return;
    const first = getBrushMask(star, 20);
    const second = getBrushMask(star, 20);
    expect(first).not.toBe(second);
    expect(first.size).toBe(second.size);
    expect([...first.alpha]).toEqual([...second.alpha]);
    // Different size → different mask.
    const larger = getBrushMask(star, 24);
    expect(larger.size).toBe(24);
    expect(larger.alpha).toHaveLength(576);
    expect([...larger.alpha]).not.toEqual([...first.alpha]);
  });

  it('caches custom masks by definition object identity', () => {
    const alpha = new Uint8Array(64).fill(255);
    const brush = createCustomBrush('custom-1', '实心', alpha);
    const first = getBrushMask(brush, 4);
    const second = getBrushMask(brush, 4);
    expect(first).not.toBe(second);
    expect(first.size).toBe(4);
    expect([...first.alpha]).toEqual([...second.alpha]);
    expect(first.alpha).toHaveLength(16);

    // A different definition with the same id must not share the cache.
    const otherAlpha = new Uint8Array(64);
    otherAlpha[0] = 255;
    const other = createCustomBrush('custom-1', '单点', otherAlpha);
    expect([...getBrushMask(other, 4).alpha]).not.toEqual([...first.alpha]);
  });
});

describe('base64 alpha encoding', () => {
  it('round-trips bytes, including large arrays', () => {
    const alpha = Uint8Array.from([0, 1, 2, 3, 127, 128, 129, 254, 255]);
    const encoded = encodeBrushAlpha(alpha);
    expect(encoded).toBe('AAECA3+Agf7/'); // sanity: real base64, not hex/latin1
    expect(decodeBrushAlpha(encoded, alpha.length)).toEqual(alpha);

    const large = new Uint8Array(32 * 32);
    for (let i = 0; i < large.length; i++) large[i] = i % 256;
    const largeEncoded = encodeBrushAlpha(large);
    expect(largeEncoded).toHaveLength(1368);
    expect(decodeBrushAlpha(largeEncoded, 1024)).toEqual(large);
  });

  it('round-trips the empty array', () => {
    expect(encodeBrushAlpha(new Uint8Array(0))).toBe('');
    expect(decodeBrushAlpha('', 0)).toEqual(new Uint8Array(0));
  });

  it('returns null for malformed input and length mismatches', () => {
    expect(decodeBrushAlpha('AAAA', 4)).toBeNull(); // decodes to 3 bytes
    expect(decodeBrushAlpha('AAAA', 2)).toBeNull();
    expect(decodeBrushAlpha('not-base64!!', 0)).toBeNull();
    expect(decodeBrushAlpha('!!!!', 3)).toBeNull();
    expect(decodeBrushAlpha('', 4)).toBeNull();
    expect(decodeBrushAlpha('AAEC', -1)).toBeNull();
    expect(decodeBrushAlpha('AAEC', 3.5)).toBeNull();
    expect(decodeBrushAlpha('AAEC', 3)).toEqual(Uint8Array.from([0, 1, 2]));
  });
});

describe('brushBoundarySegments', () => {
  it('returns nothing for an empty mask', () => {
    expect(brushBoundarySegments({ size: 4, alpha: new Uint8Array(16) })).toEqual([]);
    expect(brushBoundarySegments({ size: 0, alpha: new Uint8Array(0) })).toEqual([]);
    expect(brushBoundarySegments({ size: -2, alpha: new Uint8Array(0) })).toEqual([]);
  });

  it('outlines a single solid 1x1 cell with 4 segments', () => {
    expect(brushBoundarySegments({ size: 1, alpha: Uint8Array.from([255]) })).toEqual([
      [0, 0, 1, 0],
      [1, 0, 1, 1],
      [0, 1, 1, 1],
      [0, 0, 0, 1],
    ]);
  });

  it('outlines a solid 4x4 mask with 16 perimeter segments and no interior edges', () => {
    const segments = brushBoundarySegments({ size: 4, alpha: squareAlpha(16) });
    expect(segments).toHaveLength(16);
    const onBorder = (x: number, y: number): boolean => x === 0 || y === 0 || x === 4 || y === 4;
    for (const segment of segments) {
      expect(segment).toHaveLength(4);
      const [x0, y0, x1, y1] = segment;
      expect(onBorder(x0, y0)).toBe(true);
      expect(onBorder(x1, y1)).toBe(true);
    }
    // Edges between two filled cells are never emitted.
    expect(segments).not.toContainEqual([1, 0, 1, 1]);
    expect(segments).not.toContainEqual([0, 1, 1, 1]);
    expect(segments).not.toContainEqual([2, 2, 2, 3]);
  });

  it('outlines an isolated cell inside a larger mask', () => {
    const alpha = new Uint8Array(16);
    alpha[1 * 4 + 1] = 255; // (1, 1)
    expect(brushBoundarySegments({ size: 4, alpha })).toEqual([
      [1, 1, 2, 1],
      [2, 1, 2, 2],
      [1, 2, 2, 2],
      [1, 1, 1, 2],
    ]);
  });

  it('does not drop the shared edge between diagonally touching cells', () => {
    const alpha = new Uint8Array(16);
    alpha[0] = 255; // (0, 0)
    alpha[1 * 4 + 1] = 255; // (1, 1)
    expect(brushBoundarySegments({ size: 4, alpha })).toHaveLength(8);
  });
});

describe('brush library serialization', () => {
  const dotAlpha = new Uint8Array(64);
  for (let i = 0; i < dotAlpha.length; i++) dotAlpha[i] = i % 2 === 0 ? 255 : 0;
  const lineAlpha = new Uint8Array(16);
  lineAlpha[0] = 255;
  lineAlpha[5] = 128;
  lineAlpha[10] = 255;
  lineAlpha[15] = 255;

  it('writes the versioned format with only name / size / alpha', () => {
    const dot = createCustomBrush('custom-1', '圆点', dotAlpha);
    const line = createCustomBrush('custom-2', '斜线', lineAlpha);
    const text = serializeBrushLibrary([dot, line]);
    expect(JSON.parse(text)).toEqual({
      format: BRUSH_LIBRARY_FORMAT,
      version: BRUSH_LIBRARY_VERSION,
      brushes: [
        { name: '圆点', size: 8, alpha: encodeBrushAlpha(dotAlpha) },
        { name: '斜线', size: 4, alpha: encodeBrushAlpha(lineAlpha) },
      ],
    });
  });

  it('round-trips custom brushes', () => {
    const dot = createCustomBrush('custom-a', ' 圆点 ', dotAlpha);
    const line = createCustomBrush('custom-b', '斜线', lineAlpha);
    const parsed = parseBrushLibrary(serializeBrushLibrary([dot, line]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.brushes).toHaveLength(2);
    expect(parsed.brushes.map((brush) => brush.name)).toEqual(['圆点', '斜线']);
    expect(parsed.brushes.map((brush) => brush.size)).toEqual([8, 4]);
    expect(parsed.brushes[0].alpha).toEqual(dotAlpha);
    expect(parsed.brushes[1].alpha).toEqual(lineAlpha);
    expect(parsed.brushes.every((brush) => brush.builtin === false)).toBe(true);
    expect(new Set(parsed.brushes.map((brush) => brush.id)).size).toBe(2);
    expect(parsed.brushes[0].id).toBe('custom-1');
  });

  it('round-trips every built-in brush', () => {
    const parsed = parseBrushLibrary(serializeBrushLibrary(BUILTIN_BRUSHES));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.brushes).toHaveLength(BUILTIN_BRUSHES.length);
    for (let i = 0; i < BUILTIN_BRUSHES.length; i++) {
      expect(parsed.brushes[i].name).toBe(BUILTIN_BRUSHES[i].name);
      expect(parsed.brushes[i].size).toBe(BUILTIN_BRUSHES[i].size);
      expect(parsed.brushes[i].alpha).toEqual(BUILTIN_BRUSHES[i].alpha);
      expect(parsed.brushes[i].builtin).toBe(false);
    }
  });

  it('accepts an empty brush list', () => {
    expect(parseBrushLibrary(libraryJson({ brushes: [] }))).toEqual({ ok: true, brushes: [] });
  });

  it('rejects malformed envelopes with readable Chinese errors', () => {
    expectParseError('', '内容为空');
    expectParseError('   ', '内容为空');
    expectParseError('{', 'JSON');
    expectParseError('null', '格式不正确');
    expectParseError('[]', '格式不正确');
    expectParseError('42', '格式不正确');
    expectParseError(libraryJson({ format: 'other-format' }), '格式标识');
    expectParseError(libraryJson({ format: undefined }), '格式标识');
    expectParseError(libraryJson({ version: 2 }), '版本');
    expectParseError(libraryJson({ version: '1' }), '版本');
    expectParseError(libraryJson({ version: undefined }), '版本');
    expectParseError(libraryJson({ brushes: {} }), '画笔列表');
    expectParseError(libraryJson({ brushes: 'nope' }), '画笔列表');
    expectParseError(libraryJson({ brushes: undefined }), '画笔列表');
  });

  it('rejects invalid brush entries instead of silently dropping them', () => {
    expectParseError(libraryJson({ brushes: [null] }), '第 1 个画笔');
    expectParseError(libraryJson({ brushes: ['text'] }), '第 1 个画笔');
    expectParseError(libraryJson({ brushes: [{ size: 4, alpha: GOOD_ALPHA }] }), '名称');
    expectParseError(libraryJson({ brushes: [{ name: '   ', size: 4, alpha: GOOD_ALPHA }] }), '名称');
    expectParseError(libraryJson({ brushes: [{ name: 7, size: 4, alpha: GOOD_ALPHA }] }), '名称');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: 3, alpha: GOOD_ALPHA }] }), '尺寸');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: 129, alpha: GOOD_ALPHA }] }), '尺寸');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: 4.5, alpha: GOOD_ALPHA }] }), '尺寸');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: '4', alpha: GOOD_ALPHA }] }), '尺寸');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: 4 }] }), 'alpha');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: 4, alpha: 123 }] }), 'alpha');
    expectParseError(libraryJson({ brushes: [{ name: 'x', size: 4, alpha: 'not-base64!!' }] }), 'base64');
    expectParseError(
      libraryJson({ brushes: [{ name: 'x', size: 4, alpha: encodeBrushAlpha(new Uint8Array(12)) }] }),
      '长度',
    );
    expectParseError(
      libraryJson({ brushes: [{ name: 'x', size: 4, alpha: encodeBrushAlpha(new Uint8Array(16)) }] }),
      '为空',
    );
    // A bad second entry reports its 1-based position.
    expectParseError(
      libraryJson({
        brushes: [
          { name: 'good', size: 4, alpha: GOOD_ALPHA },
          { name: '', size: 4, alpha: GOOD_ALPHA },
        ],
      }),
      '第 2 个画笔',
    );
  });
});
