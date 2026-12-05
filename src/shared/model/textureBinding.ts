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
  return { slot, createdSlot, boundFaces, textures, elements };
}
