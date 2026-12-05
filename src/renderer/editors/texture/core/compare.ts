import type { Rect } from './types';

/**
 * Pure geometry / normalisation helpers for the vanilla comparison canvas.
 * Kept free of DOM imports so it can be unit tested under the node environment.
 */

export const COMPARE_SCALE_MIN = 0.25;
export const COMPARE_SCALE_MAX = 4;

/** Clamps a comparison scale to 0.25..4 with two decimals of precision. */
export function normalizeCompareScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return (
    Math.round(
      Math.max(COMPARE_SCALE_MIN, Math.min(COMPARE_SCALE_MAX, value)) * 100,
    ) / 100
  );
}

export interface ReferenceSourceInput {
  docHeight: number;
  frameHeight: number;
  frameIndex: number;
  referenceWidth: number;
  referenceHeight: number;
}

/**
 * Which slice of the reference sheet matches the current animation frame.
 * Supports references that are full sheets, a single frame, or a sheet whose
 * height is a multiple of the frame height.
 */
export function referenceSourceRect(input: ReferenceSourceInput): Rect {
  const { docHeight, frameHeight, frameIndex, referenceWidth, referenceHeight } = input;
  if (referenceHeight === docHeight) {
    return { x: 0, y: frameIndex * frameHeight, w: referenceWidth, h: frameHeight };
  }
  if (referenceHeight === frameHeight) {
    return { x: 0, y: 0, w: referenceWidth, h: frameHeight };
  }
  if (frameHeight > 0 && referenceHeight % frameHeight === 0) {
    const count = Math.max(1, Math.round(referenceHeight / frameHeight));
    const index = Math.min(frameIndex, count - 1);
    return { x: 0, y: index * frameHeight, w: referenceWidth, h: frameHeight };
  }
  return { x: 0, y: 0, w: referenceWidth, h: referenceHeight };
}

export interface CompareGeometryInput extends ReferenceSourceInput {
  docWidth: number;
  zoom: number;
  compareScale: number;
  compareEnabled: boolean;
  sideBySide: boolean;
  tilePreview: boolean;
  /** Horizontal gap between the editable texture and the side-by-side sheet. */
  gap: number;
}

export interface CompareGeometry {
  scale: number;
  mainW: number;
  mainH: number;
  /** True when the reference must be rendered at all. */
  compare: boolean;
  /** True when the reference is rendered in a separate side-by-side panel. */
  side: boolean;
  /** Pixels per reference pixel (zoom × compareScale in side-by-side mode). */
  refScale: number;
  refW: number;
  refH: number;
  refSource: Rect | null;
  totalW: number;
  totalH: number;
}

/**
 * Layout for the editable texture plus (optionally) its vanilla counterpart.
 * The side-by-side reference is sized independently: its on-screen size is the
 * editable texture's size × compareScale, while overlay/blink references always
 * cover the editable canvas exactly.
 */
export function compareGeometry(input: CompareGeometryInput): CompareGeometry {
  const factor = input.tilePreview ? 3 : 1;
  const scale = Number.isFinite(input.zoom) && input.zoom > 0 ? input.zoom : 1;
  const mainW = Math.max(1, input.docWidth * scale * factor);
  const mainH = Math.max(1, input.frameHeight * scale * factor);
  const compare =
    input.compareEnabled &&
    !input.tilePreview &&
    input.referenceWidth > 0 &&
    input.referenceHeight > 0;
  const side = compare && input.sideBySide;
  const refSource = compare ? referenceSourceRect(input) : null;
  const refScale = side ? scale * normalizeCompareScale(input.compareScale) : scale;
  const refW = side && refSource ? Math.max(1, refSource.w * refScale) : 0;
  const refH = side && refSource ? Math.max(1, refSource.h * refScale) : 0;
  return {
    scale,
    mainW,
    mainH,
    compare,
    side,
    refScale,
    refW,
    refH,
    refSource,
    totalW: mainW + (side ? Math.max(0, input.gap) + refW : 0),
    totalH: Math.max(mainH, side ? refH : 0),
  };
}
