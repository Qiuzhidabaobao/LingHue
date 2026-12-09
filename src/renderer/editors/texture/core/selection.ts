// Selection-tool geometry (rectangle / ellipse / lasso) for the texture editor.
//
// Pure data module: it never imports DOM or Electron APIs, so it runs under the
// node test environment. It owns:
//
//  * the tool ids that switch the editor into a selection tool,
//  * mask construction from a drag (`rect` / `ellipse` / `lasso`),
//  * mask algebra (`replace` / `add` / `subtract` and invert),
//  * mask queries (coverage, bounds, containment) and the outline segments the
//    canvas draws as the marching-ants border.
//
// Every mask is a document-sized `SelectionMask`: row-major `Uint8Array` with
// 255 = selected and 0 = not selected. All helpers tolerate degenerate input
// (zero / negative / non-finite canvas sizes) and return an empty result rather
// than throwing.

import { bresenham, ellipseFillPoints } from './pixels';
import type { Point, Rect, SelectionMask } from './types';

export type SelectionKind = 'rect' | 'ellipse' | 'lasso';
export type SelectionMode = 'replace' | 'add' | 'subtract';

/** The three selection tool ids in tool-rail order. */
export const SELECTION_TOOL_IDS = ['selectRect', 'selectEllipse', 'selectLasso'] as const;

/** Tools that create or edit a selection mask. */
export const SELECTION_TOOLS: ReadonlySet<string> = new Set<string>(SELECTION_TOOL_IDS);

const SELECTED = 255;

/** True when `tool` is one of the selection tools. */
export function isSelectionTool(tool: string): boolean {
  return SELECTION_TOOLS.has(tool);
}

// ---------------------------------------------------------------------------
// Mask allocation and queries
// ---------------------------------------------------------------------------

/** Truncated canvas dimension; 0 marks an unusable canvas. */
function normalizeExtent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const size = Math.trunc(value);
  return size > 0 ? size : 0;
}

/** Zeroed mask of `width`x`height` cells. Invalid sizes yield a 0x0 mask. */
export function createSelection(width: number, height: number): SelectionMask {
  const w = normalizeExtent(width);
  const h = normalizeExtent(height);
  return { width: w, height: h, data: new Uint8Array(w * h) };
}

export function cloneSelection(selection: SelectionMask): SelectionMask {
  return { width: selection.width, height: selection.height, data: new Uint8Array(selection.data) };
}

/** Moves the selection boundary within the active frame. */
export function moveSelection(selection: SelectionMask, frame: Rect, dx: number, dy: number): SelectionMask {
  const moved = createSelection(selection.width, selection.height);
  const bottom = frame.y + frame.h;
  for (let y = frame.y; y < bottom; y++) {
    for (let x = 0; x < frame.w; x++) {
      const toX = x + dx;
      const toY = y + dy;
      if (toX < 0 || toX >= frame.w || toY < frame.y || toY >= bottom) continue;
      moved.data[toY * moved.width + toX] = selection.data[y * selection.width + x];
    }
  }
  return moved;
}

/** True when no cell is selected (255). */
export function isSelectionEmpty(selection: SelectionMask): boolean {
  const { data } = selection;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === SELECTED) return false;
  }
  return true;
}

/** Number of selected (255) cells. */
export function selectionCoverage(selection: SelectionMask): number {
  const { data } = selection;
  let count = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === SELECTED) count++;
  }
  return count;
}

