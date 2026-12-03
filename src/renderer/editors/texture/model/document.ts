import type { BlendMode, Rect, RgbaImage } from '../core/types';
import {
  cloneImage,
  copyRegion,
  createImage,
  unionRect,
} from '../core/pixels';
import type { AnimationState } from '../core/animation';
import {
  computeFrameLayout,
  frameBand,
  frameCountOf,
  normalizeSequence,
} from '../core/animation';

/**
 * Document model for the pixel editor. Layers hold full-sheet RGBA data (all
 * animation frames stacked vertically); each layer also caches an offscreen
 * canvas so the composite can be drawn with native blend modes.
 */

export interface EditorLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  image: RgbaImage;
  canvas: HTMLCanvasElement;
  canvasCtx: CanvasRenderingContext2D;
  /** Pixels changed since the offscreen canvas was last synced. */
  dirtyRect: Rect | null;
  thumbVersion: number;
}

export interface TextureDoc {
  path: string;
  width: number;
  height: number;
  frameHeight: number;
  frameIndex: number;
  layers: EditorLayer[];
  activeLayerId: string;
  animation: AnimationState | null;
  dirty: boolean;
  composite: HTMLCanvasElement;
  compositeCtx: CanvasRenderingContext2D;
  /** Region that must be recomposited; null + compositeFull=false means clean. */
  compositeDirty: Rect | null;
  compositeFull: boolean;
}

export const BLEND_MODES: Array<{ id: BlendMode; label: string }> = [
  { id: 'normal', label: '正常' },
  { id: 'multiply', label: '正片叠底' },
  { id: 'screen', label: '滤色' },
  { id: 'overlay', label: '叠加' },
  { id: 'add', label: '相加' },
];

export function blendToCompositeOperation(blend: BlendMode): GlobalCompositeOperation {
  switch (blend) {
    case 'multiply':
      return 'multiply';
    case 'screen':
      return 'screen';
    case 'overlay':
      return 'overlay';
    case 'add':
      return 'lighter';
    default:
      return 'source-over';
  }
}

let layerCounter = 1;

export function nextLayerId(): string {
  layerCounter += 1;
  return `layer-${Date.now().toString(36)}-${layerCounter}`;
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width));
  canvas.height = Math.max(1, Math.floor(height));
  return canvas;
}

function canvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
  return ctx;
}

export function imageFromCanvas(canvas: HTMLCanvasElement): RgbaImage {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法读取贴图像素');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: data.data };
}

export function createLayer(name: string, image: RgbaImage): EditorLayer {
  const canvas = createCanvas(image.width, image.height);
  const canvasCtx = canvasContext(canvas);
  const layer: EditorLayer = {
    id: nextLayerId(),
    name,
    visible: true,
    opacity: 1,
    blend: 'normal',
    image,
    canvas,
    canvasCtx,
    dirtyRect: null,
    thumbVersion: 0,
  };
  resetLayerCanvas(layer);
  return layer;
}

/** Resizes the cached canvas and uploads the full image. */
export function resetLayerCanvas(layer: EditorLayer): void {
  if (layer.canvas.width !== layer.image.width || layer.canvas.height !== layer.image.height) {
    layer.canvas.width = layer.image.width;
    layer.canvas.height = layer.image.height;
    layer.canvasCtx = canvasContext(layer.canvas);
  }
  const imageData = layer.canvasCtx.createImageData(layer.image.width, layer.image.height);
  imageData.data.set(layer.image.data);
  layer.canvasCtx.putImageData(imageData, 0, 0);
  layer.dirtyRect = null;
}

export function syncLayerCanvas(layer: EditorLayer): void {
  const rect = layer.dirtyRect;
  if (!rect) return;
  layer.dirtyRect = null;
  const width = Math.max(0, Math.min(rect.w, layer.image.width - rect.x));
  const height = Math.max(0, Math.min(rect.h, layer.image.height - rect.y));
  if (width <= 0 || height <= 0) return;
  const data = copyRegion(layer.image, { x: rect.x, y: rect.y, w: width, h: height });
  const imageData = layer.canvasCtx.createImageData(width, height);
  imageData.data.set(data);
  layer.canvasCtx.putImageData(imageData, rect.x, rect.y);
}

export function markLayerPixels(layer: EditorLayer, rect: Rect): void {
  layer.dirtyRect = unionRect(layer.dirtyRect, rect);
  layer.thumbVersion += 1;
}

export function captureDoc(doc: TextureDoc): DocSnapshot {
  return {
    width: doc.width,
    height: doc.height,
    frameHeight: doc.frameHeight,
    frameIndex: doc.frameIndex,
    activeLayerId: doc.activeLayerId,
    animation: doc.animation
      ? {
          ...doc.animation,
          order: [...doc.animation.order],
          times: [...doc.animation.times],
          playing: false,
        }
      : null,
    layers: doc.layers.map((layer) => ({
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      opacity: layer.opacity,
      blend: layer.blend,
      image: cloneImage(layer.image),
    })),
  };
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
  animation: AnimationState | null;
  layers: LayerSnapshot[];
}

export function docSnapshotBytes(snapshot: DocSnapshot): number {
  return snapshot.layers.reduce((sum, layer) => sum + layer.image.data.byteLength, 0);
}

