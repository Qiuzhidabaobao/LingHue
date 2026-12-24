import {
  buildAnimationMeta,
  parseAnimationMeta,
  type ParsedAnimation,
} from '@shared/animation';
import type { Rect } from './types';

/** Editable animation state for the current texture sheet. */
export interface AnimationState {
  /** Default frame duration in ticks (20 ticks = 1s). */
  frametime: number;
  interpolate: boolean;
  /** Physical frame indices in playback order (may repeat). */
  order: number[];
  /** Duration per playback step, parallel to `order`. */
  times: number[];
  /** Frame size override read from mcmeta (normally derived from width). */
  frameWidth?: number;
  frameHeight?: number;
  playing: boolean;
}

export interface FrameLayout {
  frameHeight: number;
  frameCount: number;
}

/** Frames are stacked vertically; Minecraft assumes square frames by default. */
export function computeFrameLayout(
  width: number,
  height: number,
  meta?: { frameWidth?: number; frameHeight?: number },
): FrameLayout {
  let frameHeight = meta?.frameHeight && meta.frameHeight > 0 ? Math.round(meta.frameHeight) : width;
  if (!Number.isFinite(frameHeight) || frameHeight <= 0 || frameHeight > height) frameHeight = height;
  if (height % frameHeight !== 0) frameHeight = height;
  const frameCount = Math.max(1, Math.round(height / frameHeight));
  return { frameHeight, frameCount };
}

export function frameBand(
  sheetWidth: number,
  sheetHeight: number,
  frameHeight: number,
  frameIndex: number,
): Rect {
  const fh = Math.max(1, frameHeight);
  const count = Math.max(1, Math.round(sheetHeight / fh));
  const index = Math.max(0, Math.min(count - 1, Math.floor(frameIndex)));
  return { x: 0, y: index * fh, w: Math.max(1, sheetWidth), h: fh };
}

export function sequentialOrder(frameCount: number): number[] {
  return Array.from({ length: Math.max(1, frameCount) }, (_, i) => i);
}

export function frameCountOf(sheetHeight: number, frameHeight: number): number {
  return Math.max(1, Math.round(sheetHeight / Math.max(1, frameHeight)));
}

/**
 * Sanitises an order/times pair against the number of physical frames.
 * Empty input becomes a sequential loop.
 */
export function normalizeSequence(
  order: number[],
  times: number[],
  frameCount: number,
  frametime: number,
): { order: number[]; times: number[] } {
  const count = Math.max(1, frameCount);
  const fallbackTime = Math.max(1, Math.round(frametime || 1));
  const nextOrder: number[] = [];
  const nextTimes: number[] = [];
  order.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    const physical = Math.floor(value);
    if (physical < 0 || physical >= count) return;
    const time = times[index];
    nextOrder.push(physical);
    nextTimes.push(Number.isFinite(time) && time > 0 ? Math.round(time) : fallbackTime);
  });
  if (nextOrder.length === 0) {
    return {
      order: sequentialOrder(count),
      times: Array.from({ length: count }, () => fallbackTime),
    };
  }
  return { order: nextOrder, times: nextTimes };
}

/** Inserts a duplicated frame after `afterPhysical`, shifting later indices. */
export function insertFrameSequence(
  order: number[],
  times: number[],
  afterPhysical: number,
  frametime: number,
): { order: number[]; times: number[]; newIndex: number } {
  const newIndex = afterPhysical + 1;
  const shiftedOrder = order.map((index) => (index > afterPhysical ? index + 1 : index));
  const shiftedTimes = times.slice();
  const anchor = shiftedOrder.indexOf(afterPhysical);
  const insertAt = anchor >= 0 ? anchor + 1 : shiftedOrder.length;
  shiftedOrder.splice(insertAt, 0, newIndex);
  shiftedTimes.splice(insertAt, 0, Math.max(1, Math.round(frametime || 1)));
  return { order: shiftedOrder, times: shiftedTimes, newIndex };
}

/**
 * Removes every reference to a physical frame after its band was deleted and
 * renumbers the remaining indices.
 */
export function deleteFrameSequence(
  order: number[],
  times: number[],
  frameCount: number,
  removed: number,
  frametime: number,
): { order: number[]; times: number[] } {
  const remaining = Math.max(1, frameCount);
  const keptOrder: number[] = [];
  const keptTimes: number[] = [];
  order.forEach((value, index) => {
    if (value === removed) return;
    const shifted = value > removed ? value - 1 : value;
    if (shifted < 0 || shifted >= remaining) return;
    const time = times[index];
    keptOrder.push(shifted);
    keptTimes.push(Number.isFinite(time) && time > 0 ? Math.round(time) : Math.max(1, frametime));
  });
  if (keptOrder.length === 0) {
    return {
      order: sequentialOrder(remaining),
      times: Array.from({ length: remaining }, () => Math.max(1, Math.round(frametime || 1))),
    };
  }
  return { order: keptOrder, times: keptTimes };
}

/** Updates the duration of every playback step that shows `physical`. */
export function setFrameDurationInSequence(
  order: number[],
  times: number[],
  physical: number,
  ticks: number,
): number[] {
  const value = Math.max(1, Math.round(ticks || 1));
  return times.map((time, index) => (order[index] === physical ? value : time));
}

export interface ParsedMcmeta {
  animation: AnimationState;
  frameHeight: number;
}

/** Parses raw `*.png.mcmeta` JSON into editor state, or null when not animated. */
export function animationFromMcmeta(
  raw: unknown,
  width: number,
  height: number,
): ParsedMcmeta | null {
  const parsed = parseAnimationMeta(raw);
  if (!parsed) return null;
  const layout = computeFrameLayout(width, height, {
    frameWidth: parsed.frameWidth,
    frameHeight: parsed.frameHeight,
  });
  const sequence = normalizeSequence(
    parsed.frames.length > 0 ? parsed.frames : sequentialOrder(layout.frameCount),
    parsed.frameTimes,
    layout.frameCount,
    parsed.frametime,
  );
  return {
    animation: {
      frametime: parsed.frametime,
      interpolate: parsed.interpolate,
      order: sequence.order,
      times: sequence.times,
      frameWidth: parsed.frameWidth,
      frameHeight: parsed.frameHeight,
      playing: false,
    },
    frameHeight: layout.frameHeight,
  };
}

/** Builds the JSON object written next to the PNG. */
export function buildMcmeta(
  animation: AnimationState,
  frameHeight: number,
  textureWidth: number,
): Record<string, unknown> {
  const parsed: ParsedAnimation = {
    frametime: Math.max(1, Math.round(animation.frametime || 1)),
    interpolate: animation.interpolate,
    frames: animation.order,
    frameTimes: animation.times,
    frameWidth: animation.frameWidth,
    frameHeight: frameHeight !== textureWidth ? frameHeight : animation.frameHeight,
  };
  // A batch edit may give all frames the same duration, different from the old default.
  if (parsed.frameTimes.length && parsed.frameTimes.every(value => value === parsed.frameTimes[0])) {
    parsed.frametime = parsed.frameTimes[0];
  }
  return buildAnimationMeta(parsed);
}

export function serializeMcmeta(raw: Record<string, unknown>): string {
  return `${JSON.stringify(raw, null, 2)}\n`;
}

/** Default animation used by "从当前贴图创建动画". */
export function defaultEditorAnimation(frameCount: number, frametime = 2): AnimationState {
  return {
    frametime,
    interpolate: false,
    order: sequentialOrder(frameCount),
    times: Array.from({ length: Math.max(1, frameCount) }, () => frametime),
    playing: false,
  };
}
