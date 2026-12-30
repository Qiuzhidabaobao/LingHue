import { useEffect, useMemo, useState, type ReactElement } from 'react';
import type { AtlasEntry } from '@shared/atlas';
import { api } from '../../api';
import { decodePng } from '../../utils/image';
import {
  blockIconAssetPath,
  renderBlockModelIcon,
  type BlockIconSource,
} from '../../components/atlas/blockModelIcons';
import { renderEntityModelIcon } from '../../components/atlas/entityModelIcons';
import { renderVanillaEntityIcon } from '../../components/atlas/vanillaEntityIcons';
import { vanillaEntityIconCandidates } from '../../components/atlas/vanillaEntityIconKeys';
import { Thumb } from './Thumb';
import {
  creatorAtlasEntityIconCacheKey,
  creatorAtlasIconCacheKey,
  creatorBlockIconSpec,
  creatorEntityIconSpec,
  creatorEntityTextureSpec,
  firstPngEntry,
  hasBlockAssets,
  isBlockAtlasGroup,
  type CreatorAtlasIconIdentity,
} from './creatorAtlasIcons';

type AtlasFileIndex = ReadonlyMap<string, Pick<AtlasEntry, 'hash' | 'path' | 'project'>>;

interface CachedRead<T> {
  /** Content hash the promise was read for; a changed hash forces a fresh read. */
  version: string;
  value: Promise<T>;
}

/** Text and bitmaps are shared by every mounted creator icon for the same path. */
const textReads = new Map<string, CachedRead<string | null>>();
const imageReads = new Map<string, CachedRead<ImageBitmap | null>>();
const TEXT_CACHE_LIMIT = 2048;
const IMAGE_CACHE_LIMIT = 512;
const utf8 = new TextDecoder('utf-8');

function readKey(identity: CreatorAtlasIconIdentity, path: string): string {
  return JSON.stringify([identity.root, identity.reference, path]);
}

/**
 * Per-path promise cache with an LRU bound. The file hash is the entry version:
 * after a project edit the same path is read again under its new hash instead
 * of reusing bytes/bitmaps from the old content. Cached bitmaps are never
 * closed here; dropping a cache entry only releases this module's reference.
 */
function readCached<T>(
  cache: Map<string, CachedRead<T>>,
  limit: number,
  identity: CreatorAtlasIconIdentity,
  path: string,
  version: string,
  load: () => Promise<T>,
): Promise<T> {
  const key = readKey(identity, path);
  const existing = cache.get(key);
  if (existing && existing.version === version) {
    // Refresh recency for the bounded LRU.
    cache.delete(key);
    cache.set(key, existing);
    return existing.value;
  }
  const value = load();
  cache.delete(key);
  cache.set(key, { version, value });
  for (const oldest of cache.keys()) {
    if (cache.size <= limit) break;
    cache.delete(oldest);
  }
  return value;
}

/** Project text wins; a missing project file falls back to the reference pack. */
async function readAssetBytes(path: string, project?: boolean): Promise<Uint8Array | null> {
  if (project === false) return api.reference.readFile(path).catch(() => null);
  try {
    return await api.project.readFile(path);
  } catch {
    try {
      return await api.reference.readFile(path);
    } catch {
      return null;
    }
  }
}

function creatorReadText(
  identity: CreatorAtlasIconIdentity,
  atlas: AtlasFileIndex | undefined,
  path: string,
): Promise<string | null> {
  const entry = atlas?.get(blockIconAssetPath(path) ?? path);
  const version = entry?.hash ?? '';
  const physical = entry?.path ?? path;
  return readCached(textReads, TEXT_CACHE_LIMIT, identity, physical, version, async () => {
    try {
      const bytes = await readAssetBytes(physical, entry?.project);
      if (!bytes) return null;
      return utf8.decode(bytes).replace(/^\uFEFF/, '');
    } catch {
      return null;
    }
  });
}

function creatorReadImage(
  identity: CreatorAtlasIconIdentity,
  atlas: AtlasFileIndex | undefined,
  path: string,
): Promise<ImageBitmap | null> {
  const entry = atlas?.get(blockIconAssetPath(path) ?? path);
  const version = entry?.hash ?? '';
  const physical = entry?.path ?? path;
  return readCached(imageReads, IMAGE_CACHE_LIMIT, identity, physical, version, async () => {
    try {
      const bytes = await readAssetBytes(physical, entry?.project);
      if (!bytes) return null;
      return await decodePng(bytes);
    } catch {
      return null;
    }
  });
}

/**
 * The engine reads dependencies (parents, blockstate models, textures, mcmeta)
 * through these callbacks, so files absent from the atlas group but present in
 * the project or reference are still reachable.
 */
