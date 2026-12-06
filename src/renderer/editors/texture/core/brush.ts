// Pure data core for the texture editor "brush shape" feature.
//
// This module is deliberately free of DOM / Electron / React / third-party
// imports so it can run under the node test environment. It owns:
//
//  * the author-canvas size range ({@link BRUSH_MIN_SIZE}..{@link BRUSH_MAX_SIZE});
//  * rasterisers for the built-in brush shapes ({@link BUILTIN_BRUSHES});
//  * alpha resampling ({@link resampleBrushAlpha}) and the cached
//    {@link BrushMask} lookup used while painting;
//  * outline segments for the hover cursor ({@link brushBoundarySegments});
//  * base64 alpha encoding plus the brush-library file format.
//
// Bitmaps are square, row-major alpha arrays (`0..255`) of length `size * size`.
// Built-in brushes are hard-edged (0 / 255); only a future soft brush would use
// intermediate values.

import type { BrushMask } from './types';

export interface BrushDefinition {
  /** Stable id, e.g. 'builtin-square' / 'custom-xxxx'. */
  id: string;
  /** Display name (Chinese in the UI). */
  name: string;
  /** Native square size; `alpha` has length `size * size`. */
  size: number;
  /** Row-major alpha 0..255. */
  alpha: Uint8Array;
  builtin: boolean;
  /** Short Chinese hint shown in the brush picker. */
  hint?: string;
}

/** Brush author canvas: allowed square sizes and the default value. */
export const BRUSH_MIN_SIZE = 4;
export const BRUSH_MAX_SIZE = 128;
export const DEFAULT_BRUSH_SIZE = 32;

/** The historical square brush, kept as the default selection. */
export const DEFAULT_BRUSH_ID = 'builtin-square';

// ---------------------------------------------------------------------------
// Basic alpha helpers
// ---------------------------------------------------------------------------

/**
 * Clamps any input to an integer edge length in {@link BRUSH_MIN_SIZE}..
 * {@link BRUSH_MAX_SIZE}. Non-finite input falls back to the minimum, matching
 * the `pixels.ts` brush-size normaliser.
 */
export function normalizeBrushSize(size: number): number {
  if (!Number.isFinite(size)) return BRUSH_MIN_SIZE;
  return Math.max(BRUSH_MIN_SIZE, Math.min(BRUSH_MAX_SIZE, Math.round(size)));
}

/** A fully transparent square alpha array of the normalised `size`. */
export function createEmptyBrushAlpha(size: number): Uint8Array {
  const edge = normalizeBrushSize(size);
  return new Uint8Array(edge * edge);
}

/** True when every cell is fully transparent. */
export function isBrushAlphaEmpty(alpha: Uint8Array): boolean {
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] !== 0) return false;
  }
  return true;
}

/** Number of covered cells (alpha greater than zero). */
export function countOpaque(alpha: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] > 0) count += 1;
  }
  return count;
}

function sourceEdge(sourceSize: number): number {
  if (!Number.isFinite(sourceSize)) return 1;
  return Math.max(1, Math.round(sourceSize));
}

/**
 * Nearest-neighbour / maximum-coverage resampling.
 *
 * - Enlarging (`targetSize >= sourceSize`) picks the source pixel that covers
 *   the destination cell, so hard edges stay hard.
 * - Shrinking takes the maximum alpha of the covered source rectangle. A
 *   midpoint / averaging resample would fade thin strokes away, which would
 *   silently break 1px diagonal brush lines; the maximum keeps every stroke
 *   visible (and makes a 1×1 target the max over the whole source).
 *
 * Missing source cells (an undersized `source` array) read as transparent.
 */
