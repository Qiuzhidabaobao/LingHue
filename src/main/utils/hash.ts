import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex } from '@noble/hashes/utils';
import { promises as fs } from 'node:fs';

export function hashBytes(data: Uint8Array): string {
  return bytesToHex(blake3(data));
}

export async function hashFile(filePath: string): Promise<string> {
  const data = await fs.readFile(filePath);
  return hashBytes(data);
}

/** Short hash used for human-facing ids (never for content addressing). */
export function shortHash(hash: string, length = 8): string {
  return hash.slice(0, length);
}
