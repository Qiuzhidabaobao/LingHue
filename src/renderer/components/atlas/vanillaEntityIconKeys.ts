// Pure key/path helpers for official vanilla mob-model icons. Kept free of
// React, DOM and API imports so both atlas icon components share one mapping
// and unit tests can exercise it without a renderer environment.

import { vanillaEntityModelCandidates } from '@shared/vanillaEntityModels';
import { javaLayerIds } from './javaModelLayers';
import { specialPreviewKind } from './specialEntityPreview';

/** Virtual prefix that can never collide with a real pack/project asset path. */
export const VANILLA_ENTITY_MODEL_PREFIX = 'linghue-vanilla/';

/** Which atlas owns the identity part of a vanilla entity icon cache key. */
export type VanillaEntityIconScope = 'player' | 'creator';

/** Official model candidates for one group's PNG paths, best first. */
export function vanillaEntityIconCandidates(texturePaths: readonly string[]): string[] {
  if (texturePaths.some(path => specialPreviewKind(path) === 'chest')) return ['chest'];
  for (const texture of texturePaths) {
    const kind = specialPreviewKind(texture);
    if (kind) return [kind];
    if (/\/illager\/illusioner\.png$/i.test(texture) && /(?:^|\/)assets\/minecraft\/textures\/entity\//i.test(texture)) return ['evoker'];
  }
  const stems = vanillaEntityModelCandidates(texturePaths);
  if (stems.length) return stems;
  for (const texture of texturePaths) {
    const layer = javaLayerIds(texture)[0];
    if (layer && !/_eyes\.png$/i.test(texture)) return ['java:' + layer];
  }
  return [];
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