export function resampleBrushAlpha(
  source: Uint8Array,
  sourceSize: number,
  targetSize: number,
): Uint8Array {
  const src = sourceEdge(sourceSize);
  const dst = Math.max(1, Math.round(Number.isFinite(targetSize) ? targetSize : 1));
  const out = new Uint8Array(dst * dst);
  const read = (x: number, y: number): number => {
    const index = y * src + x;
    return index >= 0 && index < source.length ? source[index] : 0;
  };

  if (dst >= src) {
    // Nearest neighbour: the source cell under the destination cell centre.
    const sxMap = new Int32Array(dst);
    for (let x = 0; x < dst; x++) sxMap[x] = Math.min(src - 1, Math.floor((x * src) / dst));
    for (let y = 0; y < dst; y++) {
      const sy = Math.min(src - 1, Math.floor((y * src) / dst));
      const row = y * dst;
      for (let x = 0; x < dst; x++) out[row + x] = read(sxMap[x], sy);
    }
    return out;
  }

  // Downscale: max alpha over the source rectangle of each target cell.
  // Boundaries are rounded (not floor/ceil) so a nearly 1:1 scale such as
  // 32→31 stays one cell thick instead of doubling thin diagonal strokes;
  // `max(x0 + 1, ...)` keeps at least one source column / row per cell and
  // `src - 1` keeps the last boundary inside the source.
  for (let y = 0; y < dst; y++) {
    const y0 = Math.min(src - 1, Math.round((y * src) / dst));
    const y1 = Math.max(y0 + 1, Math.min(src, Math.round(((y + 1) * src) / dst)));
    for (let x = 0; x < dst; x++) {
      const x0 = Math.min(src - 1, Math.round((x * src) / dst));
      const x1 = Math.max(x0 + 1, Math.min(src, Math.round(((x + 1) * src) / dst)));
      let max = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const value = read(sx, sy);
          if (value > max) max = value;
        }
      }
      out[y * dst + x] = max;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cached BrushMask lookup
// ---------------------------------------------------------------------------

/**
 * Masks cached for the canonical built-ins, keyed by `id:size`. Built-ins are
 * regenerated only once per id, so the alpha array can be shared.
 */
const builtinMaskCache = new Map<string, BrushMask>();

/**
 * Per-definition mask cache. Using the definition object as a WeakMap key means
 * a deleted custom brush is collectable and two definitions that happen to
 * share an id never collide.
 */
const customMaskCache = new WeakMap<BrushDefinition, Map<number, BrushMask>>();

/**
 * Builds the mask for one definition. When no scaling is needed the mask
 * aliases the definition's alpha array (the whole project treats brush alpha as
 * read-only, so sharing is safe and avoids copying on every stamp).
 */
function buildMask(brush: BrushDefinition, size: number): BrushMask {
  const native = sourceEdge(brush.size);
  if (native === size && brush.alpha.length === size * size) {
    return { size, alpha: brush.alpha };
  }
  return { size, alpha: resampleBrushAlpha(brush.alpha, native, size) };
}

function cachedMask(
  cache: Map<number, BrushMask>,
  brush: BrushDefinition,
  size: number,
): BrushMask {
  let mask = cache.get(size);
  if (!mask) {
    mask = buildMask(brush, size);
    cache.set(size, mask);
  }
  // Hand out a fresh wrapper so callers cannot mutate the cached fields, while
  // still sharing the (read-only) alpha array. Callers must not write to it.
  return { size: mask.size, alpha: mask.alpha };
}

/**
 * Returns `brush` scaled to a `targetSize`×`targetSize` mask.
 *
 * `targetSize` is clamped to 1..{@link BRUSH_MAX_SIZE} (one cell is useful for
 * a 1px pencil). Built-in brushes are cached per id + size; custom brushes are
 * cached per definition object. The returned object is always a new wrapper,
 * but `alpha` may be shared with the definition or the cache — treat it as
 * read-only.
 */
export function getBrushMask(brush: BrushDefinition, targetSize: number): BrushMask {
  const size = Math.max(1, Math.min(BRUSH_MAX_SIZE, Math.round(targetSize || 1)));
  if (builtinBrushById(brush.id) === brush) {
    const key = `${brush.id}:${size}`;
    const cached = builtinMaskCache.get(key);
    if (cached) return { size: cached.size, alpha: cached.alpha };
    const mask = buildMask(brush, size);
    builtinMaskCache.set(key, mask);
    return { size: mask.size, alpha: mask.alpha };
  }
  let cache = customMaskCache.get(brush);
  if (!cache) {
    cache = new Map<number, BrushMask>();
    customMaskCache.set(brush, cache);
  }
  return cachedMask(cache, brush, size);
}

// ---------------------------------------------------------------------------
// Outline cursor
// ---------------------------------------------------------------------------

/**
 * Unit-length outline segments of a mask as `[x0, y0, x1, y1]` in pixel
 * coordinates. Every filled cell contributes the edges shared with a
 * transparent / out-of-bounds neighbour, so interior edges are never emitted
 * and the perimeter of a solid 4×4 mask is exactly 16 segments. An empty mask
 * returns an empty array.
 */
export function brushBoundarySegments(mask: BrushMask): Array<[number, number, number, number]> {
  const edge = Math.trunc(mask.size);
  if (!Number.isFinite(edge) || edge <= 0) return [];
  const { alpha } = mask;
  const segments: Array<[number, number, number, number]> = [];
  const filled = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= edge || y >= edge) return false;
    const index = y * edge + x;
    return index < alpha.length && alpha[index] > 0;
  };
  for (let y = 0; y < edge; y++) {
    for (let x = 0; x < edge; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) segments.push([x, y, x + 1, y]);
      if (!filled(x + 1, y)) segments.push([x + 1, y, x + 1, y + 1]);
      if (!filled(x, y + 1)) segments.push([x, y + 1, x + 1, y + 1]);
      if (!filled(x - 1, y)) segments.push([x, y, x, y + 1]);
    }
  }
  return segments;
}

