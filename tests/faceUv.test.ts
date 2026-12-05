import { describe, expect, it } from 'vitest';
import {
  clampUv,
  normalizeUv,
  pixelRectToUv,
  roundUv,
  textureFrameSize,
  translateUv,
  uvToPixelRect,
} from '../src/shared/model/faceUv';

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
