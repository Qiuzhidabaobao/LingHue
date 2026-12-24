import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex } from '@noble/hashes/utils';
import type { FileEntry } from '@shared/types';
import { hashBytes } from '../utils/hash';
import { assertSafeRelativePath } from '../utils/fsx';
import { assertPackFile, reportUnexpectedPackFiles, resolvePackFile, type PackSecurityWarning } from './packSecurity';

export interface ProjectIndex {
  files: Map<string, FileEntry>;
  stamps: Map<string, string>;
  directories: string[];
}
export interface IndexCheckResult {
  changed: boolean;
  cancelled: boolean;
  scanned: number;
  hashed: number;
  reused: number;
}
export const emptyCheck = (): IndexCheckResult => ({ changed: false, cancelled: false, scanned: 0, hashed: 0, reused: 0 });

const CACHE = '.linghue/file-index.v1.json';
const MAX_CACHE_SIZE = 64 * 1024 * 1024;
const receipt = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const sessionPins = new Map<string, string>();
let pinDirectory: string | undefined;

export function setIndexCacheDirectory(directory?: string) {
  if (directory && !path.isAbsolute(directory)) throw Error('索引验证目录必须使用绝对路径');
  pinDirectory = directory && path.resolve(directory);
  sessionPins.clear();
}

function fail(name: string): never {
  throw Error('材质包安全检查已阻止操作：不允许符号链接、目录联接或特殊文件（' + name + '）');
}

async function identity(root: string): Promise<string> {
  const st = await fs.lstat(root, { bigint:true });
  if (!st.isDirectory() || st.isSymbolicLink()) fail(root);
  return hashBytes(Buffer.from([root, st.dev, st.ino, st.birthtimeNs].join('\0')));
}

// Never trust an index shipped inside a third-party pack. The receipt is held
// outside the pack in the app profile, or only in memory for standalone stores.
async function readPin(key: string): Promise<string | undefined> {
  if (!pinDirectory) return sessionPins.get(key);
  const stat = await fs.lstat(pinDirectory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return;
  const file = await resolvePackFile(pinDirectory, key);
  if ((await fs.lstat(file)).size !== 64) return;
  return fs.readFile(file, 'utf8');
}

export async function loadIndex(root: string): Promise<ProjectIndex | null> {
  const key = await identity(root);
  const file = await resolvePackFile(root, CACHE);
  try {
    const digest = await readPin(key);
    if (!digest) return null;
    const info = await fs.lstat(file);
    if (!info.isFile() || info.size > MAX_CACHE_SIZE) return null;
    const bytes = await fs.readFile(file);
    if (receipt(bytes) !== digest) return null;
    const data = JSON.parse(bytes.toString('utf8'));
    if (data.version !== 1 || data.key !== key || !Array.isArray(data.files) || !Array.isArray(data.directories)) return null;
    const files = new Map<string, FileEntry>();
    const stamps = new Map<string, string>();
    for (const [name, size, hash, stamp] of data.files) {
      if (typeof name !== 'string' || name.startsWith('.') || name.includes('\\') || files.has(name) ||
          !Number.isSafeInteger(size) || size < 0 || !/^[0-9a-f]{64}$/.test(hash) || typeof stamp !== 'string') return null;
      assertPackFile(name);
      files.set(name, { path: name, size, hash });
      if (stamp) stamps.set(name, stamp);
    }
    for (const name of data.directories) {
      if (typeof name !== 'string' || name.startsWith('.') || assertSafeRelativePath(name) !== name) return null;
    }
    return { files, stamps, directories: data.directories };
  } catch { return null; }
}

async function writeCacheFile(file: string, bytes: Uint8Array | string, live: () => boolean) {
  const tmp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx' });
    if (live()) await fs.rename(tmp, file);
  } finally {
    await fs.unlink(tmp).catch(() => undefined);
  }
}

