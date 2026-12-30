import { useEffect, useMemo, useState } from 'react';
import type {
  PlayerCatalogCandidate,
  PlayerCatalogGroup,
} from '@shared/player';
import { api } from '../../api';
import { decodePng } from '../../utils/image';
import type { PlayerThumbFile } from '../../utils/playerThumbnails';
import { renderBlockModelIcon } from '../atlas/blockModelIcons';
import type { BlockIconSource, BlockIconSpec } from '../atlas/blockModelIcons';
import { resolveBlockIconPaths } from '../atlas/blockIconPaths';
import { renderEntityModelIcon } from '../atlas/entityModelIcons';
import type { EntityIconSpec } from '../atlas/entityModelIcons';
import { renderVanillaEntityIcon } from '../atlas/vanillaEntityIcons';
import { vanillaEntityIconCandidates } from '../atlas/vanillaEntityIconKeys';
import { PlayerThumb } from './PlayerThumb';

const BLOCKSTATE_PATH = /(?:^|\/)blockstates\//i;
const BLOCK_MODEL_PATH = /(?:^|\/)models\/block\//i;
const PNG_PATH = /\.png$/i;
const ENTITY_MODEL_PATH = /\.(?:jem|jpm|geo\.json)$/i;
/** Prefixes keep player icon cache entries separate from the creator atlas. */
const ICON_KEY_PREFIX = 'player-atlas-model';
/** Entity icons use their own key space so they can never collide with block icons. */
const ENTITY_ICON_KEY_PREFIX = 'player-atlas-entity';

// ---------------------------------------------------------------------------
// Block icon source
// ---------------------------------------------------------------------------

const textReads = new Map<string, Promise<string | null>>();
const imageReads = new Map<string, Promise<ImageBitmap | null>>();
const sourcesByPack = new Map<string, BlockIconSource>();
const referenceTextReads = new Map<string, Promise<string | null>>();
const referenceImageReads = new Map<string, Promise<ImageBitmap | null>>();
const blockSourcesByPack = new Map<string, BlockIconSource>();
const utf8 = new TextDecoder('utf-8');

function readKey(packId: string, path: string): string {
  return JSON.stringify([packId, path]);
}

function referenceKey(version: string, path: string): string {
  return JSON.stringify([version, path]);
}

function readPlayerReferenceBytes(version: string, path: string): Promise<Uint8Array | null> {
  if (!version) return Promise.resolve(null);
  return api.player.vanillaReferenceFile(version, path).catch(() => null);
}

/** Reads an asset from the loaded vanilla Java reference, cached per version+path. */
function readPlayerReferenceText(version: string, path: string): Promise<string | null> {
  if (!version) return Promise.resolve(null);
  const key = referenceKey(version, path);
  const cached = referenceTextReads.get(key);
  if (cached) return cached;
  const request = readPlayerReferenceBytes(version, path).then((bytes) => {
    if (!bytes) return null;
    return utf8.decode(bytes).replace(/^\uFEFF/, '');
  });
  referenceTextReads.set(key, request);
  return request;
}

/** Decodes a reference PNG once per version+path. */
function readPlayerReferenceImage(version: string, path: string): Promise<ImageBitmap | null> {
  if (!version) return Promise.resolve(null);
  const key = referenceKey(version, path);
  const cached = referenceImageReads.get(key);
  if (cached) return cached;
  const request = readPlayerReferenceBytes(version, path).then(async (bytes) => {
    if (!bytes) return null;
    try {
      return await decodePng(bytes);
    } catch {
      return null;
    }
  });
  referenceImageReads.set(key, request);
  return request;
}

/**
 * Reads pack text once per pack+path and strips a UTF-8 BOM before the engine
 * parses it. Missing files and read failures resolve to null (the engine treats
 * null as absent); the returned promise never rejects.
 */
function readPlayerText(packId: string, path: string): Promise<string | null> {
  const key = readKey(packId, path);
  const cached = textReads.get(key);
  if (cached) return cached;
  const request = (async () => {
    try {
      const bytes = await api.player.readFile(packId, path);
      return utf8.decode(bytes).replace(/^\uFEFF/, '');
    } catch {
      return null;
    }
  })();
  textReads.set(key, request);
  return request;
}

/**
 * Decodes pack PNGs once per pack+path. Cached bitmaps stay alive for later
 * icons and are never closed here; the icon engine never closes them either.
 * Read/decode failures resolve to null so the source never rejects.
 */
function readPlayerImage(packId: string, path: string): Promise<ImageBitmap | null> {
  const key = readKey(packId, path);
  const cached = imageReads.get(key);
  if (cached) return cached;
  const request = (async () => {
    try {
      const bytes = await api.player.readFile(packId, path);
      return await decodePng(bytes);
    } catch {
      return null;
    }
  })();
  imageReads.set(key, request);
  return request;
}

