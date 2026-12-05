import { promises as fs, readdirSync } from 'node:fs';
import path from 'node:path';
import type { BedrockVanillaIndex, BedrockVanillaIndexDiff } from '@shared/bedrock/vanillaIndex';
import { buildVanillaIndex, diffVanillaIndex, fingerprintVanillaIndex } from '@shared/bedrock/vanillaIndex';
import { parseJsonText } from '@shared/jsonText';
import { ensureDir, writeFileAtomic } from '../utils/fsx';

/**
 * Mojang 官方基岩版原版资源包索引服务（§4.8 动态转码）。
 *
 * 数据来源优先级：
 *   1. 本地基岩客户端/用户手动指定的原版包（`resource_packs/vanilla`，需有
 *      `manifest.json` 与 `textures/terrain_texture.json`）；
 *   2. `Mojang/bedrock-samples` 官方仓库（`main/version.json` 判版本，按
 *      `v<version>` tag 拉取贴图索引 JSON）；
 *   3. 上一次成功构建的本地缓存。
 *
 * 只缓存“键 → 路径 / 路径 → 键”的索引 JSON，不下载、不缓存任何 PNG，
 * 也不把 Mojang 资产打进安装包或导出包（EULA 限制）。
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const BEDROCK_SAMPLES_RAW = 'https://raw.githubusercontent.com/Mojang/bedrock-samples';
export const BEDROCK_SAMPLES_VERSION_URL = `${BEDROCK_SAMPLES_RAW}/main/version.json`;

const CACHE_FILE_NAME = 'vanilla-index.json';
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;
const USER_AGENT = 'LingHue-Texture-Maker';

/** 同一缓存目录联网失败后 5 分钟内不再重试，避免每次校验都等 8 秒超时。 */
const networkFailureUntil = new Map<string, number>();

export type BedrockVanillaIndexSource = 'github' | 'local-client' | 'cache' | 'none';

export interface BedrockVanillaIndexResult {
  index: BedrockVanillaIndex | null;
  source: BedrockVanillaIndexSource;
  /** 版本号或索引指纹发生变化（Mojang 更新了原版内容）。 */
  updated: boolean;
  previousVersion: string | null;
  checkedAt: number | null;
  diff: BedrockVanillaIndexDiff | null;
  error?: string;
}

export interface LoadBedrockVanillaIndexOptions {
  /** 索引缓存目录，通常是 `<userData>/bedrock-vanilla`。 */
  cacheDir: string;
  /** 注入 Electron `net.fetch`；缺省则完全离线（只用缓存/本地包）。 */
  fetchImpl?: FetchLike;
  /** 忽略 6 小时间隔，强制联网核对一次。 */
  forceRefresh?: boolean;
  /**
   * 项目要导出的最低基岩版本；缓存索引比它旧时自动联网刷新，
   * 保证“导出新版本包”不会继续用旧索引。
   */
  minVersion?: string;
  /** `false` 时只读缓存/本地包，供导出校验面板快速返回。 */
  allowNetwork?: boolean;
  checkIntervalMs?: number;
  now?: () => number;
  /** 额外的本地原版包目录；缺省自动探测 Windows 客户端路径。 */
  localRoots?: string[];
  env?: NodeJS.ProcessEnv;
}

interface BedrockVanillaCacheFile {
  formatVersion: 1;
  checkedAt: number;
  fingerprint: string;
  index: BedrockVanillaIndex;
}

