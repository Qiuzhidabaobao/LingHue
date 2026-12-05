// Shape-tool geometry (rectangle / ellipse).
//
// This module is pure data (no DOM), so it can run under the node test
// environment. It owns two things:
//
//  * {@link SHAPE_TOOLS} – the tools that consume Alt/Shift as drawing
//    modifiers instead of treating Alt as "pick colour".
//  * {@link shapeBounds} – the single source of truth that turns a drag plus
//    the modifier state into the two corners handed to the rasteriser.
//
// Extension point: adding a new shape tool means adding its id to
// {@link SHAPE_KINDS}, a preview rasteriser in `components/CanvasStage.tsx`
// (`SHAPE_PREVIEWS`) and a paint function in the editor store. The modifier
// maths below is then reused unchanged.

import type { Point } from './types';

export type ShapeKind = 'rect' | 'ellipse';

/** Shape kinds in tool-rail order. */
export const SHAPE_KINDS: readonly ShapeKind[] = ['rect', 'ellipse'];

/**
 * Tools that draw a shape. Alt is a *modifier* for these tools (centre the
 * shape) and must not trigger the colour picker; every other tool keeps the
 * historical Alt-click-to-pick behaviour.
 */
export const SHAPE_TOOLS: ReadonlySet<string> = new Set(SHAPE_KINDS);

export interface ShapeModifiers {
  /** Alt: the drag anchor is the shape centre instead of a corner. */
  center: boolean;
  /** Shift: force equal width / height (square or circle). */
  regular: boolean;
}

/** True when `tool` draws a shape and therefore owns Alt/Shift. */
export function isShapeTool(tool: string): tool is ShapeKind {
  return SHAPE_TOOLS.has(tool);
}

/** Snapshots the modifier state of a keyboard or pointer event. */
export function shapeModifiersFrom(event: { altKey: boolean; shiftKey: boolean }): ShapeModifiers {
  return { center: event.altKey, regular: event.shiftKey };
}

/**
 * Two corners of the shape defined by dragging from `anchor` to `point`.
 *
 * - no modifiers: `from = anchor`, `to = point` (corner drag);
 * - `center` (Alt): `anchor` becomes the centre, so the two corners are
 *   mirrored around it (`from = anchor - delta`, `to = anchor + delta`);
 * - `regular` (Shift): width and height both use `max(|dx|, |dy|)`, keeping
 *   the drag direction. When one axis has no movement, that axis still gets
 *   the full extent and follows the *other* axis' direction, so the shape
 *   stays square / circular; with `dx = dy = 0` the extent stays 0;
 * - both: a square / circle centred on `anchor`.
 *
 * The returned corners keep the original drag direction (negative drags
 * return a `to` above / left of `from`). The rasterisers (`paintRect`,
 * `paintEllipse`, `rectPreviewPoints`, `ellipsePreviewPoints`) normalise the
 * corners themselves, so callers must not sort them here.
 */
export function shapeBounds(
  anchor: Point,
  point: Point,
  modifiers: ShapeModifiers,
): { from: Point; to: Point } {
  const dx = point.x - anchor.x;
  const dy = point.y - anchor.y;
  const magnitude = Math.max(Math.abs(dx), Math.abs(dy));
  // Direction of each axis. An axis with no drag borrows the other axis'
  // direction so Shift always produces a real square / circle.
  const signX = dx !== 0 ? Math.sign(dx) : dy !== 0 ? Math.sign(dy) : 0;
  const signY = dy !== 0 ? Math.sign(dy) : dx !== 0 ? Math.sign(dx) : 0;
  // Shift replaces each extent with the largest one; Alt doubles the extent
  // around the anchor (the two extents stay equal under Shift).
  const extentX = (modifiers.regular ? magnitude : Math.abs(dx)) * signX;
  const extentY = (modifiers.regular ? magnitude : Math.abs(dy)) * signY;
  if (modifiers.center) {
    return {
      from: { x: anchor.x - extentX, y: anchor.y - extentY },
      to: { x: anchor.x + extentX, y: anchor.y + extentY },
    };
  }
  return {
    from: { x: anchor.x, y: anchor.y },
    to: { x: anchor.x + extentX, y: anchor.y + extentY },
  };
}
