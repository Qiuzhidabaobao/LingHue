// In-app clipboard for model *elements* and element *groups* (rounds 3 / 4:
// 复制元素、打组后按整组复制).
//
// A copied item is a deep snapshot, so later edits to the model (or to a
// previously pasted copy) can never mutate the clipboard content. Unlike the
// asset clipboard (`store/clipboardStore.ts`) this one is independent of the
// project file system: the element JSON travels entirely in memory, which is
// what makes cross-model-file paste work.
//
// Two kinds share the clipboard:
//   - `element`: one `ModelElement` (the round-3 behaviour);
//   - `group`:   every member element of an element group, plus its name.
// Both carry `copiedAt`, so Ctrl+V arbitration against the asset clipboard keeps
// using one timestamp comparison (`elementClipboardWins`).
//
// The module is intentionally free of React / DOM / Electron imports so the
// pure helpers (`createCopiedElement`, `createCopiedGroup`, `pasteElementInto`,
// `pasteClipboardInto`, …) can be unit tested in the node vitest environment.

import { create } from 'zustand';
import type { JavaModel, ModelElement, Vec3 } from '@shared/model/modelFormat';

/** One single-element snapshot held by the element clipboard. */
export interface CopiedElementItem {
  kind: 'element';
  /** Deep copy of the source element; never shares objects with the model. */
  element: ModelElement;
  /** Project-relative model path the element was copied from, POSIX slashes. */
  sourcePath: string;
  /** `Date.now()` at copy time; used to arbitrate Ctrl+V against the asset clipboard. */
  copiedAt: number;
  /** Human-readable model name (`block/stone`) for toasts and tooltips. */
  label?: string;
}

/** One whole-group snapshot: the member elements in list order, plus the name. */
export interface CopiedGroupItem {
  kind: 'group';
  /** Group name at copy time (re-uniquified when pasted into the target model). */
  name: string;
  /** Deep copies of every member element, in the group's stored order. */
  elements: ModelElement[];
  /** Project-relative model path the group was copied from, POSIX slashes. */
  sourcePath: string;
  /** `Date.now()` at copy time; shared arbitration clock with the element branch. */
  copiedAt: number;
  /** Human-readable model name (`block/stone`) for toasts and tooltips. */
  label?: string;
}

/** Clipboard content: exactly one element, or a whole group of elements. */
export type CopiedItem = CopiedElementItem | CopiedGroupItem;

/** Backwards-compatible alias for the single-element branch. */
export type CopiedElement = CopiedElementItem;

/** Result of appending a clipboard element to a model draft. */
export interface PasteResult {
  /** The freshly cloned element that was appended. */
  element: ModelElement;
  /** Index of the new element inside `draft.elements`. */
  index: number;
}

/** Result of appending any clipboard content (element or group) to a draft. */
export interface PasteClipboardResult {
  /** The freshly cloned elements that were appended, in paste order. */
  elements: ModelElement[];
  /** Indices of the appended elements inside `draft.elements`. */
  indexes: number[];
  /** Present for group pastes: the source group name (before target uniquifying). */
  groupName?: string;
}

function cloneData<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // `structuredClone` rejects functions / exotic values; the clipboard only
      // ever holds JSON-ish model data, so the JSON fallback is safe enough.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')
  );
}

/** Structural guard for `ModelElement` (parsed JSON shape, not a live schema check). */
export function isModelElement(value: unknown): value is ModelElement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const element = value as Record<string, unknown>;
  if (!isVec3(element.from) || !isVec3(element.to)) return false;
  return !!element.faces && typeof element.faces === 'object' && !Array.isArray(element.faces);
}

/** True when the clipboard holds a whole group (not a single element). */
export function isCopiedGroup(copied: CopiedItem | null | undefined): copied is CopiedGroupItem {
  return Boolean(copied && copied.kind === 'group');
}

/** True when the clipboard holds exactly one element. */
export function isCopiedElement(copied: CopiedItem | null | undefined): copied is CopiedElementItem {
  return Boolean(copied && copied.kind === 'element');
}

/** POSIX-normalized source path (backslashes never reach the clipboard). */
function normalizeSourcePath(sourcePath: string | null | undefined): string {
  return (sourcePath ?? '').replace(/\\/g, '/');
}

/**
 * Builds a clipboard snapshot from one element. Returns null (and does not
 * modify anything) for empty / invalid input.
 */
export function createCopiedElement(
  element: ModelElement | null | undefined,
  sourcePath: string,
  label?: string,
  copiedAt: number = Date.now(),
): CopiedElementItem | null {
  if (!isModelElement(element)) return null;
  const copied: CopiedElementItem = {
    kind: 'element',
    element: cloneData(element),
    sourcePath: normalizeSourcePath(sourcePath),
    copiedAt,
  };
  const cleanLabel = label?.trim();
  if (cleanLabel) copied.label = cleanLabel;
  return copied;
}

/**
 * Builds a clipboard snapshot from a whole group. Every member must be a valid
 * element; an empty (or fully invalid) group is rejected so Ctrl+V can never
 * create an empty paste entry.
 */