// ---------------------------------------------------------------------------
// base64 alpha encoding
// ---------------------------------------------------------------------------

/** Chunk size for `String.fromCharCode(...)`: large enough to be fast, small
 * enough to stay far below the argument-count limits of V8 / SpiderMonkey. */
const BASE64_CHUNK = 0x2000;

/**
 * Encodes alpha as standard base64. The binary string is built in chunks;
 * spreading a whole 128×128 (16384 byte) array at once is risky across engines.
 */
export function encodeBrushAlpha(alpha: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < alpha.length; offset += BASE64_CHUNK) {
    const chunk = alpha.subarray(offset, offset + BASE64_CHUNK);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** Decodes base64 into bytes; returns null when the input is not valid base64. */
function decodeBase64Bytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i) & 0xff;
    return bytes;
  } catch {
    return null;
  }
}

/** Decodes alpha and checks the expected byte length; invalid input → null. */
export function decodeBrushAlpha(base64: string, expectedLength: number): Uint8Array | null {
  if (!Number.isInteger(expectedLength) || expectedLength < 0) return null;
  const bytes = decodeBase64Bytes(base64);
  if (!bytes || bytes.length !== expectedLength) return null;
  return bytes;
}

// ---------------------------------------------------------------------------
// Custom brushes
// ---------------------------------------------------------------------------

/**
 * Builds a custom definition from a square alpha bitmap. The size is derived
 * from the array length, so non-square data is rejected up front instead of
 * producing a mask that silently disagrees with its declared size.
 */
export function createCustomBrush(id: string, name: string, alpha: Uint8Array): BrushDefinition {
  const size = Math.round(Math.sqrt(alpha.length));
  if (alpha.length === 0 || size * size !== alpha.length) {
    throw new Error('画笔数据不是方形');
  }
  return { id, name: name.trim(), size, alpha, builtin: false };
}

// ---------------------------------------------------------------------------
// Built-in shapes
// ---------------------------------------------------------------------------

type ShapeSampler = (x: number, y: number, size: number) => boolean;

/** Rasterises a shape sampler into a hard-edged 0/255 alpha array. */
function renderShape(size: number, sample: ShapeSampler): Uint8Array {
  const alpha = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (sample(x, y, size)) alpha[y * size + x] = 255;
    }
  }
  return alpha;
}

/**
 * Solid circle with the pixel-centre distance test. Both axes are mirrored
 * around `size / 2`, so the raster is exactly symmetric for even sizes.
 */
function circleSample(x: number, y: number, size: number): boolean {
  const half = size / 2;
  const dx = x + 0.5 - half;
  const dy = y + 0.5 - half;
  return dx * dx + dy * dy <= half * half;
}

/** Ring with a band about `size / 8` thick. */
function ringSample(x: number, y: number, size: number): boolean {
  const half = size / 2;
  const inner = Math.max(0, half - size / 8);
  const dx = x + 0.5 - half;
  const dy = y + 0.5 - half;
  const distance = dx * dx + dy * dy;
  return distance <= half * half && distance >= inner * inner;
}

