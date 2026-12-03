import { promises as fs } from 'node:fs';
import path from 'node:path';
import { strFromU8 } from 'fflate';
import type {
  FileEntry,
  ReferenceManifest,
  ReferenceSourceKind,
  ReferenceSummary,
} from '@shared/types';
import type { ProjectStore } from './projectStore';
import { hashBytes } from '../utils/hash';
import { pathExists, walkFiles } from '../utils/fsx';
import { unpackZip } from '../utils/zip';

/**
 * Vanilla / resource-pack reference index (§4.5).
 *
 * Only a path + hash manifest is stored inside the project; file bytes are
 * cached in the main process on demand and never shipped to the renderer as a
 * whole pack (§4.5 导入, R4).
 */

const RELEVANT_SEGMENTS = ['textures', 'lang', 'models', 'blockstates'] as const;
const RELEVANT_SET = new Set<string>(RELEVANT_SEGMENTS);

/** §4.5 hardening: refuse absurdly large archives with a clear message. */
export const MAX_REFERENCE_BYTES = 200 * 1024 * 1024;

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
  if (first !== 'assets' && !RELEVANT_SET.has(first)) {
    // `minecraft/textures/...` or any `<namespace>/<category>/...` (assets folder selected directly).
    if (
      segments.length >= 3 &&
      /^[a-z0-9_.-]+$/i.test(segments[0]) &&
      RELEVANT_SET.has(segments[1].toLowerCase())
    ) {
      return `assets/${segments.join('/')}`;
    }
    return null;
  }

  if (first !== 'assets') {
    // Bare textures/lang/models/blockstates tree → minecraft namespace.
    return `assets/minecraft/${segments.join('/')}`;
  }

  if (segments.length < 4) return null;
  const namespace = segments[1];
  const category = segments[2].toLowerCase();
  if (!/^[a-z0-9_.-]+$/i.test(namespace)) return null;
  if (!RELEVANT_SET.has(category)) return null;
  segments[0] = 'assets';
  segments[2] = category;
  return segments.join('/');
}

function isRelevantCanonical(canonical: string): boolean {
  const segments = canonical.split('/');
  if (segments.length < 4) return false;
  if (segments[0] !== 'assets') return false;
  if (!/^[a-z0-9_.-]+$/i.test(segments[1])) return false;
  return RELEVANT_SET.has(segments[2]);
}

/** Infers an extra prefix when the user selects e.g. the `textures` folder itself. */
function folderRootPrefix(sourcePath: string): string {
  const base = path.basename(sourcePath).toLowerCase();
  if (base === 'assets') return 'assets/';
  if (base === 'minecraft') return 'minecraft/';
  if (RELEVANT_SET.has(base)) return `${base}/`;
  return '';
}

function describeSource(kind: ReferenceSourceKind): string {
  return kind === 'jar' ? '原版 jar' : kind === 'zip' ? '资源包 zip' : '解包文件夹';
}

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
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

async function readArchiveEntries(sourcePath: string): Promise<Map<string, Uint8Array>> {
  const stat = await fs.stat(sourcePath);
  if (!stat.isFile()) throw new Error('所选原版包路径不是文件');
  if (stat.size === 0) throw new Error('所选压缩包为空（0 字节），无法导入');
  if (stat.size > MAX_REFERENCE_BYTES) {
    throw new Error(
      `原版包过大（${formatMegabytes(stat.size)} MB），超过 ${MAX_REFERENCE_BYTES / (1024 * 1024)} MB 上限。` +
        '请解包后改用「文件夹」导入，或使用精简资源包。',
    );
  }

  const data = await fs.readFile(sourcePath);
  let archive: Map<string, Uint8Array>;
  try {
    archive = unpackZip(data);
  } catch (err) {
    throw new Error(`无法读取压缩包（不是有效的 jar/zip）：${(err as Error).message}`);
  }
  if (archive.size === 0) throw new Error('所选压缩包为空（没有任何文件），无法导入');

  const contents = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  for (const [entryPath, content] of archive) {
    const canonical = normalizeCanonical(entryPath);
    if (!canonical) continue;
    addEntry(contents, seen, canonical, content);
  }
  return contents;
}

async function readFolderEntries(sourcePath: string): Promise<Map<string, Uint8Array>> {
  const stat = await fs.stat(sourcePath);
  if (!stat.isDirectory()) throw new Error('所选原版包路径不是文件夹');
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
    const absolute = path.join(sourcePath, ...relative.split('/'));
    let data: Uint8Array;
    try {
      data = await fs.readFile(absolute);
    } catch (err) {
      throw new Error(`无法读取原版包文件 ${relative}：${(err as Error).message}`);
    }
    contents.set(canonical, data);
  }
  return contents;
}

async function readSourceEntries(
  kind: ReferenceSourceKind,
  sourcePath: string,
): Promise<Map<string, Uint8Array>> {
  return kind === 'folder' ? readFolderEntries(sourcePath) : readArchiveEntries(sourcePath);
}

export async function importReference(
  store: ProjectStore,
  kind: ReferenceSourceKind,
  sourcePath: string,
): Promise<ReferenceSummary> {
  const resolved = path.resolve(sourcePath);
  if (!(await pathExists(resolved))) throw new Error(`原版包路径不存在：${resolved}`);

  const contents = await readSourceEntries(kind, resolved);
  if (contents.size === 0) {
    throw new Error(
      `未在所选${describeSource(kind)}中找到 textures/ lang/ models/ blockstates 资源，` +
        '请确认它是 Minecraft 原版 jar 或资源包（只索引这四类资源）。',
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

async function ensureCache(
  store: ProjectStore,
): Promise<{ manifest: ReferenceManifest; cache: Map<string, Uint8Array> }> {
  const manifest = await store.loadReferenceManifest();
  if (!manifest) throw new Error('项目尚未导入原版包');
  let cache = store.getReferenceCache();
  if (!cache || cache.size === 0) {
    if (!(await pathExists(manifest.sourcePath))) {
      throw new Error(`原版包已不可读（文件可能被移动）：${manifest.sourcePath}`);
    }
    cache = await readSourceEntries(manifest.sourceKind, manifest.sourcePath);
    if (cache.size === 0) {
      throw new Error('原版包已不可读（没有找到可索引的资源），请重新导入');
    }
    store.setReferenceCache(cache);
  }
  return { manifest, cache };
}

export async function readReferenceFile(store: ProjectStore, canonicalPath: string): Promise<Uint8Array> {
  const { cache } = await ensureCache(store);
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

export async function clearReference(store: ProjectStore): Promise<void> {
  await store.saveReferenceManifest(null);
  store.setReferenceCache(null);
  store.touch();
}

export function referenceManifestText(manifest: ReferenceManifest | null): string {
  return manifest ? strFromU8(new TextEncoder().encode(JSON.stringify(manifest))) : '';
}
