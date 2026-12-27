import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  FileEntry,
  ReferenceCopyResult,
  ReferenceManifest,
  ReferenceSourceKind,
  ReferenceSummary,
} from '@shared/types';
import type { ProjectStore } from './projectStore';
import { hashBytes } from '../utils/hash';
import { pathExists, walkFiles } from '../utils/fsx';
import { assertPackFile, auditPackDirectory, isIgnoredClientJarEntry, reportUnexpectedPackFiles, resolvePackFile, type PackSecurityWarning } from './packSecurity';
import { MAX_ARCHIVE_BYTES } from '../utils/zip';
import { readMaintenancePack } from './maintenanceSource';
import { readZipFile } from '../utils/readZipFile';

/**
 * Vanilla / resource-pack reference index (§4.5).
 *
 * Only a path + hash manifest is stored inside the project; file bytes are
 * cached in the main process on demand and never shipped to the renderer as a
 * whole pack (§4.5 导入, R4).
 *
 * Every non-sound asset is indexed (textures / models / blockstates / lang /
 * font / shaders / … plus root pack.mcmeta & pack.png) so the 原版文件 tree can
 * browse and open any file. Sound binaries are intentionally skipped: they are
 * huge and cannot be previewed by the text/image viewers.
 */

/** Directories that may be picked directly as a reference source root. */
const BARE_CATEGORIES = new Set([
  'textures',
  'lang',
  'models',
  'blockstates',
  'font',
  'shaders',
  'particles',
]);

/** Root-level files worth browsing/opening from a pack. */
const ROOT_FILES = new Set(['pack.mcmeta', 'pack.png']);

/** Categories that are never indexed (large binaries without a viewer). */
const EXCLUDED_CATEGORIES = new Set(['sounds']);

/** §4.5 hardening: refuse absurdly large archives with a clear message. */
export const MAX_REFERENCE_BYTES = MAX_ARCHIVE_BYTES;

const IGNORED_TOP_LEVEL = new Set(['meta-inf', '__macosx', '.git', '.svn', 'com', 'org', 'net', 'javax']);
const IGNORED_EXTENSIONS = /\.(class|java|kt|scala|exe|dll|so|dylib)$/i;

function cleanEntryPath(raw: string): string | null {
  const value = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!value || value.endsWith('/')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return value;
}

/**
 * Normalises one source entry to `assets/<ns>/<category>/...`.
 *
 * Handles:
 * - full resource-pack paths (`assets/minecraft/textures/...`)
 * - bare unpacked trees (`textures/...`, `lang/...`, `models/...`)
 * - `assets` folders passed directly (`minecraft/textures/...`)
 * - a folder selected one level too deep (via `rootPrefix`)
 */
function normalizeCanonical(entryPath: string, rootPrefix = ''): string | null {
  const direct = canonicalize(entryPath);
  if (direct) return direct;
  return rootPrefix ? canonicalize(`${rootPrefix}${entryPath}`) : null;
}

function canonicalize(entryPath: string): string | null {
  const cleaned = cleanEntryPath(entryPath);
  if (!cleaned) return null;
  if (IGNORED_EXTENSIONS.test(cleaned)) return null;

  const segments = cleaned.split('/');
  const first = segments[0].toLowerCase();
  if (IGNORED_TOP_LEVEL.has(first)) return null;

  if (segments.length === 1) {
    return ROOT_FILES.has(first) ? first : null;
  }

  if (first === 'assets') {
    if (segments.length < 3) return null;
    const namespace = segments[1];
    if (!/^[a-z0-9_.-]+$/i.test(namespace)) return null;
    if (EXCLUDED_CATEGORIES.has(segments[2].toLowerCase())) return null;
    return cleaned;
  }

  // Bare tree selected directly (`textures/...`, `font/...`, …) → minecraft namespace.
  if (BARE_CATEGORIES.has(first)) {
    return `assets/minecraft/${segments.join('/')}`;
  }
  return null;
}

function isRelevantCanonical(canonical: string): boolean {
  if (ROOT_FILES.has(canonical)) return true;
  const segments = canonical.split('/');
  if (segments.length < 3) return false;
  if (segments[0] !== 'assets') return false;
  if (!/^[a-z0-9_.-]+$/i.test(segments[1])) return false;
  return !EXCLUDED_CATEGORIES.has(segments[2].toLowerCase());
}

/** Infers an extra prefix when the user selects e.g. the `textures` folder itself. */
function folderRootPrefix(sourcePath: string): string {
  const base = path.basename(sourcePath).toLowerCase();
  if (base === 'assets') return 'assets/';
  if (base === 'minecraft') return 'minecraft/';
  if (BARE_CATEGORIES.has(base)) return `${base}/`;
  return '';
}

