// 基岩版原版资源包索引（纯逻辑层）。
//
// 输入是 Mojang `bedrock-samples` 仓库（或本地客户端 `resource_packs/vanilla`）
// 里的 `terrain_texture.json`、`item_texture.json`、`flipbook_textures.json`、
// `textures_list.json`、`blocks.json` 解析后的 JSON 对象，输出一份可序列化的
// 紧凑索引，供主进程服务和导出引擎做“Java 贴图名 → 基岩贴图路径/图集键”查找。
//
// 本模块不做任何文件系统、网络或 Electron 访问，主进程、测试与后续工具可共享。

/** 图集分类：方块贴图与物品贴图。 */
export type BedrockTextureCategory = 'blocks' | 'items';

/** 翻页动画（flipbook）在原版包里的条目信息。 */
export interface BedrockFlipbookInfo {
  /** `atlas_tile`：翻页动画在 terrain 图集里使用的短键。 */
  atlasTile?: string;
  /** `replicate`：原版用于复制帧的数值。 */
  replicate?: number;
  /** `ticks_per_frame`：每帧停留 tick；用于检测 Mojang 调整动画速度。 */
  ticksPerFrame?: number;
  /** `frames` 数组的稳定指纹；用于检测帧序/帧数变化。 */
  framesHash?: string;
}

/** 索引规模统计。 */
export interface BedrockVanillaIndexStats {
  terrainKeys: number;
  itemKeys: number;
  textureFiles: number;
  flipbooks: number;
  blockIds: number;
}

/** 一份已构建的基岩原版索引。 */
export interface BedrockVanillaIndex {
  formatVersion: 1;
  /** 原版包版本，例如 "1.26.60.5" */
  version: string;
  /** 数据来源标记，由调用方写入，例如 "github" / "local-client" / "cache" */
  source: string;
  /** ISO 时间 */
  fetchedAt: string;
  /** terrain_texture.json: 键 -> 路径数组（路径形如 textures/blocks/stone，不带 .png） */
  terrainKeys: Record<string, string[]>;
  /** item_texture.json: 键 -> 路径数组 */
  itemKeys: Record<string, string[]>;
  /** 路径 -> 引用它的 terrain 键（可能多个） */
  terrainKeysByPath: Record<string, string[]>;
  itemKeysByPath: Record<string, string[]>;
  /** 原版包内全部贴图路径（不含 .png），已排序去重 */
  textureFiles: string[];
  /** flipbook_texture 路径 -> 原版条目信息 */
  flipbooks: Record<string, BedrockFlipbookInfo>;
  /** blocks.json: 方块 id -> 它引用的贴图键（不是路径） */
  blockTextures: Record<string, string[]>;
  stats: BedrockVanillaIndexStats;
}

/** `buildVanillaIndex` 的输入：调用方负责读取 JSON，本模块只解析。 */
export interface BedrockVanillaIndexInput {
  version: string;
  source: string;
  fetchedAt?: string;
  terrain: unknown;
  item: unknown;
  flipbook?: unknown;
  texturesList?: unknown;
  blocks?: unknown;
  /** 额外已知的贴图路径（本地目录扫描结果），可省略 */
  textureFiles?: string[];
}

/** 一次贴图查找的命中结果。 */
export interface VanillaTextureMatch {
  /** textures/blocks/stone_granite（不带 .png） */
  path: string;
  /** 引用该路径的图集键；路径未被任何键引用时为空数组 */
  keys: string[];
  matchedBy: 'path' | 'key';
}

/** 两版索引之间的键/文件差异。 */
export interface BedrockVanillaIndexDiff {
  addedTerrainKeys: string[];
  removedTerrainKeys: string[];
  addedItemKeys: string[];
  removedItemKeys: string[];
  addedFiles: string[];
  removedFiles: string[];
  addedFlipbooks: string[];
  removedFlipbooks: string[];
  /** 同一 flipbook 路径的 `atlasTile` 或 `replicate` 发生变化。 */
  changedFlipbooks: string[];
}

