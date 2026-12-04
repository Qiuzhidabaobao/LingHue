import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { ensureDir, pathExists } from '../utils/fsx';

/** Official Mojang endpoints. `launchermeta` is the documented fallback. */
export const VERSION_MANIFEST_URLS = [
  'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json',
];

const FETCH_TIMEOUT_MS = 15000;
const USER_AGENT = 'LingHue-Texture-Maker';

export interface MinecraftManifestEntry {
  id: string;
  type: string;
  url: string;
}

export interface MinecraftManifest {
  latestRelease: string;
  versions: MinecraftManifestEntry[];
}

export interface MinecraftClientDownload {
  version: string;
  url: string;
  sha1: string;
  size: number;
}

export interface MinecraftDownloadProgress {
  version: string;
  received: number;
  total: number;
  message: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function isAllowedUrl(url: string): boolean {
  return /^https:\/\//i.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url);
}

/** Parses the official version manifest; ignores malformed entries. */
export function parseVersionManifest(raw: unknown): MinecraftManifest {
  if (!raw || typeof raw !== 'object') throw new Error('Minecraft 版本清单格式无法识别');
  const record = raw as Record<string, unknown>;
  const latest = record.latest && typeof record.latest === 'object' ? (record.latest as Record<string, unknown>) : {};
  const latestRelease = typeof latest.release === 'string' ? latest.release : '';
  const versions: MinecraftManifestEntry[] = [];
  for (const item of Array.isArray(record.versions) ? record.versions : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== 'string' || typeof entry.url !== 'string') continue;
    versions.push({
      id: entry.id,
      type: typeof entry.type === 'string' ? entry.type : 'release',
      url: entry.url,
    });
  }
  if (versions.length === 0) throw new Error('Minecraft 版本清单为空');
  return { latestRelease: latestRelease || versions[0]!.id, versions };
}

/**
 * Picks the project's target Java version when Mojang publishes it, otherwise
 * the newest official release.
 */
export function chooseManifestEntry(manifest: MinecraftManifest, preferredVersion: string): MinecraftManifestEntry {
  const preferred = preferredVersion.trim();
  if (preferred) {
    const exact = manifest.versions.find((entry) => entry.id === preferred);
    if (exact) return exact;
  }
  const latest = manifest.versions.find((entry) => entry.id === manifest.latestRelease);
  if (latest) return latest;
  return manifest.versions[0]!;
}

/** Reads `downloads.client` from an official version JSON. */
export function parseClientDownload(raw: unknown, version: string): MinecraftClientDownload {
  if (!raw || typeof raw !== 'object') throw new Error('Minecraft 版本元数据格式无法识别');
  const downloads = (raw as Record<string, unknown>).downloads;
  const client =
    downloads && typeof downloads === 'object'
      ? (downloads as Record<string, unknown>).client
      : undefined;
  if (!client || typeof client !== 'object') throw new Error(`Minecraft ${version} 没有客户端 jar 下载信息`);
  const record = client as Record<string, unknown>;
  if (typeof record.url !== 'string' || !isAllowedUrl(record.url)) {
    throw new Error(`Minecraft ${version} 客户端下载地址无效`);
  }
  return {
    version,
    url: record.url,
    sha1: typeof record.sha1 === 'string' ? record.sha1.toLowerCase() : '',
    size: typeof record.size === 'number' && Number.isFinite(record.size) ? record.size : 0,
  };
}

