import { unzipSync, zipSync } from 'fflate';
import { strFromU8, strToU8 } from 'fflate';

export interface ZipEntry {
  path: string;
  data: Uint8Array;
}

const ALREADY_COMPRESSED = /\.(png|jpg|jpeg|ogg|zip|jar|gz)$/i;

function levelFor(path: string): 0 | 6 {
  return ALREADY_COMPRESSED.test(path) ? 0 : 6;
}

/** Packs entries into a ZIP archive. */
export function packZip(entries: Iterable<ZipEntry>): Uint8Array {
  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  for (const entry of entries) {
    if (entry.path.endsWith('/')) continue;
    files[entry.path] = [entry.data, { level: levelFor(entry.path) }];
  }
  return zipSync(files, { level: 6 });
}

export function packZipRecord(files: Record<string, Uint8Array>): Uint8Array {
  return packZip(Object.entries(files).map(([path, data]) => ({ path, data })));
}

/** Unpacks every regular file in a ZIP archive (skips directories). */
export function unpackZip(data: Uint8Array): Map<string, Uint8Array> {
  const raw = unzipSync(data);
  const result = new Map<string, Uint8Array>();
  for (const [entryPath, content] of Object.entries(raw)) {
    if (entryPath.endsWith('/')) continue;
    result.set(entryPath.replace(/\\/g, '/'), content);
  }
  return result;
}

export function readJsonFromZip<T>(files: Map<string, Uint8Array>, entryPath: string): T | null {
  const data = files.get(entryPath);
  if (!data) return null;
  try {
    return JSON.parse(strFromU8(data)) as T;
  } catch {
    return null;
  }
}

export function jsonToBytes(value: unknown, pretty = true): Uint8Array {
  return strToU8(JSON.stringify(value, null, pretty ? 2 : 0));
}
