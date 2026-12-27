// Shared block-group icon path hints used by the player and creator atlases.
// Kept free of React/DOM/Node imports so the resolution policy can be tested
// without an Electron renderer.

const BLOCK_GROUP_MARKER = ':block:';

export interface BlockIconPathHints {
  blockStatePath: string;
  modelPath: string;
}

export interface BlockIconPaths {
  blockStatePath: string | null;
  modelPath: string | null;
}

/**
 * Derives the vanilla/resource model paths named by a real block group key
 * (`namespace:block:id` → blockstates/id.json and models/block/id.json).
 * Returns null when the key is not a safe block group key.
 */
export function blockGroupIconHints(groupKey: string): BlockIconPathHints | null {
  if (typeof groupKey !== 'string') return null;
  const marker = groupKey.indexOf(BLOCK_GROUP_MARKER);
  if (marker <= 0) return null;
  const namespace = groupKey.slice(0, marker);
  const id = groupKey.slice(marker + BLOCK_GROUP_MARKER.length);
  if (!/^[A-Za-z0-9_.-]+$/.test(namespace)) return null;
  if (!/^[A-Za-z0-9_./-]+$/.test(id)) return null;
  if (id.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return {
    blockStatePath: `assets/${namespace}/blockstates/${id}.json`,
    modelPath: `assets/${namespace}/models/block/${id}.json`,
  };
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/**
 * Chooses representative blockstate/model hints for an icon. Explicit pack
 * files always win; missing paths are derived from the block group key. This
 * mirrors the creator atlas: when a pack only overrides a model or texture,
 * the vanilla blockstate still defines the in-game shape and references the
 * pack's replacement model/textures when their paths match.
 */
export function resolveBlockIconPaths(
  groupKey: string,
  explicitBlockStatePath?: string | null,
  explicitModelPath?: string | null,
): BlockIconPaths {
  const hints = blockGroupIconHints(groupKey);
  const explicitState = nonEmpty(explicitBlockStatePath);
  const explicitModel = nonEmpty(explicitModelPath);
  return {
    blockStatePath: explicitState ?? (hints?.blockStatePath ?? null),
    modelPath: explicitModel ?? (hints?.modelPath ?? null),
  };
}
