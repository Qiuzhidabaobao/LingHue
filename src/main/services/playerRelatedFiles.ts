// Player-mode export: resolve every file related to the selected content.
//
// The catalog grouping already covers the models referenced by each
// blockstate. Export goes further: selected blocks also bring their unresolved
// name variants (weighted blockstates, _double, numbered textures), related item
// definitions, OptiFine metadata/animations/CTM tiles, and the transitive
// model/texture/OBJ/MTL closure. All reads stay inside the selected pack.

import path from 'node:path';
import { isRecord, parseJsonText } from '@shared/jsonText';
import { isBlockAssetBase } from '@shared/playerBlocks';
import { blockEntityTexture } from '@shared/atlasNames';

export type PlayerRelatedFileDomain = 'block' | 'entity' | 'item' | 'other';

export interface PlayerRelatedFileResolverOptions {
  /** All pack-relative asset paths. */
  files: readonly string[];
  /** UTF-8 text reader; returns null/undefined for missing or unreadable files. */
  readText(filePath: string): Promise<string | null | undefined>;
  /** Known blockstate ids per namespace, from every imported pack. */
  blockstateIdsByNamespace: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface PlayerRelatedFileRequest {
  group: string;
  id: string;
  kind?: 'block' | 'entity' | 'flat';
  files: readonly string[];
}

type AssetCategory = 'blockstate' | 'model' | 'texture' | 'meta' | 'itemdef';

interface PackAsset {
  path: string;
  namespace: string;
  category: AssetCategory;
  relative: string;
  stem: string;
  owner: string | null;
}

interface OptifineInfo {
  path: string;
  namespace: string;
  rootBase: string;
  dir: string;
  category: string;
  stem: string;
  matchBlocks: string[];
  matchTiles: string[];
  matchItems: string[];
  from: string[];
  to: string[];
  tiles: string[];
}

const OPTIFINE_ALLOWED: Readonly<Record<PlayerRelatedFileDomain, readonly string[]>> = {
  block: ['ctm', 'random', 'anim'],
  entity: ['anim', 'random'],
  item: ['cit'],
  other: [],
};

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed.charAt(0);
    const last = trimmed.charAt(trimmed.length - 1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function splitList(values: readonly string[]): string[] {
  return values.flatMap((value) => value.split(/[\s,]+/)).filter((value) => value.length > 0);
}

function expandTileRange(token: string): string[] {
  const match = /^(\d+)-(\d+)$/.exec(token);
  if (!match) return [token];
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start > 4096) {
    return [token];
  }
  const result: string[] = [];
  for (let index = start; index <= end; index += 1) result.push(String(index));
  return result;
}

function fileStem(value: string): string {
  const base = path.posix.basename(value);
  if (/\.png\.mcmeta$/i.test(base)) return base.slice(0, -'.png.mcmeta'.length).toLowerCase();
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

function hasStemBoundary(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  if (!candidate.startsWith(root)) return false;
  const ch = candidate.charAt(root.length);
  return ch === '_' || ch === '-' || (ch >= '0' && ch <= '9');
}

// Use the catalog's part names plus common alternate/random model suffixes.
// An arbitrary prefix (stone_bricks for stone) does not establish ownership.
function isBlockFamilyStem(stem: string, blockId: string): boolean {
  return isBlockAssetBase(stem, blockId) ||
    (stem.startsWith(blockId) && /^[_-](?:\d+|(?:double|random|variant|[a-z])\d*)$/.test(stem.slice(blockId.length)));
}

function refBaseId(value: string): string {
  let text = value.trim().toLowerCase();
  if (text.startsWith('#')) text = text.slice(1);
  const parts = text.split(':').filter((part) => part.length > 0);
  while (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1]!)) parts.pop();
  return parts.length > 0 ? parts[parts.length - 1]! : text;
}

function referenceStem(value: string): string {
  let text = stripQuotes(value).replace(/\\/g, '/');
  if (text.startsWith('~/')) text = text.slice(2);
  else if (text.startsWith('~')) text = text.slice(1);
  const colon = text.indexOf(':');
  if (colon > 0) text = text.slice(colon + 1);
  return fileStem(text);
}

