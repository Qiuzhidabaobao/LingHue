import { describe, expect, it } from 'vitest';
import {
  clampUv,
  mappedFaces,
  normalizeUv,
  resizeUv,
  uvHitTest,
  UV_HANDLES,
  pixelRectToUv,
  roundUv,
  textureFrameSize,
  translateUv,
  uvToPixelRect,
} from '../src/shared/model/faceUv';
import type { ModelElement, Vec4 } from '../src/shared/model/modelFormat';

describe('model UV handles', () => {
  const frame = textureFrameSize(16, 16);
  it.each(UV_HANDLES)('moves only the edges touched by %s and keeps a mirrored mapping', handle => {
    const uv: Vec4 = [12, 12, 4, 4];
    const x = handle.includes('w') ? 4 : handle.includes('e') ? 12 : 8;
    const y = handle.includes('n') ? 4 : handle.includes('s') ? 12 : 8;
    expect(uvHitTest(uv, [x, y], 200, 200)).toBe(handle);
    expect(resizeUv(uv, handle, [1, 1], frame)).toEqual([
      x === 12 ? 13 : 12, y === 12 ? 13 : 12, x === 4 ? 5 : 4, y === 4 ? 5 : 4,
    ]);
    expect(uv).toEqual([12, 12, 4, 4]);
  });

  it('keeps a tiny center movable and prevents crossing the opposite edge', () => {
    expect(uvHitTest([0, 0, 1, 1], [0.5, 0.5], 160, 160)).toBe('move');
    expect(resizeUv([0, 0, 8, 8], 'nw', [16, 16], textureFrameSize(128, 128)))
      .toEqual([7.875, 7.875, 8, 8]);
    expect(resizeUv([1, 2, 3, 4], 'se', [30, 30], frame)).toEqual([1, 2, 16, 16]);
  });

  it.each(UV_HANDLES)('keeps %s reachable for a single pixel at the image boundary', handle => {
    const uv: Vec4 = [0, 0, 0.0625, 0.0625];
    const x = handle.includes('w') ? -1.6 : handle.includes('e') ? 1.6 : 0;
    const y = handle.includes('n') ? -1.6 : handle.includes('s') ? 1.6 : 0;
    expect(uvHitTest(uv, [x, y], 160, 160)).toBe(handle);
    expect(resizeUv(uv, handle, [0, 0], textureFrameSize(256, 256))).toEqual(uv);
  });
});

describe('selected face mapping', () => {
  const element: ModelElement = {
    from: [1, 2, 3], to: [10, 12, 15],
    faces: {
      south: { texture: '#a' },
      north: { texture: '#b', uv: [1, 2, 3, 4], rotation: 90, cullface: 'north', tintindex: 1 },
      up: { texture: '#c' },
    },
  };
  it('copies the primary default range and texture, retaining independent face properties', () => {
    const faces = mappedFaces(element, ['west', 'south', 'north'])!;
    expect(faces.south?.uv).toEqual([1, 4, 10, 14]);
    expect(faces.north).toEqual({ ...element.faces.north, texture: '#a', uv: faces.south?.uv });
    expect(faces.north?.uv).not.toBe(faces.south?.uv);
    expect(faces.west).toBeUndefined();
    expect(faces.up).toBe(element.faces.up);
    expect(element.faces.south?.uv).toBeUndefined();
    expect(mappedFaces({ ...element, faces }, ['south', 'north'])).toBeNull();
  });
  it('applies absolute UV coordinates and a new texture together', () => {
    const uv: Vec4 = [12, 0, 4, 8];
    const faces = mappedFaces(element, ['north', 'south'], { texture: '#stone', uv, rotation: 180 })!;
    for (const face of [faces.north, faces.south]) {
      expect(face).toMatchObject({ texture: '#stone', uv, rotation: 180 });
    }
  });
});