function describeSource(kind: ReferenceSourceKind): string {
  return kind === 'jar' ? '原版 jar' : kind === 'zip' ? '资源包 zip' : '解包文件夹';
}

function formatMegabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

function addEntry(
  target: Map<string, Uint8Array>,
  seenCaseInsensitive: Set<string>,
  canonical: string,
  data: Uint8Array,
): void {
  if (!isRelevantCanonical(canonical)) return;
  // Same path with different casing (common on Windows-built packs) → keep one.
  const key = canonical.toLowerCase();
  if (seenCaseInsensitive.has(key)) return;
  seenCaseInsensitive.add(key);
  target.set(canonical, data);
}

async function readArchiveEntries(sourcePath: string, kind: 'zip' | 'jar', warn?: PackSecurityWarning): Promise<Map<string, Uint8Array>> {
  const stat = await fs.stat(sourcePath);
  if (!stat.isFile()) throw new Error('所选原版包路径不是文件');
  if (stat.size === 0) throw new Error('所选压缩包为空（0 字节），无法导入');
  if (stat.size > MAX_REFERENCE_BYTES) {
    throw new Error(
      `原版包过大（${formatMegabytes(stat.size)} MB），超过 ${MAX_REFERENCE_BYTES / 1_000_000} MB 上限。` +
        '请解包后改用「文件夹」导入，或使用精简资源包。',
    );
  }

  const contents = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  const inspected: string[] = [];
  try {
    const skip = kind === 'jar' ? isIgnoredClientJarEntry : undefined;
    for await (const { path: entryPath, data } of readZipFile(sourcePath, skip)) {
      assertPackFile(entryPath, data);
      if (warn) inspected.push(entryPath);
      const canonical = normalizeCanonical(entryPath);
      if (canonical) addEntry(contents, seen, canonical, data);
    }
  } catch (err) {
    throw new Error('无法读取压缩包：' + (err as Error).message);
  }
  reportUnexpectedPackFiles(inspected, warn);
  return contents;
}

/**
 * Reads a Java client jar's indexable assets (excluding sounds) for read-only
 * consumers, such as the player-mode block icon reference fallback.
 */
export async function readJarReferenceEntries(sourcePath: string): Promise<Map<string, Uint8Array>> {
  return readArchiveEntries(sourcePath, 'jar');
}

async function readFolderEntries(sourcePath: string, warn?: PackSecurityWarning): Promise<Map<string, Uint8Array>> {
  const stat = await fs.stat(sourcePath);
  if (!stat.isDirectory()) throw new Error('所选原版包路径不是文件夹');
  await auditPackDirectory(sourcePath, warn);
  const files = await walkFiles(sourcePath);
  if (files.length === 0) throw new Error('所选文件夹为空，无法导入');

  const contents = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  const prefix = folderRootPrefix(sourcePath);
  for (const relative of files) {
    const canonical = normalizeCanonical(relative, prefix);
    if (!canonical || !isRelevantCanonical(canonical)) continue;
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const absolute = await resolvePackFile(sourcePath, relative);
    let data: Uint8Array;
    try {
      data = await fs.readFile(absolute);
    } catch (err) {
      throw new Error(`无法读取原版包文件 ${relative}：${(err as Error).message}`);
    }
    assertPackFile(relative, data);
    contents.set(canonical, data);
  }
  return contents;
}

async function readSourceEntries(
  kind: ReferenceSourceKind,
  sourcePath: string,
  warn?: PackSecurityWarning,
): Promise<Map<string, Uint8Array>> {
  return kind === 'folder' ? readFolderEntries(sourcePath, warn) : readArchiveEntries(sourcePath, kind, warn);
}

export async function importReference(
  store: ProjectStore,
  kind: ReferenceSourceKind,
  sourcePath: string,
  warn?: PackSecurityWarning,
): Promise<ReferenceSummary> {
  const resolved = path.resolve(sourcePath);
  if (!(await pathExists(resolved))) throw new Error(`原版包路径不存在：${resolved}`);

  const contents = await readSourceEntries(kind, resolved, warn);
  if (contents.size === 0) {
    throw new Error(
      `未在所选${describeSource(kind)}中找到可索引的资源文件，` +
        '请确认它是 Minecraft 原版 jar 或资源包（声音文件不索引）。',
    );
  }

  const files: FileEntry[] = [];
  for (const [canonical, data] of contents) {
    files.push({ path: canonical, size: data.byteLength, hash: hashBytes(data) });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));

  const manifest: ReferenceManifest = {
    formatVersion: 1,
    sourceKind: kind,
    sourcePath: resolved,
    importedAt: new Date().toISOString(),
    files,
  };
  await store.saveReferenceManifest(manifest);
  store.setReferenceCache(contents);
  // The manifest lives inside the .mcproj container, so importing/changing the
  // reference must mark the project dirty and schedule an autosave.
  store.touch();
  return {
    available: true,
    sourceKind: kind,
    sourcePath: resolved,
    importedAt: manifest.importedAt,
    fileCount: files.length,
    readable: true,
  };
}

