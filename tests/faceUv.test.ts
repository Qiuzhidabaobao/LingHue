import { describe, expect, it } from 'vitest';
import {
  clampUv,
  normalizeUv,
  pixelRectToUv,
  roundUv,
  textureFrameSize,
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
