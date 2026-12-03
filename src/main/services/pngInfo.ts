import { promises as fs } from 'node:fs';

// Minimal PNG header reader used by export validation (§4.8). Only the IHDR
// chunk is read — no decoding and no pixel data, so validation stays cheap.
//
// Limitation: only PNG is understood. A `.png` that is not actually a PNG is
// reported as "size unknown" by the export engine instead of failing the export.

export interface PngSize {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR_TYPE = [0x49, 0x48, 0x44, 0x52];

function hasSignature(data: Uint8Array): boolean {
  if (data.length < 24) return false;
  return PNG_SIGNATURE.every((byte, index) => data[index] === byte);
}

function readUint32(data: Uint8Array, offset: number): number {
  return (
    ((data[offset] ?? 0) << 24) |
    ((data[offset + 1] ?? 0) << 16) |
    ((data[offset + 2] ?? 0) << 8) |
    (data[offset + 3] ?? 0)
  ) >>> 0;
}

/** Returns the IHDR dimensions, or null when the bytes are not a PNG header. */
export function readPngSize(data: Uint8Array): PngSize | null {
  if (!hasSignature(data)) return null;
  if (!IHDR_TYPE.every((byte, index) => data[12 + index] === byte)) return null;
  const width = readUint32(data, 16);
  const height = readUint32(data, 20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/** Reads only the first 24 bytes of a file. Returns null on any read error. */
export async function readPngSizeFromFile(filePath: string): Promise<PngSize | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(filePath, 'r');
    const buffer = Buffer.alloc(24);
    const { bytesRead } = await handle.read(buffer, 0, 24, 0);
    if (bytesRead < 24) return null;
    return readPngSize(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function isPowerOfTwo(value: number): boolean {
  return Number.isInteger(value) && value > 0 && Number.isInteger(Math.log2(value));
}
