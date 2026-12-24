import type { AnimationState } from './animation';
import type { RgbaImage } from './types';
import { checkSheet } from './frameTools';

/** Per-frame palette preserves pixel art exactly up to 255 opaque colours. */
function quantize(pixels: Uint8ClampedArray) {
  const indices = new Uint8Array(pixels.length / 4);
  const palette = new Uint8Array(256 * 3);
  const map = new Map<number, number>();
  for (let p = 0; p < indices.length; p++) {
    const i = p * 4;
    if (pixels[i + 3] < 128) continue;
    const rgb = pixels[i] << 16 | pixels[i + 1] << 8 | pixels[i + 2];
    let index = map.get(rgb);
    if (index === undefined) {
      if (map.size >= 255) break;
      index = map.size + 1;
      map.set(rgb, index);
      palette.set(pixels.subarray(i, i + 3), index * 3);
    }
    indices[p] = index;
  }
  if (map.size === 255) {
    // If a colour was not indexed, switch to a bounded 6×7×6 palette for this frame.
    for (let p = 0; p < indices.length; p++) {
      if (indices[p] || pixels[4 * p + 3] < 128) continue;
      for (let n = 0; n < indices.length; n++) {
        const i = n * 4;
        if (pixels[i + 3] < 128) continue;
        const r = Math.round(pixels[i] * 5 / 255);
        const g = Math.round(pixels[i + 1] * 6 / 255);
        const b = Math.round(pixels[i + 2] * 5 / 255);
        const index = 1 + (r * 7 + g) * 6 + b;
        indices[n] = index;
        palette.set([r * 51, Math.round(g * 255 / 6), b * 51], index * 3);
      }
      break;
    }
  }
  return { indices, palette };
}

/** GIF LZW with a fixed 9-bit code width. Clear before the tenth bit is needed. */
function lzw(indices: Uint8Array) {
  const data = new Uint8Array(Math.ceil((indices.length * 1.01 + 4) * 9 / 8));
  let position = 0;
  let buffer = 0;
  let bits = 0;
  const write = (code: number) => {
    buffer |= code << bits;
    bits += 9;
    while (bits >= 8) {
      data[position++] = buffer & 255;
      buffer >>>= 8;
      bits -= 8;
    }
  };
  const entries = new Map<number, number>();
  write(256);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const key = (prefix << 8) | indices[i];
    const code = entries.get(key);
    if (code !== undefined) {
      prefix = code;
    } else {
      write(prefix);
      if (entries.size < 250) entries.set(key, entries.size + 258);
      else {
        write(256);
        entries.clear();
      }
      prefix = indices[i];
    }
  }
  write(prefix);
  write(257);
  if (bits) data[position++] = buffer;
  return data.subarray(0, position);
}

export function encodeGif(sheet: RgbaImage, frameHeight: number, animation: AnimationState): Uint8Array {
  const width = sheet.width;
  checkSheet(width, frameHeight, animation.order.length);
  const parts: Uint8Array[] = [];
  const emit = (...bytes: number[]) => parts.push(Uint8Array.from(bytes));
  parts.push(new TextEncoder().encode('GIF89a'));
  emit(width, width >> 8, frameHeight, frameHeight >> 8, 0x70, 0, 0, 0x21, 0xff, 11);
  parts.push(new TextEncoder().encode('NETSCAPE2.0'));
  emit(3, 1, 0, 0, 0);
  const size = width * frameHeight * 4;
  animation.order.forEach((index, step) => {
    if (!Number.isInteger(index) || index < 0 || (index + 1) * size > sheet.data.length) throw new Error('动画帧超出画布。');
    const delay = Math.min(65535, Math.max(1, Math.round((animation.times[step] ?? animation.frametime) * 5)));
    const { indices, palette } = quantize(sheet.data.subarray(size * index, size * (index + 1)));
    emit(0x21, 0xf9, 4, 9, delay, delay >> 8, 0, 0, 0x2c, 0, 0, 0, 0, width, width >> 8, frameHeight, frameHeight >> 8, 0x87);
    parts.push(palette);
    emit(8);
    const values = lzw(indices);
    for (let i = 0; i < values.length; i += 255) {
      const block = values.subarray(i, i + 255);
      emit(block.length);
      parts.push(block);
    }
    emit(0);
  });
  emit(0x3b);
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let start = 0;
  for (const part of parts) {
    result.set(part, start);
    start += part.length;
  }
  return result;
}