export function createCopiedGroup(
  elements: ReadonlyArray<ModelElement> | null | undefined,
  name: string,
  sourcePath: string,
  label?: string,
  copiedAt: number = Date.now(),
): CopiedGroupItem | null {
  if (!Array.isArray(elements) || elements.length === 0) return null;
  if (!elements.every(isModelElement)) return null;
  const copied: CopiedGroupItem = {
    kind: 'group',
    name: (name ?? '').trim() || '组',
    elements: elements.map((element) => cloneData(element)),
    sourcePath: normalizeSourcePath(sourcePath),
    copiedAt,
  };
  const cleanLabel = label?.trim();
  if (cleanLabel) copied.label = cleanLabel;
  return copied;
}

/** Deep copy of the clipboard element, or null for empty/invalid/group input. */
export function cloneCopiedElement(copied: CopiedItem | null | undefined): ModelElement | null {
  if (!copied || copied.kind !== 'element' || !isModelElement(copied.element)) return null;
  return cloneData(copied.element);
}

/**
 * Deep copies of every element held by the clipboard (one for a single element,
 * the whole list for a group). Invalid entries are skipped; an empty result
 * means there is nothing to paste.
 */
export function cloneCopiedElements(copied: CopiedItem | null | undefined): ModelElement[] {
  if (!copied) return [];
  if (copied.kind === 'group') {
    if (!Array.isArray(copied.elements)) return [];
    return copied.elements.filter(isModelElement).map((element) => cloneData(element));
  }
  const element = cloneCopiedElement(copied);
  return element ? [element] : [];
}

/**
 * True when elements can be pasted into the document: only Java models that
 * carry their own `elements` array. Blockstates and parent-only models (no
 * `elements` key) have nowhere to append an element.
 */
export function canPasteElementInto(model: JavaModel | null | undefined): boolean {
  return Boolean(model && Array.isArray(model.elements));
}

/**
 * Appends a deep clone of the clipboard element to `draft.elements`
 * (the object passed to `useModelSession().mutateModel`). The clipboard
 * snapshot is never reused by reference, so repeated pastes stay independent.
 * Groups are handled by `pasteClipboardInto` instead.
 */
export function pasteElementInto(
  draft: JavaModel | null | undefined,
  copied: CopiedItem | null | undefined,
): PasteResult | null {
  if (!draft || !Array.isArray(draft.elements)) return null;
  const element = cloneCopiedElement(copied);
  if (!element) return null;
  draft.elements.push(element);
  return { element, index: draft.elements.length - 1 };
}

/**
 * Appends a deep clone of the *whole* clipboard content (one element or every
 * element of a copied group) to `draft.elements`, in clipboard order.
 *
 * The clones are freshly created for each call, so repeated pastes stay
 * independent from each other and from the clipboard snapshot.
 */
export function pasteClipboardInto(
  draft: JavaModel | null | undefined,
  copied: CopiedItem | null | undefined,
): PasteClipboardResult | null {
  if (!draft || !Array.isArray(draft.elements)) return null;
  const elements = cloneCopiedElements(copied);
  if (elements.length === 0) return null;
  const start = draft.elements.length;
  draft.elements.push(...elements);
  const result: PasteClipboardResult = {
    elements,
    indexes: elements.map((_, offset) => start + offset),
  };
  if (isCopiedGroup(copied)) result.groupName = copied.name;
  return result;
}

/**
 * Ctrl+V arbitration between the element clipboard and the asset clipboard:
 * the most recently copied source wins; an exact tie goes to the element.
 * Elements and groups share the same `copiedAt` clock.
 */
export function elementClipboardWins(
  elementCopiedAt: number | null | undefined,
  assetCopiedAt: number | null | undefined,
): boolean {
  if (typeof elementCopiedAt !== 'number') return false;
  if (typeof assetCopiedAt !== 'number') return true;
  return elementCopiedAt >= assetCopiedAt;
}

interface ElementClipboardState {
  copied: CopiedItem | null;
  /** Deep-copies `element` into the clipboard; returns null for invalid input. */
  copyElement(
    element: ModelElement | null | undefined,
    sourcePath: string,
    label?: string,
  ): CopiedElementItem | null;
  /** Deep-copies a whole group; returns null for an empty / invalid group. */
  copyGroup(
    elements: ReadonlyArray<ModelElement> | null | undefined,
    name: string,
    sourcePath: string,
    label?: string,
  ): CopiedGroupItem | null;
  clear(): void;
}

/**
 * Element clipboard shared by the model panel and the model sidebar. It
 * deliberately survives model-file switches (cross-file paste); the project
 * switch cleanup lives in `modelTextureActions.ts` (listens to projectStore).
 */
export const useElementClipboardStore = create<ElementClipboardState>((set) => ({
  copied: null,
  copyElement(element, sourcePath, label) {
    const copied = createCopiedElement(element, sourcePath, label);
    if (!copied) return null;
    set({ copied });
    return copied;
  },
  copyGroup(elements, name, sourcePath, label) {
    const copied = createCopiedGroup(elements, name, sourcePath, label);
    if (!copied) return null;
    set({ copied });
    return copied;
  },
  clear() {
    set({ copied: null });
  },
}));