export async function persistIndex(root: string, data: ProjectIndex, live: () => boolean) {
  if (!live()) return;
  const key = await identity(root);
  const file = await resolvePackFile(root, CACHE);
  if (!live()) return;
  const rows = [];
  for (const f of data.files.values()) {
    rows.push([f.path, f.size, f.hash, data.stamps.get(f.path) ?? '']);
    if (rows.length % 4096 === 0) {
      await yieldToLoop();
      if (!live()) return;
    }
  }
  const bytes = Buffer.from(JSON.stringify({ version: 1, key, files: rows, directories: data.directories }));
  if (bytes.length > MAX_CACHE_SIZE || !live()) return;
  const digest = receipt(bytes);
  await writeCacheFile(file, bytes, live);
  if (!live()) return;
  if (!pinDirectory) {
    if (sessionPins.size >= 128) sessionPins.delete(sessionPins.keys().next().value!);
    sessionPins.set(key, digest);
    return;
  }
  await fs.mkdir(pinDirectory, { recursive: true });
  const stat = await fs.lstat(pinDirectory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return;
  await writeCacheFile(await resolvePackFile(pinDirectory, key), digest, live);
}

function stamp(st: BigIntStats): string {
  return [st.size, st.mtimeNs, st.ctimeNs, st.dev, st.ino, st.birthtimeNs].join(':');
}

export async function writtenStamp(absolute: string, size: number): Promise<string> {
  try {
    const st = await fs.lstat(absolute, { bigint: true });
    if (st.isFile() && Number(st.size) === size) return stamp(st);
  } catch { /* A missing stamp simply forces verification on the next scan. */ }
  return '';
}

async function readHash(absolute: string, name: string, size: number, cancelled: () => boolean): Promise<string> {
  if (size <= 128 * 1024 || name.toLowerCase() === 'manifest.json') {
    const bytes = await fs.readFile(absolute);
    assertPackFile(name, bytes);
    return hashBytes(bytes);
  }
  const file = await fs.open(absolute, 'r');
  try {
    const hash = blake3.create();
    const chunk = Buffer.allocUnsafe(128 * 1024);
    let offset = 0;
    while (!cancelled()) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
      if (!bytesRead) break;
      const bytes = chunk.subarray(0, bytesRead);
      if (!offset) assertPackFile(name, bytes);
      hash.update(bytes);
      offset += bytesRead;
    }
    return bytesToHex(hash.digest());
  } finally {
    await file.close();
  }
}

function missing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

async function inspectFile(root: string, name: string, previous: ProjectIndex | undefined,
  next: ProjectIndex, check: IndexCheckResult, cancelled: () => boolean) {
  assertPackFile(name);
  const absolute = path.join(root, name);
  const before = await fs.lstat(absolute, { bigint: true });
  if (!before.isFile()) fail(name);
  if (cancelled()) return;
  const value = stamp(before);
  const cached = previous?.files.get(name);
  let entry: FileEntry;
  check.scanned++;
  if (cached && previous?.stamps.get(name) === value && cached.size === Number(before.size)) {
    entry = cached;
    check.reused++;
  } else {
    const hash = await readHash(absolute, name, Number(before.size), cancelled);
    if (cancelled()) return;
    const after = await fs.lstat(absolute, { bigint: true });
    if (!after.isFile() || value !== stamp(after)) throw Error('核对期间文件发生变化，请稍后重试 ' + name);
    entry = { path: name, size: Number(before.size), hash };
    check.hashed++;
  }
  if (!name.startsWith('.')) {
    next.files.set(name, entry);
    next.stamps.set(name, value);
  }
}

function checkName(name: string, isLink: boolean) {
  if (isLink) fail(name);
  if (assertSafeRelativePath(name) !== name) fail(name);
}

export async function checkIndexRoot(root: string) {
  await identity(root);
  // Validate all paths read before the full tree is checked, including hidden
  // metadata. Never follow a link to a project.json or an index outside the pack.
  await Promise.all(['.linghue/project.json', '.linghue/reference/manifest.json', '.linghue/snapshots/manifest.json',
    CACHE, 'pack.mcmeta', 'manifest.json'].map(name => resolvePackFile(root, name)));
}