const TEXTURES_PREFIX = 'textures/';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 去重并保持首次出现顺序。 */
function dedupe(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * 把任意路径/名称规范化为 `textures/...` 形式（不带 .png、正斜杠、小写）。
 *
 * 支持三种常见写法：
 * - 基岩路径：`textures/blocks/stone`、`blocks/stone`；
 * - Java 路径：`assets/minecraft/textures/block/stone.png`（`block`/`item` 会改成
 *   基岩的 `blocks`/`items`）；
 * - 带命名空间前缀的路径：`minecraft/textures/blocks/stone`。
 *
 * 只有文件名、没有贴图目录的裸名（例如 `granite`）无法判断分类，返回 null；
 * 调用方（`resolveVanillaTexture`）会按分类自行补全。
 */
export function normalizeTexturePath(value: string): string | null {
  if (typeof value !== 'string') return null;
  let path = value.trim().replace(/\\/g, '/');
  if (!path) return null;
  path = path
    .replace(/\/{2,}/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  path = path.replace(/\.png$/i, '').trim();
  if (!path) return null;
  path = path.toLowerCase();

  let rest: string | null = null;
  const assetsMatch = /^assets\/[^/]+\/textures\/(.+)$/.exec(path);
  if (assetsMatch) {
    rest = assetsMatch[1];
  } else if (path.startsWith('assets/')) {
    // `assets/.../models/...` 等不是贴图路径。
    return null;
  }

  if (rest === null) {
    const namespaced = /^[^/]+\/textures\/(.+)$/.exec(path);
    if (namespaced) rest = namespaced[1];
  }
  if (rest === null) {
    const direct = /^textures\/(.+)$/.exec(path);
    if (direct) rest = direct[1];
  }
  if (rest === null) {
    if (!path.includes('/')) return null;
    rest = path;
  }

  const segments = rest.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2) return null;
  if (segments[0] === 'block') segments[0] = 'blocks';
  else if (segments[0] === 'item') segments[0] = 'items';
  return `${TEXTURES_PREFIX}${segments.join('/')}`;
}

/** 取出文件里的 `texture_data`；也容忍直接传入数据表本身。 */
function textureDataOf(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  if (isRecord(raw.texture_data)) return raw.texture_data;
  if (hasOwn(raw, 'texture_data') || hasOwn(raw, 'resource_pack_name') || hasOwn(raw, 'texture_name')) {
    return {};
  }
  return raw;
}

/**
 * 递归收集一个 texture_data 值里的贴图路径。
 *
 * 兼容字符串、字符串数组、`{ path, overlay_color }`、`{ textures: ... }` 以及
 * 数组里重复出现的同一路径。`quad`、`tint_color` 等无关字段会被忽略。
 */
function collectTexturePaths(value: unknown, out: string[], depth = 0): void {
  if (depth > 6) return;
  if (typeof value === 'string') {
    const path = normalizeTexturePath(value);
    if (path) out.push(path);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTexturePaths(item, out, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value.path === 'string') {
    collectTexturePaths(value.path, out, depth + 1);
    return;
  }
  // 旧版 blocks/terrain 数据把随机变体放在 `textures.variations` 里，
  // 元素形如 `{ path: "textures/blocks/x", weight: 2 }`；weight 与颜色字段忽略。
  if (hasOwn(value, 'textures')) collectTexturePaths(value.textures, out, depth + 1);
  if (hasOwn(value, 'variations')) collectTexturePaths(value.variations, out, depth + 1);
}

/** 解析 terrain_texture.json 或 item_texture.json 的 `texture_data`。 */
export function parseTextureData(raw: unknown): Record<string, string[]> {
  const data = textureDataOf(raw);
  const result: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(data)) {
    const paths: string[] = [];
    collectTexturePaths(value, paths);
    const unique = dedupe(paths);
    if (unique.length > 0) result[key] = unique;
  }
  return result;
}

/** 解析 flipbook_textures.json（顶层数组或 `{ flipbook_textures: [...] }` 包装）。 */
export function parseFlipbookEntries(raw: unknown): Record<string, BedrockFlipbookInfo> {
  let entries: unknown[] = [];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw) && Array.isArray(raw.flipbook_textures)) {
    entries = raw.flipbook_textures;
  }

  const result: Record<string, BedrockFlipbookInfo> = {};
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    if (typeof entry.flipbook_texture !== 'string') continue;
    const path = normalizeTexturePath(entry.flipbook_texture);
    if (!path) continue;

    // 同一路径可能有多条（atlas_index 不同）：合并成一条，各自保留第一个有效值。
    const info: BedrockFlipbookInfo = result[path] ?? {};
    if (info.atlasTile === undefined && typeof entry.atlas_tile === 'string') {
      const atlasTile = entry.atlas_tile.trim();
      if (atlasTile) info.atlasTile = atlasTile;
    }
    if (info.replicate === undefined && typeof entry.replicate === 'number' && Number.isFinite(entry.replicate)) {
      info.replicate = entry.replicate;
    }
    if (
      info.ticksPerFrame === undefined &&
      typeof entry.ticks_per_frame === 'number' &&
      Number.isFinite(entry.ticks_per_frame)
    ) {
      info.ticksPerFrame = entry.ticks_per_frame;
    }
    if (info.framesHash === undefined && Array.isArray(entry.frames)) {
      const frames = entry.frames.filter((frame): frame is number => typeof frame === 'number');
      if (frames.length > 0) info.framesHash = fnv1a64(frames.join(','));
    }
    result[path] = info;
  }
  return result;
}

