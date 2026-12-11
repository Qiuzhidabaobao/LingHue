import { describe, expect, it } from 'vitest';
import {
  bresenham,
  clampRect,
  compositeLayers,
  copyRegion,
  createImage,
  diffBounds,
  extractPaletteFromImage,
  fillWithSymmetry,
  floodFill,
  insertBand,
  linePreviewPoints,
  nearestResample,
  moveFramePixelsInto,
  paintLine,
  paintPoint,
  paintRect,
  readPixel,
  rectFillPoints,
  rectOutlinePoints,
  removeBand,
  shiftBandInto,
  shiftImageWrap,
  stampBrush,
  symmetryPoints,
  unionRect,
  writeRegion,
  writePixel,
} from '../src/renderer/editors/texture/core/pixels';
import type { PaintOptions, Rgba, RgbaImage } from '../src/renderer/editors/texture/core/types';
import {
  addPaletteColor,
  normalizeHex,
  normalizePalette,
  parsePaletteText,
  pushRecentColor,
  removePaletteColor,
  serializePalette,
} from '../src/renderer/editors/texture/core/palette';
import { HistoryStack } from '../src/renderer/editors/texture/core/history';
import {
  animationFromMcmeta,
  buildMcmeta,
  computeFrameLayout,
  deleteFrameSequence,
  insertFrameSequence,
  normalizeSequence,
  setFrameDurationInSequence,
} from '../src/renderer/editors/texture/core/animation';

const RED: Rgba = [255, 0, 0, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const GREEN: Rgba = [0, 255, 0, 255];

function opts(overrides: Partial<PaintOptions> = {}): PaintOptions {
  return {
    area: { x: 0, y: 0, w: 16, h: 16 },
    size: 1,
    color: RED,
    mode: 'paint',
    symmetry: 'off',
    ...overrides,
  };
}

function painted(image: RgbaImage): number {
  let count = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] > 0) count += 1;
  return count;
}

describe('bresenham', () => {
  it('hits both endpoints and stays 8-connected', () => {
    const points = bresenham(0, 0, 5, 3);
    expect(points[0]).toEqual({ x: 0, y: 0 });
    expect(points[points.length - 1]).toEqual({ x: 5, y: 3 });
    for (let i = 1; i < points.length; i++) {
      expect(Math.abs(points[i].x - points[i - 1].x)).toBeLessThanOrEqual(1);
      expect(Math.abs(points[i].y - points[i - 1].y)).toBeLessThanOrEqual(1);
    }
  });

  it('handles reverse and vertical lines', () => {
    expect(bresenham(2, 2, 2, 2)).toEqual([{ x: 2, y: 2 }]);
    const vertical = bresenham(3, 4, 3, 0);
    expect(vertical).toHaveLength(5);
    expect(vertical[vertical.length - 1]).toEqual({ x: 3, y: 0 });
  });
});

describe('brush stamping', () => {
  it('anchors 1px / 2px / 4px brushes under the cursor', () => {
    const one = createImage(8, 8);
    expect(stampBrush(one, 3, 3, 1, RED, 'paint', { x: 0, y: 0, w: 8, h: 8 })).toEqual({
      x: 3,
      y: 3,
      w: 1,
      h: 1,
    });

    const two = createImage(8, 8);
    expect(stampBrush(two, 3, 3, 2, RED, 'paint', { x: 0, y: 0, w: 8, h: 8 })).toEqual({
      x: 3,
      y: 3,
      w: 2,
      h: 2,
    });
    expect(painted(two)).toBe(4);

    const four = createImage(8, 8);
    expect(stampBrush(four, 3, 3, 4, RED, 'paint', { x: 0, y: 0, w: 8, h: 8 })).toEqual({
      x: 2,
      y: 2,
      w: 4,
      h: 4,
    });
    expect(painted(four)).toBe(16);
  });

  it('clips to the frame band and erases to transparent', () => {
    const image = createImage(4, 8);
    const area = { x: 0, y: 4, w: 4, h: 4 };
    expect(stampBrush(image, 0, 0, 2, RED, 'paint', area)).toBeNull();
    expect(stampBrush(image, 1, 4, 2, RED, 'paint', area)).toEqual({ x: 1, y: 4, w: 2, h: 2 });
    expect(painted(image)).toBe(4);

    paintPoint(image, 1, 4, opts({ area, size: 2, mode: 'erase' }));
    expect(painted(image)).toBe(0);
  });
});