async function fetchJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  if (!isAllowedUrl(url)) throw new Error('下载地址不合法');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': `${USER_AGENT}` },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchManifest(fetchImpl: FetchLike, urls: string[]): Promise<MinecraftManifest> {
  let lastError: unknown = null;
  for (const url of urls) {
    try {
      return parseVersionManifest(await fetchJson(fetchImpl, url));
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `无法获取 Minecraft 官方版本清单：${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function sha1File(target: string): Promise<string> {
  const hash = createHash('sha1');
  const handle = await fs.open(target, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/**
 * Downloads (or reuses) the official vanilla client jar from Mojang's download
 * hosts. The jar contains the textures/models/lang used by the reference index.
 *
 * Cache layout: `<userData>/minecraft/vanilla-<version>.jar`. A cached file is
 * reused when its size matches the official metadata; downloads verify SHA-1.
 */
export async function ensureOfficialClientJar(
  preferredVersion: string,
  cacheDir: string,
  fetchImpl: FetchLike,
  onProgress?: (progress: MinecraftDownloadProgress) => void,
  onResolved?: (version: string) => void,
  manifestUrls: string[] = VERSION_MANIFEST_URLS,
): Promise<{ jarPath: string; version: string; cached: boolean }> {
  const manifest = await fetchManifest(fetchImpl, manifestUrls);
  const entry = chooseManifestEntry(manifest, preferredVersion);
  const versionJson = await fetchJson(fetchImpl, entry.url);
  const client = parseClientDownload(versionJson, entry.id);
  onResolved?.(entry.id);

  await ensureDir(cacheDir);
  const target = path.join(cacheDir, `vanilla-${entry.id}.jar`);
  if (await pathExists(target)) {
    try {
      const stat = await fs.stat(target);
      if (client.size <= 0 || stat.size === client.size) {
        return { jarPath: target, version: entry.id, cached: true };
      }
    } catch {
      /* fall through to a fresh download */
    }
  }

  const partPath = `${target}.part`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  const response = await fetchImpl(client.url, {
    signal: controller.signal,
    headers: { 'user-agent': USER_AGENT },
    redirect: 'follow',
  }).finally(() => clearTimeout(timer));
  if (!response.ok || !response.body) throw new Error(`客户端 jar 下载失败：HTTP ${response.status}`);

  const total = Number(response.headers.get('content-length')) || client.size || 0;
  const hash = createHash('sha1');
  const stream = createWriteStream(partPath);
  let streamError: Error | null = null;
  stream.on('error', (error) => {
    streamError = error;
  });
  const reader = response.body.getReader();
  let received = 0;
  let lastReport = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunk = Buffer.from(value);
      received += chunk.byteLength;
      hash.update(chunk);
      await new Promise<void>((resolve, reject) => {
        stream.write(chunk, (error) => (error ? reject(error) : resolve()));
      });
      const now = Date.now();
      if (onProgress && (now - lastReport > 200 || received === total)) {
        lastReport = now;
        onProgress({
          version: entry.id,
          received,
          total,
          message:
            total > 0
              ? `正在从 Mojang 官方源下载 Minecraft ${entry.id}（${Math.round((received / total) * 100)}%）`
              : `正在从 Mojang 官方源下载 Minecraft ${entry.id}`,
        });
      }
    }
  } catch (error) {
    stream.destroy();
    await fs.rm(partPath, { force: true }).catch(() => undefined);
    throw error;
  }
  await new Promise<void>((resolve, reject) => {
    stream.end(() => (streamError ? reject(streamError) : resolve()));
  });

  const digest = hash.digest('hex');
  if (client.sha1 && digest !== client.sha1) {
    await fs.rm(partPath, { force: true }).catch(() => undefined);
    throw new Error(`客户端 jar SHA-1 校验失败（期望 ${client.sha1}，实际 ${digest}）`);
  }
  await fs.rm(target, { force: true }).catch(() => undefined);
  await fs.rename(partPath, target);
  onProgress?.({
    version: entry.id,
    received,
    total: total || received,
    message: `Minecraft ${entry.id} 官方客户端已下载`,
  });
  return { jarPath: target, version: entry.id, cached: false };
}

/** Verifies a cached official jar (used by tests / diagnostics). */
export async function verifyCachedJar(target: string, expectedSha1: string): Promise<boolean> {
  if (!expectedSha1 || !(await pathExists(target))) return false;
  return (await sha1File(target)) === expectedSha1.toLowerCase();
}