// Refresh the active document before the rest of the tree. This is also the
// upgrade path for existing projects which have never had a persistent index.
export async function openInitialIndex(root: string, previous: ProjectIndex | null, active: string | null) {
  const next: ProjectIndex = previous ?? { files: new Map(), directories: [], stamps: new Map() };
  const names = new Set<string>();
  const dirs = new Set(next.directories);
  let dirty = !previous;
  for (const d of await fs.readdir(root, { withFileTypes: true })) {
    checkName(d.name, d.isSymbolicLink());
    if (d.isDirectory()) {
      if (!d.name.startsWith('.') && d.name !== '__MACOSX') dirs.add(d.name);
    } else if (d.isFile()) {
      assertPackFile(d.name);
      if (/^(?:pack\.mcmeta|manifest\.json|pack(?:_icon)?\.png)$/i.test(d.name)) names.add(d.name);
    } else fail(d.name);
  }
  if (typeof active === 'string' && active && !active.startsWith('.') && assertSafeRelativePath(active) === active) names.add(active);
  for (const file of ['pack.mcmeta','manifest.json','pack.png','pack_icon.png']) {
    if (!names.has(file) && next.files.delete(file)) {
      next.stamps.delete(file);
      dirty = true;
    }
  }
  for (const name of names) {
    await resolvePackFile(root, name);
    try {
      const stamp = next.stamps.get(name);
      await inspectFile(root, name, undefined, next, emptyCheck(), () => false);
      if (stamp !== next.stamps.get(name)) dirty = true;
      const parts = name.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0,i).join('/'));
    } catch (err) {
      if (!missing(err)) throw err;
      if (next.files.delete(name)) dirty = true;
      next.stamps.delete(name);
    }
  }
  if (dirs.size !== next.directories.length) {
    next.directories = [...dirs].sort((a,b) => a.localeCompare(b));
    dirty = true;
  }
  return { index: next, dirty };
}

export async function scanProjectIndex(root: string, previous?: ProjectIndex,
  cancelled: () => boolean = () => false, warn?: PackSecurityWarning) {
  const check = emptyCheck();
  const next: ProjectIndex = { files: new Map(), stamps: new Map(), directories: [] };
  await checkIndexRoot(root);
  const folders = [''];
  const inspected: string[] = [];
  const jobs: string[] = [];
  const drain = async () => {
    // Bound both outstanding disk operations and the number of buffers held by
    // JS. Yield periodically even on a fully cached, memory-backed filesystem.
    while (jobs.length && !cancelled()) {
      await Promise.all(jobs.splice(0, 8).map(async name => {
        try { await inspectFile(root, name, previous, next, check, cancelled); }
        catch (err) { if (!missing(err) && !cancelled()) throw err; }
      }));
      if (check.scanned % 128 < 8) await yieldToLoop();
    }
  };
  for (let i = 0; i < folders.length && !cancelled(); i++) {
    const dir = folders[i];
    if (dir) await resolvePackFile(root, dir);
    const contents = await fs.readdir(path.join(root,dir), { withFileTypes: true });
    for (const d of contents) {
      if (cancelled()) break;
      const name = dir ? dir + '/' + d.name : d.name;
      checkName(name, d.isSymbolicLink());
      if (!dir && /^(?:\.git|\.svn|__MACOSX)$/i.test(name)) continue;
      if (d.isDirectory()) {
        if (!dir && d.name.toLowerCase() === '.linghue') continue;
        if (!name.split('/').some(p => p.startsWith('.'))) next.directories.push(name);
        folders.push(name);
      } else if (d.isFile()) {
        if (/^\..+\.\d+\.\d+\.tmp$/.test(d.name) && d.name.includes('.' + process.pid + '.')) continue;
        jobs.push(name);
        if (warn) inspected.push(name);
        if (jobs.length >= 128) await drain();
      } else fail(name);
    }
  }
  await drain();
  check.cancelled = cancelled();
  if (!check.cancelled) reportUnexpectedPackFiles(inspected, warn);
  next.directories.sort((a,b) => a.localeCompare(b));
  return { index: next, check };
}
