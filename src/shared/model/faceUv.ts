// UV ↔ pixel mapping shared by the model sidebar's texture marquee selector.
//
// Minecraft block-model UVs live in a 0–16 square per face. Texture files may be
// larger than 16×16, and animated textures stack frames vertically; a face only
// ever samples the first frame, so the mapping below is always relative to that
// frame's pixel size.

import { faceUvOrDefault, type FaceName, type ModelElement, type ModelFace, type Vec4 } from './modelFormat';

export type MappingEdit = { texture?: string; uv?: Vec4 | null; rotation?: ModelFace['rotation'] };

/** The first enabled face supplies the mapping. Never recreate deleted faces or
 * share a mutable UV array. Tint, culling and extension data stay per face. */
export function mappedFaces(element: ModelElement, names: readonly FaceName[], edit: MappingEdit = {}) {
  const enabled = [...new Set(names)].filter(name => element.faces[name]);
  if (!enabled.length) return null;
  const primary = enabled[0];
  const source = element.faces[primary]!;
  const texture = edit.texture ?? source.texture;
  const uv = edit.uv !== undefined ? edit.uv :
    enabled.length > 1 ? faceUvOrDefault(source, primary, element) : source.uv;
  const faces = { ...element.faces };
  let changed = false;
  for (const name of enabled) {
    const face = element.faces[name]!;
    const rotation = edit.rotation ?? face.rotation;
    const sameUv = uv ? face.uv && uv.every((v, i) => v === face.uv![i]) : !face.uv;
    if (texture === face.texture && sameUv && (rotation ?? 0) === (face.rotation ?? 0)) continue;
    const next = { ...face, texture };
    if (uv) next.uv = [...uv];
    else delete next.uv;
    if (edit.rotation !== undefined) {
      if (edit.rotation) next.rotation = edit.rotation;
      else delete next.rotation;
    }
    faces[name] = next;
    changed = true;
  }
  return changed ? faces : null;
}

export const UV_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
export type UvHandle = (typeof UV_HANDLES)[number];

/** Screen-space handles stay apart even for a subpixel UV rectangle. */
export const MIN_UV_GRIP_SIZE = 32;

export function uvHitTest(uv: Vec4, [u, v]: [number, number], width: number, height: number): UvHandle | 'move' | 'create' {
  const box = uvToPixelRect(uv, width, height);
  const x = u * width / 16 - (box.x + box.width / 2);
  const y = v * height / 16 - (box.y + box.height / 2);
  const rx = Math.max(MIN_UV_GRIP_SIZE, box.width) / 2;
  const ry = Math.max(MIN_UV_GRIP_SIZE, box.height) / 2;
  if (Math.abs(x) > rx + 6 || Math.abs(y) > ry + 6) return 'create';
  const horizontal = x <= 6 - rx ? 'w' : x >= rx - 6 ? 'e' : '';
  const vertical = y <= 6 - ry ? 'n' : y >= ry - 6 ? 's' : '';
  return (vertical + horizontal || 'move') as UvHandle | 'move';
}

/** Resize in visual coordinates without reversing the original mirror flags. */
export function resizeUv(uv: Vec4, handle: UvHandle, [dx, dy]: [number, number], frame: TextureFrameSize): Vec4 {
  const next: Vec4 = [...uv];
  const left = uv[0] <= uv[2] ? 0 : 2;
  const top = uv[1] <= uv[3] ? 1 : 3;
  const right = 2 - left;
  const bottom = 4 - top;
  const du = 16 / frame.frameWidth;
  const dv = 16 / frame.frameHeight;
  // The pointer may start outside the true selection (or outside the image).
  // Snap the displacement, never the handle's absolute screen position.
  const x = Math.round(dx / du) * du;
  const y = Math.round(dy / dv) * dv;
  if (x && handle.includes('w')) next[left] = clampUv(Math.min(uv[left] + x, uv[right] - du));
  if (x && handle.includes('e')) next[right] = clampUv(Math.max(uv[right] + x, uv[left] + du));
  if (y && handle.includes('n')) next[top] = clampUv(Math.min(uv[top] + y, uv[bottom] - dv));
  if (y && handle.includes('s')) next[bottom] = clampUv(Math.max(uv[bottom] + y, uv[top] + dv));
  return next;
}