describe('symmetry', () => {
  it('mirrors horizontally / vertically / four ways', () => {
    const area = { x: 0, y: 0, w: 5, h: 5 };
    expect(symmetryPoints(1, 1, area, 'off')).toEqual([{ x: 1, y: 1 }]);
    expect(symmetryPoints(1, 1, area, 'horizontal')).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 1 },
    ]);
    expect(symmetryPoints(1, 1, area, 'vertical')).toEqual([
      { x: 1, y: 1 },
      { x: 1, y: 3 },
    ]);
    expect(symmetryPoints(1, 1, area, 'quad')).toHaveLength(4);
    // A point on the mirror axis is not duplicated.
    expect(symmetryPoints(2, 0, area, 'quad')).toHaveLength(2);
  });

  it('paints all mirrored pixels', () => {
    const image = createImage(5, 5);
    paintPoint(image, 1, 1, opts({ area: { x: 0, y: 0, w: 5, h: 5 }, symmetry: 'quad' }));
    expect(painted(image)).toBe(4);
  });
});

describe('flood fill', () => {
  it('fills a 4-connected region only', () => {
    const image = createImage(6, 4);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 3; x++) writePixel(image, x, y, RED);
    const dirty = floodFill(image, 0, 0, GREEN, { x: 0, y: 0, w: 6, h: 4 });
    expect(dirty).toEqual({ x: 0, y: 0, w: 3, h: 4 });
    expect(readPixel(image, 0, 0)).toEqual(GREEN);
    expect(readPixel(image, 2, 3)).toEqual(GREEN);
    expect(readPixel(image, 3, 0)).toEqual([0, 0, 0, 0]);
  });

  it('respects animation frame bounds', () => {
    const image = createImage(4, 8);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) writePixel(image, x, y, RED);
    const area = { x: 0, y: 4, w: 4, h: 4 };
    const dirty = floodFill(image, 0, 4, BLUE, area);
    expect(dirty).toEqual({ x: 0, y: 4, w: 4, h: 4 });
    expect(readPixel(image, 0, 4)).toEqual(BLUE);
    expect(readPixel(image, 0, 3)).toEqual(RED);
  });

  it('returns null when the colour already matches', () => {
    const image = createImage(4, 4);
    expect(floodFill(image, 0, 0, [0, 0, 0, 0], { x: 0, y: 0, w: 4, h: 4 })).toBeNull();
  });

  it('applies mirrored fills with fillWithSymmetry', () => {
    const image = createImage(5, 5, BLUE);
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) writePixel(image, x, y, [0, 0, 0, 0]);
      for (let x = 3; x < 5; x++) writePixel(image, x, y, [0, 0, 0, 0]);
    }
    fillWithSymmetry(image, 0, 0, GREEN, { x: 0, y: 0, w: 5, h: 5 }, 'horizontal');
    expect(readPixel(image, 0, 0)).toEqual(GREEN);
    expect(readPixel(image, 1, 1)).toEqual(GREEN);
    expect(readPixel(image, 4, 0)).toEqual(GREEN);
    expect(readPixel(image, 3, 1)).toEqual(GREEN);
    expect(readPixel(image, 2, 2)).toEqual(BLUE);
  });
});