function referencePath(value: string): string {
  let text = stripQuotes(value).replace(/\\/g, '/').toLowerCase();
  if (text.startsWith('~/')) text = text.slice(2);
  else if (text.startsWith('~')) text = text.slice(1);
  const colon = text.indexOf(':');
  if (colon > 0) text = text.slice(colon + 1);
  return text;
}

function referenceTargetsDirectory(value: string, names: readonly string[]): boolean {
  const parts = referencePath(value).split('/').filter((part) => part.length > 0);
  return parts.slice(0, -1).some((part) => names.includes(part));
}

function referenceTargetsBlock(value: string): boolean {
  return referenceTargetsDirectory(value, ['block', 'blocks']);
}

function referenceTargetsEntity(value: string): boolean {
  return referenceTargetsDirectory(value, ['entity', 'chest']);
}

function referenceTargetsItem(value: string): boolean {
  return referenceTargetsDirectory(value, ['item', 'items']);
}

function splitRef(value: string, defaultNamespace: string): { namespace: string; key: string } | null {
  const text = stripQuotes(value).replace(/\\/g, '/');
  if (!text || text.startsWith('#') || text.includes('..') || /\s/.test(text)) return null;
  let namespace = defaultNamespace.toLowerCase();
  let key = text;
  const colon = text.indexOf(':');
  if (colon > 0) {
    namespace = text.slice(0, colon).toLowerCase();
    key = text.slice(colon + 1);
  }
  key = key.replace(/^\/+/, '');
  if (!/^[a-z0-9_.-]+$/i.test(namespace) || !/^[a-z0-9_./-]+$/i.test(key)) return null;
  return { namespace, key };
}

function packAsset(
  pathValue: string,
  namespace: string,
  category: AssetCategory,
  relative: string,
): Omit<PackAsset, 'owner'> {
  return {
    path: pathValue,
    namespace: namespace.toLowerCase(),
    category,
    relative,
    stem: path.posix.basename(relative).toLowerCase(),
  };
}

function parsePackAsset(filePath: string): Omit<PackAsset, 'owner'> | null {
  let match: RegExpExecArray | null;
  match = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/i.exec(filePath);
  if (match) return packAsset(filePath, match[1]!, 'blockstate', match[2]!);
  match = /^assets\/([^/]+)\/models\/(.+)\.(?:json|obj|b3d)$/i.exec(filePath);
  if (match) return packAsset(filePath, match[1]!, 'model', match[2]!);
  match = /^assets\/([^/]+)\/textures\/(.+)\.png\.mcmeta$/i.exec(filePath);
  if (match) return packAsset(filePath, match[1]!, 'meta', match[2]!);
  match = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(filePath);
  if (match) return packAsset(filePath, match[1]!, 'texture', match[2]!);
  match = /^assets\/([^/]+)\/items\/(.+)\.json$/i.exec(filePath);
  if (match) return packAsset(filePath, match[1]!, 'itemdef', match[2]!);
  return null;
}

function parseOptifineInfo(
  filePath: string,
  namespace: string,
  kind: string,
  relative: string,
  text: string,
): OptifineInfo {
  const values = new Map<string, string[]>();
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim().toLowerCase();
    const value = line.slice(equals + 1).trim();
    const existing = values.get(key);
    if (existing) existing.push(value);
    else values.set(key, [value]);
  }
  const read = (...keys: string[]): string[] =>
    splitList(keys.flatMap((key) => values.get(key) ?? []));
  return {
    path: filePath,
    namespace,
    rootBase: 'assets/' + namespace + '/' + kind + '/',
    dir: path.posix.dirname(filePath),
    category: (relative.split('/')[0] ?? '').toLowerCase(),
    stem: fileStem(filePath),
    matchBlocks: read('matchblocks'),
    matchTiles: read('matchtiles'),
    matchItems: read('matchitems', 'items'),
    from: read('from'),
    to: read('to'),
    tiles: read('tiles'),
  };
}

function namespaceFromFile(filePath: string): string {
  const match = /^assets\/([^/]+)\//i.exec(filePath);
  return match ? match[1]!.toLowerCase() : 'minecraft';
}