/** 解析 textures_list.json（字符串数组，可能不带 textures/ 前缀）。 */
export function parseTexturesList(raw: unknown): string[] {
  let entries: unknown[] = [];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw) && Array.isArray(raw.textures)) {
    entries = raw.textures;
  }

  const paths: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const path = normalizeTexturePath(entry);
    if (path) paths.push(path);
  }
  return dedupe(paths);
}

/** 递归收集 blocks.json 某个 `textures` 节点下的全部字符串值。 */
function collectTextureKeys(value: unknown, out: string[], depth = 0): void {
  if (depth > 6) return;
  if (typeof value === 'string') {
    const key = value.trim();
    if (key) out.push(key);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTextureKeys(item, out, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const nested of Object.values(value)) collectTextureKeys(nested, out, depth + 1);
}

/**
 * 在方块定义里递归查找 `textures` 节点，包括 `variations` 里的覆盖项。
 * `sound` 等非 textures 字段不会被当成贴图键。
 */
function collectBlockTextureKeys(node: unknown, out: string[], depth = 0): void {
  if (depth > 8) return;
  if (Array.isArray(node)) {
    for (const item of node) collectBlockTextureKeys(item, out, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'textures') {
      collectTextureKeys(value, out, depth + 1);
      continue;
    }
    if (key === 'format_version') continue;
    if (typeof value === 'object' && value !== null) collectBlockTextureKeys(value, out, depth + 1);
  }
}

/** 解析 blocks.json，返回 方块 id -> 贴图键列表。 */
export function parseBlockTextures(raw: unknown): Record<string, string[]> {
  if (!isRecord(raw)) return {};
  const result: Record<string, string[]> = {};
  for (const [blockId, value] of Object.entries(raw)) {
    if (blockId === 'format_version') continue;
    if (!isRecord(value)) continue;
    const keys: string[] = [];
    collectBlockTextureKeys(value, keys);
    result[blockId] = dedupe(keys);
  }
  return result;
}

/** 由 键 -> 路径 表反向构建 路径 -> 键 表（同一路径的键去重）。 */
function invertKeys(keys: Record<string, string[]>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [key, paths] of Object.entries(keys)) {
    for (const path of paths) {
      const list = result[path] ?? (result[path] = []);
      if (!list.includes(key)) list.push(key);
    }
  }
  return result;
}

/** 构建一份完整的原版索引；输入里的非法条目会被安全跳过。 */
export function buildVanillaIndex(input: BedrockVanillaIndexInput): BedrockVanillaIndex {
  const terrainKeys = parseTextureData(input.terrain);
  const itemKeys = parseTextureData(input.item);
  const flipbooks = parseFlipbookEntries(input.flipbook);
  const texturesList = parseTexturesList(input.texturesList);
  const blockTextures = parseBlockTextures(input.blocks);

  const files = new Set<string>();
  for (const path of texturesList) files.add(path);
  for (const paths of Object.values(terrainKeys)) {
    for (const path of paths) files.add(path);
  }
  for (const paths of Object.values(itemKeys)) {
    for (const path of paths) files.add(path);
  }
  for (const path of Object.keys(flipbooks)) files.add(path);
  for (const extra of input.textureFiles ?? []) {
    if (typeof extra !== 'string') continue;
    const path = normalizeTexturePath(extra);
    if (path) files.add(path);
  }

  const textureFiles = [...files].sort();
  const version = typeof input.version === 'string' && input.version.trim() ? input.version.trim() : 'unknown';
  const source = typeof input.source === 'string' && input.source.trim() ? input.source.trim() : 'unknown';
  const fetchedAt =
    typeof input.fetchedAt === 'string' && input.fetchedAt.trim() ? input.fetchedAt : new Date().toISOString();

  return {
    formatVersion: 1,
    version,
    source,
    fetchedAt,
    terrainKeys,
    itemKeys,
    terrainKeysByPath: invertKeys(terrainKeys),
    itemKeysByPath: invertKeys(itemKeys),
    textureFiles,
    flipbooks,
    blockTextures,
    stats: {
      terrainKeys: Object.keys(terrainKeys).length,
      itemKeys: Object.keys(itemKeys).length,
      textureFiles: textureFiles.length,
      flipbooks: Object.keys(flipbooks).length,
      blockIds: Object.keys(blockTextures).length,
    },
  };
}