describe('line / rect painting', () => {
  it('paints a line and returns its dirty rect', () => {
    const image = createImage(8, 8);
    const dirty = paintLine(image, { x: 0, y: 0 }, { x: 0, y: 3 }, opts());
    expect(dirty).toEqual({ x: 0, y: 0, w: 1, h: 4 });
    expect(painted(image)).toBe(4);
  });

  it('outline vs filled rectangles', () => {
    const outline = createImage(8, 8);
    paintRect(outline, { x: 1, y: 1 }, { x: 4, y: 4 }, { ...opts(), filled: false });
    expect(painted(outline)).toBe(12);
    expect(rectOutlinePoints(1, 1, 4, 4)).toHaveLength(12);

    const filled = createImage(8, 8);
    paintRect(filled, { x: 1, y: 1 }, { x: 4, y: 4 }, { ...opts(), filled: true });
    expect(painted(filled)).toBe(16);
    expect(rectFillPoints(1, 1, 4, 4)).toHaveLength(16);
  });

  it('preview points stay inside the area and honour symmetry', () => {
    const points = linePreviewPoints(5, { x: 0, y: 1 }, { x: 4, y: 1 }, 1, { x: 0, y: 0, w: 5, h: 5 }, 'vertical');
    expect(points).toHaveLength(10);
    expect(points.every((p) => p.x >= 0 && p.x < 5 && p.y >= 0 && p.y < 5)).toBe(true);
  });
});

describe('composite', () => {
  it('applies opacity over transparency', () => {
    const red = createImage(1, 1, RED);
    const out = compositeLayers(1, 1, [{ image: red, opacity: 0.5, blend: 'normal', visible: true }]);
    expect(Array.from(out.data)).toEqual([255, 0, 0, 128]);
  });

  it('stacks top layers and ignores hidden ones', () => {
    const bottom = createImage(1, 1, BLUE);
    const top = createImage(1, 1, RED);
    const normal = compositeLayers(1, 1, [
      { image: bottom, opacity: 1, blend: 'normal', visible: true },
      { image: top, opacity: 1, blend: 'normal', visible: true },
    ]);
    expect(Array.from(normal.data)).toEqual([255, 0, 0, 255]);

    const hidden = compositeLayers(1, 1, [
      { image: bottom, opacity: 1, blend: 'normal', visible: true },
      { image: top, opacity: 1, blend: 'normal', visible: false },
    ]);
    expect(Array.from(hidden.data)).toEqual([0, 0, 255, 255]);
  });

  it('supports multiply / screen / overlay / add', () => {
    const white = createImage(1, 1, [255, 255, 255, 255]);
    const gray = createImage(1, 1, [128, 128, 128, 255]);
    const multiply = compositeLayers(1, 1, [
      { image: white, opacity: 1, blend: 'normal', visible: true },
      { image: gray, opacity: 1, blend: 'multiply', visible: true },
    ]);
    expect(Array.from(multiply.data)).toEqual([128, 128, 128, 255]);

    const screen = compositeLayers(1, 1, [
      { image: createImage(1, 1, [0, 0, 0, 255]), opacity: 1, blend: 'normal', visible: true },
      { image: gray, opacity: 1, blend: 'screen', visible: true },
    ]);
    expect(Array.from(screen.data)).toEqual([128, 128, 128, 255]);

    const add = compositeLayers(1, 1, [
      { image: createImage(1, 1, [100, 0, 0, 255]), opacity: 1, blend: 'normal', visible: true },
      { image: createImage(1, 1, [100, 0, 0, 255]), opacity: 1, blend: 'add', visible: true },
    ]);
    expect(Array.from(add.data)).toEqual([200, 0, 0, 255]);
  });
});