// A newly opened preview can ask for faces, models and blockstates at once.
// Share a single archive read and never install an old result over a new reference.
const referenceReads = new WeakMap<ProjectStore, {
  manifest: ReferenceManifest;
  job: Promise<Map<string, Uint8Array>>;
}>();

async function ensureCache(store: ProjectStore): Promise<Map<string, Uint8Array>> {
  const manifest = await store.loadReferenceManifest();
  if (!manifest) throw new Error('项目尚未导入原版包');
  const cached = store.getReferenceCache();
  if (cached?.size) return cached;
  const pending = referenceReads.get(store);
  if (pending?.manifest === manifest) return pending.job;

  const job = (async () => {
    if (!(await pathExists(manifest.sourcePath))) {
      throw new Error('原版包已不可读（文件可能被移动）：' + manifest.sourcePath);
    }
    const cache = manifest.nativeLayout === 'java' || manifest.nativeLayout === 'bedrock'
      ? (await readMaintenancePack(manifest.sourcePath, manifest.nativeLayout)).contents
      : await readSourceEntries(manifest.sourceKind, manifest.sourcePath);
    if (!cache.size) throw new Error('原版包已不可读（没有找到可索引的资源），请重新导入');
    if (await store.loadReferenceManifest() !== manifest) throw new Error('原版包已切换，请重新打开文件');
    store.setReferenceCache(cache);
    return cache;
  })();
  referenceReads.set(store,{manifest,job});
  try { return await job; }
  finally { if (referenceReads.get(store)?.job === job) referenceReads.delete(store); }
}

export async function readReferenceFile(store: ProjectStore, canonicalPath: string): Promise<Uint8Array> {
  const cache = await ensureCache(store);
  let data = cache.get(canonicalPath);
  if (!data) {
    // Tolerate case-only mismatches (e.g. the index kept `Stone.png` but the
    // project path is `stone.png`) without a second disk read.
    const lower = canonicalPath.toLowerCase();
    for (const [key, value] of cache) {
      if (key.toLowerCase() === lower) {
        data = value;
        break;
      }
    }
  }
  if (!data) throw new Error(`原版包中没有该文件：${canonicalPath}`);
  return data;
}

export async function listReferenceFiles(store: ProjectStore): Promise<FileEntry[]> {
  const manifest = await store.loadReferenceManifest();
  return manifest ? manifest.files : [];
}

/**
 * Copies reference files (or every file under a reference directory) into the
 * project source tree. Existing project files are skipped unless `overwrite`.
 */
export async function copyReferenceToProject(
  store: ProjectStore,
  paths: string[],
  options: { overwrite?: boolean } = {},
): Promise<ReferenceCopyResult> {
  const manifest = await store.loadReferenceManifest();
  if (!manifest || manifest.files.length === 0) throw new Error('项目尚未导入原版包');

  const targets = new Set<string>();
  for (const raw of paths) {
    const requested = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!requested) continue;
    const prefix = `${requested.toLowerCase()}/`;
    let exact = false;
    for (const file of manifest.files) {
      const lower = file.path.toLowerCase();
      if (lower === requested.toLowerCase()) {
        targets.add(file.path);
        exact = true;
        break;
      }
    }
    if (exact) continue;
    for (const file of manifest.files) {
      if (file.path.toLowerCase().startsWith(prefix)) targets.add(file.path);
    }
  }
  if (targets.size === 0) throw new Error('原版包中没有要复制的文件');

  const copied: string[] = [];
  const skipped: string[] = [];
  const overwritten: string[] = [];
  for (const rel of [...targets].sort()) {
    const exists = Boolean(store.getFileEntry(rel));
    if (exists && !options.overwrite) {
      skipped.push(rel);
      continue;
    }
    const data = await readReferenceFile(store, rel);
    await store.writeFile(rel, data);
    copied.push(rel);
    if (exists) overwritten.push(rel);
  }
  if (copied.length > 0) {
    await store.setProgressBulk(copied.map((rel) => ({ path: rel, state: 'modified' as const })));
    await store.resyncIndex();
  }
  return { copied, skipped, overwritten };
}

export async function clearReference(store: ProjectStore): Promise<void> {
  await store.saveReferenceManifest(null);
  store.setReferenceCache(null);
  store.touch();
}
