// Texture binding for the model editor's texture area.
//
// A PNG created/imported from the model sidebar should become part of the open
// model document (a texture slot, optionally referenced by the selected faces)
// instead of floating in the project as an unbound stand-alone texture. These
// helpers are pure: `bindTextureToModel` never mutates the model it receives,
// it returns a patch (`textures`, optional `elements`) that the caller applies
// through one `mutateModel(..., 'texture-bind-<path>')` call so the change is a
// single undo step and gets persisted by the normal model save.
//
// Slot allocation follows Java model conventions:
//  - reuse an existing slot whose value already equals the new texture ref;
//  - otherwise take the smallest free numeric slot (`0`, `1`, `2`, …);
//  - when the numeric range is exhausted fall back to `texture1`, `texture2`, …
//  - `particle` is the break-particle slot, never treated as a normal slot.

import type { FaceName, JavaModel, ModelElement } from './modelFormat';

/** Reserved texture slot for the block break particle. */
export const PARTICLE_SLOT = 'particle';

/** How many numeric slots (0–99) are tried before `texture<N>` names. */
const MAX_NUMERIC_SLOT = 100;

export interface TextureBindingSelection {
  /** Index into `model.elements`, or null when no element is selected. */
  elementIndex: number | null;
  /** Faces that should point at the new slot (elements without the face are skipped). */
  faces: readonly FaceName[];
}

export interface TextureBindingResult {
  /** Slot that references the new texture (`''` when `ref` is not bindable). */
  slot: string;
  /** True when the slot was added to the model's texture map. */
  createdSlot: boolean;
  /** Faces that were (or already were) bound to `#<slot>`. */
  boundFaces: FaceName[];
  /** Replacement for `model.textures` (never the same object as the input). */
  textures: Record<string, string>;
  /** Replacement for `model.elements`, or null when no face changed. */
  elements: ModelElement[] | null;
}

export interface TextureBindingOptions {
  /**
   * Drop texture slots that no face references after the replacement (default
   * true). `particle` always survives; alias chains reachable from a used slot
   * or from `particle` survive too.
   *
   * Only runs when at least one face actually changed, so binding a texture with
   * no selected face still adds it to the library instead of pruning it again.
   */
  prune?: boolean;
}

function canonicalAssetPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (normalized.startsWith('assets/')) return normalized;
  // Version overlay folders keep their resource tree under `1.21.2/assets/...`.
  const index = normalized.indexOf('/assets/');
  return index > 0 ? normalized.slice(index + 1) : null;
}

/**
 * Converts a project PNG path into a Minecraft model texture reference:
 * `assets/minecraft/textures/block/stone.png` → `block/stone`,
 * `assets/mymod/textures/block/stone.png` → `mymod:block/stone`.
 *
 * The implicit `minecraft:` prefix is dropped (bare refs mean `minecraft:`);
 * any other namespace must be written explicitly or the game resolves the
 * texture in the vanilla namespace.
 */
export function textureRefFromPath(filePath: string): string | null {
  const canonical = canonicalAssetPath(filePath);
  if (!canonical) return null;
  const match = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(canonical);
  if (!match) return null;
  const namespace = match[1];
  const rest = match[2];
  if (!namespace || !rest || rest.split('/').includes('..')) return null;
  return namespace === 'minecraft' ? rest : `${namespace}:${rest}`;
}

function normalizeRef(ref: string): string {
  const clean = ref.trim();
  return clean.startsWith('minecraft:') ? clean.slice('minecraft:'.length) : clean;
}

function hasSlot(textures: Record<string, string>, slot: string): boolean {
  return Object.prototype.hasOwnProperty.call(textures, slot);
}

/** Existing normal slot whose value equals `ref`, or null (particle excluded). */
export function findTextureSlot(
  textures: Record<string, string>,
  ref: string,
): string | null {
  const target = normalizeRef(ref);
  if (!target) return null;
  for (const [slot, value] of Object.entries(textures)) {
    if (slot === PARTICLE_SLOT) continue;
    if (normalizeRef(value) === target) return slot;
  }
  return null;
}

/** Smallest free slot name: `0`, `1`, … then `texture1`, `texture2`, … */
export function nextFreeTextureSlot(textures: Record<string, string>): string {
  for (let index = 0; index < MAX_NUMERIC_SLOT; index++) {
    const slot = String(index);
    if (!hasSlot(textures, slot)) return slot;
  }
  // The key set is finite, so this loop always terminates.
  let index = 1;
  while (hasSlot(textures, `texture${index}`)) index += 1;
  return `texture${index}`;
}

