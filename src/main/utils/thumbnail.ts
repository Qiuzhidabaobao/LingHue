import path from 'node:path';
import { nativeImage } from 'electron';

/**
 * Builds a 128×128 data-URL thumbnail from `<dir>/pack.png`.
 *
 * Main-process only (uses `nativeImage`). Returns null when the pack has no
 * icon or the file cannot be decoded, so callers can fall back to a placeholder.
 */
export function packThumbnail(dir: string): string | null {
  try {
    if (!dir) return null;
    const image = nativeImage.createFromPath(path.join(dir, 'pack.png'));
    if (image.isEmpty()) return null;
    return image.resize({ width: 128, height: 128, quality: 'good' }).toDataURL();
  } catch (err) {
    console.warn('[thumbnail] 无法读取 pack.png：', err);
    return null;
  }
}