/** One adapter per pack; the read caches above are shared by all its icons. */
function playerIconSource(packId: string): BlockIconSource {
  const existing = sourcesByPack.get(packId);
  if (existing) return existing;
  const source: BlockIconSource = {
    readText: (path) => readPlayerText(packId, path),
    readImage: (path) => readPlayerImage(packId, path),
  };
  sourcesByPack.set(packId, source);
  return source;
}

/**
 * Block icon source: the selected pack wins, then the official vanilla Java
 * reference fills in parent models / base textures. This mirrors the creator
 * project + reference lookup and lets texture-only packs keep the real vanilla
 * block shape instead of the inferred fallback.
 */
function playerBlockIconSource(packId: string, referenceVersion: string): BlockIconSource {
  if (!referenceVersion) return playerIconSource(packId);
  const key = JSON.stringify([packId, referenceVersion]);
  const existing = blockSourcesByPack.get(key);
  if (existing) return existing;
  const source: BlockIconSource = {
    readText: async (path) => {
      const own = await readPlayerText(packId, path);
      if (own !== null) return own;
      return readPlayerReferenceText(referenceVersion, path);
    },
    readImage: async (path) => {
      const own = await readPlayerImage(packId, path);
      if (own !== null) return own;
      return readPlayerReferenceImage(referenceVersion, path);
    },
  };
  blockSourcesByPack.set(key, source);
  return source;
}

// ---------------------------------------------------------------------------
// Candidate -> spec / cover
// ---------------------------------------------------------------------------

function blockStatePathOf(candidate: PlayerCatalogCandidate): string | null {
  return (
    candidate.files.find((file) => file.kind === 'blockstate')?.path ??
    candidate.files.find((file) => BLOCKSTATE_PATH.test(file.path))?.path ??
    null
  );
}

function blockModelPathOf(candidate: PlayerCatalogCandidate): string | null {
  return candidate.files.find((file) => BLOCK_MODEL_PATH.test(file.path))?.path ?? null;
}

/** Pack, group and sorted file paths+hashes keep cached icons from going stale. */
function blockIconCacheKey(
  candidate: PlayerCatalogCandidate,
  groupKey: string,
  referenceVersion: string,
): string {
  const files = candidate.files.map((file) => `${file.path}@${file.hash}`).sort();
  return JSON.stringify([
    ICON_KEY_PREFIX,
    candidate.packId,
    groupKey,
    candidate.coverPath ?? null,
    referenceVersion,
    files,
  ]);
}

function blockIconSpec(candidate: PlayerCatalogCandidate, groupKey: string): BlockIconSpec {
  const expected = resolveBlockIconPaths(groupKey).modelPath;
  const ownModel = candidate.files.find(file => file.path === expected || (expected && file.path.endsWith('/' + expected)))?.path;
  const paths = resolveBlockIconPaths(groupKey, blockStatePathOf(candidate), ownModel ?? blockModelPathOf(candidate));
  return {
    groupId: groupKey,
    files: candidate.files.map((file) => file.path),
    blockStatePath: paths.blockStatePath,
    modelPath: paths.modelPath,
    coverPath: candidate.coverPath,
  };
}

/** Candidate PNGs with the cover texture first, so the engine prefers it. */
function entityTexturePaths(candidate: PlayerCatalogCandidate): string[] {
  const pngs = candidate.files.map((file) => file.path).filter((path) => PNG_PATH.test(path));
  const cover = candidate.coverPath;
  if (cover === null || !PNG_PATH.test(cover)) return pngs;
  return [cover, ...pngs.filter((path) => path !== cover)];
}

function entityIconSpec(candidate: PlayerCatalogCandidate, groupKey: string): EntityIconSpec {
  return {
    groupId: groupKey,
    files: candidate.files.map((file) => file.path),
    texturePaths: entityTexturePaths(candidate),
    coverPath: candidate.coverPath,
  };
}

/** Pack, group, cover, model files and sorted path+hashes keep entity icons from going stale. */
function entityIconCacheKey(candidate: PlayerCatalogCandidate, groupKey: string): string {
  const files = candidate.files.map((file) => `${file.path}@${file.hash}`).sort();
  const models = candidate.files
    .filter((file) => ENTITY_MODEL_PATH.test(file.path))
    .map((file) => `${file.path}@${file.hash}`)
    .sort();
  return JSON.stringify([
    ENTITY_ICON_KEY_PREFIX,
    candidate.packId,
    groupKey,
    candidate.coverPath ?? null,
    models,
    files,
  ]);
}

