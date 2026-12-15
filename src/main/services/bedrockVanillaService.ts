import { promises as fs, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { BedrockVanillaIndex, BedrockVanillaIndexDiff } from '@shared/bedrock/vanillaIndex';
import type { VanillaSourcePreference } from '@shared/types';
import { buildVanillaIndex, diffVanillaIndex, fingerprintVanillaIndex } from '@shared/bedrock/vanillaIndex';
import { parseJsonText } from '@shared/jsonText';
import { ensureDir, writeFileAtomic } from '../utils/fsx';

/**
 * Mojang 官方基岩版原版资源包索引服务。
 *
 * 数据来源（可在设置中切换）：
 *   1. auto：本机官方基岩客户端/用户指定的 `resource_packs/vanilla` 优先，
 *      本机没有时回退 Mojang 官方 `bedrock-samples` GitHub 模板；
 *   2. local：只读本机客户端；
 *   3. online：只读官方 GitHub 模板；
 *   4. 缓存兜底。
 *
 * 官方 Bedrock Dedicated Server 压缩包只带 chemistry，不含 vanilla 贴图，
 * 因此不作为来源。客户端原版包由 Mojang 随游戏官方分发，读取后只缓存键/路径
 * 索引，不复制 PNG。
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const CACHE_FILE_NAME = 'vanilla-index.json';
const FETCH_TIMEOUT_MS = 12000;
const execFileAsync = promisify(execFile);
let appxRootsPromise: Promise<string[]> | null = null;

/** Mojang 官方 bedrock-samples 模板（GitHub 兜底）。 */
export const BEDROCK_SAMPLES_RAW = 'https://raw.githubusercontent.com/Mojang/bedrock-samples';
export const BEDROCK_SAMPLES_VERSION_URL = `${BEDROCK_SAMPLES_RAW}/main/version.json`;

export type BedrockVanillaIndexSource = 'local-client' | 'github' | 'cache' | 'none';

export interface BedrockVanillaIndexResult {
  index: BedrockVanillaIndex | null;
  source: BedrockVanillaIndexSource;
  /** 版本号或索引指纹发生变化（官方客户端更新了原版内容）。 */
  updated: boolean;
  previousVersion: string | null;
  checkedAt: number | null;
  diff: BedrockVanillaIndexDiff | null;
  error?: string;
}

export interface LoadBedrockVanillaIndexOptions {
  /** 索引缓存目录，通常是 `<userData>/bedrock-vanilla`。 */
  cacheDir: string;
  /** 保留参数以兼容调用方；auto/online 时用于 GitHub 兜底。 */
  fetchImpl?: FetchLike;
  forceRefresh?: boolean;
  minVersion?: string;
  allowNetwork?: boolean;
  /** 原版来源偏好；默认 auto（本机优先，缺失时官方模板）。 */
  source?: VanillaSourcePreference;
  checkIntervalMs?: number;
  now?: () => number;
  /** 额外的本地原版包目录；缺省自动探测官方客户端路径。 */
  localRoots?: string[];
  env?: NodeJS.ProcessEnv;
}

interface BedrockVanillaCacheFile {
  formatVersion: 1;
  checkedAt: number;
  fingerprint: string;
  index: BedrockVanillaIndex;
}

function numericParts(version: string): number[] {
  return version
    .split(/[^0-9]+/)
    .filter((part) => part.length > 0)
    .map(Number);
}

export function compareBedrockVersions(a: string, b: string): number {
  const left = numericParts(a);
  const right = numericParts(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** 官方客户端本机路径（含 Microsoft Store 的 WindowsApps 版本目录）。 */
export function defaultLocalBedrockPackRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots: string[] = [];
  const explicit = env.LINGHUE_BEDROCK_VANILLA_PACK?.trim();
  if (explicit) roots.push(explicit);

  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData) {
    for (const packageName of ['Microsoft.MinecraftUWP_8wekyb3d8bbwe', 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe']) {
      roots.push(
        path.join(
          localAppData,
          'Packages',
          packageName,
          'LocalState',
          'games',
          'com.mojang',
          'resource_packs',
          'vanilla',
        ),
      );
    }
  }

  const appData = env.APPDATA?.trim();
  if (appData) {
    for (const product of ['Minecraft Bedrock', 'Minecraft Bedrock Preview']) {
      roots.push(path.join(appData, product, 'Users', '*', 'games', 'com.mojang', 'resource_packs', 'vanilla'));
    }
  }
  return roots;
}

/**
 * WindowsApps 目录本身不可枚举（ACL 拒绝 readdir），但 `Get-AppxPackage`
 * 能返回官方客户端的实际安装目录；从该目录读取 `data/resource_packs/vanilla`。
 */
export async function resolveWindowsAppsBedrockRoots(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  if (appxRootsPromise) return appxRootsPromise;
  appxRootsPromise = (async () => {
    const roots: string[] = [];
    for (const packageName of ['Microsoft.MinecraftUWP', 'Microsoft.MinecraftWindowsBeta']) {
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-AppxPackage -Name '${packageName}').InstallLocation`,
          ],
          { windowsHide: true, timeout: 8000 },
        );
        const location = stdout.trim().split(/\r?\n/).find((line) => line.trim())?.trim();
        if (!location) continue;
        const root = path.join(location, 'data', 'resource_packs', 'vanilla');
        if (await fs.access(path.join(root, 'manifest.json')).then(() => true).catch(() => false)) {
          roots.push(root);
        }
      } catch {
        /* 未安装/无法查询时忽略 */
      }
    }
    return roots;
  })();
  return appxRootsPromise;
}

async function readJsonFile(target: string): Promise<unknown | null> {
  try {
    return parseJsonText(await fs.readFile(target, 'utf8'));
  } catch {
    return null;
  }
}

async function readJsonIfExists(target: string): Promise<unknown | null> {
  try {
    await fs.access(target);
  } catch {
    return null;
  }
  return readJsonFile(target);
}

function versionFromArray(value: unknown): string | null {
  if (Array.isArray(value) && value.every((part) => typeof part === 'number')) return value.join('.');
  if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}

/**
 * 本地原版包的 `manifest.header.version` 是资源包自身版本，不能代表游戏版本；
 * 优先用 `min_engine_version`，它才是游戏版本。
 */
function readManifestVersion(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const header = (raw as Record<string, unknown>).header;
  if (!header || typeof header !== 'object') return null;
  const record = header as Record<string, unknown>;
  return versionFromArray(record.min_engine_version) ?? versionFromArray(record.version);
}

/** 递归列出目录下的 PNG（返回相对 `prefix` 的路径，无 `.png` 后缀）。 */
async function listPngFiles(dir: string, prefix = '', depth = 0): Promise<string[]> {
  if (depth > 3) return [];
  let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const result: string[] = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result.push(...(await listPngFiles(path.join(dir, entry.name), relative, depth + 1)));
      continue;
    }
    if (!entry.isFile() || !/\.png$/i.test(entry.name)) continue;
    result.push(relative.replace(/\.png$/i, ''));
  }
  return result;
}

async function listAllTextureFiles(root: string): Promise<string[]> {
  const blocks = await listPngFiles(path.join(root, 'textures', 'blocks'));
  const items = await listPngFiles(path.join(root, 'textures', 'items'));
  return [
    ...blocks.map((name) => `textures/blocks/${name}`),
    ...items.map((name) => `textures/items/${name}`),
  ];
}

/** 从本地原版包目录构建索引；目录不存在/结构不完整时返回 null。 */
export async function readLocalBedrockPack(root: string): Promise<BedrockVanillaIndex | null> {
  try {
    const manifest = await readJsonIfExists(path.join(root, 'manifest.json'));
    if (!manifest) return null;
    const [terrain, item, flipbook, texturesList, blocks] = await Promise.all([
      readJsonIfExists(path.join(root, 'textures', 'terrain_texture.json')),
      readJsonIfExists(path.join(root, 'textures', 'item_texture.json')),
      readJsonIfExists(path.join(root, 'textures', 'flipbook_textures.json')),
      readJsonIfExists(path.join(root, 'textures', 'textures_list.json')),
      readJsonIfExists(path.join(root, 'blocks.json')),
    ]);
    if (!terrain && !item) return null;

    let textureFiles: string[] = [];
    if (!texturesList) textureFiles = await listAllTextureFiles(root);
    const folderVersion = /vanilla[_-](\d+\.\d+(?:\.\d+)?)/i.exec(path.basename(root));
    const version = folderVersion?.[1] ?? readManifestVersion(manifest) ?? 'local';
    return buildVanillaIndex({
      version,
      source: 'local-client',
      terrain,
      item,
      flipbook,
      texturesList,
      blocks,
      textureFiles,
    });
  } catch {
    return null;
  }
}

export function expandLocalRoots(roots: string[]): string[] {
  const expanded: string[] = [];
  for (const root of roots) {
    if (root.includes('*')) {
      // 只支持单个 `*` 通配，避免引入 glob 依赖。
      const [before, after] = root.split('*');
      if (!before || !after) continue;
      try {
        const separator = Math.max(before.lastIndexOf('/'), before.lastIndexOf('\\'));
        if (separator < 0) continue;
        const parent = before.slice(0, separator) || path.sep;
        const prefix = before.slice(separator + 1);
        const entries = readdirSync(parent, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          if (prefix && !entry.name.startsWith(prefix)) continue;
          expanded.push(`${before}${entry.name.slice(prefix.length)}${after}`);
        }
      } catch {
        /* ignore */
      }
      continue;
    }
    expanded.push(root);
  }
  return expanded;
}

async function readBestLocalIndex(roots: string[]): Promise<BedrockVanillaIndex | null> {
  let best: BedrockVanillaIndex | null = null;
  for (const root of expandLocalRoots(roots)) {
    const index = await readLocalBedrockPack(root);
    if (!index) continue;
    if (!best || compareBedrockVersions(index.version, best.version) > 0) best = index;
  }
  return best;
}

function isStringArrayRecord(value: unknown): value is Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).every(
    (entry) => Array.isArray(entry) && entry.every((item) => typeof item === 'string'),
  );
}

function isValidIndex(raw: unknown): raw is BedrockVanillaIndex {
  if (!raw || typeof raw !== 'object') return false;
  const value = raw as Partial<BedrockVanillaIndex>;
  return (
    value.formatVersion === 1 &&
    typeof value.version === 'string' &&
    Array.isArray(value.textureFiles) &&
    value.textureFiles.every((entry) => typeof entry === 'string') &&
    isStringArrayRecord(value.terrainKeys) &&
    isStringArrayRecord(value.itemKeys) &&
    isStringArrayRecord(value.terrainKeysByPath) &&
    isStringArrayRecord(value.itemKeysByPath) &&
    Boolean(value.flipbooks) &&
    typeof value.flipbooks === 'object'
  );
}

async function readCache(cachePath: string): Promise<BedrockVanillaCacheFile | null> {
  const raw = await readJsonFile(cachePath);
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<BedrockVanillaCacheFile>;
  if (!isValidIndex(value.index)) return null;
  return {
    formatVersion: 1,
    checkedAt: typeof value.checkedAt === 'number' ? value.checkedAt : 0,
    fingerprint:
      typeof value.fingerprint === 'string' && value.fingerprint
        ? value.fingerprint
        : fingerprintVanillaIndex(value.index),
    index: value.index,
  };
}

async function writeCache(cachePath: string, index: BedrockVanillaIndex, checkedAt: number): Promise<void> {
  const payload: BedrockVanillaCacheFile = {
    formatVersion: 1,
    checkedAt,
    fingerprint: fingerprintVanillaIndex(index),
    index,
  };
  await ensureDir(path.dirname(cachePath));
  await writeFileAtomic(cachePath, JSON.stringify(payload));
}

export interface BedrockSamplesPackUrls {
  ref: string;
  terrain: string;
  item: string;
  flipbook: string;
  texturesList: string;
  blocks: string;
}

/** 解析官方 bedrock-samples `version.json` 的 latest；缺失时选最大版本键。 */
export function parseBedrockSamplesVersion(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const latest = record.latest;
  if (latest && typeof latest === 'object') {
    const version = (latest as Record<string, unknown>).version;
    if (typeof version === 'string' && version.trim()) return version.trim();
  }
  const candidates = Object.keys(record).filter((key) => /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(key));
  if (candidates.length === 0) return null;
  candidates.sort(compareBedrockVersions);
  return candidates[candidates.length - 1] ?? null;
}

/** 官方 bedrock-samples 中某一版本的原版资源包 JSON 地址。 */
export function bedrockSamplesPackUrls(version: string, ref = `v${version}`): BedrockSamplesPackUrls {
  const base = `${BEDROCK_SAMPLES_RAW}/${encodeURIComponent(ref)}/resource_pack`;
  return {
    ref,
    terrain: `${base}/textures/terrain_texture.json`,
    item: `${base}/textures/item_texture.json`,
    flipbook: `${base}/textures/flipbook_textures.json`,
    texturesList: `${base}/textures/textures_list.json`,
    blocks: `${base}/blocks.json`,
  };
}

async function fetchJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  if (!/^https:\/\//i.test(url)) throw new Error(`下载地址不合法：${url}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'LingHue-Texture-Maker' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseJsonText(await response.text());
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOptionalJson(fetchImpl: FetchLike, url: string): Promise<unknown | null> {
  try {
    return await fetchJson(fetchImpl, url);
  } catch {
    return null;
  }
}

/** 本机没有官方客户端时，从 Mojang 官方 GitHub 模板读取键/路径索引。 */
async function loadGithubVanillaIndex(fetchImpl: FetchLike): Promise<BedrockVanillaIndex> {
  const version = parseBedrockSamplesVersion(await fetchJson(fetchImpl, BEDROCK_SAMPLES_VERSION_URL));
  if (!version) throw new Error('Mojang 官方模板版本信息无效');
  const urls = bedrockSamplesPackUrls(version);
  const [terrain, item, flipbook, texturesList, blocks] = await Promise.all([
    fetchOptionalJson(fetchImpl, urls.terrain),
    fetchOptionalJson(fetchImpl, urls.item),
    fetchOptionalJson(fetchImpl, urls.flipbook),
    fetchOptionalJson(fetchImpl, urls.texturesList),
    fetchOptionalJson(fetchImpl, urls.blocks),
  ]);
  if (!terrain && !item) throw new Error('Mojang 官方模板没有可用的贴图索引');
  return buildVanillaIndex({
    version,
    source: 'github',
    terrain,
    item,
    flipbook,
    texturesList,
    blocks,
    textureFiles: [],
  });
}

/**
 * 读取/刷新基岩原版索引。永不抛出：本地客户端不可用时回退 GitHub/缓存。
 */
export async function loadBedrockVanillaIndex(
  options: LoadBedrockVanillaIndexOptions,
): Promise<BedrockVanillaIndexResult> {
  const cacheDir = options.cacheDir;
  const cachePath = path.join(cacheDir, CACHE_FILE_NAME);
  const now = (options.now ?? Date.now)();
  const cache = await readCache(cachePath);
  const previous = cache?.index ?? null;
  const preference = options.source ?? 'auto';

  const finish = (
    index: BedrockVanillaIndex | null,
    source: BedrockVanillaIndexSource,
    error?: string,
  ): BedrockVanillaIndexResult => {
    const previousFingerprint = cache?.fingerprint ?? '';
    const updated =
      Boolean(previous) &&
      (previous!.version !== index?.version || fingerprintVanillaIndex(index!) !== previousFingerprint);
    return {
      index,
      source,
      updated,
      previousVersion: previous?.version ?? null,
      checkedAt: index ? now : cache?.checkedAt ?? null,
      diff: previous && index ? diffVanillaIndex(previous, index) : null,
      ...(error ? { error } : {}),
    };
  };

  // 1. 本机官方客户端优先（online 模式除外）。
  if (preference !== 'online') {
    const localRoots = options.localRoots ?? [
      ...defaultLocalBedrockPackRoots(options.env),
      ...(await resolveWindowsAppsBedrockRoots()),
    ];
    const local = await readBestLocalIndex(localRoots);
    if (local) {
      await writeCache(cachePath, local, now).catch(() => undefined);
      return finish(local, 'local-client');
    }
  }

  // 2. 本机没有（或用户选择 online）时，使用 Mojang 官方 GitHub 模板。
  const allowNetwork = options.allowNetwork !== false && Boolean(options.fetchImpl);
  if (preference !== 'local' && allowNetwork) {
    try {
      const online = await loadGithubVanillaIndex(options.fetchImpl!);
      await writeCache(cachePath, online, now).catch(() => undefined);
      return finish(online, 'github');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return finish(previous, previous ? 'cache' : 'none', message);
    }
  }

  // 3. 离线/仅本机：只回退缓存。
  return finish(previous, previous ? 'cache' : 'none');
}

// 保留导出：旧调用方/测试可能仍在使用容错 JSON 解析。
export { parseJsonText } from '@shared/jsonText';