/** Slot named by a `#slot` alias, or null when the value is a direct texture path. */
function slotAlias(value: string | null | undefined): string | null {
  const ref = (value ?? '').trim();
  if (!ref.startsWith('#')) return null;
  const slot = ref.slice(1).trim();
  return slot || null;
}

/**
 * Drops texture slots that nothing references any more and returns the new map.
 *
 * A slot is kept when:
 *  - it is `particle` (always kept, even when it only holds a direct path);
 *  - a face of any element points at `#<slot>`;
 *  - another kept slot (including `particle`) aliases it via `#<slot>`; alias
 *    chains are followed to a fixed point.
 *
 * Pure: the input model is never mutated, the returned map is a new object. Use
 * it after replacing a face texture so old slots do not pile up in
 * `model.textures`.
 */
export function pruneUnusedTextureSlots(model: JavaModel): Record<string, string> {
  const textures = { ...(model.textures ?? {}) };
  const keep = new Set<string>();
  const pending: string[] = [];
  const keepSlot = (slot: string | null): void => {
    if (!slot || keep.has(slot)) return;
    keep.add(slot);
    pending.push(slot);
  };

  if (hasSlot(textures, PARTICLE_SLOT)) keepSlot(PARTICLE_SLOT);
  for (const element of model.elements ?? []) {
    for (const face of Object.values(element.faces)) keepSlot(slotAlias(face?.texture));
  }
  // A kept slot may itself be an alias; follow the chain (particle included).
  while (pending.length > 0) {
    const slot = pending.pop()!;
    keepSlot(slotAlias(textures[slot]));
  }

  const result: Record<string, string> = {};
  for (const [slot, value] of Object.entries(textures)) {
    if (slot === PARTICLE_SLOT || keep.has(slot)) result[slot] = value;
  }
  return result;
}

/**
 * Binds `ref` to the model: reuses or allocates a texture slot and points the
 * selected faces of `selection.elementIndex` at it.
 *
 * Pure: the returned `textures`/`elements` are new objects, the input model is
 * untouched. Apply the patch inside `mutateModel`:
 *
 * ```ts
 * const binding = bindTextureToModel(draft, ref, selection);
 * draft.textures = binding.textures;
 * if (binding.elements) draft.elements = binding.elements;
 * ```
 */
export function bindTextureToModel(
  model: JavaModel,
  ref: string,
  selection: TextureBindingSelection,
  options: TextureBindingOptions = {},
): TextureBindingResult {
  const textureRef = ref.trim();
  const currentTextures = { ...(model.textures ?? {}) };
  // `#slot` aliases are not textures of their own; nothing sensible to bind.
  if (!textureRef || textureRef.startsWith('#')) {
    return {
      slot: '',
      createdSlot: false,
      boundFaces: [],
      textures: currentTextures,
      elements: null,
    };
  }

  const existingSlot = findTextureSlot(currentTextures, textureRef);
  const slot = existingSlot ?? nextFreeTextureSlot(currentTextures);
  const createdSlot = existingSlot === null;
  const textures = createdSlot ? { ...currentTextures, [slot]: textureRef } : currentTextures;

  const elementIndex = selection.elementIndex;
  if (elementIndex === null || elementIndex < 0) {
    return { slot, createdSlot, boundFaces: [], textures, elements: null };
  }
  const element = model.elements?.[elementIndex];
  if (!element) {
    return { slot, createdSlot, boundFaces: [], textures, elements: null };
  }

  const faceRef = `#${slot}`;
  const faces = { ...element.faces };
  const boundFaces: FaceName[] = [];
  const seen = new Set<FaceName>();
  let changed = false;
  for (const name of selection.faces) {
    if (seen.has(name)) continue;
    seen.add(name);
    const face = element.faces[name];
    if (!face) continue;
    boundFaces.push(name);
    if (face.texture !== faceRef) {
      faces[name] = { ...face, texture: faceRef };
      changed = true;
    }
  }
  if (!changed) {
    return { slot, createdSlot, boundFaces, textures, elements: null };
  }

  const elements = [...(model.elements ?? [])];
  elements[elementIndex] = { ...element, faces };
  // Replace means the previous slot may now be orphaned: drop it so repeated
  // drags do not grow the texture map. Only prune after a real face change.
  const finalTextures =
    options.prune === false
      ? textures
      : pruneUnusedTextureSlots({ ...model, textures, elements });
  return { slot, createdSlot, boundFaces, textures: finalTextures, elements };
}
