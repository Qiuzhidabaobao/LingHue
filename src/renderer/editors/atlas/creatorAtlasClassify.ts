// DOM-free classification helpers for creator-atlas groups. Kept separate so
// unit tests (and the main tsconfig, which has no DOM lib) can import them
// without pulling in the WebGL icon renderers.

import type { AtlasEntry } from '@shared/atlas';

/** Every real block group key has the form `namespace:block:id`. */
const BLOCK_GROUP_MARKER = ':block:';
const BLOCKSTATE_PATH = /(?:^|\/)blockstates\//i;
const BLOCK_MODEL_PATH = /(?:^|\/)models\/block\//i;
const ENTITY_MODEL_PATH = /\.(?:jem|jpm|geo\.json)$/i;

/** True only for real block groups; items, UI, entities and the rest are flat. */
export function isBlockAtlasGroup(groupKey: string): boolean {
  return typeof groupKey === 'string' && groupKey.includes(BLOCK_GROUP_MARKER);
}

/** True when the group contains a real blockstate or block model, not just textures. */
export function hasBlockAssets(group: readonly AtlasEntry[]): boolean {
  return group.some((entry) => /\.json$/i.test(entry.path)
    && (BLOCKSTATE_PATH.test(entry.path) || BLOCK_MODEL_PATH.test(entry.path)));
}

/** First PNG entry of a group (groups are sorted PNG-first), or null. */
export function firstPngEntry(group: readonly AtlasEntry[]): AtlasEntry | null {
  return group.find((entry) => /\.png$/i.test(entry.path)) ?? null;
}

/** True when any file of the group is a CEM/GeckoLib entity model. */
export function hasEntityModelFile(group: readonly AtlasEntry[]): boolean {
  return group.some((entry) => ENTITY_MODEL_PATH.test(entry.path));
}
