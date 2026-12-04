import { promises as fs } from 'node:fs';
import path from 'node:path';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafePathError';
  }
}

/**
 * Validates a canonical pack-relative path and returns it normalized to POSIX
 * separators. Throws for absolute paths, traversal, control characters and
 * Windows-reserved device names so nothing can escape the project work dir.
 */
export function assertSafeRelativePath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) throw new UnsafePathError('路径为空');
  if (input.length > 1024) throw new UnsafePathError('路径过长');
  const normalized = input.replace(/\\/g, '/');
  if (normalized.startsWith('/')) throw new UnsafePathError(`非法绝对路径: ${input}`);
  if (/^[a-zA-Z]:/.test(normalized)) throw new UnsafePathError(`非法盘符路径: ${input}`);
  if (/[\u0000-\u001f]/.test(normalized)) throw new UnsafePathError(`路径包含控制字符: ${input}`);
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new UnsafePathError(`非法路径片段: ${input}`);
    }
    if (WINDOWS_RESERVED.test(segment)) throw new UnsafePathError(`保留文件名: ${input}`);
    if (/[<>:"|?*]/.test(segment)) throw new UnsafePathError(`路径包含非法字符: ${input}`);
    if (segment !== segment.trim()) throw new UnsafePathError(`路径首尾含空格: ${input}`);
  }
  return segments.join('/');
}

/** Joins a validated relative path onto a root directory and re-checks containment. */
export function resolveWithin(root: string, relative: string): string {
  const safe = assertSafeRelativePath(relative);
  const resolved = path.resolve(root, ...safe.split('/'));
  const rootResolved = path.resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    throw new UnsafePathError(`路径逃逸: ${relative}`);
  }
  return resolved;
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/** Writes a file atomically: temp file in the same directory, then rename. */
export async function writeFileAtomic(
  target: string,
  data: Uint8Array | string,
): Promise<void> {
  const dir = path.dirname(target);
  await ensureDir(dir);
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(tmp, data);
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows can transiently lock the destination (antivirus, indexing).
      if (attempt < 5 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
        continue;
      }
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }
}

export async function removeDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** Recursively lists files under root as POSIX relative paths. */
export async function walkFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel);
      else if (entry.isFile()) result.push(rel);
    }
  }
  await walk(root, '');
  return result.sort();
}

/**
 * Recursively lists directories under root as POSIX relative paths.
 *
 * Hidden directories (`.linghue`, `.git`, …) are skipped: they are application
 * metadata and must never appear in the project tree.
 */
export async function walkDirectories(root: string): Promise<string[]> {
  const result: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      result.push(rel);
      await walk(path.join(dir, entry.name), rel);
    }
  }
  await walk(root, '');
  return result.sort((a, b) => a.localeCompare(b));
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
