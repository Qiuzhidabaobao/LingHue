import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseJsonText } from '@shared/jsonText';
import { writeFileAtomic } from '../utils/fsx';
import { BEDROCK_SAMPLES_RAW, type FetchLike } from './bedrockVanillaService';

/**
 * Mojang 官方基岩版实体模型提供器（vanilla mob-model 回退）。
 *
 * 渲染端按模型文件名（例如 `pig`、`horse_v3`）读取官方 `bedrock-samples`
 * 的 `*.geo.json`。成功响应的文本缓存到
 * `<userData>/vanilla-entity-models/main/<name>.geo.json`，重复打开或离线时
 * 不再访问网络。任何失败（名称非法、404、超时、内容损坏）都返回 null，
 * 不会把异常抛给渲染端。
 */

export type { FetchLike };

/** 官方缓存对应的分支，同时作为返回给渲染端的版本标识。 */
export const VANILLA_ENTITY_MODEL_VERSION = 'main';

/** `bedrock-samples` 的 jsDelivr 镜像（主地址失败时的回退）。 */
export const BEDROCK_SAMPLES_MIRROR = 'https://cdn.jsdelivr.net/gh/Mojang/bedrock-samples@main';

/** 单个模型最大 2 MB；官方实体模型文件远小于此。 */
export const VANILLA_ENTITY_MODEL_MAX_BYTES = 2 * 1024 * 1024;

/** 单次网络尝试的超时（毫秒）。 */
export const VANILLA_ENTITY_MODEL_TIMEOUT_MS = 12_000;

const NAME_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;

export interface VanillaEntityModel {
  version: string;
  text: string;
}

export interface VanillaEntityModelUrls {
  primary: string;
  mirror: string;
}

export interface VanillaEntityModelProviderOptions {
  /** 缓存目录，通常是 `<userData>/vanilla-entity-models/main`。 */
  cacheDir: string;
  /** 网络实现；缺省时只读磁盘缓存。IPC 传入 `(input, init) => net.fetch(input, init)`。 */
  fetchImpl?: FetchLike;
  /** 单次网络尝试的超时（毫秒）；测试可注入较小值。 */
  timeoutMs?: number;
}

/** 模型名必须是单个安全的文件名词干，不能包含路径分隔符。 */
export function isValidVanillaEntityModelName(name: unknown): name is string {
  return typeof name === 'string' && NAME_PATTERN.test(name);
}

/** `<userData>/vanilla-entity-models/main`。 */
export function vanillaEntityModelsCacheDir(userDataDir: string): string {
  return path.join(userDataDir, 'vanilla-entity-models', VANILLA_ENTITY_MODEL_VERSION);
}

/** 官方主地址与镜像地址。 */
export function vanillaEntityModelUrls(name: string): VanillaEntityModelUrls {
  const relative = `resource_pack/models/entity/${name}.geo.json`;
  return {
    primary: `${BEDROCK_SAMPLES_RAW}/${VANILLA_ENTITY_MODEL_VERSION}/${relative}`,
    mirror: `${BEDROCK_SAMPLES_MIRROR}/${relative}`,
  };
}

/**
 * 官方 geo.json 的内容检查：不超过 2 MB、以对象开头（允许官方文件开头的注释）
 * 并且能解析为 JSON 对象。HTML 错误页、JSON 数组和截断的文件都会返回 false。
 */
