// Pure key/path helpers for official vanilla mob-model icons. Kept free of
// React, DOM and API imports so both atlas icon components share one mapping
// and unit tests can exercise it without a renderer environment.

import { vanillaEntityModelCandidates } from '@shared/vanillaEntityModels';

/** Virtual prefix that can never collide with a real pack/project asset path. */
export const VANILLA_ENTITY_MODEL_PREFIX = 'linghue-vanilla/';

/** Which atlas owns the identity part of a vanilla entity icon cache key. */
export type VanillaEntityIconScope = 'player' | 'creator';

/** Official model candidates for one group's PNG paths, best first. */
export function vanillaEntityIconCandidates(texturePaths: readonly string[]): string[] {
  return vanillaEntityModelCandidates(texturePaths);
}

/**
 * Virtual model path handed to the entity engine. It ends with
 * `<modelName>.geo.json` so the parser picks the right geometry, while the
 * prefix keeps it outside every real asset directory; the wrapped source
 * intercepts exactly this path.
 */
export function vanillaEntityModelPath(modelName: string): string {
  const safe = String(modelName ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${VANILLA_ENTITY_MODEL_PREFIX}${safe.length > 0 ? safe : 'model'}.geo.json`;
}

/**
 * Icon cache identity for a vanilla entity icon. The model name and official
 * sample version are always part of the key, so a changed sample can never
 * reuse an older render, and the leading marker separates it from block and
 * pack-entity icon keys.
 */
export function vanillaEntityIconCacheKey(
  scope: VanillaEntityIconScope,
  identityKey: string,
  modelName: string,
  modelVersion: string,
): string {
  return JSON.stringify([
    'vanilla-entity-model',
    scope,
    identityKey,
    modelName,
    modelVersion,
  ]);
}