export interface BedrockSamplesPackUrls {
  ref: string;
  terrain: string;
  item: string;
  flipbook: string;
  texturesList: string;
  blocks: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function numericParts(version: string): number[] {
  return version
    .split(/[^0-9]+/)
    .filter((part) => part.length > 0)
    .map(Number);
}

/** 只取前 3 段，避免 `1.21.90` 与 `1.21.90.3` 被判定为不同发行版。 */
function majorMinorPatch(version: string): string {
  return numericParts(version).slice(0, 3).join('.');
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

/**
 * 解析 `bedrock-samples/version.json`：
 * `{ "latest": { "version": "1.26.60.5" }, "1.26.60.5": { ... } }`。
 * `latest` 缺失时退化为“选最大的版本号键”。
 */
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

/** 官方仓库里某一版本的原版资源包 JSON 地址。 */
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

/** Windows 上可能存在的本地原版包目录（只读探测，失败静默忽略）。 */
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

async function fetchJson(fetchImpl: FetchLike, url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<unknown> {
  if (!/^https:\/\//i.test(url)) throw new Error(`下载地址不合法：${url}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': USER_AGENT },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseJsonText(await response.text());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mojang 官方 samples 的 JSON 文件带 `//` 说明注释（例如
 * `// Do not copy this file directly ...`），标准 `JSON.parse` 会直接失败。
 * 解析逻辑在 `@shared/jsonText`，导出层也共用同一份容错解析。
 */
export { parseJsonText } from '@shared/jsonText';

async function fetchOptionalJson(fetchImpl: FetchLike, url: string): Promise<unknown | null> {
  try {
    return await fetchJson(fetchImpl, url);
  } catch {
    return null;
  }
}

function versionFromArray(value: unknown): string | null {
  if (Array.isArray(value) && value.every((part) => typeof part === 'number')) return value.join('.');
  if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}

/**
 * 本地原版包的 `manifest.header.version` 是**资源包自身版本**（官方 samples 常为
 * `[0,0,1]`），不能代表游戏版本；优先用 `min_engine_version`，它才是游戏版本。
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
    // 客户端会有 `vanilla_1.21.90` 这类分版本目录，比 manifest 的
    // min_engine_version 更精确；没有目录版本时再退回 manifest。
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

function expandLocalRoots(roots: string[]): string[] {
  const expanded: string[] = [];
  for (const root of roots) {
    if (root.includes('*')) {
      // 只支持 `.../Users/*/...` 这一种通配，避免引入 glob 依赖。
      const [before, after] = root.split('*');
      if (!before || !after) continue;
      try {
        const parent = path.dirname(before);
        const entries = readdirSync(parent, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) expanded.push(`${before}${entry.name}${after}`);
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

/**
 * 读取/刷新基岩原版索引。永不抛出：网络失败时返回缓存或本地包，
 * 并通过 `error` 让导出报告解释降级原因。
 */
export async function loadBedrockVanillaIndex(
  options: LoadBedrockVanillaIndexOptions,
): Promise<BedrockVanillaIndexResult> {
  const cacheDir = options.cacheDir;
  const cachePath = path.join(cacheDir, CACHE_FILE_NAME);
  const now = (options.now ?? Date.now)();
  const interval = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
  const cache = await readCache(cachePath);

  let index = cache?.index ?? null;
  let source: BedrockVanillaIndexSource = index ? 'cache' : 'none';
  let checkedAt: number | null = cache?.checkedAt ?? null;

  const localRoots = options.localRoots ?? defaultLocalBedrockPackRoots(options.env);
  const local = await readBestLocalIndex(localRoots);
  if (local && (!index || compareBedrockVersions(local.version, index.version) > 0)) {
    index = local;
    source = 'local-client';
  }

  const allowNetwork = options.allowNetwork !== false && Boolean(options.fetchImpl);
  const coolingDown = (networkFailureUntil.get(cacheDir) ?? 0) > now;
  const stale = checkedAt === null || now - checkedAt >= interval;
  const behindTarget =
    Boolean(options.minVersion) &&
    Boolean(index) &&
    compareBedrockVersions(majorMinorPatch(index!.version), majorMinorPatch(options.minVersion!)) < 0;
  const shouldRefresh = allowNetwork && !coolingDown && (options.forceRefresh || !index || stale || behindTarget);
  if (!shouldRefresh) {
    return {
      index,
      source,
      updated: false,
      previousVersion: null,
      checkedAt,
      diff: null,
    };
  }

  const fetchImpl = options.fetchImpl!;
  try {
    const latest = parseBedrockSamplesVersion(await fetchJson(fetchImpl, BEDROCK_SAMPLES_VERSION_URL));
    if (!latest) throw new Error('官方 version.json 中没有可用版本号');
    networkFailureUntil.delete(cacheDir);

    // 本地客户端比官方 samples 还新时，不要用旧索引把它降级覆盖。
    if (index && compareBedrockVersions(latest, index.version) < 0) {
      await writeCache(cachePath, index, now).catch(() => undefined);
      return {
        index,
        source,
        updated: false,
        previousVersion: null,
        checkedAt: now,
        diff: null,
      };
    }

    // 版本未变且不是强制刷新：只更新核对时间，避免每次导出发送 5 个请求。
    if (index && index.version === latest && !options.forceRefresh) {
      try {
        await writeCache(cachePath, index, now);
      } catch {
        // 缓存目录只读不应让刚拿到的索引失效。
      }
      return {
        index,
        source,
        updated: false,
        previousVersion: null,
        checkedAt: now,
        diff: null,
      };
    }

    const urls = bedrockSamplesPackUrls(latest);
    const [terrain, item, flipbook, texturesList, blocks] = await Promise.all([
      fetchJson(fetchImpl, urls.terrain),
      fetchJson(fetchImpl, urls.item),
      fetchOptionalJson(fetchImpl, urls.flipbook),
      fetchOptionalJson(fetchImpl, urls.texturesList),
      fetchOptionalJson(fetchImpl, urls.blocks),
    ]);

    const next = buildVanillaIndex({
      version: latest,
      source: 'github',
      terrain,
      item,
      flipbook,
      texturesList,
      blocks,
    });
    const previous = index;
    const previousFingerprint = cache?.fingerprint ?? (previous ? fingerprintVanillaIndex(previous) : '');
    // 首次建立索引不算“Mojang 更新”；只有已有索引且版本/指纹变化才提示。
    const changed =
      Boolean(previous) &&
      (previous!.version !== latest || fingerprintVanillaIndex(next) !== previousFingerprint);
    const diff = previous ? diffVanillaIndex(previous, next) : null;

    await writeCache(cachePath, next, now).catch(() => undefined);
    return {
      index: next,
      source: 'github',
      updated: changed,
      previousVersion: previous?.version ?? null,
      checkedAt: now,
      diff,
    };
  } catch (error) {
    networkFailureUntil.set(cacheDir, now + FAILURE_COOLDOWN_MS);
    return {
      index,
      source,
      updated: false,
      previousVersion: null,
      checkedAt,
      diff: null,
      error: errorMessage(error),
    };
  }
}
