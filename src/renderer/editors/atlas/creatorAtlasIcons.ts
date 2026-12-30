// Pure helpers for the creator atlas: classify groups, build block-icon specs
// and derive the cache identity used by the shared offscreen icon engine.
// Kept DOM/API-free so the selection rules can be reasoned about and tested
// without touching project or reference files.

import type { AtlasEntry } from '@shared/atlas';
import type { BlockIconSpec } from '../../components/atlas/blockModelIcons';
import type { EntityIconSpec } from '../../components/atlas/entityModelIcons';
import { resolveBlockIconPaths } from '../../components/atlas/blockIconPaths';
import {
  firstPngEntry,
  hasBlockAssets,
  hasEntityModelFile,
  isBlockAtlasGroup,
} from './creatorAtlasClassify';

export {
  firstPngEntry,
  hasBlockAssets,
  hasEntityModelFile,
  isBlockAtlasGroup,
} from './creatorAtlasClassify';

const BLOCKSTATE_PATH = /(?:^|\/)blockstates\//i;
const BLOCK_MODEL_PATH = /(?:^|\/)models\/block\//i;
const PNG_PATH = /\.png$/i;
/** Prefix keeps creator icon cache entries apart from the player atlas cache. */
const ICON_KEY_PREFIX = 'creator-atlas-model';
/** Entity icons use their own key space so they can never collide with block icons. */
const ENTITY_ICON_KEY_PREFIX = 'creator-atlas-entity';

/** Project root plus reference import; together they identify one asset snapshot. */
export interface CreatorAtlasIconIdentity {
  root: string;
  reference: string;
}

/**
 * Icon spec for a block group: all group paths plus representative hints. The
 * first blockstate/model entries win; missing ones are derived from the group
 * key so project overrides that rely on reference geometry can resolve it.
 * Groups without a blockstate/model (bare block-folder textures) and non-block
 * groups return null and must stay flat textures.
 */
export function creatorBlockIconSpec(group: readonly AtlasEntry[]): BlockIconSpec | null {
  const first = group[0];
  if (!first || !isBlockAtlasGroup(first.group) || !hasBlockAssets(group)) return null;
  const files = group.map(entry => entry.path);
  const blockStatePath = files.find(path => BLOCKSTATE_PATH.test(path)) ?? null;
  const expected = resolveBlockIconPaths(first.group).modelPath;
  const modelPath = files.find(path => path === expected || (expected && path.endsWith('/' + expected))) ?? files.find(path => BLOCK_MODEL_PATH.test(path)) ?? null;
  const paths = resolveBlockIconPaths(first.group, blockStatePath, modelPath);
  return {
    groupId: first.group,
    files,
    coverPath: firstPngEntry(group)?.path ?? null,
    blockStatePath: paths.blockStatePath,
    modelPath: paths.modelPath,
  };
}

/**
 * Texture-facing entity spec for any non-block group. Block groups stay on the
 * block engine (and never use entity/vanilla geometry), so they return null.
 * The spec is the base for both pack CEM/GeckoLib icons and official vanilla
 * model fallbacks rendered with the group's textures.
 */
export function creatorEntityTextureSpec(group: readonly AtlasEntry[]): EntityIconSpec | null {
  const first = group[0];
  if (!first || isBlockAtlasGroup(first.group)) return null;
  const files = group.map(entry => entry.path);
  const coverPath = firstPngEntry(group)?.path ?? null;
  const pngs = files.filter(path => PNG_PATH.test(path));
  const texturePaths = coverPath === null ? pngs : [coverPath, ...pngs.filter(path => path !== coverPath)];
  return {
    groupId: first.group,
    files,
    texturePaths,
    coverPath,
  };
}

/**
 * Icon spec for an entity-texture group carrying CEM/GeckoLib model files.
 * Block groups stay on the block engine and groups without a model stay flat,
 * so both return null here.
 */
export function creatorEntityIconSpec(group: readonly AtlasEntry[]): EntityIconSpec | null {
  const first = group[0];
  if (!first || isBlockAtlasGroup(first.group) || !hasEntityModelFile(group)) return null;
  return creatorEntityTextureSpec(group);
}

/**
 * Icon cache identity: project root, reference import, group key, selected spec
 * hints and every group path with its content hash (sorted, so group order
 * changes caused by source priority still invalidate the cached image).
 */
export function creatorAtlasIconCacheKey(
  group: readonly AtlasEntry[],
  identity: CreatorAtlasIconIdentity,
): string {
  const spec = creatorBlockIconSpec(group);
  const groupKey = spec?.groupId ?? group[0]?.group ?? '';
  const files = group.map(entry => `${entry.path}@${entry.hash}`).sort();
  return JSON.stringify([
    ICON_KEY_PREFIX,
    identity.root,
    identity.reference,
    groupKey,
    spec?.coverPath ?? null,
    spec?.blockStatePath ?? null,
    spec?.modelPath ?? null,
    files,
  ]);
}

/**
 * Entity icon cache identity: separate prefix plus project root, reference
 * import, group key, cover and every group path with its content hash (sorted,
 * so order changes still invalidate the cached image).
 */
export function creatorAtlasEntityIconCacheKey(
  group: readonly AtlasEntry[],
  identity: CreatorAtlasIconIdentity,
): string {
  const groupKey = group[0]?.group ?? '';
  const files = group.map(entry => `${entry.path}@${entry.hash}`).sort();
  return JSON.stringify([
    ENTITY_ICON_KEY_PREFIX,
    identity.root,
    identity.reference,
    groupKey,
    firstPngEntry(group)?.path ?? null,
    files,
  ]);
}
