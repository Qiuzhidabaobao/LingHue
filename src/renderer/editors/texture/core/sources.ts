import { deflateSync, inflateSync } from 'fflate';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex } from '@noble/hashes/utils';
import type { DocSnapshot } from './types';

export interface SourceBase {
  png: string;
  meta: string | null;
}

const LIMIT = 256 * 1024 * 1024;
const HEADER_LIMIT = 2 * 1024 * 1024;
export const fingerprint = (bytes: Uint8Array): string => bytesToHex(blake3(bytes));

/** Versioned JSON header, followed by independently compressed RGBA layer buffers. */
export function encodeSource(snapshot: DocSnapshot, base: SourceBase): Uint8Array {
  const { layers, ...document } = snapshot;
  if (snapshot.width > 32767 || snapshot.height > 32767 || layers.length > 4096) throw new Error('贴图原稿尺寸或图层数超限。');
  if (snapshot.width * snapshot.height * layers.length * 4 > LIMIT) throw new Error('分层原稿超过 256 MB，请减少图层或尺寸。');
  const blocks = layers.map(({ image }) => deflateSync(new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength), { level: 1 }));
  const info = {
    base: { png: base.png, meta: base.meta }, ...document,
    layers: layers.map(({ image, ...props }, index) => ({ ...props, bytes: blocks[index].length })),
  };
  const header = new TextEncoder().encode(JSON.stringify(info));
  if (header.length > HEADER_LIMIT) throw new Error('分层原稿配置过大。');
  const bytes = new Uint8Array(8 + header.length + blocks.reduce((sum, data) => sum + data.length, 0));
  bytes.set([76, 72, 83, 49]);
  new DataView(bytes.buffer).setUint32(4, header.length, true);
  bytes.set(header, 8);
  let offset = 8 + header.length;
  for (const block of blocks) {
    bytes.set(block, offset);
    offset += block.length;
  }
  return bytes;
}

export function decodeSource(bytes: Uint8Array): { base: SourceBase; snapshot: DocSnapshot } {
  const error = new Error('贴图原稿损坏或版本不支持。');
  if (bytes.length < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== 'LHS1') throw error;
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(4, true);
  if (size > HEADER_LIMIT || size + 8 > bytes.length) throw error;
  let offset = 8 + size;
  const data = JSON.parse(new TextDecoder().decode(bytes.subarray(8, offset)));
  const { base, layers, width, height, frameHeight, frameIndex, activeLayerId, animation } = data;
  const integer = (v: number) => Number.isSafeInteger(v) && v > 0;
  if (!base || typeof base.png !== 'string' || (base.meta !== null && typeof base.meta !== 'string') ||
      !Array.isArray(layers) || !layers.length || layers.length > 4096 ||
      ![width, height, frameHeight].every(integer) || width > 32767 || height > 32767 ||
      height % frameHeight !== 0 || !Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= height / frameHeight ||
      width * height * layers.length * 4 > LIMIT) throw error;
  if (animation !== null && (!animation || !integer(animation.frametime) || !Array.isArray(animation.order) ||
      !Array.isArray(animation.times) || !animation.times.every(integer) || animation.times.length !== animation.order.length ||
      !animation.order.length || !animation.order.every((i: number) => Number.isInteger(i) && i >= 0 && i < height / frameHeight))) throw error;
  const seen = new Set<string>();
  const decoded = layers.map(layer => {
    const { bytes: count, id, blend, opacity, name, visible } = layer;
    if (!integer(count) || offset + count > bytes.length || typeof id !== 'string' || seen.has(id) ||
        typeof visible !== 'boolean' || typeof name !== 'string' || !Number.isFinite(opacity) || opacity < 0 || opacity > 1 ||
        !['normal','screen','multiply','overlay','add'].includes(blend)) throw error;
    seen.add(id);
    const length = width * height * 4;
    const raw = inflateSync(bytes.subarray(offset, offset + count), { out: new Uint8Array(length + 1) });
    if (raw.length !== length) throw error;
    offset += count;
    return { id, name, visible, opacity, blend, image: { width, height, data: new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.length) } };
  });
  if (offset !== bytes.length || !seen.has(activeLayerId)) throw error;
  return { base, snapshot: { width, height, frameHeight, frameIndex, activeLayerId, animation, layers: decoded } };
}