/** Centred cross: two arms about `size / 8` wide. */
function crossSample(x: number, y: number, size: number): boolean {
  const half = size / 2;
  const arm = Math.max(0.5, size / 16);
  const dx = Math.abs(x + 0.5 - half);
  const dy = Math.abs(y + 0.5 - half);
  return dx <= arm || dy <= arm;
}

/**
 * Four-point sparkle: the superellipse `sqrt(|dx|/R) + sqrt(|dy|/R) <= 1`
 * (an astroid). It pinches towards the diagonals, so it is clearly distinct
 * from both the circle and the cross. `R` is slightly larger than `size / 2`
 * so the four tips touch the canvas edges.
 */
function starSample(x: number, y: number, size: number): boolean {
  const half = size / 2;
  const radius = size * 0.68;
  const dx = Math.abs(x + 0.5 - half) / radius;
  const dy = Math.abs(y + 0.5 - half) / radius;
  return Math.sqrt(dx) + Math.sqrt(dy) <= 1;
}

/** Thick 45° line from the top-left corner to the bottom-right corner. */
function diagonalSample(x: number, y: number, size: number): boolean {
  const half = size / 2;
  const halfWidth = Math.max(0.5, size / 12);
  const dx = x + 0.5 - half;
  const dy = y + 0.5 - half;
  return Math.abs(dx - dy) / Math.SQRT2 <= halfWidth;
}

/** Solid triangle with a centred apex and its base along the bottom edge. */
function triangleSample(x: number, y: number, size: number): boolean {
  const half = (size / 2) * ((y + 1) / size);
  const dx = Math.abs(x + 0.5 - size / 2);
  return dx <= half;
}

/** Deterministic pseudo-random generator (mulberry32) for the noise brush. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic scattered dots (about half the cells covered). The seed is
 * fixed, so re-running the editor always produces the same noise brush.
 */
function noiseAlpha(size: number): Uint8Array {
  const alpha = new Uint8Array(size * size);
  const next = mulberry32(0x9e3779b9);
  for (let i = 0; i < alpha.length; i++) alpha[i] = next() < 0.5 ? 255 : 0;
  return alpha;
}

interface BuiltinSpec {
  id: string;
  name: string;
  hint: string;
  alpha: Uint8Array;
}

const BUILTIN_SIZE = DEFAULT_BRUSH_SIZE;

/** Built-ins in picker order; the first entry must stay the square default. */
const BUILTIN_SPECS: readonly BuiltinSpec[] = [
  {
    id: DEFAULT_BRUSH_ID,
    name: '方形',
    hint: '实心方形笔尖（历史默认）',
    alpha: renderShape(BUILTIN_SIZE, () => true),
  },
  {
    id: 'builtin-circle',
    name: '圆形',
    hint: '实心圆形笔尖',
    alpha: renderShape(BUILTIN_SIZE, circleSample),
  },
  {
    id: 'builtin-noise',
    name: '杂色',
    hint: '随机散点，适合做颗粒/噪点',
    alpha: noiseAlpha(BUILTIN_SIZE),
  },
  {
    id: 'builtin-ring',
    name: '圆环',
    hint: '空心圆环笔尖',
    alpha: renderShape(BUILTIN_SIZE, ringSample),
  },
  {
    id: 'builtin-cross',
    name: '十字',
    hint: '横竖交叉笔尖',
    alpha: renderShape(BUILTIN_SIZE, crossSample),
  },
  {
    id: 'builtin-star',
    name: '星形',
    hint: '四角闪星笔尖',
    alpha: renderShape(BUILTIN_SIZE, starSample),
  },
  {
    id: 'builtin-diagonal',
    name: '斜线',
    hint: '45° 粗斜线笔尖',
    alpha: renderShape(BUILTIN_SIZE, diagonalSample),
  },
  {
    id: 'builtin-triangle',
    name: '三角形',
    hint: '三角形笔尖，底边在下',
    alpha: renderShape(BUILTIN_SIZE, triangleSample),
  },
];

/**
 * The built-in brushes, always in the same order and starting with
 * {@link DEFAULT_BRUSH_ID}. Generated once at module load; the alpha arrays are
 * shared and must be treated as read-only.
 */