/** `candidate.coverPath` as a PlayerThumb file; null when there is no cover. */
function coverFileOf(candidate: PlayerCatalogCandidate): PlayerThumbFile | null {
  const path = candidate.coverPath;
  if (path === null) return null;
  const cover = candidate.files.find((file) => file.path === path);
  if (!cover) return null;
  return { packId: candidate.packId, path: cover.path, hash: cover.hash };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface PlayerAtlasThumbProps {
  group: PlayerCatalogGroup;
  candidate: PlayerCatalogCandidate;
  variant?: 'card' | 'hero';
  /** Resolved official Java reference version, empty until loaded/unavailable. */
  referenceVersion?: string;
}

type ModelIconRequest =
  | { kind: 'block'; spec: BlockIconSpec; identityKey: string }
  | {
      kind: 'entity';
      spec: EntityIconSpec;
      identityKey: string;
      /** Whether this candidate carries CEM/GeckoLib model files of its own. */
      packEntity: boolean;
      /** Official vanilla model candidates for the candidate's PNGs. */
      vanillaCandidates: readonly string[];
    };

/** Neutral cube wireframe shown while a model icon is still rendering. */
function ModelIconPlaceholder(): React.ReactElement {
  return (
    <svg
      className="lh-player-mathumb lh-player-mathumb-loading"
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

/**
 * Thumbnail for one player candidate. Block groups (`kind === 'block'`) render
 * the block-model icon. Every other group first tries its pack CEM/GeckoLib
 * model (including groups without an explicit entity kind that still carry
 * model files), then an official vanilla model when the candidate's PNGs map
 * to one; groups with neither (items, UI, environment, ...) stay flat. A model
 * icon that cannot be rendered falls back to the flat cover texture. The API
 * fetch and engine call start only when the lazy atlas mounts the card content
 * (or when the detail hero mounts for the current group).
 */
export function PlayerAtlasThumb({
  group,
  candidate,
  variant = 'card',
  referenceVersion = '',
}: PlayerAtlasThumbProps): React.ReactElement {
  const isBlock = group.kind === 'block';
  const isEntity = group.kind === 'entity';
  const coverFile = useMemo(() => coverFileOf(candidate), [candidate]);
  // Non-block candidates with attached CEM/GeckoLib files keep the pack engine
  // attempt even when the group has no explicit entity kind.
  const packEntity = useMemo(
    () =>
      !isBlock &&
      (isEntity || candidate.files.some((file) => ENTITY_MODEL_PATH.test(file.path))),
    [isBlock, isEntity, candidate],
  );
  // Only vanilla entity textures map to official models; block, item, UI and
  // environment candidates produce an empty list and stay flat.
  const vanillaCandidates = useMemo(
    () => (isBlock ? [] : vanillaEntityIconCandidates(entityTexturePaths(candidate))),
    [isBlock, candidate],
  );
  const request = useMemo<ModelIconRequest | null>(() => {
    if (isBlock) {
      return {
        kind: 'block',
        spec: blockIconSpec(candidate, group.group),
        identityKey: blockIconCacheKey(candidate, group.group, referenceVersion),
      };
    }
    if (packEntity || vanillaCandidates.length > 0) {
      return {
        kind: 'entity',
        spec: entityIconSpec(candidate, group.group),
        identityKey: entityIconCacheKey(candidate, group.group),
        packEntity,
        vanillaCandidates,
      };
    }
    return null;
  }, [isBlock, packEntity, vanillaCandidates, candidate, group.group, referenceVersion]);
  const cacheKey = request?.identityKey ?? '';
  const [resolved, setResolved] = useState<{ key: string; icon: string | null } | null>(null);

  useEffect(() => {
    if (request === null) return;
    let cancelled = false;
    const settle = (icon: string | null) => {
      if (!cancelled) setResolved({ key: request.identityKey, icon });
    };
    if (request.kind === 'block') {
      const source = playerBlockIconSource(candidate.packId, referenceVersion);
      void renderBlockModelIcon(source, request.spec, request.identityKey).then(settle, () => settle(null));
      return () => {
        cancelled = true;
      };
    }
    const source = playerBlockIconSource(candidate.packId, referenceVersion);
    const run = async () => {
      let icon: string | null = null;
      // The pack's own CEM/GeckoLib model wins over the official fallback.
      if (request.packEntity) {
        icon = await renderEntityModelIcon(source, request.spec, request.identityKey);
      }
      if (icon === null && request.vanillaCandidates.length > 0) {
        icon = await renderVanillaEntityIcon(source, {
          scope: 'player',
          identityKey: request.identityKey,
          spec: request.spec,
          candidates: request.vanillaCandidates,
        });
      }
      settle(icon);
    };
    void run().catch(() => settle(null));
    return () => {
      cancelled = true;
    };
  }, [request, candidate.packId, referenceVersion]);

  // A result for a previous pack/group must never be shown under the new key.
  const icon =
    request !== null && resolved !== null && resolved.key === cacheKey ? resolved.icon : undefined;

  if (request === null || icon === null) {
    // Flat groups always use the cover texture; a model group whose icon cannot
    // be rendered falls back to the same cover (or PlayerThumb's neutral glyph).
    return <PlayerThumb file={coverFile} />;
  }
  if (icon === undefined) {
    return <ModelIconPlaceholder />;
  }
  return (
    <img
      className={`lh-player-mathumb is-${variant}`}
      src={icon}
      alt=""
      draggable={false}
    />
  );
}
