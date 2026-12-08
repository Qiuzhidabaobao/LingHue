import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { openPromise, type Entry } from 'yauzl';
import { MAX_ARCHIVE_BYTES } from './zip';

export interface ArchiveEntry {
  path: string;
  data: Uint8Array;
  position: number;
  total: number;
}

/** Reads the central directory first, then streams one entry at a time via Node's async zlib. */
export async function* readZipFile(
  file: string,
  skip?: (name: string) => boolean,
): AsyncGenerator<ArchiveEntry> {
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('请选择 ZIP 或 JAR 文件');
  if (stat.size > MAX_ARCHIVE_BYTES) throw new Error('压缩包超过 500 MB');
  const zip = await openPromise(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true });
  try {
    if (zip.fileSize > MAX_ARCHIVE_BYTES) throw new Error('压缩包超过 500 MB');
    if (!zip.entryCount) throw new Error('所选压缩包为空（没有任何文件）');
    const entries: Entry[] = [];
    let totalBytes = 0;
    for await (const entry of zip.eachEntry()) {
      totalBytes += entry.uncompressedSize;
      if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error('压缩包解开后超过 500 MB');
      const unixType = (entry.externalFileAttributes >>> 16) & 0o170000;
      if ((entry.versionMadeBy >>> 8) === 3 && unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000) {
        throw new Error('材质包安全检查已阻止操作：压缩包包含链接或特殊文件（' + JSON.stringify(entry.fileName) + '）');
      }
      if (!entry.fileName.endsWith('/') && !skip?.(entry.fileName)) entries.push(entry);
    }

    for (const [index, entry] of entries.entries()) {
      const stream = await zip.openReadStreamPromise(entry);
      const data = Buffer.allocUnsafe(entry.uncompressedSize);
      let offset = 0;
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        if (offset + chunk.length > data.byteLength) throw new Error('压缩包条目实际大小超过声明值');
        offset += chunk.copy(data, offset);
      }
      if (offset !== data.length) throw new Error('压缩包条目实际大小与声明值不符');
      yield { path: entry.fileName, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), position: index + 1, total: entries.length };
    }
  } finally {
    const closed = once(zip, 'close');
    zip.close();
    await closed;
  }
}