function optifineCategoryAllowed(domain: PlayerRelatedFileDomain, category: string): boolean {
  return OPTIFINE_ALLOWED[domain].includes(category.toLowerCase());
}

/**
 * Resolves the complete related-file set for one selected group inside one
 * pack. One resolver instance is cheap to reuse for every group of that pack;
 * it caches file reads, parsed OptiFine metadata and block ownership.
 */
export class PlayerRelatedFileResolver {
  private readonly fileList: string[];
  private readonly files: Set<string>;
  private readonly readText: (filePath: string) => Promise<string | null | undefined>;
  private readonly knownBlockIds: Map<string, ReadonlySet<string>>;
  private readonly assets: PackAsset[] = [];
  private readonly assetByPath = new Map<string, PackAsset>();
  private readonly readCache = new Map<string, Promise<string | null>>();
  private optifinePromise: Promise<OptifineInfo[]> | null = null;

  constructor(options: PlayerRelatedFileResolverOptions) {
    this.fileList = [...new Set(options.files)].sort();
    this.files = new Set(this.fileList);
    this.readText = options.readText;
    this.knownBlockIds = new Map();
    for (const [namespace, ids] of options.blockstateIdsByNamespace) {
      this.knownBlockIds.set(namespace.toLowerCase(), new Set([...ids].map((id) => id.toLowerCase())));
    }
    for (const filePath of this.fileList) {
      const parsed = parsePackAsset(filePath);
      if (!parsed) continue;
      const info: PackAsset = { ...parsed, owner: this.ownerFor(parsed.namespace, parsed.stem) };
      this.assets.push(info);
      this.assetByPath.set(filePath, info);
    }
  }

  async expand(request: PlayerRelatedFileRequest): Promise<string[]> {
    const domain = this.domainFor(request);
    const namespace = this.namespaceFor(request);
    const rootId = this.rootIdFor(request, domain);
    const result = new Set<string>();
    for (const filePath of request.files) result.add(filePath);

    if (domain === 'block' && request.kind === 'block') {
      const blockId = this.blockIdentityFor(request, rootId);
      const entity = blockEntityTexture(request.group);
      if (entity && this.files.has(entity)) result.add(entity);
      for (const info of this.assets) {
        if (info.namespace !== namespace || info.owner !== blockId) continue;
        if (!this.isBlockFamilyAsset(info, blockId)) continue;
        result.add(info.path);
      }
    }

    await this.closeReferences(result);
    if (domain !== 'other') await this.collectOptifine(result, domain, namespace, rootId);
    this.addTexturePairs(result);
    return [...result].sort();
  }

