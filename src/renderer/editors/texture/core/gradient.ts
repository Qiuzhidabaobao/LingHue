// Pure data / pixel core for the texture editor's linear gradient fill.
//
// Like the rest of `core/`, this module must stay free of DOM / Electron /
// React / third-party imports so it can run under the node test environment.
// The only dependencies are the pure rectangle / selection helpers in
// `./pixels` and the shared shapes in `./types`.
//
// Coordinate conventions (shared with the canvas):
// - Screen coordinates, Y grows downwards.
// - 0° = left to right (start at the left edge, end at the right edge).
// - 90° = top to bottom, 180° = right to left, 270° = bottom to top.
// - Angle grows clockwise on screen, matching `Math.cos/Math.sin` with the
//   standard screen-space direction `(cos, sin)`.

import { clampRect, clipAllows } from './pixels';
import type { Point, Rect, Rgba, RgbaImage, SelectionMask } from './types';

/** Gradient fill settings (shared shape with the project settings). */
export interface GradientSettings {
  /** Start colour as HEX (`#rrggbb`). */
  from: string;
  /** End colour as HEX (`#rrggbb`). */
  to: string;
  /** Direction in degrees: 0° = left to right, 90° = top to bottom. */
  angle: number;
}

/** Start / end colours plus a gradient axis in screen pixel coordinates. */
export interface GradientVector {
  from: Rgba;
  to: Rgba;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Axes shorter than this (in pixels) are treated as a single point. The value
 * is far below a pixel, so it only catches exactly-coincident / accidental
 * zero-length axes and never a legitimate sub-pixel drag.
 */
const AXIS_LENGTH_EPSILON = 1e-6;
const AXIS_SQUARED_EPSILON = AXIS_LENGTH_EPSILON * AXIS_LENGTH_EPSILON;

const HEX_PATTERN = /^[0-9a-f]+$/i;

/** Opaque black, used for malformed HEX input. */
function opaqueBlack(): Rgba {
  return [0, 0, 0, 255];
}

/** Normalises any angle into [0, 360). Non-finite input becomes 0. */
export function normalizeGradientAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  // The double modulo keeps negative angles positive; `=== 0` also turns `-0`
  // into a plain `0` so callers can compare angles with `Object.is`.
  const normalized = ((angle % 360) + 360) % 360;
  return normalized === 0 ? 0 : normalized;
}

/**
 * Parses `#rgb` / `#rrggbb` with or without the leading `#` (case
 * insensitive). The shorthand is expanded first, matching CSS. Invalid input
 * returns opaque black; the result is always fully opaque.
 */
export function hexToRgba(hex: string): Rgba {
  if (typeof hex !== 'string') return opaqueBlack();
  let raw = hex.trim();
  if (raw.startsWith('#')) raw = raw.slice(1);
  if (!HEX_PATTERN.test(raw)) return opaqueBlack();
  if (raw.length === 3) {
    raw = `${raw.charAt(0)}${raw.charAt(0)}${raw.charAt(1)}${raw.charAt(1)}${raw.charAt(2)}${raw.charAt(2)}`;
  }
  if (raw.length !== 6) return opaqueBlack();
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
    255,
  ];
}

/** Rounds a channel mix the same way for every call site. */
function lerpChannel(from: number, to: number, t: number): number {
  return Math.round(from + (to - from) * t);
}

/** Linear interpolation between two colours; `t` is clamped to 0..1. */
export function lerpRgba(from: Rgba, to: Rgba, t: number): Rgba {
  const clamped = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  if (clamped <= 0) return [from[0], from[1], from[2], from[3]];
  if (clamped >= 1) return [to[0], to[1], to[2], to[3]];
  return [
    lerpChannel(from[0], to[0], clamped),
    lerpChannel(from[1], to[1], clamped),
    lerpChannel(from[2], to[2], clamped),
    lerpChannel(from[3], to[3], clamped),
  ];
}

/** Treats trigonometric float dust (~1e-16) as an exact zero. */
function snapDirection(value: number): number {
  return Math.abs(value) <= 1e-12 ? 0 : value;
}

/**
 * Builds a gradient axis that spans the whole area: the centre is fixed to the
 * area centre, the direction is `(cos(angle), sin(angle))` and the half length
 * is `(|cos| * w + |sin| * h) / 2`. That is the projection of the rectangle
 * diagonal onto the axis, so every corner falls inside `t ∈ [0, 1]` for any
 * angle (0 / 90 / 180 / 270 included).
 */
