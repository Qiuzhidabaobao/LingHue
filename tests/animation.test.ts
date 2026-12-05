import { describe, expect, it } from 'vitest';
import {
  animationMetaPath,
  buildAnimationMeta,
  defaultAnimation,
  frameCountForSprite,
  hexToRgba,
  parseAnimationMeta,
  rgbaToHex,
  toFlipbookEntry,
} from '@shared/animation';

describe('animation meta helpers (M2/M3 共用)', () => {
  it('derives the mcmeta path next to the texture', () => {
    expect(animationMetaPath('assets/minecraft/textures/block/lava.png')).toBe(
      'assets/minecraft/textures/block/lava.png.mcmeta',
    );
  });

  it('parses a simple frames array', () => {
    const parsed = parseAnimationMeta({ animation: { frametime: 3, frames: [0, 1, 2] } });
    expect(parsed).not.toBeNull();
    expect(parsed!.frametime).toBe(3);
    expect(parsed!.frames).toEqual([0, 1, 2]);
    expect(parsed!.frameTimes).toEqual([3, 3, 3]);
    expect(parsed!.interpolate).toBe(false);
  });

  it('parses per-frame objects and time overrides', () => {
    const parsed = parseAnimationMeta({
      animation: { interpolate: true, frames: [0, { index: 2, time: 8 }, 1] },
    })!;
    expect(parsed.interpolate).toBe(true);
    expect(parsed.frames).toEqual([0, 2, 1]);
    expect(parsed.frameTimes).toEqual([1, 8, 1]);
  });

  it('returns null for non-animation metadata', () => {
    expect(parseAnimationMeta({ texture: {} })).toBeNull();
    expect(parseAnimationMeta(null)).toBeNull();
  });

  it('round-trips buildAnimationMeta', () => {
    const animation = { ...defaultAnimation(4), frametime: 2 };
    const meta = buildAnimationMeta(animation);
    const parsed = parseAnimationMeta(meta)!;
    expect(parsed.frametime).toBe(2);
    expect(parsed.frames).toEqual([0, 1, 2, 3]);
    expect(parsed.frameTimes).toEqual([2, 2, 2, 2]);
  });

  it('computes stacked frame count from sprite height', () => {
    const animation = { ...defaultAnimation(4), frametime: 2 };
    expect(frameCountForSprite(16, 64, animation)).toBe(4);
    expect(frameCountForSprite(16, 16, animation)).toBe(1);
  });

  it('converts to a Bedrock flipbook entry', () => {
    const animation = { frametime: 4, interpolate: true, frames: [0, 2, 1], frameTimes: [4, 4, 4] };
    const entry = toFlipbookEntry('assets/minecraft/textures/block/fire_0.png', animation);
    expect(entry.flipbook_texture).toBe('textures/blocks/fire_0');
    expect(entry.atlas_tile).toBe('fire_0');
    expect(entry.ticks_per_frame).toBe(4);
    expect(entry.frames).toEqual([0, 2, 1]);
    expect(entry.blend_frames).toBe(true);
  });

  it('keeps custom frame times by repeating frame indices', () => {
    const animation = { frametime: 2, interpolate: false, frames: [0, 1], frameTimes: [2, 9] };
    const entry = toFlipbookEntry('assets/minecraft/textures/block/a.png', animation);
    // 基岩 frames 只接受整数；9 tick 用 5 次重复（10 tick）近似。
    expect(entry.frames).toEqual([0, 1, 1, 1, 1, 1]);
  });

  it('omits frames when Java only declares frametime', () => {
    const animation = { frametime: 2, interpolate: true, frames: [], frameTimes: [] };
    const entry = toFlipbookEntry('assets/minecraft/textures/block/water_still.png', animation);
    expect(entry.frames).toBeUndefined();
    expect(entry.ticks_per_frame).toBe(2);
    expect(entry.blend_frames).toBe(true);
  });

  it('uses the shortest frame time as the benchmark instead of slowing short frames', () => {
    const animation = { frametime: 4, interpolate: false, frames: [0, 1], frameTimes: [4, 1] };
    const entry = toFlipbookEntry('assets/minecraft/textures/block/a.png', animation);
    // 基准取 1 tick：帧 0 重复 4 次、帧 1 重复 1 次，总时长与 Java 一致。
    expect(entry.ticks_per_frame).toBe(1);
    expect(entry.frames).toEqual([0, 0, 0, 0, 1]);
  });

  it('converts colours to and from hex', () => {
    expect(hexToRgba('#6cc07d')).toEqual([108, 192, 125, 255]);
    expect(rgbaToHex(108, 192, 125)).toBe('#6cc07d');
  });
});