  private domainFor(request: PlayerRelatedFileRequest): PlayerRelatedFileDomain {
    if (request.kind === 'block' || /^[^:]+:block:/.test(request.group)) return 'block';
    if (
      request.kind === 'entity' ||
      request.files.some((file) => /^assets\/[^/]+\/textures\/(?:entity|chest)\//i.test(file))
    ) {
      return 'entity';
    }
    if (
      /^[^:]+:item:/.test(request.group) ||
      request.files.some((file) => /^assets\/[^/]+\/(?:models\/item|textures\/item|items)\//i.test(file))
    ) {
      return 'item';
    }
    return 'other';
  }

  private namespaceFor(request: PlayerRelatedFileRequest): string {
    const groupMatch = /^([^:]+):block:/.exec(request.group);
    if (groupMatch) return groupMatch[1]!.toLowerCase();
    const colon = request.id.indexOf(':');
    if (colon > 0) return request.id.slice(0, colon).toLowerCase();
    for (const file of request.files) {
      const match = /^assets\/([^/]+)\//i.exec(file);
      if (match) return match[1]!.toLowerCase();
    }
    return 'minecraft';
  }

  private rootIdFor(request: PlayerRelatedFileRequest, domain: PlayerRelatedFileDomain): string {
    if (domain === 'block') {
      const blockMatch = /^[^:]+:block:(.+)$/.exec(request.group);
      if (blockMatch) return blockMatch[1]!.toLowerCase();
    }
    const colon = request.id.indexOf(':');
    const base = colon >= 0 ? request.id.slice(colon + 1) : request.id;
    return base.toLowerCase();
  }

  private blockIdentityFor(request: PlayerRelatedFileRequest, rootId: string): string {
    const match = /^[^:]+:block:(.+)$/.exec(request.group);
    return (match ? match[1]! : rootId).toLowerCase();
  }

  private isBlockFamilyAsset(info: PackAsset, blockId: string): boolean {
    const relative = info.relative.toLowerCase();
    // State and item IDs are independent. Only the matching block item is
    // implicit; closeReferences still collects arbitrarily named dependencies.
    if (info.category === 'blockstate' || info.category === 'itemdef') return relative === blockId;
    if (/^items?\//.test(relative)) return relative.slice(relative.indexOf('/') + 1) === blockId;
    const local = relative.replace(/^blocks?\//, '');
    return local !== relative && local.slice(0, local.lastIndexOf('/') + 1) === blockId.slice(0, blockId.lastIndexOf('/') + 1)
      && isBlockFamilyStem(local, blockId);
  }

  private ownerFor(namespace: string, stem: string): string | null {
    const known = this.knownBlockIds.get(namespace.toLowerCase());
    if (!known) return null;
    for (let length = stem.length; length >= 1; length -= 1) {
      if (length < stem.length) {
        const ch = stem.charAt(length);
        if (ch !== '_' && ch !== '-' && (ch < '0' || ch > '9')) continue;
      }
      const candidate = stem.slice(0, length);
      if (known.has(candidate)) return candidate;
    }
    return null;
  }

  private readOnce(filePath: string): Promise<string | null> {
    let cached = this.readCache.get(filePath);
    if (!cached) {
      cached = Promise.resolve()
        .then(() => this.readText(filePath))
        .then((value) => (typeof value === 'string' ? value : null))
        .catch(() => null);
      this.readCache.set(filePath, cached);
    }
    return cached;
  }

  private processable(filePath: string): boolean {
    return /\.(?:json|obj|b3d|mtl)$/i.test(filePath);
  }

  private async closeReferences(result: Set<string>): Promise<void> {
    const queue: string[] = [];
    for (const file of result) if (this.processable(file)) queue.push(file);
    const processed = new Set<string>();
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (processed.has(file)) continue;
      processed.add(file);
      const text = await this.readOnce(file);
      if (text === null) continue;
      let dependencies: string[] = [];
      if (/\.json$/i.test(file)) dependencies = this.jsonDependencies(text);
      else if (/\.obj$/i.test(file)) dependencies = this.objDependencies(file, text);
      else if (/\.mtl$/i.test(file)) dependencies = this.mtlDependencies(file, text);
      for (const dependency of dependencies) {
        if (!this.files.has(dependency) || result.has(dependency)) continue;
        result.add(dependency);
        if (this.processable(dependency)) queue.push(dependency);
      }
    }
  }

  private jsonDependencies(text: string): string[] {
    let parsed: unknown;
    try {
      parsed = parseJsonText(text);
    } catch {
      return [];
    }
    const out = new Set<string>();
    const visit = (value: unknown, depth: number): void => {
      if (depth > 64) return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item, depth + 1);
        return;
      }
      if (!isRecord(value)) return;
      for (const [rawKey, child] of Object.entries(value)) {
        const key = rawKey.toLowerCase();
        if (typeof child === 'string') {
          if (key === 'parent' || key === 'model') {
            for (const candidate of this.modelRefs(child)) out.add(candidate);
          } else if (key === 'texture' || key === 'textures') {
            for (const candidate of this.textureRefs(child)) out.add(candidate);
          } else if (/\.(?:obj|b3d|mtl)$/i.test(child) && !/\s/.test(child)) {
            for (const candidate of this.modelRefs(child)) out.add(candidate);
          }
        } else if (child !== null && typeof child === 'object') {
          if (key === 'textures' && isRecord(child)) {
            for (const texture of Object.values(child)) {
              if (typeof texture === 'string') {
                for (const candidate of this.textureRefs(texture)) out.add(candidate);
              }
            }
          }
          visit(child, depth + 1);
        }
      }
    };
    visit(parsed, 0);
    return [...out];
  }

  private modelRefs(value: string): string[] {
    const ref = splitRef(value, 'minecraft');
    if (!ref) return [];
    const extension = path.posix.extname(ref.key).toLowerCase();
    const out = new Set<string>();
    if (ref.key.toLowerCase().startsWith('models/')) {
      out.add('assets/' + ref.namespace + '/' + ref.key + (extension ? '' : '.json'));
    } else if (extension === '.obj' || extension === '.b3d' || extension === '.mtl') {
      out.add('assets/' + ref.namespace + '/models/' + ref.key);
      out.add('assets/' + ref.namespace + '/' + ref.key);
    } else {
      out.add('assets/' + ref.namespace + '/models/' + ref.key + (extension === '.json' ? '' : '.json'));
      if (extension && extension !== '.json') {
        out.add('assets/' + ref.namespace + '/models/' + ref.key);
      }
    }
    return [...out];
  }

  private textureRefs(value: string): string[] {
    const ref = splitRef(value, 'minecraft');
    if (!ref) return [];
    let key = ref.key;
    if (!/^textures\//i.test(key)) key = 'textures/' + key;
    if (!/\.png$/i.test(key)) key += '.png';
    return ['assets/' + ref.namespace + '/' + key];
  }

  private objDependencies(filePath: string, text: string): string[] {
    const namespace = namespaceFromFile(filePath);
    const dir = path.posix.dirname(filePath);
    const out = new Set<string>();
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*mtllib\s+(.+)$/i.exec(line);
      if (!match) continue;
      const rest = stripQuotes(match[1]!.trim());
      const tokens = [rest, ...rest.split(/\s+/)];
      for (const token of tokens) {
        for (const candidate of this.looseAssetPaths(token, namespace, dir)) out.add(candidate);
      }
    }
    return [...out];
  }

  private mtlDependencies(filePath: string, text: string): string[] {
    const namespace = namespaceFromFile(filePath);
    const dir = path.posix.dirname(filePath);
    const out = new Set<string>();
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:map_\w+|bump|disp|decal|refl|norm)\s+(.+)$/i.exec(line);
      if (!match) continue;
      const rest = stripQuotes(match[1]!.trim());
      const tokens = [rest, ...rest.split(/\s+/).filter((token) => !token.startsWith('-'))];
      for (const token of tokens) {
        for (const candidate of this.looseAssetPaths(token, namespace, dir)) out.add(candidate);
      }
    }
    return [...out];
  }

  private looseAssetPaths(token: string, namespace: string, dir: string): string[] {
    let value = stripQuotes(token).replace(/\\/g, '/');
    if (!value || value.startsWith('-') || value.startsWith('/') || /^[a-z]:/i.test(value)) return [];
    const out = new Set<string>();
    const add = (candidate: string): void => {
      const normalized = path.posix.normalize(candidate);
      if (normalized.startsWith('..') || path.posix.isAbsolute(normalized)) return;
      out.add(normalized);
    };
    const extension = /\.[a-z0-9]+$/i.test(value);
    const colon = value.indexOf(':');
    if (colon > 0 && !value.includes('//')) {
      const ns = value.slice(0, colon).toLowerCase();
      const rest = value.slice(colon + 1).replace(/^\/+/, '');
      add('assets/' + ns + '/' + rest);
      if (!extension) add('assets/' + ns + '/' + rest + '.png');
      return [...out];
    }
    if (value.startsWith('assets/')) {
      add(value);
      if (!extension) add(value + '.png');
    } else if (value.startsWith('textures/') || value.startsWith('models/')) {
      add('assets/' + namespace + '/' + value);
      if (!extension) add('assets/' + namespace + '/' + value + '.png');
    } else {
      add('assets/' + namespace + '/textures/' + value);
      add('assets/' + namespace + '/' + value);
      if (!extension) {
        add('assets/' + namespace + '/textures/' + value + '.png');
        add('assets/' + namespace + '/' + value + '.png');
      }
    }
    add(path.posix.join(dir, value));
    if (!extension) add(path.posix.join(dir, value + '.png'));
    return [...out];
  }

  private addTexturePairs(result: Set<string>): void {
    for (const file of [...result]) {
      if (/\.png$/i.test(file)) {
        const meta = file + '.mcmeta';
        if (this.files.has(meta)) result.add(meta);
      } else if (/\.png\.mcmeta$/i.test(file)) {
        const png = file.slice(0, -'.mcmeta'.length);
        if (this.files.has(png)) result.add(png);
      }
    }
  }

  private textureStems(result: Set<string>): Set<string> {
    const stems = new Set<string>();
    for (const file of result) {
      const info = this.assetByPath.get(file);
      if (info && (info.category === 'texture' || info.category === 'meta')) stems.add(info.stem);
      else if (/\.png(?:\.mcmeta)?$/i.test(file)) stems.add(fileStem(file));
    }
    return stems;
  }

  private blockTextureStems(result: Set<string>): Set<string> {
    const stems = new Set<string>();
    for (const file of result) {
      const info = this.assetByPath.get(file);
      if (
        info &&
        (info.category === 'texture' || info.category === 'meta') &&
        /^(?:blocks?)\//i.test(info.relative)
      ) {
        stems.add(info.stem);
      }
    }
    return stems;
  }

  private optifineInfos(): Promise<OptifineInfo[]> {
    if (!this.optifinePromise) this.optifinePromise = this.readOptifineInfos();
    return this.optifinePromise;
  }

  private async readOptifineInfos(): Promise<OptifineInfo[]> {
    const infos: OptifineInfo[] = [];
    for (const file of this.fileList) {
      const match = /^assets\/([^/]+)\/(optifine|mcpatcher)\/(.+)\.properties$/i.exec(file);
      if (!match) continue;
      const text = await this.readOnce(file);
      if (text === null) continue;
      infos.push(parseOptifineInfo(file, match[1]!, match[2]!, match[3]!, text));
    }
    return infos;
  }

  private async collectOptifine(
    result: Set<string>,
    domain: PlayerRelatedFileDomain,
    namespace: string,
    rootId: string,
  ): Promise<void> {
    const infos = await this.optifineInfos();
    const candidates = infos.filter(
      (info) =>
        info.namespace.toLowerCase() === namespace &&
        optifineCategoryAllowed(domain, info.category),
    );
    if (candidates.length === 0) return;
    const ids = new Set<string>([rootId]);
    const matched = new Set<string>();
    for (let pass = 0; pass < 4; pass += 1) {
      const stems = this.textureStems(result);
      const blockStems = this.blockTextureStems(result);
      let added = false;
      for (const info of candidates) {
        if (matched.has(info.path)) continue;
        if (!this.optifineMatches(info, domain, ids, stems, blockStems)) continue;
        matched.add(info.path);
        const before = result.size;
        this.addOptifineFiles(result, info, domain, ids.has(info.stem) || stems.has(info.stem));
        if (result.size !== before) added = true;
      }
      if (!added) break;
    }
  }

  private optifineMatches(
    info: OptifineInfo,
    domain: PlayerRelatedFileDomain,
    ids: ReadonlySet<string>,
    stems: ReadonlySet<string>,
    blockStems: ReadonlySet<string>,
  ): boolean {
    const references = [...info.matchTiles, ...info.from, ...info.to];
    const referenceStems = references.map((value) => referenceStem(value));
    const path = info.path.toLowerCase();
    const matchBlocks = info.matchBlocks.some((value) => ids.has(refBaseId(value)));
    if (domain === 'block') {
      if (matchBlocks) return true;
      const blockReference = references.some(
        (value, index) =>
          referenceTargetsBlock(value) && blockStems.has(referenceStems[index] ?? ''),
      );
      if (info.category === 'ctm') {
        return (
          blockReference ||
          ids.has(info.stem) ||
          blockStems.has(info.stem) ||
          referenceStems.some((stem) => blockStems.has(stem))
        );
      }
      if (info.category === 'random' || info.category === 'anim') {
        if (blockReference) return true;
        if (/\/(?:random|anim)\/(?:blocks?)\//.test(path)) {
          return ids.has(info.stem) || blockStems.has(info.stem);
        }
      }
      return false;
    }
    if (domain === 'entity') {
      const entityReference = references.some(
        (value, index) =>
          referenceTargetsEntity(value) && stems.has(referenceStems[index] ?? ''),
      );
      if (entityReference) return true;
      if (/\/random\/(?:entity|chest)\//.test(path)) {
        return ids.has(info.stem) || stems.has(info.stem);
      }
      return false;
    }
    if (domain === 'item' && info.category === 'cit') {
      if (info.matchItems.some((value) => ids.has(refBaseId(value)))) return true;
      const itemReference = references.some(
        (value, index) =>
          referenceTargetsItem(value) && stems.has(referenceStems[index] ?? ''),
      );
      if (itemReference) return true;
      return ids.has(info.stem) || stems.has(info.stem);
    }
    return false;
  }

  private addOptifineFiles(
    result: Set<string>,
    info: OptifineInfo,
    domain: PlayerRelatedFileDomain,
    siblingVariants: boolean,
  ): void {
    result.add(info.path);
    for (const raw of info.tiles) {
      for (const token of expandTileRange(raw)) {
        for (const candidate of this.tileCandidates(info, token)) {
          if (this.files.has(candidate)) result.add(candidate);
        }
      }
    }
    for (const raw of [...info.matchTiles, ...info.from, ...info.to]) {
      for (const candidate of this.propertyAssetCandidates(info, raw)) {
        if (this.files.has(candidate)) result.add(candidate);
      }
    }
    if (siblingVariants) this.addSiblingVariants(result, info, domain);
  }

  private tileCandidates(info: OptifineInfo, token: string): string[] {
    const value = stripQuotes(token).replace(/\\/g, '/');
    if (!value) return [];
    const out = new Set<string>();
    const add = (candidate: string): void => {
      const normalized = path.posix.normalize(candidate);
      if (normalized.startsWith('..') || path.posix.isAbsolute(normalized)) return;
      out.add(normalized);
    };
    const extension = /\.[a-z0-9]+$/i.test(value);
    const names = extension ? [value] : [value, value + '.png'];
    for (const name of names) {
      add(info.dir + '/' + name);
      if (name.startsWith('textures/') || name.startsWith('models/')) {
        add('assets/' + info.namespace + '/' + name);
      } else {
        add('assets/' + info.namespace + '/textures/' + name);
      }
    }
    if (value.startsWith('assets/')) add(value);
    if (value.includes(':')) {
      const ref = splitRef(value, info.namespace);
      if (ref) {
        const suffix = extension ? '' : '.png';
        add('assets/' + ref.namespace + '/' + ref.key + suffix);
        if (!/^textures\//i.test(ref.key) && !/^models\//i.test(ref.key)) {
          add('assets/' + ref.namespace + '/textures/' + ref.key + suffix);
        }
      }
    }
    return [...out];
  }

  private propertyAssetCandidates(info: OptifineInfo, token: string): string[] {
    const value = stripQuotes(token).replace(/\\/g, '/');
    if (!value) return [];
    const out = new Set<string>();
    const add = (candidate: string): void => {
      const normalized = path.posix.normalize(candidate);
      if (normalized.startsWith('..') || path.posix.isAbsolute(normalized)) return;
      out.add(normalized);
    };
    if (value.startsWith('~/')) {
      add(info.rootBase + value.slice(2).replace(/^\/+/, ''));
      return [...out];
    }
    if (value.startsWith('assets/')) {
      add(value);
      return [...out];
    }
    const extension = /\.[a-z0-9]+$/i.test(value);
    const suffix = extension ? '' : '.png';
    const ref = splitRef(value, info.namespace);
    if (ref) {
      if (/^textures\//i.test(ref.key) || /^models\//i.test(ref.key)) {
        add('assets/' + ref.namespace + '/' + ref.key + suffix);
      } else {
        add('assets/' + ref.namespace + '/textures/' + ref.key + suffix);
      }
      add('assets/' + ref.namespace + '/' + value.replace(/^\/+/, '') + suffix);
    }
    add(info.dir + '/' + value + suffix);
    return [...out];
  }

  private addSiblingVariants(result: Set<string>, info: OptifineInfo, domain: PlayerRelatedFileDomain): void {
    const prefix = info.dir + '/';
    const isSibling = domain === 'block' ? isBlockFamilyStem : hasStemBoundary;
    for (const file of this.fileList) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      if (rest.includes('/')) continue;
      if (isSibling(fileStem(file), info.stem)) result.add(file);
    }
  }
}
