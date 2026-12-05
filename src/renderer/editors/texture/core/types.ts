// Pure data types for the texture editor. This module (and the rest of
// `core/`) must stay free of DOM / Electron imports so it can run under the
// node test environment.

export interface RgbaImage {
  width: number;
  height: number;
  /** Row-major RGBA bytes, length = width * height * 4. */
  data: Uint8ClampedArray;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Rgba = readonly [number, number, number, number];

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'add';

export type SymmetryMode = 'off' | 'horizontal' | 'vertical' | 'quad';

/** Square brush edge length in pixels (1..64, integer). */
export type BrushSize = number;

export type PaintMode = 'paint' | 'erase';

export interface CompositeLayer {
  image: RgbaImage;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  visible: boolean;
}

export interface PaintOptions {
  /** Frame band (for animated sheets) or the full image. All writes and the
   * symmetry mirror axes are clipped to this rectangle. */
  area: Rect;
  size: BrushSize;
  color: Rgba;
  mode: PaintMode;
  symmetry: SymmetryMode;
}