describe('faceUv', () => {
  it('normalises mirrored and reversed UV quads', () => {
    expect(normalizeUv([16, 16, 0, 0])).toEqual({ x: 0, y: 0, width: 16, height: 16 });
    expect(normalizeUv([4, 12, 12, 4])).toEqual({ x: 4, y: 4, width: 8, height: 8 });
  });

  it('maps UV to pixels for 16px and high-resolution textures', () => {
    expect(uvToPixelRect([0, 0, 16, 16], 16, 16)).toEqual({ x: 0, y: 0, width: 16, height: 16 });
    expect(uvToPixelRect([4, 8, 12, 16], 32, 32)).toEqual({ x: 8, y: 16, width: 16, height: 16 });
    expect(uvToPixelRect([16, 0, 0, 8], 64, 64)).toEqual({ x: 0, y: 0, width: 64, height: 32 });
  });

  it('converts pixel rects back to pixel-aligned UVs', () => {
    expect(pixelRectToUv({ x: 0, y: 0, width: 16, height: 16 }, 16, 16)).toEqual([0, 0, 16, 16]);
    expect(pixelRectToUv({ x: 8, y: 16, width: 16, height: 16 }, 32, 32)).toEqual([4, 8, 12, 16]);
    expect(pixelRectToUv({ x: 0.4, y: 0.4, width: 8, height: 8 }, 16, 16)).toEqual([0, 0, 8, 8]);
    expect(pixelRectToUv({ x: -4, y: 20, width: 40, height: 40 }, 16, 16)).toEqual([0, 16, 16, 16]);
  });

  it('clamps and rounds UV values', () => {
    expect(clampUv(-4)).toBe(0);
    expect(clampUv(20)).toBe(16);
    expect(clampUv(Number.NaN)).toBe(0);
    expect(roundUv(3.333333)).toBe(3.3333);
  });

  it('detects vertically stacked animation frames', () => {
    expect(textureFrameSize(16, 16)).toEqual({ frameWidth: 16, frameHeight: 16, frameCount: 1 });
    expect(textureFrameSize(16, 64)).toEqual({ frameWidth: 16, frameHeight: 16, frameCount: 4 });
    expect(textureFrameSize(32, 128)).toEqual({ frameWidth: 32, frameHeight: 32, frameCount: 4 });
    // Not an integer stack → still image.
    expect(textureFrameSize(16, 48).frameCount).toBe(3);
    expect(textureFrameSize(16, 40)).toEqual({ frameWidth: 16, frameHeight: 40, frameCount: 1 });
  });
});

describe('translateUv', () => {
  it('translates a quad without changing its size', () => {
    expect(translateUv([4, 4, 12, 12], 2, 3)).toEqual([6, 7, 14, 15]);
    expect(normalizeUv(translateUv([4, 4, 12, 12], 2, 3))).toEqual({
      x: 6,
      y: 7,
      width: 8,
      height: 8,
    });
  });

  it('clamps every edge so the rect stays inside 0–16', () => {
    // Already flush against an edge: the drag cannot push it further out.
    expect(translateUv([0, 4, 8, 12], -6, 0)).toEqual([0, 4, 8, 12]);
    expect(translateUv([4, 0, 12, 8], 0, -6)).toEqual([4, 0, 12, 8]);
    expect(translateUv([8, 4, 16, 12], 6, 0)).toEqual([8, 4, 16, 12]);
    expect(translateUv([4, 8, 12, 16], 0, 6)).toEqual([4, 8, 12, 16]);
    // Overshooting the space stops exactly at the boundary.
    expect(translateUv([4, 4, 8, 8], 100, 100)).toEqual([12, 12, 16, 16]);
    expect(translateUv([4, 4, 8, 8], -100, -100)).toEqual([0, 0, 4, 4]);
  });

  it('keeps the original vertex order of reversed UV quads', () => {
    expect(translateUv([12, 12, 4, 4], 2, -2)).toEqual([14, 10, 6, 2]);
    const clamped = translateUv([12, 12, 4, 4], 100, 100);
    expect(clamped).toEqual([16, 16, 8, 8]);
    expect(clamped[0]).toBeGreaterThan(clamped[2]);
    expect(clamped[1]).toBeGreaterThan(clamped[3]);
    expect(translateUv([12, 12, 4, 4], -100, -100)).toEqual([8, 8, 0, 0]);
  });

  it('handles zero-sized rects', () => {
    expect(translateUv([8, 8, 8, 8], 2, 2)).toEqual([10, 10, 10, 10]);
    expect(translateUv([8, 8, 8, 8], -2, -2)).toEqual([6, 6, 6, 6]);
    // Pinned at the far edge, a point cannot move any further.
    expect(translateUv([16, 16, 16, 16], 2, 2)).toEqual([16, 16, 16, 16]);
    expect(translateUv([0, 0, 0, 0], -2, -2)).toEqual([0, 0, 0, 0]);
  });

  it('honours a non-16 UV space size', () => {
    expect(translateUv([0, 0, 8, 8], 4, 4, 32)).toEqual([4, 4, 12, 12]);
    expect(translateUv([24, 24, 32, 32], 4, 4, 32)).toEqual([24, 24, 32, 32]);
    expect(translateUv([8, 8, 24, 24], 100, 100, 32)).toEqual([16, 16, 32, 32]);
    expect(translateUv([8, 8, 24, 24], -100, -100, 32)).toEqual([0, 0, 16, 16]);
  });
});