describe('transforms', () => {
  it('nearest-resamples without smoothing', () => {
    const image = createImage(2, 2);
    writePixel(image, 0, 0, RED);
    writePixel(image, 1, 0, BLUE);
    writePixel(image, 0, 1, GREEN);
    writePixel(image, 1, 1, [255, 255, 255, 255]);
    const scaled = nearestResample(image, 4, 4);
    expect(scaled.width).toBe(4);
    expect(readPixel(scaled, 0, 0)).toEqual(RED);
    expect(readPixel(scaled, 1, 1)).toEqual(RED);
    expect(readPixel(scaled, 2, 0)).toEqual(BLUE);
    expect(readPixel(scaled, 0, 3)).toEqual(GREEN);
  });

  it('shifts with wrap-around', () => {
    const image = createImage(3, 1);
    writePixel(image, 0, 0, RED);
    writePixel(image, 1, 0, GREEN);
    writePixel(image, 2, 0, BLUE);
    const shifted = shiftImageWrap(image, 1, 0);
    expect(readPixel(shifted, 0, 0)).toEqual(BLUE);
    expect(readPixel(shifted, 1, 0)).toEqual(RED);
    expect(readPixel(shifted, 2, 0)).toEqual(GREEN);
  });

  it('shifts one animation band without touching neighbours', () => {
    const image = createImage(3, 4);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) writePixel(image, x, y, RED);
    for (let y = 2; y < 4; y++) for (let x = 0; x < 3; x++) writePixel(image, x, y, BLUE);
    writePixel(image, 0, 2, GREEN);
    const target = createImage(3, 4);
    shiftBandInto(image.data, target.data, 3, 2, 2, 1, 0);
    // Frames above the band are untouched in the target buffer.
    expect(readPixel(target, 0, 0)).toEqual([0, 0, 0, 0]);
    // The band wraps internally.
    expect(readPixel(target, 0, 2)).toEqual(BLUE);
    expect(readPixel(target, 1, 2)).toEqual(GREEN);
    expect(readPixel(target, 2, 3)).toEqual(BLUE);
  });

  it('inserts and removes animation bands', () => {
    const image = createImage(2, 2);
    writePixel(image, 0, 0, RED);
    writePixel(image, 0, 1, BLUE);
    const inserted = insertBand(image, 1, 1);
    expect(inserted.height).toBe(3);
    expect(readPixel(inserted, 0, 0)).toEqual(RED);
    expect(readPixel(inserted, 0, 1)).toEqual(BLUE);
    expect(readPixel(inserted, 0, 2)).toEqual(BLUE);
    const removed = removeBand(inserted, 1, 1);
    expect(removed.height).toBe(2);
    expect(readPixel(removed, 0, 1)).toEqual(BLUE);
  });
});

describe('regions and diffs', () => {
  it('finds the bounding box of changed pixels and can restore', () => {
    const before = createImage(8, 8, RED);
    const after = createImage(8, 8, RED);
    writePixel(after, 2, 3, GREEN);
    writePixel(after, 4, 5, BLUE);
    const rect = diffBounds(before, after);
    expect(rect).toEqual({ x: 2, y: 3, w: 3, h: 3 });

    const saved = copyRegion(after, rect!);
    writeRegion(after, rect!, copyRegion(before, rect!));
    expect(diffBounds(before, after)).toBeNull();
    writeRegion(after, rect!, saved);
    expect(readPixel(after, 2, 3)).toEqual(GREEN);
  });

  it('unions / clamps rects', () => {
    expect(unionRect({ x: 1, y: 1, w: 2, h: 2 }, { x: 3, y: 0, w: 2, h: 5 })).toEqual({
      x: 1,
      y: 0,
      w: 4,
      h: 5,
    });
    expect(clampRect({ x: -3, y: -2, w: 10, h: 10 }, 5, 5)).toEqual({ x: 0, y: 0, w: 5, h: 5 });
    expect(clampRect({ x: 9, y: 9, w: 2, h: 2 }, 5, 5)).toBeNull();
  });
});

describe('palette extraction', () => {
  it('orders hue families by combined area, then shades from light to dark', () => {
    const image = createImage(7, 1);
    const purple = [96, 28, 148, 255] as const;
    const lavender = [212, 158, 254, 255] as const;
    for (let x = 0; x < 3; x++) writePixel(image, x, 0, purple);
    writePixel(image, 3, 0, lavender);
    for (let x = 4; x < 7; x++) writePixel(image, x, 0, RED);

    expect(extractPaletteFromImage(image)).toEqual(['#d49efe', '#601c94', '#ff0000']);
    expect(extractPaletteFromImage(image, 2)).toEqual(['#601c94', '#ff0000']);
  });

  it('orders colours by frequency and skips transparency', () => {
    const image = createImage(4, 1);
    writePixel(image, 0, 0, RED);
    writePixel(image, 1, 0, RED);
    writePixel(image, 2, 0, BLUE);
    const palette = extractPaletteFromImage(image, 8);
    expect(palette).toEqual(['#ff0000', '#0000ff']);
  });
});

