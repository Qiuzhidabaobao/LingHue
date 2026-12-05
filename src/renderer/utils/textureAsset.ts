// Texture-file helpers shared by the model sidebar (delete / drop) and the
// texture editor (paste). They work on project-relative paths and use the
// renderer's existing PNG decoders.

import type { FileEntry } from '@shared/types';
import { api, toBytes } from '../api';
import { decodePng } from './image';
import { loadProjectTexture } from './texture';
import type { RgbaImage } from '../editors/texture/core/types';

export interface TextureContentInfo {
  path: string;
  width: number;
  height: number;
  /** True when at least one pixel has non-zero alpha. */
  hasContent: boolean;
}

/** Converts an ImageBitmap into the editor's plain RGBA image shape. */
export async function bitmapToRgbaImage(bitmap: ImageBitmap): Promise<RgbaImage> {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建画布');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return { width: canvas.width, height: canvas.height, data };
}

/** Decodes a PNG byte array into the editor image shape. */
export async function bytesToRgbaImage(bytes: Uint8Array): Promise<RgbaImage> {
  const bitmap = await decodePng(bytes);
  return bitmapToRgbaImage(bitmap);
}

/** Decodes a dragged OS file into the editor image shape. */
export async function fileToRgbaImage(file: File): Promise<RgbaImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return bytesToRgbaImage(bytes);
}

/** Reads a project texture and reports whether it has any visible pixel. */
export async function inspectProjectTexture(path: string): Promise<TextureContentInfo | null> {
  try {
    const texture = await loadProjectTexture(path);
    const ctx = texture.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const { data } = ctx.getImageData(0, 0, texture.width, texture.height);
    let hasContent = false;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] > 0) {
        hasContent = true;
        break;
      }
    }
    return { path, width: texture.width, height: texture.height, hasContent };
  } catch {
    return null;
  }
}

/** True when the project texture exists and every pixel is fully transparent. */
export async function isProjectTextureEmpty(path: string): Promise<boolean | null> {
  const info = await inspectProjectTexture(path);
  if (!info) return null;
  return !info.hasContent;
}

/** Reads a project PNG as raw RGBA (used by canvas paste). */
export async function readProjectTextureImage(path: string): Promise<RgbaImage> {
  const bytes = toBytes(await api.project.readFile(path));
  return bytesToRgbaImage(bytes);
}

/**
 * All project files that belong to one texture reference: the base PNG, the
 * same path inside version overlays, and their `.mcmeta` animation metadata.
 *
 * `relPath` is namespace-relative to the pack root (`assets/...`); overlay
 * files look like `1.21.2/assets/...`, so a suffix match is enough.
 */
export function textureVariantPaths(files: readonly FileEntry[], relPath: string): string[] {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return [];
  const wanted = [normalized, `${normalized}.mcmeta`];
  const result: string[] = [];
  for (const file of files) {
    const path = file.path.replace(/\\/g, '/');
    if (wanted.some((suffix) => path === suffix || path.endsWith(`/${suffix}`))) {
      result.push(file.path);
    }
  }
  return [...new Set(result)].sort((a, b) => a.localeCompare(b));
}

/** Removes every base/overlay/mcmeta variant of a texture; returns deleted paths. */
export async function deleteTextureVariants(
  files: readonly FileEntry[],
  relPath: string,
): Promise<string[]> {
  const variants = textureVariantPaths(files, relPath);
  for (const path of variants) {
    await api.project.deleteFile(path);
  }
  return variants;
}