export function isValidVanillaEntityModelText(text: unknown): text is string {
  if (typeof text !== 'string' || text.length === 0) return false;
  if (Buffer.byteLength(text, 'utf8') > VANILLA_ENTITY_MODEL_MAX_BYTES) return false;
  const source = text.replace(/^\uFEFF/, '');
  const trimmed = source.trimStart();
  const startsLikeObject = trimmed.startsWith('{') || trimmed.startsWith('//') || trimmed.startsWith('/*');
  if (!startsLikeObject) return false;
  try {
    const parsed = parseJsonText(source);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * 官方实体模型加载器：内存缓存 + 磁盘缓存 + 同模型并发去重。
 * 同一实例内相同模型名的并发 `get()` 共享一个请求；失败不会被缓存。
 */
export class VanillaEntityModelProvider {
  private readonly cacheDir: string;
  private readonly fetchImpl?: FetchLike;
  private readonly timeoutMs: number;
  private readonly memory = new Map<string, VanillaEntityModel>();
  private readonly inFlight = new Map<string, Promise<VanillaEntityModel | null>>();

  constructor(options: VanillaEntityModelProviderOptions) {
    this.cacheDir = options.cacheDir;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs =
      typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : VANILLA_ENTITY_MODEL_TIMEOUT_MS;
  }

  /**
   * 按模型名读取官方 geo.json。永不抛出：名称非法、缓存缺失且网络失败时返回 null。
   */
  get(name: unknown): Promise<VanillaEntityModel | null> {
    if (!isValidVanillaEntityModelName(name)) return Promise.resolve(null);
    const cached = this.memory.get(name);
    if (cached) return Promise.resolve(cached);
    const pending = this.inFlight.get(name);
    if (pending) return pending;
    let task: Promise<VanillaEntityModel | null>;
    task = this.load(name)
      .then((text) => {
        if (text === null) return null;
        const model: VanillaEntityModel = { version: VANILLA_ENTITY_MODEL_VERSION, text };
        this.memory.set(name, model);
        return model;
      })
      .catch(() => null)
      .finally(() => {
        if (this.inFlight.get(name) === task) this.inFlight.delete(name);
      });
    this.inFlight.set(name, task);
    return task;
  }

  private cacheFile(name: string): string {
    return path.join(this.cacheDir, `${name}.geo.json`);
  }

  private async load(name: string): Promise<string | null> {
    const fromDisk = await this.readFromDisk(name);
    if (fromDisk !== null) return fromDisk;
    if (!this.fetchImpl) return null;
    const urls = vanillaEntityModelUrls(name);
    for (const url of [urls.primary, urls.mirror]) {
      const text = await this.fetchText(url);
      if (text === null) continue;
      await this.writeToDisk(name, text).catch(() => undefined);
      return text;
    }
    return null;
  }

  private async readFromDisk(name: string): Promise<string | null> {
    try {
      const text = await fs.readFile(this.cacheFile(name), 'utf8');
      return isValidVanillaEntityModelText(text) ? text : null;
    } catch {
      return null;
    }
  }

  private async writeToDisk(name: string, text: string): Promise<void> {
    await writeFileAtomic(this.cacheFile(name), text);
  }

  /** 单次尝试：超时（即使 fetch 不响应 AbortSignal 也能结束）或失败时返回 null。 */
  private async fetchText(url: string): Promise<string | null> {
    const fetchImpl = this.fetchImpl;
    if (!fetchImpl || !/^https:\/\//i.test(url)) return null;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (async (): Promise<string | null> => {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { 'user-agent': 'LingHue-Texture-Maker' },
      });
      if (!response?.ok) return null;
      const declared = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > VANILLA_ENTITY_MODEL_MAX_BYTES) return null;
      const text = await response.text();
      return isValidVanillaEntityModelText(text) ? text : null;
    })();
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([attempt, timeout]);
    } catch {
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

const sharedProviders = new Map<string, VanillaEntityModelProvider>();

/**
 * 进程内共享提供器：相同缓存目录复用内存缓存和并发去重，
 * 让多次 IPC 调用（含创作者模式）无需各自访问磁盘/网络。
 */
export function getVanillaEntityModelProvider(
  options: VanillaEntityModelProviderOptions,
): VanillaEntityModelProvider {
  const key = path.resolve(options.cacheDir);
  let provider = sharedProviders.get(key);
  if (!provider) {
    provider = new VanillaEntityModelProvider(options);
    sharedProviders.set(key, provider);
  }
  return provider;
}
