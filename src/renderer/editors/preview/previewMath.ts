// Pure helpers for the preview panel (§4.6): zoom clamping / fitting, animation
// frame planning and the playback timeline. Kept DOM-free so they can be unit
// tested under Vitest's node environment.

import type { ParsedAnimation } from '@shared/animation';

export const ZOOM_MIN = 100;
export const ZOOM_MAX = 1600;
export const MS_PER_TICK = 50;
export const MAX_ANIMATION_FRAMES = 512;

export interface FramePlan {
  frameWidth: number;
  frameHeight: number;
  count: number;
}

export interface AnimationStep {
  /** Index into the sprite sheet frames. */
  frameIndex: number;
  /** Duration in Minecraft ticks. */
  ticks: number;
  durationMs: number;
}

export interface AnimationCursor {
  index: number;
  elapsedMs: number;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Clamps a zoom percentage into the supported 100%–1600% range. */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value)));
}

/** Multiplicative wheel/keyboard zoom step. */
export function stepZoom(current: number, direction: 1 | -1): number {
  return clampZoom(current * (direction > 0 ? 1.25 : 0.8));
}

/**
 * Zoom percentage that makes a sprite fit the available stage area.
 * Rounded down to 10% and clamped to the supported range (or a lower floor for
 * contexts such as tiling where shrinking below 100% is useful).
 */
export function fitZoomPercent(
  spriteWidth: number,
  spriteHeight: number,
  availableWidth: number,
  availableHeight: number,
  minZoom: number = ZOOM_MIN,
): number {
  if (spriteWidth <= 0 || spriteHeight <= 0 || availableWidth <= 0 || availableHeight <= 0) {
    return Math.max(1, minZoom);
  }
  const scale = Math.min(availableWidth / spriteWidth, availableHeight / spriteHeight);
  const percent = Math.floor((scale * 100) / 10) * 10;
  return Math.min(ZOOM_MAX, Math.max(minZoom, percent));
}

/**
 * Resolves the sprite-sheet frame size and count. `animation.width`/`height`
 * are optional overrides; the sprite width is the implicit frame height.
 */
export function planAnimationFrames(
  spriteWidth: number,
  spriteHeight: number,
  animation: Pick<ParsedAnimation, 'frameWidth' | 'frameHeight'>,
): FramePlan {
  const safeWidth = Number.isFinite(spriteWidth) && spriteWidth > 0 ? Math.floor(spriteWidth) : 1;
  const safeHeight = Number.isFinite(spriteHeight) && spriteHeight > 0 ? Math.floor(spriteHeight) : 1;
  const requestedWidth = positiveNumber(animation.frameWidth) ?? safeWidth;
  const requestedHeight = positiveNumber(animation.frameHeight) ?? positiveNumber(animation.frameWidth) ?? safeWidth;
  const frameWidth = Math.max(1, Math.min(safeWidth, Math.floor(requestedWidth)));
  const frameHeight = Math.max(1, Math.min(safeHeight, Math.floor(requestedHeight)));
  const count = Math.max(1, Math.min(MAX_ANIMATION_FRAMES, Math.round(safeHeight / frameHeight)));
  return { frameWidth, frameHeight, count };
}

/**
 * Turns a parsed `.mcmeta` animation into playback steps. Missing/empty frame
 * arrays fall back to the default sequential order; out-of-range indices are
 * clamped instead of dropped so the preview never crashes on bad metadata.
 */
export function buildAnimationSteps(animation: ParsedAnimation, frameCount: number): AnimationStep[] {
  const count = Number.isFinite(frameCount) && frameCount > 0 ? Math.floor(frameCount) : 1;
  const source = animation.frames.length > 0 ? animation.frames : Array.from({ length: count }, (_, i) => i);
  const fallbackTicks = positiveNumber(animation.frametime) ?? 1;
  const steps: AnimationStep[] = [];
  for (let i = 0; i < source.length; i++) {
    const raw = source[i];
    const index = Number.isFinite(raw) ? Math.trunc(raw) : 0;
    const ticks = positiveNumber(animation.frameTimes[i]) ?? fallbackTicks;
    steps.push({
      frameIndex: Math.max(0, Math.min(count - 1, index)),
      ticks,
      durationMs: ticks * MS_PER_TICK,
    });
  }
  if (steps.length === 0) steps.push({ frameIndex: 0, ticks: fallbackTicks, durationMs: fallbackTicks * MS_PER_TICK });
  return steps;
}

export function totalDurationMs(steps: AnimationStep[]): number {
  return steps.reduce((sum, step) => sum + step.durationMs, 0);
}

/** Advances the loop cursor, wrapping across frame boundaries. */
export function advanceCursor(steps: AnimationStep[], cursor: AnimationCursor, deltaMs: number): AnimationCursor {
  if (steps.length === 0) return { index: 0, elapsedMs: 0 };
  const total = totalDurationMs(steps);
  if (total <= 0) return { index: 0, elapsedMs: 0 };

  const startIndex = Math.max(0, Math.min(steps.length - 1, Number.isFinite(cursor.index) ? Math.floor(cursor.index) : 0));
  let absolute = 0;
  for (let i = 0; i < startIndex; i++) absolute += steps[i].durationMs;
  absolute += Math.max(0, Number.isFinite(cursor.elapsedMs) ? cursor.elapsedMs : 0);
  absolute += Math.max(0, Number.isFinite(deltaMs) ? deltaMs : 0);
  absolute %= total;

  let index = 0;
  while (index < steps.length - 1 && absolute >= steps[index].durationMs) {
    absolute -= steps[index].durationMs;
    index++;
  }
  return { index, elapsedMs: absolute };
}

/** Cursor placed at the start of a step (wraps in both directions). */
export function cursorForStep(steps: AnimationStep[], index: number): AnimationCursor {
  if (steps.length === 0) return { index: 0, elapsedMs: 0 };
  const wrapped = ((Math.trunc(index) % steps.length) + steps.length) % steps.length;
  return { index: wrapped, elapsedMs: 0 };
}

/** Progress within the current step, used for the approximate crossfade. */
export function interpolationAlpha(step: AnimationStep | undefined, elapsedMs: number): number {
  if (!step || step.durationMs <= 0) return 0;
  return Math.min(1, Math.max(0, elapsedMs / step.durationMs));
}