export interface UvRect {
  /** Left edge in UV space (0–16). */
  x: number;
  /** Top edge in UV space (0–16, V points down). */
  y: number;
  width: number;
  height: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextureFrameSize {
  /** Pixel width of one animation frame. */
  frameWidth: number;
  /** Pixel height of one animation frame. */
  frameHeight: number;
  /** Number of vertically stacked frames (1 for a still texture). */
  frameCount: number;
}

/** Normalises a `[u1, v1, u2, v2]` quad (which may be mirrored) to a rect. */
export function normalizeUv(uv: Vec4): UvRect {
  const x = Math.min(uv[0], uv[2]);
  const y = Math.min(uv[1], uv[3]);
  return { x, y, width: Math.abs(uv[2] - uv[0]), height: Math.abs(uv[3] - uv[1]) };
}

/** Converts a (possibly mirrored) UV quad to the corresponding pixel rect. */
export function uvToPixelRect(uv: Vec4, frameWidth: number, frameHeight: number): PixelRect {
  const fw = Math.max(1, Math.round(frameWidth));
  const fh = Math.max(1, Math.round(frameHeight));
  const rect = normalizeUv(uv);
  return {
    x: (rect.x / 16) * fw,
    y: (rect.y / 16) * fh,
    width: (rect.width / 16) * fw,
    height: (rect.height / 16) * fh,
  };
}

/** Clamps a UV coordinate to the 0–16 face space. */
export function clampUv(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(16, Math.max(0, value));
}

/** Rounds a UV coordinate to avoid float noise from pixel conversions. */
export function roundUv(value: number): number {
  return Math.round(clampUv(value) * 10000) / 10000;
}

/**
 * Moves a (possibly mirrored) UV quad by `dx` / `dy` without resizing it.
 *
 * The translation is clamped so the normalised rect stays inside `[0, size]`
 * (16 for the standard face space). Vertex order is preserved, so a reversed
 * quad stays reversed. No pixel snapping is applied — the caller owns that.
 */
export function translateUv(uv: Vec4, dx: number, dy: number, size = 16): Vec4 {
  const limit = Number.isFinite(size) && size > 0 ? size : 16;
  const rect = normalizeUv(uv);

  const clampOffset = (delta: number, start: number, extent: number): number => {
    if (!Number.isFinite(delta)) return 0;
    const min = -start;
    const max = limit - start - extent;
    // A rect larger than the available space cannot be kept inside; leave it be.
    if (max < min) return 0;
    return Math.min(max, Math.max(min, delta));
  };

  const offsetX = clampOffset(dx, rect.x, rect.width);
  const offsetY = clampOffset(dy, rect.y, rect.height);
  return [uv[0] + offsetX, uv[1] + offsetY, uv[2] + offsetX, uv[3] + offsetY];
}

/**
 * Converts a pixel rect (relative to the frame) into a `[u1, v1, u2, v2]` UV
 * quad. The result is pixel-aligned, clamped to 0–16 and never mirrored.
 */
export function pixelRectToUv(
  rect: PixelRect,
  frameWidth: number,
  frameHeight: number,
): Vec4 {
  const fw = Math.max(1, Math.round(frameWidth));
  const fh = Math.max(1, Math.round(frameHeight));
  const x1 = Math.max(0, Math.min(fw, Math.round(rect.x)));
  const y1 = Math.max(0, Math.min(fh, Math.round(rect.y)));
  const x2 = Math.max(0, Math.min(fw, Math.round(rect.x + rect.width)));
  const y2 = Math.max(0, Math.min(fh, Math.round(rect.y + rect.height)));
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const right = Math.max(x1, x2);
  const bottom = Math.max(y1, y2);
  return [
    roundUv((left / fw) * 16),
    roundUv((top / fh) * 16),
    roundUv((right / fw) * 16),
    roundUv((bottom / fh) * 16),
  ];
}

/**
 * Detects the frame layout of a texture from its pixel dimensions.
 *
 * Animated textures stack equal-height frames vertically (16×64 = four 16×16
 * frames). Non-conforming images are treated as one still frame.
 */
export function textureFrameSize(width: number, height: number): TextureFrameSize {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (h > w && h % w === 0) {
    return { frameWidth: w, frameHeight: w, frameCount: h / w };
  }
  return { frameWidth: w, frameHeight: h, frameCount: 1 };
}