function creatorIconSource(
  identity: CreatorAtlasIconIdentity,
  atlas: AtlasFileIndex | undefined,
): BlockIconSource {
  return {
    readText: path => creatorReadText(identity, atlas, path),
    readImage: path => creatorReadImage(identity, atlas, path),
  };
}

/** Neutral wireframe cube while the block icon is still rendering. */
function ModelIconPlaceholder(): ReactElement {
  return (
    <svg
      className="lh-atlas-model-loading"
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M16 3.4 27.6 9.7v12.6L16 28.6 4.4 22.3V9.7L16 3.4Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeOpacity="0.4"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M4.4 9.7 16 16l11.6-6.3M16 16v12.6"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.4"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface AtlasGroupThumbProps {
  group: readonly AtlasEntry[];
  /** Current atlas index; file hashes keep dependency reads from going stale. */
  atlas?: AtlasFileIndex;
  /** Project root and reference import that identify the icon cache snapshot. */
  root?: string;
  reference?: string;
}

/**
 * Thumbnail for one creator atlas group. Real block groups (`:block:` in the
 * group key with block assets) render the shared offscreen block-model icon;
 * non-block groups that carry a CEM/GeckoLib entity model try that model icon
 * first, then an official vanilla mob model when the group's PNGs map to one.
 * Every other group (items, UI, environment, plain entities, ...) is a flat
 * texture. A model icon that cannot be rendered falls back to that same flat
 * texture, never the CSS cube.
 */
export function AtlasGroupThumb({
  group,
  atlas,
  root = '',
  reference = '',
}: AtlasGroupThumbProps): ReactElement {
  const groupKey = group[0]?.group ?? '';
  const isBlock = isBlockAtlasGroup(groupKey) && hasBlockAssets(group);
  const identity = useMemo<CreatorAtlasIconIdentity>(() => ({ root, reference }), [root, reference]);
  const blockSpec = useMemo(() => (isBlock ? creatorBlockIconSpec(group) : null), [group, isBlock]);
  const entitySpec = useMemo(
    () => (isBlock ? null : creatorEntityIconSpec(group)),
    [group, isBlock],
  );
  const textureSpec = useMemo(
    () => (isBlock ? null : creatorEntityTextureSpec(group)),
    [group, isBlock],
  );
  // Only non-block entity-texture groups map to official models; block groups
  // and items/UI/environment produce an empty list.
  const vanillaCandidates = useMemo(
    () => (textureSpec === null ? [] : vanillaEntityIconCandidates(textureSpec.texturePaths ?? [])),
    [textureSpec],
  );
  const needsModel = blockSpec !== null || entitySpec !== null || vanillaCandidates.length > 0;
  const cacheKey = useMemo(() => {
    if (blockSpec !== null) return creatorAtlasIconCacheKey(group, identity);
    if (needsModel) return creatorAtlasEntityIconCacheKey(group, identity);
    return '';
  }, [blockSpec, needsModel, group, identity]);
  const source = useMemo(
    () => (needsModel ? creatorIconSource(identity, atlas) : null),
    [needsModel, identity, atlas],
  );
  const cover = useMemo(() => firstPngEntry(group), [group]);
  const [resolved, setResolved] = useState<{ key: string; icon: string | null } | null>(null);

  useEffect(() => {
    if (!needsModel || source === null || cacheKey.length === 0) return;
    let cancelled = false;
    const settle = (icon: string | null) => {
      if (!cancelled) setResolved({ key: cacheKey, icon });
    };
    if (blockSpec !== null) {
      void renderBlockModelIcon(source, blockSpec, cacheKey).then(settle, () => settle(null));
      return () => { cancelled = true; };
    }
    const run = async () => {
      let icon: string | null = null;
      // The group's own CEM/GeckoLib model wins over the official fallback.
      if (entitySpec !== null) {
        icon = await renderEntityModelIcon(source, entitySpec, cacheKey);
      }
      if (icon === null && textureSpec !== null && vanillaCandidates.length > 0) {
        icon = await renderVanillaEntityIcon(source, {
          scope: 'creator',
          identityKey: cacheKey,
          spec: textureSpec,
          candidates: vanillaCandidates,
        });
      }
      settle(icon);
    };
    void run().catch(() => settle(null));
    return () => { cancelled = true; };
  }, [
    needsModel,
    blockSpec,
    entitySpec,
    textureSpec,
    vanillaCandidates,
    source,
    cacheKey,
  ]);

  const flat = (): ReactElement => (
    cover ? <Thumb file={cover}/> : <span aria-hidden="true">▧</span>
  );

  if (!needsModel) return flat();
  // A result from a previous group must never be shown under the new cache key.
  const icon = resolved !== null && resolved.key === cacheKey ? resolved.icon : undefined;
  if (icon === null) return flat();
  if (icon === undefined) return <ModelIconPlaceholder/>;
  return <img className="lh-atlas-model-icon" src={icon} alt="" draggable={false}/>;
}