/** Restores a snapshot into the existing document object (identity kept). */
export function restoreDoc(doc: TextureDoc, snapshot: DocSnapshot): void {
  doc.width = snapshot.width;
  doc.height = snapshot.height;
  doc.frameHeight = snapshot.frameHeight;
  doc.frameIndex = snapshot.frameIndex;
  doc.activeLayerId = snapshot.activeLayerId;
  doc.animation = snapshot.animation
    ? {
        ...snapshot.animation,
        order: [...snapshot.animation.order],
        times: [...snapshot.animation.times],
        playing: false,
      }
    : null;
  doc.layers = snapshot.layers.map((item) => {
    const layer = createLayer(item.name, cloneImage(item.image));
    layer.id = item.id;
    layer.visible = item.visible;
    layer.opacity = item.opacity;
    layer.blend = item.blend;
    return layer;
  });
  doc.composite = createCanvas(doc.width, doc.height);
  doc.compositeCtx = canvasContext(doc.composite);
  doc.compositeDirty = null;
  doc.compositeFull = true;
}

export function createDocument(
  path: string,
  image: RgbaImage,
  animation: AnimationState | null,
  frameHeightOverride?: number,
): TextureDoc {
  const layout = animation
    ? computeFrameLayout(image.width, image.height, {
        frameWidth: animation.frameWidth,
        frameHeight: frameHeightOverride ?? animation.frameHeight,
      })
    : { frameHeight: image.height, frameCount: 1 };
  const frameCount = animation
    ? Math.max(1, Math.round(image.height / layout.frameHeight))
    : 1;
  const normalized = animation
    ? normalizeSequence(animation.order, animation.times, frameCount, animation.frametime)
    : null;
  const composite = createCanvas(image.width, image.height);
  const layer = createLayer('图层 1', image);
  return {
    path,
    width: image.width,
    height: image.height,
    frameHeight: layout.frameHeight,
    frameIndex: 0,
    layers: [layer],
    activeLayerId: layer.id,
    animation: animation
      ? {
          ...animation,
          order: normalized!.order,
          times: normalized!.times,
          playing: false,
        }
      : null,
    dirty: false,
    composite,
    compositeCtx: canvasContext(composite),
    compositeDirty: null,
    compositeFull: true,
  };
}

export function cloneDocument(doc: TextureDoc): TextureDoc {
  const base = createDocument(
    doc.path,
    cloneImage(doc.layers[0].image),
    doc.animation ? { ...doc.animation, playing: false } : null,
    doc.frameHeight,
  );
  restoreDoc(base, captureDoc(doc));
  base.dirty = doc.dirty;
  base.frameIndex = doc.frameIndex;
  return base;
}

export function docFrameCount(doc: TextureDoc): number {
  return frameCountOf(doc.height, doc.frameHeight);
}

export function activeFrameBounds(doc: TextureDoc): Rect {
  return frameBand(doc.width, doc.height, doc.frameHeight, doc.frameIndex);
}

export function activeLayer(doc: TextureDoc): EditorLayer | null {
  return doc.layers.find((layer) => layer.id === doc.activeLayerId) ?? doc.layers[0] ?? null;
}

/** Marks a rectangle for recompositing (pixel edits). */
export function markCompositeRect(doc: TextureDoc, rect: Rect): void {
  doc.compositeDirty = unionRect(doc.compositeDirty, rect);
}

export function invalidateComposite(doc: TextureDoc): void {
  doc.compositeDirty = null;
  doc.compositeFull = true;
}

/** Recomposites the document canvas, reusing the dirty rectangle when possible. */
export function redrawComposite(doc: TextureDoc): void {
  if (!doc.compositeFull && !doc.compositeDirty) return;
  for (const layer of doc.layers) syncLayerCanvas(layer);
  const ctx = doc.compositeCtx;
  const clip = doc.compositeFull ? null : doc.compositeDirty;
  const full = clip === null;
  doc.compositeFull = false;
  doc.compositeDirty = null;

  ctx.save();
  if (!full) {
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    ctx.clearRect(clip.x, clip.y, clip.w, clip.h);
  } else {
    ctx.clearRect(0, 0, doc.width, doc.height);
  }
  for (const layer of doc.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
    ctx.globalCompositeOperation = blendToCompositeOperation(layer.blend);
    ctx.drawImage(layer.canvas, 0, 0);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}

/** Flattens visible layers into a new canvas (used for export). */
export function renderSheet(doc: TextureDoc): HTMLCanvasElement {
  for (const layer of doc.layers) syncLayerCanvas(layer);
  const canvas = createCanvas(doc.width, doc.height);
  const ctx = canvasContext(canvas);
  for (const layer of doc.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
    ctx.globalCompositeOperation = blendToCompositeOperation(layer.blend);
    ctx.drawImage(layer.canvas, 0, 0);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  return canvas;
}

/** Reads one composited pixel (frame-relative y is handled by the caller). */
export function compositePixel(doc: TextureDoc, x: number, y: number): [number, number, number, number] | null {
  if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return null;
  const data = doc.compositeCtx.getImageData(x, y, 1, 1).data;
  return [data[0], data[1], data[2], data[3]];
}

/** Replaces a layer's pixels and resets its caches. */
export function replaceLayerImage(layer: EditorLayer, image: RgbaImage): void {
  layer.image = image;
  resetLayerCanvas(layer);
}

/** Empty layer sized to the document. */
export function createEmptyLayer(doc: TextureDoc, name: string): EditorLayer {
  return createLayer(name, createImage(doc.width, doc.height));
}

/** Sets the document size and recreates the composite canvas. */
export function setDocumentSize(doc: TextureDoc, width: number, height: number, frameHeight: number): void {
  doc.width = Math.max(1, Math.round(width));
  doc.height = Math.max(1, Math.round(height));
  doc.frameHeight = Math.max(1, Math.round(frameHeight));
  doc.composite = createCanvas(doc.width, doc.height);
  doc.compositeCtx = canvasContext(doc.composite);
  doc.compositeDirty = null;
  doc.compositeFull = true;
  doc.frameIndex = Math.min(doc.frameIndex, docFrameCount(doc) - 1);
}
