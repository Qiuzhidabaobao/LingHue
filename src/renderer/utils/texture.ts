import { decodePng } from './image';
import { api, toBytes } from '../api';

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

async function decodeTextureBytes(bytes: Uint8Array): Promise<LoadedTexture> {
  const bitmap = await decodePng(bytes);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { canvas, width: canvas.width, height: canvas.height };
}
