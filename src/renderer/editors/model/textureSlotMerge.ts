// Texture-slot merge rules for model drag & drop / Ctrl+V.
//
// Kept free of React / Electron / store imports on purpose: merging the slots
// and rewriting the cloned elements' `#slot` references is pure, so the mapping
// can be unit-tested without a DOM or the preload bridge.

import type { ModelElement } from '@shared/model/modelFormat';

export interface TextureSlotMerge {
  /** Target texture map after the merge. Existing target entries always win. */
  textures: Record<string, string>;
  /** Source slot name → merged slot name (`all` → `all_2` on a conflict). */
  slotMap: Record<string, string>;
  /** Slots newly added to the target (renamed conflicts included). */
  added: string[];
}

/**
 * Copies every source texture slot into the target map.
 *
 * - a missing slot is copied under its own name;
 * - the same slot pointing at the same ref is reused (`slotMap` is identity);
 * - a slot pointing at a different ref is renamed `<slot>_2`, `<slot>_3`, …
 *   (never overwriting a target slot) and mapped so cloned elements can follow.
 *
 * Neither input map is mutated.
 */
export function mergeTextureSlots(
  targetTextures: Record<string, string> | null | undefined,
  sourceTextures: Record<string, string> | null | undefined,
): TextureSlotMerge {
  const textures: Record<string, string> = { ...(targetTextures ?? {}) };
  const slotMap: Record<string, string> = {};
  const added: string[] = [];
  for (const [slot, ref] of Object.entries(sourceTextures ?? {})) {
    if (!Object.hasOwn(textures, slot)) {
      textures[slot] = ref;
      slotMap[slot] = slot;
      added.push(slot);
      continue;
    }
    if (textures[slot] === ref) {
      slotMap[slot] = slot;
      continue;
    }
    let next = `${slot}_2`;
    let suffix = 3;
    while (Object.hasOwn(textures, next)) next = `${slot}_${suffix++}`;
    textures[next] = ref;
    slotMap[slot] = next;
    added.push(next);
  }
  return { textures, slotMap, added };
}

/**
 * Deep-clones `elements` and points their `#slot` face references at the merged
 * slot names. Bare texture refs (`block/stone`) and references to slots that
 * were not remapped (`#particle` without a source slot) are left untouched.
 */
export function cloneElementsWithTextureSlots(
  elements: readonly ModelElement[],
  slotMap: Record<string, string>,
): ModelElement[] {
  const clone = JSON.parse(JSON.stringify(elements)) as ModelElement[];
  for (const element of clone) {
    for (const face of Object.values(element.faces ?? {})) {
      if (!face || typeof face.texture !== 'string' || !face.texture.startsWith('#')) continue;
      const mapped = slotMap[face.texture.slice(1)];
      if (mapped) face.texture = `#${mapped}`;
    }
  }
  return clone;
}
