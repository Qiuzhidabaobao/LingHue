import type {
  BlendMode,
  BrushMask,
  BrushSize,
  CompositeLayer,
  PaintMode,
  PaintOptions,
  Point,
  Rect,
  Rgba,
  RgbaImage,
  SelectionMask,
  SymmetryMode,
} from './types';

// ---------------------------------------------------------------------------
// Basic image helpers
// ---------------------------------------------------------------------------

export function createImage(width: number, height: number, fill?: Rgba): RgbaImage {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const data = new Uint8ClampedArray(w * h * 4);
  const image: RgbaImage = { width: w, height: h, data };
  if (fill) fillImage(image, fill);
  return image;
}

export function fillImage(image: RgbaImage, color: Rgba): void {
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = color[3];
  }
}

export function cloneImage(image: RgbaImage): RgbaImage {
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
}

export function imageFromData(width: number, height: number, data: Uint8ClampedArray): RgbaImage {
  return { width, height, data };
}

export function packRgba(r: number, g: number, b: number, a: number): number {
  return (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (a & 255)) >>> 0;
}

export function unpackRgba(value: number): Rgba {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

export function getPacked(image: RgbaImage, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
  const i = (y * image.width + x) * 4;
  const { data } = image;
  return packRgba(data[i], data[i + 1], data[i + 2], data[i + 3]);
}

export function readPixel(image: RgbaImage, x: number, y: number): Rgba | null {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
  const i = (y * image.width + x) * 4;
  const { data } = image;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

export function writePixel(image: RgbaImage, x: number, y: number, color: Rgba): boolean {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return false;
  const i = (y * image.width + x) * 4;
  const { data } = image;
  data[i] = color[0];
  data[i + 1] = color[1];
  data[i + 2] = color[2];
  data[i + 3] = color[3];
  return true;
}

export function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.w && y < rect.y + rect.h;
}

export function clampRect(rect: Rect, width: number, height: number): Rect | null {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

export function rectsEqual(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

// ---------------------------------------------------------------------------
// Geometry: Bresenham line, rectangle
// ---------------------------------------------------------------------------

export function bresenham(x0: number, y0: number, x1: number, y1: number): Point[] {
  const points: Point[] = [];
  let x = Math.trunc(x0);
  let y = Math.trunc(y0);
  const ex = Math.trunc(x1);
  const ey = Math.trunc(y1);
  const dx = Math.abs(ex - x);
  const dy = Math.abs(ey - y);
  const sx = x < ex ? 1 : -1;
  const sy = y < ey ? 1 : -1;
  let err = dx - dy;
  // Guard against pathological input (coordinates are always small in practice).
  const limit = (dx + dy) * 2 + 4;
  for (let guard = 0; guard < limit; guard++) {
    points.push({ x, y });
    if (x === ex && y === ey) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
  return points;
}

export function rectOutlinePoints(x0: number, y0: number, x1: number, y1: number): Point[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  const points: Point[] = [];
  for (let x = left; x <= right; x++) {
    points.push({ x, y: top });
    if (bottom !== top) points.push({ x, y: bottom });
  }
  for (let y = top + 1; y < bottom; y++) {
    points.push({ x: left, y });
    if (right !== left) points.push({ x: right, y });
  }
  return points;
}

export function rectFillPoints(x0: number, y0: number, x1: number, y1: number): Point[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  const points: Point[] = [];
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) points.push({ x, y });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Ellipse: pixel-centre ellipse inscribed in the drag bounding box
// ---------------------------------------------------------------------------

interface EllipseSpan {
  start: number;
  end: number;
}

/**
 * Row spans of the pixel-centre ellipse inscribed in a `width`×`height` box.
 * The comparison `(dx·h)² + (dy·w)² <= (w·h)²` is evaluated with integers, so
 * the rasterisation is exactly symmetric and has no floating-point jitter.
 */
function ellipseSpans(width: number, height: number): Array<EllipseSpan | null> {
  const w = Math.max(1, Math.trunc(width));
  const h = Math.max(1, Math.trunc(height));
  const total = w * h * (w * h);
  const hSquared = h * h;
  const spans: Array<EllipseSpan | null> = new Array(h);
  for (let y = 0; y < h; y++) {
    const dy = y * 2 + 1 - h;
    const remaining = total - dy * w * (dy * w);
    if (remaining < 0) {
      spans[y] = null;
      continue;
    }
    let maxDx = Math.floor(Math.sqrt(remaining) / h);
    // Guard the sqrt against rounding: keep the largest |dx| that still fits.
    while ((maxDx + 1) * (maxDx + 1) * hSquared <= remaining) maxDx++;
    while (maxDx * maxDx * hSquared > remaining) maxDx--;
    // dx = 2x + 1 - w, so |dx| <= maxDx gives the inclusive x span.
    const start = Math.max(0, Math.ceil((w - maxDx - 1) / 2));
    const end = Math.min(w - 1, Math.floor((w + maxDx - 1) / 2));
    spans[y] = start <= end ? { start, end } : null;
  }
  return spans;
}

function isEllipseCell(
  spans: ReadonlyArray<EllipseSpan | null>,
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  const span = spans[y];
  return span !== null && x >= span.start && x <= span.end;
}

/** Every pixel inside the ellipse inscribed in the inclusive bounding box. */
export function ellipseFillPoints(x0: number, y0: number, x1: number, y1: number): Point[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  const width = right - left + 1;
  const height = bottom - top + 1;
  const spans = ellipseSpans(width, height);
  const points: Point[] = [];
  for (let y = 0; y < height; y++) {
    const span = spans[y];
    if (!span) continue;
    for (let x = span.start; x <= span.end; x++) points.push({ x: left + x, y: top + y });
  }
  return points;
}

/**
 * One-pixel ring: every filled cell with at least one 4-neighbour outside the
 * ellipse. Always a subset of {@link ellipseFillPoints}, so it stays inside the
 * bounding box and cannot contain duplicates.
 */
export function ellipseOutlinePoints(x0: number, y0: number, x1: number, y1: number): Point[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  const width = right - left + 1;
  const height = bottom - top + 1;
  const spans = ellipseSpans(width, height);
  const points: Point[] = [];
  for (let y = 0; y < height; y++) {
    const span = spans[y];
    if (!span) continue;
    for (let x = span.start; x <= span.end; x++) {
      const boundary =
        !isEllipseCell(spans, width, height, x - 1, y) ||
        !isEllipseCell(spans, width, height, x + 1, y) ||
        !isEllipseCell(spans, width, height, x, y - 1) ||
        !isEllipseCell(spans, width, height, x, y + 1);
      if (boundary) points.push({ x: left + x, y: top + y });
    }
  }
  return points;
}

// ---------------------------------------------------------------------------
// Symmetry
// ---------------------------------------------------------------------------

/** Mirrors a point inside `area`; the first entry is always the original. */
export function symmetryPoints(x: number, y: number, area: Rect, mode: SymmetryMode): Point[] {
  const points: Point[] = [{ x, y }];
  if (mode === 'off') return points;
  const mx = area.x + area.w - 1 - (x - area.x);
  const my = area.y + area.h - 1 - (y - area.y);
  if (mode === 'horizontal' || mode === 'quad') points.push({ x: mx, y });
  if (mode === 'vertical' || mode === 'quad') points.push({ x, y: my });
  if (mode === 'quad') points.push({ x: mx, y: my });
  // Deduplicate when the point sits on the mirror axis.
  const seen = new Set<string>();
  return points.filter((p) => {
    const key = `${p.x},${p.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Brushes
// ---------------------------------------------------------------------------

export const BRUSH_SIZE_MIN = 1;
/**
 * Current maximum square-brush edge exposed by the UI. This is the single
 * source of truth: raise it (and the slider / validation follow) to support
 * larger brushes.
 */
export const BRUSH_SIZE_MAX = 64;
/**
 * Hard cap accepted by {@link normalizeBrushSize} when a future UI passes an
 * explicit maximum. Keeping a much higher hard cap means raising
 * {@link BRUSH_SIZE_MAX} later never invalidates persisted values.
 */
export const BRUSH_SIZE_HARD_MAX = 1024;
/** The three quick presets shown in the tool rail / property panel. */
export const BRUSH_SIZE_PRESETS = [1, 2, 4] as const;

/** Clamps any input to an integer square brush edge in 1..`max`. */
export function normalizeBrushSize(size: number, max: number = BRUSH_SIZE_MAX): number {
  if (!Number.isFinite(size)) return BRUSH_SIZE_MIN;
  const upper = Math.max(BRUSH_SIZE_MIN, Math.min(BRUSH_SIZE_HARD_MAX, Math.round(max)));
  return Math.max(BRUSH_SIZE_MIN, Math.min(upper, Math.round(size)));
}

/**
 * Top-left offset of a square brush so it feels anchored under the cursor.
 * Odd sizes are centred on the cursor; even sizes put the cursor on the
 * top-left cell (matching the historical 2px / 4px behaviour).
 */
export function brushOffset(size: BrushSize, max: number = BRUSH_SIZE_MAX): number {
  const offset = -Math.floor((normalizeBrushSize(size, max) - 1) / 2);
  return offset === 0 ? 0 : offset;
}

/** Row-major index of a brush cell, tolerating a mask of a different size. */
function brushCellIndex(mask: BrushMask, edge: number, bx: number, by: number): number {
  if (mask.size === edge) return by * edge + bx;
  const mx = Math.min(mask.size - 1, Math.floor((bx * mask.size) / edge));
  const my = Math.min(mask.size - 1, Math.floor((by * mask.size) / edge));
  return my * mask.size + mx;
}

/** True when the pixel is inside the selection (or when there is no selection). */
export function clipAllows(clip: SelectionMask | null | undefined, x: number, y: number): boolean {
  if (!clip) return true;
  if (x < 0 || y < 0 || x >= clip.width || y >= clip.height) return false;
  return clip.data[y * clip.width + x] !== 0;
}

/**
 * Stamps the brush at `(cx, cy)` clipped to the frame `area` and the optional
 * selection `clip`.
 *
 * `brush` is the shaped alpha mask resized to `size`; when absent the stamp is
 * the historical solid N×N square. Partial alpha is alpha-composited (paint)
 * or multiplied out (erase), so soft / noise brushes blend instead of producing
 * hard holes.
 */
export function wrapPixel(value: number, start: number, span: number): number {
  return start + ((value - start) % span + span) % span;
}

export function stampBrush(
  image: RgbaImage,
  cx: number,
  cy: number,
  size: BrushSize,
  color: Rgba,
  mode: PaintMode,
  area: Rect,
  brush?: BrushMask | null,
  clip?: SelectionMask | null,
  wrap?: PaintOptions['wrap'],
): Rect | null {
  const edge = normalizeBrushSize(size, BRUSH_SIZE_HARD_MAX);
  const offset = brushOffset(edge, BRUSH_SIZE_HARD_MAX);
  const mask = brush && brush.size > 0 ? brush : null;
  let minX = 0;
  let minY = 0;
  let maxX = -1;
  let maxY = -1;
  for (let by = 0; by < edge; by++) {
    const y = wrap?.y ? wrapPixel(cy + offset + by, area.y, area.h) : cy + offset + by;
    if (y < area.y || y >= area.y + area.h || y < 0 || y >= image.height) continue;
    for (let bx = 0; bx < edge; bx++) {
      const x = wrap?.x ? wrapPixel(cx + offset + bx, area.x, area.w) : cx + offset + bx;
      if (x < area.x || x >= area.x + area.w || x < 0 || x >= image.width) continue;
      if (!clipAllows(clip, x, y)) continue;
      const alpha = mask ? mask.alpha[brushCellIndex(mask, edge, bx, by)] ?? 0 : 255;
      if (alpha === 0) continue;
      const i = (y * image.width + x) * 4;
      const { data } = image;
      if (mode === 'erase') {
        if (alpha >= 255) {
          data[i] = 0;
          data[i + 1] = 0;
          data[i + 2] = 0;
          data[i + 3] = 0;
        } else {
          data[i + 3] = Math.round(data[i + 3] * (1 - alpha / 255));
        }
      } else {
        // Source-over with straight (non-premultiplied) alpha. A full-alpha
        // brush reproduces the historical opaque overwrite exactly.
        const sa = Math.min(1, Math.max(0, color[3] / 255)) * (alpha / 255);
        if (sa >= 1) {
          data[i] = color[0];
          data[i + 1] = color[1];
          data[i + 2] = color[2];
          data[i + 3] = 255;
        } else {
          const da = data[i + 3] / 255;
          const outA = sa + da * (1 - sa);
          if (outA <= 0) {
            data[i] = 0;
            data[i + 1] = 0;
            data[i + 2] = 0;
            data[i + 3] = 0;
          } else {
            const inv = da * (1 - sa);
            data[i] = Math.round((color[0] * sa + data[i] * inv) / outA);
            data[i + 1] = Math.round((color[1] * sa + data[i + 1] * inv) / outA);
            data[i + 2] = Math.round((color[2] * sa + data[i + 2] * inv) / outA);
            data[i + 3] = Math.round(outA * 255);
          }
        }
      }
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

/** Stamps at the point and all of its symmetry mirrors. */
export function paintPoint(image: RgbaImage, x: number, y: number, options: PaintOptions): Rect | null {
  let dirty: Rect | null = null;
  for (const point of symmetryPoints(x, y, options.area, options.symmetry)) {
    dirty = unionRect(
      dirty,
      stampBrush(
        image,
        point.x,
        point.y,
        options.size,
        options.color,
        options.mode,
        options.area,
        options.brush,
        options.clip,
        options.wrap,
      ),
    );
  }
  return dirty;
}

export function paintLine(
  image: RgbaImage,
  from: Point,
  to: Point,
  options: PaintOptions,
): Rect | null {
  let dirty: Rect | null = null;
  for (const point of bresenham(from.x, from.y, to.x, to.y)) {
    dirty = unionRect(dirty, paintPoint(image, point.x, point.y, options));
  }
  return dirty;
}

export function paintRect(
  image: RgbaImage,
  from: Point,
  to: Point,
  options: PaintOptions & { filled: boolean },
): Rect | null {
  let dirty: Rect | null = null;
  const points = options.filled
    ? rectFillPoints(from.x, from.y, to.x, to.y)
    : rectOutlinePoints(from.x, from.y, to.x, to.y);
  const seen = new Set<string>();
  for (const point of points) {
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dirty = unionRect(dirty, paintPoint(image, point.x, point.y, options));
  }
  return dirty;
}

export function paintEllipse(
  image: RgbaImage,
  from: Point,
  to: Point,
  options: PaintOptions & { filled: boolean },
): Rect | null {
  let dirty: Rect | null = null;
  const points = options.filled
    ? ellipseFillPoints(from.x, from.y, to.x, to.y)
    : ellipseOutlinePoints(from.x, from.y, to.x, to.y);
  const seen = new Set<string>();
  for (const point of points) {
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dirty = unionRect(dirty, paintPoint(image, point.x, point.y, options));
  }
  return dirty;
}

/**
 * Fills the 4-connected region of exactly matching RGBA pixels. `area` limits
 * the fill (animation frames only touch their own band); `clip` restricts the
 * seeded region to the current selection.
 */
export function floodFill(
  image: RgbaImage,
  sx: number,
  sy: number,
  color: Rgba,
  area: Rect,
  clip?: SelectionMask | null,
): Rect | null {
  if (!rectContains(area, sx, sy) || !rectContains({ x: 0, y: 0, w: image.width, h: image.height }, sx, sy)) {
    return null;
  }
  if (!clipAllows(clip, sx, sy)) return null;
  const { width, data } = image;
  const start = (sy * width + sx) * 4;
  const target = packRgba(data[start], data[start + 1], data[start + 2], data[start + 3]);
  const replacement = packRgba(color[0], color[1], color[2], color[3]);
  if (target === replacement) return null;

  const visited = new Uint8Array(image.width * image.height);
  const stack: number[] = [sy * width + sx];
  visited[sy * width + sx] = 1;
  let minX = sx;
  let minY = sy;
  let maxX = sx;
  let maxY = sy;
  while (stack.length > 0) {
    const index = stack.pop()!;
    const x = index % width;
    const y = (index - x) / width;
    if (!clipAllows(clip, x, y)) continue;
    const i = index * 4;
    if (packRgba(data[i], data[i + 1], data[i + 2], data[i + 3]) !== target) continue;
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = color[3];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;

    const neighbours: Array<[number, number]> = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbours) {
      if (nx < area.x || ny < area.y || nx >= area.x + area.w || ny >= area.y + area.h) continue;
      const nIndex = ny * width + nx;
      if (visited[nIndex]) continue;
      visited[nIndex] = 1;
      const ni = nIndex * 4;
      if (packRgba(data[ni], data[ni + 1], data[ni + 2], data[ni + 3]) !== target) continue;
      stack.push(nIndex);
    }
  }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Flood fill at the point plus every symmetry mirror. */
export function fillWithSymmetry(
  image: RgbaImage,
  x: number,
  y: number,
  color: Rgba,
  area: Rect,
  symmetry: SymmetryMode,
  clip?: SelectionMask | null,
): Rect | null {
  let dirty: Rect | null = null;
  for (const point of symmetryPoints(x, y, area, symmetry)) {
    dirty = unionRect(dirty, floodFill(image, point.x, point.y, color, area, clip));
  }
  return dirty;
}

// ---------------------------------------------------------------------------
// Preview helpers (no mutation)
// ---------------------------------------------------------------------------

function pushBrushCells(
  target: Set<number>,
  width: number,
  point: Point,
  size: BrushSize,
  area: Rect,
  brush?: BrushMask | null,
  clip?: SelectionMask | null,
): void {
  const edge = normalizeBrushSize(size, BRUSH_SIZE_HARD_MAX);
  const offset = brushOffset(edge, BRUSH_SIZE_HARD_MAX);
  const mask = brush && brush.size > 0 ? brush : null;
  for (let by = 0; by < edge; by++) {
    for (let bx = 0; bx < edge; bx++) {
      if (mask && (mask.alpha[brushCellIndex(mask, edge, bx, by)] ?? 0) === 0) continue;
      const x = point.x + offset + bx;
      const y = point.y + offset + by;
      // Clip before encoding the cell key: negative coordinates would collide
      // with valid `y * width + x` keys and leak preview pixels.
      if (x < area.x || y < area.y || x >= area.x + area.w || y >= area.y + area.h) continue;
      if (x < 0 || x >= width) continue;
      if (!clipAllows(clip, x, y)) continue;
      target.add(y * width + x);
    }
  }
}

export function linePreviewPoints(
  width: number,
  from: Point,
  to: Point,
  size: BrushSize,
  area: Rect,
  symmetry: SymmetryMode,
  brush?: BrushMask | null,
  clip?: SelectionMask | null,
): Point[] {
  const cells = new Set<number>();
  for (const point of bresenham(from.x, from.y, to.x, to.y)) {
    for (const mirrored of symmetryPoints(point.x, point.y, area, symmetry)) {
      pushBrushCells(cells, width, mirrored, size, area, brush, clip);
    }
  }
  return cellsToPoints(cells, width, area);
}

export function rectPreviewPoints(
  width: number,
  from: Point,
  to: Point,
  size: BrushSize,
  filled: boolean,
  area: Rect,
  symmetry: SymmetryMode,
  brush?: BrushMask | null,
  clip?: SelectionMask | null,
): Point[] {
  const cells = new Set<number>();
  const source = filled
    ? rectFillPoints(from.x, from.y, to.x, to.y)
    : rectOutlinePoints(from.x, from.y, to.x, to.y);
  for (const point of source) {
    for (const mirrored of symmetryPoints(point.x, point.y, area, symmetry)) {
      pushBrushCells(cells, width, mirrored, size, area, brush, clip);
    }
  }
  return cellsToPoints(cells, width, area);
}

export function ellipsePreviewPoints(
  width: number,
  from: Point,
  to: Point,
  size: BrushSize,
  filled: boolean,
  area: Rect,
  symmetry: SymmetryMode,
  brush?: BrushMask | null,
  clip?: SelectionMask | null,
): Point[] {
  const cells = new Set<number>();
  const source = filled
    ? ellipseFillPoints(from.x, from.y, to.x, to.y)
    : ellipseOutlinePoints(from.x, from.y, to.x, to.y);
  for (const point of source) {
    for (const mirrored of symmetryPoints(point.x, point.y, area, symmetry)) {
      pushBrushCells(cells, width, mirrored, size, area, brush, clip);
    }
  }
  return cellsToPoints(cells, width, area);
}

function cellsToPoints(cells: Set<number>, width: number, area: Rect): Point[] {
  const points: Point[] = [];
  for (const cell of cells) {
    const x = cell % width;
    const y = (cell - x) / width;
    if (x < area.x || y < area.y || x >= area.x + area.w || y >= area.y + area.h) continue;
    points.push({ x, y });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Whole-image transforms
// ---------------------------------------------------------------------------

/** Moves a frame or selected pixels within it, leaving exposed pixels transparent. */
export function moveFramePixelsInto(
  source: Uint8ClampedArray,
  target: Uint8ClampedArray,
  frame: Rect,
  dx: number,
  dy: number,
  selection: SelectionMask | null,
): void {
  const { w: width, y: top, h: height } = frame;
  const bottom = top + height;
  if (dx === 0 && dy === 0) {
    const start = top * width * 4;
    target.set(source.subarray(start, bottom * width * 4), start);
    return;
  }
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < width; x++) {
      const cell = y * width + x;
      const offset = cell * 4;
      const sx = x - dx;
      const sy = y - dy;
      if (sx >= 0 && sx < width && sy >= top && sy < bottom) {
        const from = sy * width + sx;
        if (!selection || (selection.data[from] && source[from * 4 + 3])) {
          target.set(source.subarray(from * 4, from * 4 + 4), offset);
          continue;
        }
      }
      if (!selection || selection.data[cell]) target.fill(0, offset, offset + 4);
      else target.set(source.subarray(offset, offset + 4), offset);
    }
  }
}

/** Copies a wrapped (tiled) shift of `source` into `target`. */
export function shiftPixelsInto(
  source: Uint8ClampedArray,
  target: Uint8ClampedArray,
  width: number,
  height: number,
  dx: number,
  dy: number,
): void {
  const sxMap = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    let sx = (x - dx) % width;
    if (sx < 0) sx += width;
    sxMap[x] = sx;
  }
  for (let y = 0; y < height; y++) {
    let sy = (y - dy) % height;
    if (sy < 0) sy += height;
    const srcRow = sy * width;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const si = (srcRow + sxMap[x]) * 4;
      const di = (dstRow + x) * 4;
      target[di] = source[si];
      target[di + 1] = source[si + 1];
      target[di + 2] = source[si + 2];
      target[di + 3] = source[si + 3];
    }
  }
}

export function shiftImageWrap(image: RgbaImage, dx: number, dy: number): RgbaImage {
  const target = createImage(image.width, image.height);
  shiftPixelsInto(image.data, target.data, image.width, image.height, dx, dy);
  return target;
}

/**
 * Wrapped shift restricted to one animation frame band. Rows outside the band
 * are left untouched, so moving pixels in frame N never bleeds into frame N±1.
 */
export function shiftBandInto(
  source: Uint8ClampedArray,
  target: Uint8ClampedArray,
  width: number,
  bandY: number,
  bandHeight: number,
  dx: number,
  dy: number,
): void {
  const mod = (value: number, span: number): number => ((value % span) + span) % span;
  const spanY = Math.max(1, bandHeight);
  const spanX = Math.max(1, width);
  const ndx = mod(dx, spanX);
  const ndy = mod(dy, spanY);
  for (let row = 0; row < spanY; row++) {
    const sourceY = bandY + mod(row - ndy, spanY);
    const targetY = bandY + row;
    const srcRow = sourceY * width;
    const dstRow = targetY * width;
    for (let x = 0; x < spanX; x++) {
      const si = (srcRow + mod(x - ndx, spanX)) * 4;
      const di = (dstRow + x) * 4;
      target[di] = source[si];
      target[di + 1] = source[si + 1];
      target[di + 2] = source[si + 2];
      target[di + 3] = source[si + 3];
    }
  }
}

export function nearestResample(image: RgbaImage, width: number, height: number): RgbaImage {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const target = createImage(w, h);
  const sxMap = new Int32Array(w);
  for (let x = 0; x < w; x++) sxMap[x] = Math.min(image.width - 1, Math.floor((x * image.width) / w));
  for (let y = 0; y < h; y++) {
    const sy = Math.min(image.height - 1, Math.floor((y * image.height) / h));
    const srcRow = sy * image.width;
    const dstRow = y * w;
    for (let x = 0; x < w; x++) {
      const si = (srcRow + sxMap[x]) * 4;
      const di = (dstRow + x) * 4;
      target.data[di] = image.data[si];
      target.data[di + 1] = image.data[si + 1];
      target.data[di + 2] = image.data[si + 2];
      target.data[di + 3] = image.data[si + 3];
    }
  }
  return target;
}

/** Duplicates the band `[atY, atY + bandHeight)` and shifts the rows below. */
export function insertBand(image: RgbaImage, atY: number, bandHeight: number): RgbaImage {
  const y = Math.max(0, Math.min(image.height, Math.floor(atY)));
  const band = Math.max(0, Math.min(image.height - y, Math.floor(bandHeight)));
  if (band === 0) return cloneImage(image);
  const rowBytes = image.width * 4;
  const target = createImage(image.width, image.height + band);
  target.data.set(image.data.subarray(0, y * rowBytes), 0);
  target.data.set(image.data.subarray(y * rowBytes, (y + band) * rowBytes), y * rowBytes);
  target.data.set(image.data.subarray(y * rowBytes), (y + band) * rowBytes);
  return target;
}

/** Removes the rows `[atY, atY + bandHeight)`. */
export function removeBand(image: RgbaImage, atY: number, bandHeight: number): RgbaImage {
  const y = Math.max(0, Math.min(image.height, Math.floor(atY)));
  const band = Math.max(0, Math.min(image.height - y, Math.floor(bandHeight)));
  if (band === 0) return cloneImage(image);
  const rowBytes = image.width * 4;
  const target = createImage(image.width, image.height - band);
  target.data.set(image.data.subarray(0, y * rowBytes), 0);
  target.data.set(image.data.subarray((y + band) * rowBytes), y * rowBytes);
  return target;
}

// ---------------------------------------------------------------------------
// Frame-band layer transforms
// ---------------------------------------------------------------------------

/** Continuous centre of a frame band (pixel centres sit at `x + 0.5`). */
function bandCenter(band: Rect): Point {
  return { x: band.x + band.w / 2, y: band.y + band.h / 2 };
}

/**
 * Nearest-neighbour resampling of one frame band. `sample` maps a destination
 * cell centre (absolute coordinates) back to a source cell; every destination
 * cell in the band is replaced, source cells outside the band become
 * transparent, and rows outside the band are copied through untouched.
 */
function transformBand(
  image: RgbaImage,
  band: Rect,
  center: Point,
  sample: (dx: number, dy: number) => Point,
): RgbaImage {
  const target = cloneImage(image);
  const area = clampRect(band, image.width, image.height);
  if (!area) return target;
  for (let y = area.y; y < area.y + area.h; y++) {
    const dy = y + 0.5 - center.y;
    const targetRow = y * target.width;
    for (let x = area.x; x < area.x + area.w; x++) {
      const dx = x + 0.5 - center.x;
      const source = sample(dx, dy);
      const sx = Math.floor(source.x);
      const sy = Math.floor(source.y);
      const di = (targetRow + x) * 4;
      if (sx < area.x || sy < area.y || sx >= area.x + area.w || sy >= area.y + area.h) {
        target.data[di] = 0;
        target.data[di + 1] = 0;
        target.data[di + 2] = 0;
        target.data[di + 3] = 0;
        continue;
      }
      const si = (sy * image.width + sx) * 4;
      target.data[di] = image.data[si];
      target.data[di + 1] = image.data[si + 1];
      target.data[di + 2] = image.data[si + 2];
      target.data[di + 3] = image.data[si + 3];
    }
  }
  return target;
}

/**
 * Rotates one animation-frame band around `center` (default: band centre).
 * Positive angles rotate clockwise on screen (Y grows downwards). Sampling is
 * nearest-neighbour and clipped to the band, so frame N never bleeds into its
 * neighbours.
 */
export function rotateFrameRegion(
  image: RgbaImage,
  band: Rect,
  angleDegrees: number,
  center: Point = bandCenter(band),
): RgbaImage {
  if (!Number.isFinite(angleDegrees) || Math.abs(angleDegrees % 360) < 1e-9) {
    return cloneImage(image);
  }
  const radians = (angleDegrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return transformBand(image, band, center, (dx, dy) => ({
    // Inverse rotation for a Y-down coordinate system.
    x: center.x + dx * cos + dy * sin,
    y: center.y - dx * sin + dy * cos,
  }));
}

/**
 * Scales one animation-frame band around `center` (default: band centre).
 * `factor > 1` enlarges, `0 < factor < 1` shrinks. Sampling is
 * nearest-neighbour and clipped to the band, so animated sheets never leak
 * between frames.
 */
export function scaleFrameRegion(
  image: RgbaImage,
  band: Rect,
  factor: number,
  center: Point = bandCenter(band),
): RgbaImage {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-9) {
    return cloneImage(image);
  }
  return transformBand(image, band, center, (dx, dy) => ({
    x: center.x + dx / factor,
    y: center.y + dy / factor,
  }));
}

// ---------------------------------------------------------------------------
// Region snapshots (undo patches)
// ---------------------------------------------------------------------------

export function copyRegion(image: RgbaImage, rect: Rect): Uint8ClampedArray {
  const width = Math.max(0, Math.min(rect.w, image.width - rect.x));
  const height = Math.max(0, Math.min(rect.h, image.height - rect.y));
  const out = new Uint8ClampedArray(width * height * 4);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row++) {
    const start = ((rect.y + row) * image.width + rect.x) * 4;
    out.set(image.data.subarray(start, start + rowBytes), row * rowBytes);
  }
  return out;
}

export function writeRegion(image: RgbaImage, rect: Rect, data: Uint8ClampedArray): void {
  const width = Math.max(0, Math.min(rect.w, image.width - rect.x));
  const height = Math.max(0, Math.min(rect.h, image.height - rect.y));
  const rowBytes = width * 4;
  for (let row = 0; row < height; row++) {
    const start = ((rect.y + row) * image.width + rect.x) * 4;
    image.data.set(data.subarray(row * rowBytes, row * rowBytes + rowBytes), start);
  }
}

/**
 * Alpha-composites `source` over `target` at (dx, dy) and returns the touched
 * rectangle. Writes are clipped to `clip` (the active animation frame) and to
 * the target bounds, so pasted images never bleed into neighbouring frames.
 */
export function blitImageOver(
  target: RgbaImage,
  source: RgbaImage,
  dx: number,
  dy: number,
  clip: Rect,
): Rect | null {
  const x0 = Math.max(clip.x, 0, dx);
  const y0 = Math.max(clip.y, 0, dy);
  const x1 = Math.min(clip.x + clip.w, target.width, dx + source.width);
  const y1 = Math.min(clip.y + clip.h, target.height, dy + source.height);
  if (x1 <= x0 || y1 <= y0) return null;
  let changed = false;
  for (let y = y0; y < y1; y++) {
    const sourceRow = (y - dy) * source.width;
    const targetRow = y * target.width;
    for (let x = x0; x < x1; x++) {
      const si = (sourceRow + (x - dx)) * 4;
      const di = (targetRow + x) * 4;
      const sa = source.data[si + 3];
      if (sa === 0) continue;
      if (sa === 255) {
        target.data[di] = source.data[si];
        target.data[di + 1] = source.data[si + 1];
        target.data[di + 2] = source.data[si + 2];
        target.data[di + 3] = 255;
      } else {
        // Source-over with straight (non-premultiplied) alpha.
        const srcAlpha = sa / 255;
        const dstAlpha = target.data[di + 3] / 255;
        const inv = 1 - srcAlpha;
        const outAlpha = srcAlpha + dstAlpha * inv;
        if (outAlpha <= 0) {
          target.data[di] = 0;
          target.data[di + 1] = 0;
          target.data[di + 2] = 0;
          target.data[di + 3] = 0;
        } else {
          target.data[di] = Math.round(
            (source.data[si] * srcAlpha + target.data[di] * dstAlpha * inv) / outAlpha,
          );
          target.data[di + 1] = Math.round(
            (source.data[si + 1] * srcAlpha + target.data[di + 1] * dstAlpha * inv) / outAlpha,
          );
          target.data[di + 2] = Math.round(
            (source.data[si + 2] * srcAlpha + target.data[di + 2] * dstAlpha * inv) / outAlpha,
          );
          target.data[di + 3] = Math.round(outAlpha * 255);
        }
      }
      changed = true;
    }
  }
  if (!changed) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Bounding box of the pixels that differ between two equally sized images. */
export function diffBounds(a: RgbaImage, b: RgbaImage): Rect | null {
  if (a.width !== b.width || a.height !== b.height) {
    return { x: 0, y: 0, w: a.width, h: a.height };
  }
  const width = a.width;
  let minX = width;
  let minY = a.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < a.height; y++) {
    const rowStart = y * width * 4;
    let first = -1;
    let last = -1;
    for (let x = 0; x < width; x++) {
      const i = rowStart + x * 4;
      if (
        a.data[i] !== b.data[i] ||
        a.data[i + 1] !== b.data[i + 1] ||
        a.data[i + 2] !== b.data[i + 2] ||
        a.data[i + 3] !== b.data[i + 3]
      ) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first >= 0) {
      if (y < minY) minY = y;
      maxY = y;
      if (first < minX) minX = first;
      if (last > maxX) maxX = last;
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// ---------------------------------------------------------------------------
// Layer compositing (W3C compositing math, mirrors canvas 2D blend modes)
// ---------------------------------------------------------------------------

export function blendChannel(mode: BlendMode, backdrop: number, source: number): number {
  switch (mode) {
    case 'normal':
      return source;
    case 'multiply':
      return backdrop * source;
    case 'screen':
      return backdrop + source - backdrop * source;
    case 'overlay':
      return backdrop <= 0.5 ? 2 * backdrop * source : 1 - 2 * (1 - backdrop) * (1 - source);
    case 'add':
      return Math.min(1, backdrop + source);
    default:
      return source;
  }
}

export function compositeLayers(width: number, height: number, layers: CompositeLayer[]): RgbaImage {
  const target = createImage(width, height);
  const { data } = target;
  for (let i = 0; i < data.length; i += 4) {
    let br = 0;
    let bg = 0;
    let bb = 0;
    let ba = 0;
    for (const layer of layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      const sa = (layer.image.data[i + 3] / 255) * Math.min(1, Math.max(0, layer.opacity));
      if (sa <= 0) continue;
      const sr = layer.image.data[i] / 255;
      const sg = layer.image.data[i + 1] / 255;
      const sb = layer.image.data[i + 2] / 255;
      const outA = sa + ba * (1 - sa);
      if (outA <= 0) continue;
      const mix = (cb: number, cs: number): number => {
        const blended = blendChannel(layer.blend, cb, cs);
        return (sa * (1 - ba) * cs + sa * ba * blended + (1 - sa) * ba * cb) / outA;
      };
      br = mix(br, sr);
      bg = mix(bg, sg);
      bb = mix(bb, sb);
      ba = outA;
    }
    data[i] = Math.round(br * 255);
    data[i + 1] = Math.round(bg * 255);
    data[i + 2] = Math.round(bb * 255);
    data[i + 3] = Math.round(ba * 255);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Palette extraction
// ---------------------------------------------------------------------------

export function rgbaToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

function paletteHueFamily(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  if (chroma < 8) return 8; // Greys, including white and black.
  const hue = max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
  return Math.floor((hue * 60 + 382.5) / 45) % 8;
}

export function extractPaletteFromImage(image: RgbaImage, max = 32): string[] {
  const counts = new Map<number, number>();
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] < 8) continue;
    const key = packRgba(image.data[i], image.data[i + 1], image.data[i + 2], 255);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const familyAreas = new Array<number>(9).fill(0);
  for (const [key, area] of counts) {
    const [r, g, b] = unpackRgba(key);
    familyAreas[paletteHueFamily(r, g, b)] += area;
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(1, max))
    .map(([key, area]) => {
      const [r, g, b] = unpackRgba(key);
      const family = paletteHueFamily(r, g, b);
      const lightness = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return { key, area, family, lightness };
    })
    // Larger colour families first, with a light-to-dark ramp within each family.
    .sort((a, b) => familyAreas[b.family] - familyAreas[a.family]
      || a.family - b.family
      || b.lightness - a.lightness
      || b.area - a.area)
    .map(({ key }) => {
      const [r, g, b] = unpackRgba(key);
      return rgbaToHex(r, g, b);
    });
}
