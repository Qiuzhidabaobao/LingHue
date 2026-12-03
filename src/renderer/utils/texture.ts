import { api, toBytes } from '../api';
import { encodePng } from './image';

export interface LoadedTexture {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

export async function loadProjectTexture(path: string): Promise<LoadedTexture> {
  const bytes = toBytes(await api.project.readFile(path));
  return decodeTextureBytes(bytes);
}

export async function loadReferenceTexture(path: string): Promise<LoadedTexture> {
  const bytes = toBytes(await api.reference.readFile(path));
  return decodeTextureBytes(bytes);
}

export async function decodeTextureBytes(bytes: Uint8Array): Promise<LoadedTexture> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { canvas, width: canvas.width, height: canvas.height };
}

/** Splits a vertically stacked animation strip into frame canvases. */
export function splitAnimationFrames(
  sheet: HTMLCanvasElement,
  frameCount: number,
  frameWidth?: number,
  frameHeight?: number,
): HTMLCanvasElement[] {
  const width = frameWidth ?? sheet.width;
  const height = frameHeight ?? (frameCount > 0 ? Math.round(sheet.height / frameCount) : sheet.height);
  const frames: HTMLCanvasElement[] = [];
  for (let i = 0; i < frameCount; i++) {
    const frame = document.createElement('canvas');
    frame.width = width;
    frame.height = height;
    const ctx = frame.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sheet, 0, i * height, width, height, 0, 0, width, height);
    frames.push(frame);
  }
  return frames;
}

export function nearestResize(source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  const target = document.createElement('canvas');
  target.width = width;
  target.height = height;
  const ctx = target.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, 0, 0, width, height);
  return target;
}

export async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return encodePng(canvas);
}

export function cloneCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  copy.getContext('2d')!.drawImage(source, 0, 0);
  return copy;
}

/** Parses a validated hex colour (`#rgb` / `#rrggbb`) into RGBA. */
export function parseHexColor(hex: string, alpha = 255): [number, number, number, number] {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) clean = clean.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return [255, 0, 255, alpha];
  const int = Number.parseInt(clean, 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255, alpha];
}

export function colorToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Reads the dominant colours of a texture for the palette panel (§4.3). */
export function extractPalette(canvas: HTMLCanvasElement, max = 32): string[] {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const counts = new Map<string, number>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 8) continue;
    const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([key]) => {
      const [r, g, b] = key.split(',').map(Number);
      return colorToHex(r, g, b);
    });
}
