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

/**
 * Square alpha mask stamped by a shaped brush. `alpha` is row-major with
 * length `size * size`; 0 = untouched, 255 = fully covered. Partial values
 * (soft edges) are composited against the existing pixel.
 */
export interface BrushMask {
  size: number;
  alpha: Uint8Array;
}

/**
 * Document-sized selection mask. `data` is row-major with length
 * `width * height`; 255 = inside the selection, 0 = outside. Painting and
 * filling only touch cells that are inside the mask.
 */
export interface SelectionMask {
  width: number;
  height: number;
  data: Uint8Array;
}

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'add';

export type SymmetryMode = 'off' | 'horizontal' | 'vertical' | 'quad';

/** Square brush edge length in pixels (1..64 currently, hard cap higher). */
export type BrushSize = number;

export type PaintMode = 'paint' | 'erase';

export interface CompositeLayer {
  image: RgbaImage;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  visible: boolean;
}

export interface LayerSnapshot {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  image: RgbaImage;
}

export interface DocSnapshot {
  width: number;
  height: number;
  frameHeight: number;
  frameIndex: number;
  activeLayerId: string;
  animation: import('./animation').AnimationState | null;
  layers: LayerSnapshot[];
}

export interface PaintOptions {
  /** Wrap after line interpolation and before selection clipping. */
  wrap?: { x: boolean; y: boolean };
  /** Frame band (for animated sheets) or the full image. All writes and the
   * symmetry mirror axes are clipped to this rectangle. */
  area: Rect;
  size: BrushSize;
  color: Rgba;
  mode: PaintMode;
  symmetry: SymmetryMode;
  /** Optional shaped brush; absent = the historical N×N square stamp. */
  brush?: BrushMask | null;
  /** Optional selection clip; absent = no selection (paint everywhere). */
  clip?: SelectionMask | null;
}