/** 从 `textures/<category>/<name>` 里取出图集键（去掉目录前缀）。 */
function keyFromTexturePath(path: string, category: BedrockTextureCategory): string {
  const rest = path.startsWith(TEXTURES_PREFIX) ? path.slice(TEXTURES_PREFIX.length) : path;
  const slash = rest.indexOf('/');
  if (slash < 0) return rest;
  const folder = rest.slice(0, slash);
  if (folder === 'blocks' || folder === 'items' || folder === 'block' || folder === 'item' || folder === category) {
    return rest.slice(slash + 1);
  }
  return rest;
}

interface TextureLookup {
  path: string;
  key: string;
}

/** 把一个候选名拆成“完整路径 + 图集键”两种查找形式。 */
function toTextureLookup(candidate: string, category: BedrockTextureCategory): TextureLookup | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;

  const normalized = normalizeTexturePath(trimmed);
  if (normalized) {
    return { path: normalized, key: keyFromTexturePath(normalized, category) };
  }

  // 裸名（`granite`）无法从 normalizeTexturePath 推断分类，按当前分类补全。
  const bare = trimmed
    .replace(/\\/g, '/')
    .replace(/\.png$/i, '')
    .replace(/^\/+|\/+$/g, '')
    .trim()
    .toLowerCase();
  if (!bare || bare.includes('/')) return null;
  return { path: `${TEXTURES_PREFIX}${category}/${bare}`, key: bare };
}

/** 先精确查键，再按小写做一次大小写不敏感回退。 */
function findKey(table: Record<string, string[]>, key: string): string | null {
  if (hasOwn(table, key)) return key;
  const lower = key.toLowerCase();
  for (const candidate of Object.keys(table)) {
    if (candidate.toLowerCase() === lower) return candidate;
  }
  return null;
}

/** 按候选名依次查找：先按完整路径，再按图集键；命中即返回。 */
export function resolveVanillaTexture(
  index: BedrockVanillaIndex,
  category: BedrockTextureCategory,
  candidateNames: string[],
): VanillaTextureMatch | null {
  const keys = category === 'blocks' ? index.terrainKeys : index.itemKeys;
  const keysByPath = category === 'blocks' ? index.terrainKeysByPath : index.itemKeysByPath;

  for (const candidate of candidateNames) {
    if (typeof candidate !== 'string') continue;
    const lookup = toTextureLookup(candidate, category);
    if (!lookup) continue;

    if (index.textureFiles.includes(lookup.path)) {
      return {
        path: lookup.path,
        keys: [...(keysByPath[lookup.path] ?? [])],
        matchedBy: 'path',
      };
    }

    const found = findKey(keys, lookup.key);
    if (!found) continue;
    const paths = keys[found];
    if (!Array.isArray(paths) || paths.length === 0) continue;
    return { path: paths[0], keys: [found], matchedBy: 'key' };
  }
  return null;
}

/** 路径是否存在于原版包（不含 .png）。 */
export function isVanillaTexturePath(index: BedrockVanillaIndex, path: string): boolean {
  const normalized = normalizeTexturePath(path);
  if (!normalized) return false;
  return index.textureFiles.includes(normalized);
}

function addedKeys(next: Set<string>, previous: Set<string>): string[] {
  return [...next].filter((key) => !previous.has(key)).sort();
}