describe('palette parsing', () => {
  it('normalises hex forms', () => {
    expect(normalizeHex('#FFF')).toBe('#ffffff');
    expect(normalizeHex('6cc07d')).toBe('#6cc07d');
    expect(normalizeHex('0xABCDEF')).toBe('#abcdef');
    expect(normalizeHex('nope')).toBeNull();
    expect(normalizeHex('#ffff')).toBeNull();
  });

  it('parses plain text, comma lists and JSON', () => {
    expect(parsePaletteText('#fff\n#000')).toEqual(['#ffffff', '#000000']);
    expect(parsePaletteText('#fff, #000; #abc')).toEqual(['#ffffff', '#000000', '#aabbcc']);
    expect(parsePaletteText('["#FFF", "#000", "#fff"]')).toEqual(['#ffffff', '#000000']);
    expect(parsePaletteText('{"palette":["#123456"]}')).toEqual(['#123456']);
  });

  it('serialises and maintains palette / recent lists', () => {
    expect(serializePalette(['#FFFFFF', '#000000'])).toBe('#ffffff\n#000000');
    expect(addPaletteColor(['#ff0000'], '#00ff00')).toEqual(['#ff0000', '#00ff00']);
    expect(addPaletteColor(['#ff0000'], '#FF0000')).toEqual(['#ff0000']);
    expect(removePaletteColor(['#ff0000', '#00ff00'], '#FF0000')).toEqual(['#00ff00']);
    expect(pushRecentColor(['#ff0000', '#00ff00'], '#00ff00')).toEqual(['#00ff00', '#ff0000']);
    expect(normalizePalette(['#fff', '#fff', 'zzz', '#000'])).toEqual(['#ffffff', '#000000']);
  });
});

describe('history stack', () => {
  it('undoes and redoes commands', () => {
    const stack = new HistoryStack(10);
    const log: string[] = [];
    stack.push({ label: 'a', bytes: 1, undo: () => log.push('-a'), redo: () => log.push('+a') });
    expect(stack.canUndo).toBe(true);
    expect(stack.undo()?.label).toBe('a');
    expect(log).toEqual(['-a']);
    expect(stack.canRedo).toBe(true);
    expect(stack.redo()?.label).toBe('a');
    expect(log).toEqual(['-a', '+a']);
    expect(stack.snapshot().steps).toBe(1);
  });

  it('drops the oldest command beyond the step and byte budget', () => {
    const stack = new HistoryStack(2, 10);
    stack.push({ label: 'one', bytes: 1, undo: () => undefined, redo: () => undefined });
    stack.push({ label: 'two', bytes: 1, undo: () => undefined, redo: () => undefined });
    stack.push({ label: 'three', bytes: 1, undo: () => undefined, redo: () => undefined });
    expect(stack.steps).toBe(2);
    expect(stack.undo()?.label).toBe('three');
    expect(stack.undo()?.label).toBe('two');
    expect(stack.canUndo).toBe(false);

    const bytesStack = new HistoryStack(80, 5);
    bytesStack.push({ label: 'big', bytes: 4, undo: () => undefined, redo: () => undefined });
    bytesStack.push({ label: 'big2', bytes: 4, undo: () => undefined, redo: () => undefined });
    expect(bytesStack.steps).toBe(1);
  });

  it('clears the redo branch when a new command arrives', () => {
    const stack = new HistoryStack(10);
    stack.push({ label: 'a', bytes: 1, undo: () => undefined, redo: () => undefined });
    stack.undo();
    expect(stack.canRedo).toBe(true);
    stack.push({ label: 'b', bytes: 1, undo: () => undefined, redo: () => undefined });
    expect(stack.canRedo).toBe(false);
  });
});

