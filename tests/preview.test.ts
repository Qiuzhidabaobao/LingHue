import { describe, expect, it } from 'vitest';
import type { ParsedAnimation } from '@shared/animation';
import {
  advanceCursor,
  buildAnimationSteps,
  clampZoom,
  cursorForStep,
  fitZoomPercent,
  interpolationAlpha,
  MS_PER_TICK,
  planAnimationFrames,
  stepZoom,
  totalDurationMs,
  ZOOM_MAX,
  ZOOM_MIN,
} from '../src/renderer/editors/preview/previewMath';

function animation(patch: Partial<ParsedAnimation> = {}): ParsedAnimation {
  return {
    frametime: 2,
    interpolate: false,
    frames: [],
    frameTimes: [],
    ...patch,
  };
}

describe('preview zoom helpers', () => {
  it('clamps zoom into the supported 100%–1600% range', () => {
    expect(clampZoom(0)).toBe(ZOOM_MIN);
    expect(clampZoom(99)).toBe(ZOOM_MIN);
    expect(clampZoom(400)).toBe(400);
    expect(clampZoom(99999)).toBe(ZOOM_MAX);
    expect(clampZoom(Number.NaN)).toBe(ZOOM_MIN);
    expect(clampZoom(123.6)).toBe(124);
  });

  it('steps zoom multiplicatively and stops at the bounds', () => {
    expect(stepZoom(400, 1)).toBe(500);
    expect(stepZoom(400, -1)).toBe(320);
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
  });

  it('fits a sprite into the stage, rounding down to 10%', () => {
    expect(fitZoomPercent(16, 16, 200, 200)).toBe(1250);
    expect(fitZoomPercent(64, 64, 128, 128)).toBe(200);
    expect(fitZoomPercent(256, 256, 100, 100)).toBe(ZOOM_MIN);
    expect(fitZoomPercent(16, 16, 4000, 4000)).toBe(ZOOM_MAX);
    expect(fitZoomPercent(0, 16, 200, 200)).toBe(ZOOM_MIN);
    expect(fitZoomPercent(16, 16, 0, 0)).toBe(ZOOM_MIN);
    // Tiling may shrink below 100% so the whole repeat grid stays visible.
    expect(fitZoomPercent(1024, 1024, 300, 300, 10)).toBe(20);
  });
});

describe('animation frame planning', () => {
  it('splits a vertical strip using the sprite width as frame height', () => {
    const plan = planAnimationFrames(16, 64, animation());
    expect(plan).toEqual({ frameWidth: 16, frameHeight: 16, count: 4 });
  });

  it('honours explicit mcmeta frame dimensions', () => {
    const plan = planAnimationFrames(64, 128, animation({ frameWidth: 32, frameHeight: 32 }));
    expect(plan).toEqual({ frameWidth: 32, frameHeight: 32, count: 4 });
  });

  it('falls back to frame width for the height and clamps oversized metadata', () => {
    expect(planAnimationFrames(32, 96, animation({ frameWidth: 32 }))).toEqual({
      frameWidth: 32,
      frameHeight: 32,
      count: 3,
    });
    expect(planAnimationFrames(16, 16, animation({ frameWidth: 999, frameHeight: 999 }))).toEqual({
      frameWidth: 16,
      frameHeight: 16,
      count: 1,
    });
  });
});

describe('animation timeline', () => {
  it('builds sequential steps when mcmeta has no frames array', () => {
    const steps = buildAnimationSteps(animation({ frametime: 2 }), 4);
    expect(steps.map((step) => step.frameIndex)).toEqual([0, 1, 2, 3]);
    expect(steps.every((step) => step.durationMs === 2 * MS_PER_TICK)).toBe(true);
    expect(totalDurationMs(steps)).toBe(400);
  });

  it('uses per-frame tick durations from the mcmeta', () => {
    const steps = buildAnimationSteps(
      animation({
        frametime: 2,
        frames: [0, 1],
        frameTimes: [3, 1],
      }),
      2,
    );
    expect(steps).toEqual([
      { frameIndex: 0, ticks: 3, durationMs: 150 },
      { frameIndex: 1, ticks: 1, durationMs: 50 },
    ]);
  });

  it('clamps out-of-range frame indices instead of dropping them', () => {
    const steps = buildAnimationSteps(animation({ frames: [9, -2, 1], frameTimes: [1, 1, 1] }), 2);
    expect(steps.map((step) => step.frameIndex)).toEqual([1, 0, 1]);
  });

  it('always yields at least one step, even for degenerate input', () => {
    const steps = buildAnimationSteps(animation({ frametime: 0 }), 0);
    expect(steps).toHaveLength(1);
    expect(steps[0].durationMs).toBe(MS_PER_TICK);
  });

  it('advances across frame boundaries and wraps around', () => {
    const steps = buildAnimationSteps(animation({ frames: [0, 1], frameTimes: [2, 2] }), 2);
    expect(advanceCursor(steps, { index: 0, elapsedMs: 0 }, 50)).toEqual({ index: 0, elapsedMs: 50 });
    expect(advanceCursor(steps, { index: 0, elapsedMs: 50 }, 75)).toEqual({ index: 1, elapsedMs: 25 });
    expect(advanceCursor(steps, { index: 1, elapsedMs: 90 }, 20)).toEqual({ index: 0, elapsedMs: 10 });
    expect(advanceCursor(steps, { index: 0, elapsedMs: 0 }, 250)).toEqual({ index: 0, elapsedMs: 50 });
  });

  it('treats negative deltas as zero and clamps the start index', () => {
    const steps = buildAnimationSteps(animation({ frames: [0, 1, 2], frameTimes: [1, 1, 1] }), 3);
    expect(advanceCursor(steps, { index: 99, elapsedMs: 0 }, -10)).toEqual({ index: 2, elapsedMs: 0 });
  });

  it('wraps previous/next frame jumps', () => {
    const steps = buildAnimationSteps(animation(), 3);
    expect(cursorForStep(steps, -1)).toEqual({ index: 2, elapsedMs: 0 });
    expect(cursorForStep(steps, 3)).toEqual({ index: 0, elapsedMs: 0 });
    expect(cursorForStep(steps, 5)).toEqual({ index: 2, elapsedMs: 0 });
    expect(cursorForStep([], 2)).toEqual({ index: 0, elapsedMs: 0 });
  });

  it('computes the interpolation alpha within the current step', () => {
    const step = { frameIndex: 0, ticks: 2, durationMs: 100 };
    expect(interpolationAlpha(step, 0)).toBe(0);
    expect(interpolationAlpha(step, 50)).toBe(0.5);
    expect(interpolationAlpha(step, 250)).toBe(1);
    expect(interpolationAlpha(step, -10)).toBe(0);
    expect(interpolationAlpha(undefined, 50)).toBe(0);
  });
});