/** 两个 flipbook 条目的可见字段是否不同（缺省值视作相同）。 */
function flipbookChanged(previous: BedrockFlipbookInfo | undefined, next: BedrockFlipbookInfo | undefined): boolean {
  return (
    (previous?.atlasTile ?? null) !== (next?.atlasTile ?? null) ||
    (previous?.replicate ?? null) !== (next?.replicate ?? null) ||
    (previous?.ticksPerFrame ?? null) !== (next?.ticksPerFrame ?? null) ||
    (previous?.framesHash ?? null) !== (next?.framesHash ?? null)
  );
}

/** 对比两版索引的键集合与文件集合；previous 为空时全部算新增。 */
export function diffVanillaIndex(
  previous: BedrockVanillaIndex | null | undefined,
  next: BedrockVanillaIndex,
): BedrockVanillaIndexDiff {
  const previousTerrain = new Set(Object.keys(previous?.terrainKeys ?? {}));
  const previousItem = new Set(Object.keys(previous?.itemKeys ?? {}));
  const previousFiles = new Set(previous?.textureFiles ?? []);
  const previousFlipbooks: Record<string, BedrockFlipbookInfo> = previous?.flipbooks ?? {};
  const nextTerrain = new Set(Object.keys(next.terrainKeys));
  const nextItem = new Set(Object.keys(next.itemKeys));
  const nextFiles = new Set(next.textureFiles);
  const nextFlipbooks = next.flipbooks;

  const changedFlipbooks: string[] = [];
  for (const path of Object.keys(nextFlipbooks)) {
    if (!hasOwn(previousFlipbooks, path)) continue;
    if (flipbookChanged(previousFlipbooks[path], nextFlipbooks[path])) changedFlipbooks.push(path);
  }

  return {
    addedTerrainKeys: addedKeys(nextTerrain, previousTerrain),
    removedTerrainKeys: addedKeys(previousTerrain, nextTerrain),
    addedItemKeys: addedKeys(nextItem, previousItem),
    removedItemKeys: addedKeys(previousItem, nextItem),
    addedFiles: addedKeys(nextFiles, previousFiles),
    removedFiles: addedKeys(previousFiles, nextFiles),
    addedFlipbooks: addedKeys(new Set(Object.keys(nextFlipbooks)), new Set(Object.keys(previousFlipbooks))),
    removedFlipbooks: addedKeys(new Set(Object.keys(previousFlipbooks)), new Set(Object.keys(nextFlipbooks))),
    changedFlipbooks: changedFlipbooks.sort(),
  };
}

/** 64 位 FNV-1a（按 UTF-8 字节），返回 16 位小写十六进制。 */
function fnv1a64(value: string): string {
  const offsetBasis = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(value);
  let hash = offsetBasis;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * 对索引内容生成稳定指纹，用于“版本号没变但 Mojang 重发了包”的检测。
 *
 * 参与计算的只有内容字段：`version`、排序后的 terrain/item 键、排序后的
 * `textureFiles`，以及排序后的 flipbook 条目（路径 + atlasTile + replicate）。
 * `source` / `fetchedAt` / `stats` 不参与，因此同一份内容无论从哪里抓取、何时
 * 抓取，指纹都相同；记录键的插入顺序也不会影响结果。
 */
export function fingerprintVanillaIndex(index: BedrockVanillaIndex): string {
  const flipbookPaths = Object.keys(index.flipbooks).sort();
  const payload = JSON.stringify({
    version: index.version,
    terrain: Object.entries(index.terrainKeys)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, paths]) => [key, [...paths]]),
    item: Object.entries(index.itemKeys)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, paths]) => [key, [...paths]]),
    files: [...index.textureFiles].sort(),
    flipbooks: flipbookPaths.map((path) => {
      const info = index.flipbooks[path];
      return [path, info?.atlasTile ?? null, info?.replicate ?? null, info?.ticksPerFrame ?? null, info?.framesHash ?? null];
    }),
  });
  return fnv1a64(payload ?? '');
}

/** 一行摘要，用于日志/导出报告。 */
export function summarizeVanillaIndex(index: BedrockVanillaIndex): string {
  const { terrainKeys, itemKeys, textureFiles, flipbooks } = index.stats;
  return `基岩原版 ${index.version}：${terrainKeys} 个方块键 / ${itemKeys} 个物品键 / ${textureFiles} 个贴图 / ${flipbooks} 个翻页动画`;
}