describe('animation helpers', () => {
  it('derives frame layout from the texture size', () => {
    expect(computeFrameLayout(16, 16)).toEqual({ frameHeight: 16, frameCount: 1 });
    expect(computeFrameLayout(16, 64)).toEqual({ frameHeight: 16, frameCount: 4 });
    expect(computeFrameLayout(16, 32)).toEqual({ frameHeight: 16, frameCount: 2 });
    expect(computeFrameLayout(16, 20)).toEqual({ frameHeight: 20, frameCount: 1 });
    expect(computeFrameLayout(16, 40, { frameHeight: 20 })).toEqual({
      frameHeight: 20,
      frameCount: 2,
    });
  });

  it('normalises broken sequences', () => {
    expect(normalizeSequence([], [], 3, 2)).toEqual({ order: [0, 1, 2], times: [2, 2, 2] });
    expect(normalizeSequence([0, 9, 2], [3, 4, 5], 3, 1)).toEqual({
      order: [0, 2],
      times: [3, 5],
    });
    expect(normalizeSequence([1], [], 2, 4)).toEqual({ order: [1], times: [4] });
  });

  it('inserts and deletes frame indices', () => {
    const inserted = insertFrameSequence([0, 1, 2], [2, 2, 2], 1, 3);
    expect(inserted.order).toEqual([0, 1, 2, 3]);
    expect(inserted.times).toEqual([2, 2, 3, 2]);
    expect(inserted.newIndex).toBe(2);

    const deleted = deleteFrameSequence([0, 1, 3, 2], [2, 2, 3, 2], 3, 3, 2);
    expect(deleted.order).toEqual([0, 1, 2]);
    expect(deleted.times).toEqual([2, 2, 2]);

    const emptied = deleteFrameSequence([0], [2], 1, 0, 2);
    expect(emptied.order).toEqual([0]);
  });

  it('round-trips mcmeta', () => {
    const raw = {
      animation: { frametime: 3, interpolate: true, frames: [0, 1, 0] },
    };
    const parsed = animationFromMcmeta(raw, 16, 32);
    expect(parsed).not.toBeNull();
    expect(parsed!.frameHeight).toBe(16);
    expect(parsed!.animation).toMatchObject({
      frametime: 3,
      interpolate: true,
      order: [0, 1, 0],
      times: [3, 3, 3],
      playing: false,
    });

    const built = buildMcmeta(parsed!.animation, parsed!.frameHeight, 16);
    expect(built).toHaveProperty('animation');
    const roundTrip = animationFromMcmeta(JSON.parse(JSON.stringify(built)), 16, 32);
    expect(roundTrip!.animation.order).toEqual([0, 1, 0]);
    expect(animationFromMcmeta({ pack: {} }, 16, 16)).toBeNull();
  });

  it('updates per-frame durations', () => {
    const times = setFrameDurationInSequence([0, 1, 0], [2, 2, 2], 0, 5);
    expect(times).toEqual([5, 2, 5]);
  });
});

describe('moving texture pixels', () => {
  it('leaves transparent edges instead of wrapping and preserves other animation frames', () => {
    const source = Uint8ClampedArray.from([1,0,0,255, 2,0,0,255, 3,0,0,255, 4,0,0,255]);
    const target = source.slice();
    moveFramePixelsInto(source, target, { x: 0, y: 1, w: 2, h: 1 }, 1, 0, null);
    expect([...target]).toEqual([1,0,0,255, 2,0,0,255, 0,0,0,0, 3,0,0,255]);
  });

  it('moves only selected pixels and restores the original when dragged back', () => {
    const source = Uint8ClampedArray.from([1,0,0,255, 2,0,0,255, 3,0,0,255]);
    const target = source.slice();
    const frame = { x: 0, y: 0, w: 3, h: 1 };
    const selection = { width: 3, height: 1, data: Uint8Array.from([0,255,0]) };
    moveFramePixelsInto(source, target, frame, 1, 0, selection);
    expect([...target]).toEqual([1,0,0,255, 0,0,0,0, 2,0,0,255]);
    moveFramePixelsInto(source, target, frame, 0, 0, selection);
    expect(target).toEqual(source);
  });
});