export function gradientVectorForArea(
  area: Rect,
  angleDegrees: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const radians = (normalizeGradientAngle(angleDegrees) * Math.PI) / 180;
  // `cos(90°)` / `sin(180°)` are ~1e-16 instead of 0; snapping that float dust
  // keeps the cardinal angles perfectly axis-aligned.
  const cos = snapDirection(Math.cos(radians));
  const sin = snapDirection(Math.sin(radians));
  const centerX = area.x + area.w / 2;
  const centerY = area.y + area.h / 2;
  const half = (Math.abs(cos) * area.w + Math.abs(sin) * area.h) / 2;
  return {
    x0: centerX - cos * half,
    y0: centerY - sin * half,
    x1: centerX + cos * half,
    y1: centerY + sin * half,
  };
}

/**
 * Builds a gradient axis directly from two drag points. Coincident points
 * produce a zero-length axis, which {@link gradientColorAt} treats as `to`.
 */
export function gradientVectorBetween(
  from: Point,
  to: Point,
): { x0: number; y0: number; x1: number; y1: number } {
  return { x0: from.x, y0: from.y, x1: to.x, y1: to.y };
}

/**
 * Projection parameter of `(px, py)` onto the axis, clamped to 0..1. The axis
 * length is part of the caller's pre-computed `dx/dy/lengthSq`.
 */
function projectOnAxis(
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  lengthSq: number,
  px: number,
  py: number,
): number {
  const t = ((px - x0) * dx + (py - y0) * dy) / lengthSq;
  if (Number.isNaN(t)) return 0;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t;
}

/** Interpolated colour at pixel coordinate `(x, y)`; `t` is clamped to 0..1. */
export function gradientColorAt(vector: GradientVector, x: number, y: number): Rgba {
  const dx = vector.x1 - vector.x0;
  const dy = vector.y1 - vector.y0;
  const lengthSq = dx * dx + dy * dy;
  // A point axis has no direction: the whole area is the end colour.
  if (!(lengthSq > AXIS_SQUARED_EPSILON)) {
    const { to } = vector;
    return [to[0], to[1], to[2], to[3]];
  }
  const t = projectOnAxis(vector.x0, vector.y0, dx, dy, lengthSq, x, y);
  return lerpRgba(vector.from, vector.to, t);
}

/**
 * Rasterises a linear gradient into `image`, overwriting RGBA directly.
 *
 * Only pixels inside `area` (clamped to the image) and inside the optional
 * selection `clip` are written. Each pixel is sampled at its centre
 * `(x + 0.5, y + 0.5)`; a degenerate axis fills the whole area with
 * `vector.to`. Returns the tight bounds of the pixels that were written, or
 * `null` when nothing was written.
 */
export function applyLinearGradient(
  image: RgbaImage,
  area: Rect,
  vector: GradientVector,
  clip?: SelectionMask | null,
): Rect | null {
  const bounds = clampRect(area, image.width, image.height);
  if (!bounds) return null;

  const { from, to } = vector;
  const dx = vector.x1 - vector.x0;
  const dy = vector.y1 - vector.y0;
  const lengthSq = dx * dx + dy * dy;
  const degenerate = !(lengthSq > AXIS_SQUARED_EPSILON);
  const width = image.width;
  const pixels = image.data;

  let minX = 0;
  let minY = 0;
  let maxX = -1;
  let maxY = -1;

  for (let y = bounds.y; y < bounds.y + bounds.h; y++) {
    const py = y + 0.5;
    for (let x = bounds.x; x < bounds.x + bounds.w; x++) {
      if (!clipAllows(clip, x, y)) continue;

      // The axis vector is pre-computed above; per pixel we only evaluate the
      // projection. The division matches `gradientColorAt` exactly, so both
      // entry points agree on every pixel.
      const t = degenerate
        ? 1
        : projectOnAxis(vector.x0, vector.y0, dx, dy, lengthSq, x + 0.5, py);
      const i = (y * width + x) * 4;
      pixels[i] = Math.round(from[0] + (to[0] - from[0]) * t);
      pixels[i + 1] = Math.round(from[1] + (to[1] - from[1]) * t);
      pixels[i + 2] = Math.round(from[2] + (to[2] - from[2]) * t);
      pixels[i + 3] = Math.round(from[3] + (to[3] - from[3]) * t);

      if (maxX < 0) {
        minX = x;
        minY = y;
        maxX = x;
        maxY = y;
      } else {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Builds the gradient axis for a settings object, ready for a fill. */
export function gradientFromSettings(area: Rect, settings: GradientSettings): GradientVector {
  const axis = gradientVectorForArea(area, normalizeGradientAngle(settings.angle));
  return {
    from: hexToRgba(settings.from),
    to: hexToRgba(settings.to),
    x0: axis.x0,
    y0: axis.y0,
    x1: axis.x1,
    y1: axis.y1,
  };
}