/** Tight bounding box of the selected cells, or null when nothing is selected. */
export function selectionBounds(selection: SelectionMask): Rect | null {
  const { width, height, data } = selection;
  if (!(width > 0) || !(height > 0)) return null;
  const limit = Math.min(data.length, width * height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let index = 0; index < limit; index++) {
    if (data[index] !== SELECTED) continue;
    const x = index % width;
    const y = (index - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** True when the cell is selected; out-of-range coordinates are never inside. */
export function selectionContains(selection: SelectionMask, x: number, y: number): boolean {
  const { width, height, data } = selection;
  if (!(x >= 0) || !(y >= 0) || x >= width || y >= height) return false;
  const index = y * width + x;
  // Non-integer coordinates index nothing useful, and an out-of-sync mask must
  // not read past its own buffer.
  return index < data.length && data[index] === SELECTED;
}

/** Marks one cell, clipped to the canvas. */
function markCell(mask: SelectionMask, x: number, y: number): void {
  if (x < 0 || y < 0 || x >= mask.width || y >= mask.height) return;
  const index = y * mask.width + x;
  if (index < mask.data.length) mask.data[index] = SELECTED;
}

// ---------------------------------------------------------------------------
// Mask construction from a drag
// ---------------------------------------------------------------------------

/**
 * Inclusive rectangle selection, matching `rectFillPoints` semantics: both
 * corners are part of the selection, the drag direction does not matter and
 * coordinates are truncated to whole pixels and clipped to the canvas.
 */
export function rectSelectionMask(
  width: number,
  height: number,
  from: Point,
  to: Point,
): SelectionMask {
  const mask = createSelection(width, height);
  if (mask.data.length === 0) return mask;
  const ax = Math.trunc(from.x);
  const ay = Math.trunc(from.y);
  const bx = Math.trunc(to.x);
  const by = Math.trunc(to.y);
  const left = Math.max(0, Math.min(ax, bx));
  const right = Math.min(mask.width - 1, Math.max(ax, bx));
  const top = Math.max(0, Math.min(ay, by));
  const bottom = Math.min(mask.height - 1, Math.max(ay, by));
  // Also rejects NaN corners, because every comparison against NaN is false.
  if (right < left || bottom < top) return mask;
  for (let y = top; y <= bottom; y++) {
    const row = y * mask.width;
    for (let x = left; x <= right; x++) mask.data[row + x] = SELECTED;
  }
  return mask;
}

/**
 * Pixel-centre ellipse inscribed in the inclusive drag bounding box. The
 * rasterisation is delegated to `ellipseFillPoints`, so a selection can never
 * disagree with the ellipse paint tool. Cells outside the canvas are dropped.
 */
export function ellipseSelectionMask(
  width: number,
  height: number,
  from: Point,
  to: Point,
): SelectionMask {
  const mask = createSelection(width, height);
  if (mask.data.length === 0) return mask;
  if (
    !Number.isFinite(from.x) ||
    !Number.isFinite(from.y) ||
    !Number.isFinite(to.x) ||
    !Number.isFinite(to.y)
  ) {
    return mask;
  }
  const points = ellipseFillPoints(
    Math.trunc(from.x),
    Math.trunc(from.y),
    Math.trunc(to.x),
    Math.trunc(to.y),
  );
  for (const point of points) markCell(mask, point.x, point.y);
  return mask;
}

/** Clips and deduplicates the vertices of a lasso path. */
function sanitizePath(points: readonly Point[]): Point[] {
  const path: Point[] = [];
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const x = Math.trunc(point.x);
    const y = Math.trunc(point.y);
    const last = path.length > 0 ? path[path.length - 1] : null;
    if (last && last.x === x && last.y === y) continue;
    path.push({ x, y });
  }
  // A closed lasso usually repeats its first vertex at the end; dropping it
  // avoids a zero-length closing edge.
  if (path.length > 2) {
    const first = path[0];
    const last = path[path.length - 1];
    if (first.x === last.x && first.y === last.y) path.pop();
  }
  return path;
}

/** Even-odd ray cast against the cell centre. Horizontal edges never cross the
 *  scanline and are skipped, so shared vertices cannot divide by zero. */
function pointInPolygon(path: readonly Point[], px: number, py: number): boolean {
  let inside = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const xi = path[i].x;
    const yi = path[i].y;
    const xj = path[j].x;
    const yj = path[j].y;
    // The edge straddles the scanline exactly when its endpoints sit on
    // opposite sides of `py`; horizontal edges never do.
    if ((yi > py) !== (yj > py)) {
      // x of the edge at the scanline, interpolated from vertex `i`.
      const xCross = xi + ((py - yi) * (xj - xi)) / (yj - yi);
      if (px < xCross) inside = !inside;
    }
  }
  return inside;
}

/** Stamps a Bresenham line, clipped to the canvas. */
function traceSegment(mask: SelectionMask, from: Point, to: Point): void {
  for (const point of bresenham(from.x, from.y, to.x, to.y)) {
    markCell(mask, point.x, point.y);
  }
}

/**
 * Closed polygon / lasso selection. Cell centres `(x + 0.5, y + 0.5)` are
 * tested with the even-odd rule; a polygon too thin (or too degenerate) to
 * contain any cell centre falls back to tracing its outline, so the lasso
 * always selects at least the pixels the user dragged over.
 */
export function polygonSelectionMask(
  width: number,
  height: number,
  points: readonly Point[],
): SelectionMask {
  const mask = createSelection(width, height);
  if (mask.data.length === 0) return mask;
  const path = sanitizePath(points);
  if (path.length === 0) return mask;
  if (path.length === 1) {
    markCell(mask, path[0].x, path[0].y);
    return mask;
  }
  if (path.length === 2) {
    traceSegment(mask, path[0], path[1]);
    return mask;
  }

  let minX = path[0].x;
  let minY = path[0].y;
  let maxX = path[0].x;
  let maxY = path[0].y;
  for (const point of path) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  // One cell of margin keeps vertices that sit exactly on a cell centre inside
  // the tested window; the scan stays bounded by the canvas.
  const xStart = Math.max(0, minX - 1);
  const xEnd = Math.min(mask.width - 1, maxX);
  const yStart = Math.max(0, minY - 1);
  const yEnd = Math.min(mask.height - 1, maxY);

  let covered = 0;
  for (let y = yStart; y <= yEnd; y++) {
    const py = y + 0.5;
    const row = y * mask.width;
    for (let x = xStart; x <= xEnd; x++) {
      if (!pointInPolygon(path, x + 0.5, py)) continue;
      mask.data[row + x] = SELECTED;
      covered++;
    }
  }

  if (covered === 0) {
    for (let i = 1; i < path.length; i++) traceSegment(mask, path[i - 1], path[i]);
    traceSegment(mask, path[path.length - 1], path[0]);
  }
  return mask;
}

// ---------------------------------------------------------------------------
// Mask algebra
// ---------------------------------------------------------------------------

/** Reads a cell of `next`, tolerating a mask of a different size. */
function nextCellSelected(
  next: SelectionMask,
  index: number,
  width: number,
  sameShape: boolean,
): boolean {
  if (sameShape) return index < next.data.length && next.data[index] === SELECTED;
  const x = index % width;
  const y = (index - x) / width;
  if (x >= next.width || y >= next.height) return false;
  const target = y * next.width + x;
  return target < next.data.length && next.data[target] === SELECTED;
}

/**
 * Merges `next` into `base` according to `mode`:
 *  * `replace` – a copy of `next`, `base` is ignored;
 *  * `add` – union of both;
 *  * `subtract` – `base` minus `next`.
 * Returns null when the resulting mask has no selected cell.
 */
export function combineSelection(
  base: SelectionMask | null,
  next: SelectionMask,
  mode: SelectionMode,
): SelectionMask | null {
  if (mode === 'replace') {
    return isSelectionEmpty(next) ? null : cloneSelection(next);
  }
  const width = base ? normalizeExtent(base.width) : 0;
  const height = base ? normalizeExtent(base.height) : 0;
  if (!base || width === 0 || height === 0) {
    // Nothing to merge into: `add` starts from the new mask, `subtract` cannot
    // remove anything without a base.
    if (mode === 'add' && !isSelectionEmpty(next)) return cloneSelection(next);
    return null;
  }

  const sameShape = next.width === width && next.height === height;
  const data = new Uint8Array(width * height);
  const limit = Math.min(base.data.length, data.length);
  let covered = 0;
  for (let index = 0; index < limit; index++) {
    const inBase = base.data[index] === SELECTED;
    const inNext = nextCellSelected(next, index, width, sameShape);
    const keep = mode === 'add' ? inBase || inNext : inBase && !inNext;
    if (!keep) continue;
    data[index] = SELECTED;
    covered++;
  }
  return covered === 0 ? null : { width, height, data };
}

/** Inverts the mask; returns null when the result would be empty. */
export function invertSelection(selection: SelectionMask): SelectionMask | null {
  const width = normalizeExtent(selection.width);
  const height = normalizeExtent(selection.height);
  if (width === 0 || height === 0) return null;
  const data = new Uint8Array(width * height);
  const limit = Math.min(selection.data.length, data.length);
  let covered = 0;
  for (let index = 0; index < limit; index++) {
    if (selection.data[index] === SELECTED) continue;
    data[index] = SELECTED;
    covered++;
  }
  return covered === 0 ? null : { width, height, data };
}

// ---------------------------------------------------------------------------
// Outline (marching ants)
// ---------------------------------------------------------------------------

/**
 * Boundary edges of the selected region in pixel coordinates, used to draw the
 * marching-ants outline. A cell contributes the sides whose 4-neighbour is an
 * unselected cell, including the canvas border (outside the document counts as
 * empty) so a selection touching the edge still shows a full outline. Each edge
 * is emitted exactly once because it is owned by the selected cell inside it.
 */
export function selectionBoundarySegments(
  selection: SelectionMask,
): Array<[number, number, number, number]> {
  const segments: Array<[number, number, number, number]> = [];
  const { data } = selection;
  const width = normalizeExtent(selection.width);
  const height = normalizeExtent(selection.height);
  if (width === 0 || height === 0) return segments;
  const isSelected = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const index = y * width + x;
    return index < data.length && data[index] === SELECTED;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isSelected(x, y)) continue;
      if (!isSelected(x, y - 1)) segments.push([x, y, x + 1, y]);
      if (!isSelected(x, y + 1)) segments.push([x, y + 1, x + 1, y + 1]);
      if (!isSelected(x - 1, y)) segments.push([x, y, x, y + 1]);
      if (!isSelected(x + 1, y)) segments.push([x + 1, y, x + 1, y + 1]);
    }
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Interaction entry point
// ---------------------------------------------------------------------------

/**
 * Turns a finished drag into a committed mask. `rect` / `ellipse` use the first
 * and the last point of the drag; `lasso` uses the whole point list. The
 * resulting mask is merged into `base` with `mode`, returning null when the
 * combined selection is empty.
 */
export function buildSelection(
  width: number,
  height: number,
  kind: SelectionKind,
  points: readonly Point[],
  mode: SelectionMode,
  base: SelectionMask | null,
): SelectionMask | null {
  if (kind === 'lasso') {
    return combineSelection(base, polygonSelectionMask(width, height, points), mode);
  }
  const first = points.length > 0 ? points[0] : null;
  const last = points.length > 0 ? points[points.length - 1] : null;
  const next =
    first && last
      ? kind === 'rect'
        ? rectSelectionMask(width, height, first, last)
        : ellipseSelectionMask(width, height, first, last)
      : createSelection(width, height);
  return combineSelection(base, next, mode);
}