export const BUILTIN_BRUSHES: readonly BrushDefinition[] = BUILTIN_SPECS.map((spec) => ({
  id: spec.id,
  name: spec.name,
  size: BUILTIN_SIZE,
  alpha: spec.alpha,
  builtin: true,
  hint: spec.hint,
}));

const BUILTIN_INDEX: ReadonlyMap<string, BrushDefinition> = new Map(
  BUILTIN_BRUSHES.map((brush) => [brush.id, brush]),
);

/** Looks up a built-in by its stable id. */
export function builtinBrushById(id: string): BrushDefinition | undefined {
  return BUILTIN_INDEX.get(id);
}

// ---------------------------------------------------------------------------
// Brush library file format
// ---------------------------------------------------------------------------

export const BRUSH_LIBRARY_FORMAT = 'linghue-brush-library';
export const BRUSH_LIBRARY_VERSION = 1;

/** One custom brush as stored on disk: the id is regenerated on import. */
interface BrushLibraryEntry {
  name: string;
  size: number;
  alpha: string;
}

interface BrushLibraryFile {
  format: string;
  version: number;
  brushes: BrushLibraryEntry[];
}

/** Serialises custom brushes into the versioned JSON library format. */
export function serializeBrushLibrary(brushes: readonly BrushDefinition[]): string {
  const payload: BrushLibraryFile = {
    format: BRUSH_LIBRARY_FORMAT,
    version: BRUSH_LIBRARY_VERSION,
    brushes: brushes.map((brush) => ({
      name: brush.name,
      size: brush.size,
      alpha: encodeBrushAlpha(brush.alpha),
    })),
  };
  return JSON.stringify(payload);
}

export type BrushLibraryParseResult =
  | { ok: true; brushes: BrushDefinition[] }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function libraryError(message: string): BrushLibraryParseResult {
  return { ok: false, error: message };
}

/**
 * Tolerant import: validates the envelope and every entry, but returns a
 * readable Chinese reason on the first invalid brush instead of silently
 * dropping it. Successful imports always produce `builtin: false` definitions
 * with regenerated `custom-N` ids (the file format stores only name / size /
 * alpha, so identity is intentionally not persisted).
 */
export function parseBrushLibrary(text: string): BrushLibraryParseResult {
  if (text.trim().length === 0) return libraryError('画笔库内容为空');
  let parsed: unknown = undefined;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return libraryError('画笔库不是合法的 JSON');
  }
  if (!isRecord(parsed)) return libraryError('画笔库格式不正确');
  if (parsed.format !== BRUSH_LIBRARY_FORMAT) return libraryError('画笔库格式标识不匹配');
  if (parsed.version !== BRUSH_LIBRARY_VERSION) {
    return libraryError(`不支持的画笔库版本：${String(parsed.version)}`);
  }
  const entries = parsed.brushes;
  if (!Array.isArray(entries)) return libraryError('画笔列表缺失或不是数组');

  const brushes: BrushDefinition[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry: unknown = entries[index];
    const position = index + 1;
    if (!isRecord(entry)) return libraryError(`第 ${position} 个画笔数据格式不正确`);
    if (typeof entry.name !== 'string' || entry.name.trim().length === 0) {
      return libraryError(`第 ${position} 个画笔缺少名称`);
    }
    const size = entry.size;
    if (
      typeof size !== 'number' ||
      !Number.isInteger(size) ||
      size < BRUSH_MIN_SIZE ||
      size > BRUSH_MAX_SIZE
    ) {
      return libraryError(`第 ${position} 个画笔尺寸必须是 ${BRUSH_MIN_SIZE}..${BRUSH_MAX_SIZE} 的整数`);
    }
    if (typeof entry.alpha !== 'string') {
      return libraryError(`第 ${position} 个画笔缺少 alpha 数据`);
    }
    const bytes = decodeBase64Bytes(entry.alpha);
    if (!bytes) return libraryError(`第 ${position} 个画笔 alpha 不是合法的 base64`);
    if (bytes.length !== size * size) {
      return libraryError(`第 ${position} 个画笔 alpha 长度与尺寸不符`);
    }
    if (isBrushAlphaEmpty(bytes)) {
      return libraryError(`第 ${position} 个画笔为空，没有可用的笔迹`);
    }
    brushes.push(createCustomBrush(`custom-${position}`, entry.name, bytes));
  }
  return { ok: true, brushes };
}
