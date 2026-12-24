import { create } from 'zustand';
import type { BrushMask } from '../core/types';
import {
  BRUSH_LIBRARY_FORMAT,
  BRUSH_LIBRARY_VERSION,
  BRUSH_MIN_SIZE,
  BRUSH_MAX_SIZE,
  isBrushAlphaEmpty,
  BUILTIN_BRUSHES,
  DEFAULT_BRUSH_ID,
  createCustomBrush,
  encodeBrushAlpha,
  getBrushMask,
  parseBrushLibrary,
  serializeBrushLibrary,
  type BrushDefinition,
} from '../core/brush';

/**
 * Brush-shape library: built-in shapes plus user-drawn brushes.
 *
 * Built-ins are generated procedurally by `core/brush.ts` and never persisted.
 * Custom brushes live in localStorage so they survive restarts without adding
 * main-process dependencies; a `.lhbrush` file (JSON) is used for sharing.
 */

const STORAGE_KEY = 'linghue.brushes.v1';

interface StoredLibrary {
  format: string;
  version: number;
  activeBrushId: string;
  brushes: Array<{ id?: string; name: string; size: number; alpha: string }>;
}

let customCounter = 1;

function customId(): string {
  customCounter += 1;
  return `custom-${Date.now().toString(36)}-${customCounter}`;
}

/** Minimal localStorage shape; the store stays free of DOM-only types. */
interface BrushStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** localStorage is optional: private mode / tests must not break the editor. */
function readRaw(): string | null {
  try {
    const storage = (globalThis as unknown as { localStorage?: BrushStorage }).localStorage;
    return storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeRaw(value: string): void {
  try {
    const storage = (globalThis as unknown as { localStorage?: BrushStorage }).localStorage;
    storage?.setItem(STORAGE_KEY, value);
  } catch {
    // Quota / private mode: the in-memory library still works.
  }
}

// Reject data the persisted library cannot read back. One invalid entry
// would otherwise make every custom brush disappear on restart.
function storableBrush(alpha: Uint8Array) {
  const size = Math.sqrt(alpha.length);
  return Number.isInteger(size) && size >= BRUSH_MIN_SIZE && size <= BRUSH_MAX_SIZE && !isBrushAlphaEmpty(alpha);
}

function builtinIds(): Set<string> {
  return new Set(BUILTIN_BRUSHES.map((brush) => brush.id));
}

interface LoadedLibrary {
  brushes: BrushDefinition[];
  activeBrushId: string;
}

function loadLibrary(): LoadedLibrary {
  const builtins = BUILTIN_BRUSHES.map((brush) => ({ ...brush }));
  const raw = readRaw();
  if (!raw) return { brushes: builtins, activeBrushId: DEFAULT_BRUSH_ID };

  let activeBrushId = DEFAULT_BRUSH_ID;
  let stored: StoredLibrary['brushes'] = [];
  try {
    const parsed = JSON.parse(raw) as Partial<StoredLibrary>;
    if (typeof parsed.activeBrushId === 'string') activeBrushId = parsed.activeBrushId;
    if (Array.isArray(parsed.brushes)) stored = parsed.brushes;
  } catch {
    // Fall through to the library parser, which reports the actual problem.
  }

  const result = parseBrushLibrary(raw);
  if (!result.ok) {
    console.warn('[brushes] 已忽略无法解析的本地画笔库：', result.error);
    return { brushes: builtins, activeBrushId: DEFAULT_BRUSH_ID };
  }

  const takenNames = new Set(builtins.map((brush) => brush.name));
  const custom: BrushDefinition[] = [];
  const ids = builtinIds();
  let migrated = false;
  for (const [index, item] of result.brushes.entries()) {
    const name = uniqueName(item.name, takenNames);
    takenNames.add(name);
    let id = stored[index]?.id;
    if (typeof id !== 'string' || !/^custom-[a-z0-9-]{1,64}$/i.test(id) || ids.has(id)) {
      do { id = customId(); } while (ids.has(id));
      migrated = true;
    }
    ids.add(id);
    custom.push(createCustomBrush(id, name, item.alpha));
  }
  const brushes = [...builtins, ...custom];
  if (!ids.has(activeBrushId)) activeBrushId = DEFAULT_BRUSH_ID;
  // Local ids must survive a restart for per-project brush selections to work.
  // Imported .lhbrush files still receive fresh ids in importLibrary.
  if (migrated) persist(brushes, activeBrushId);
  return { brushes, activeBrushId };
}

/** Appends ` 2`, ` 3`, … until the name is free. */
function uniqueName(base: string, taken: ReadonlySet<string>): string {
  const trimmed = base.trim() || '未命名画笔';
  if (!taken.has(trimmed)) return trimmed;
  let index = 2;
  while (taken.has(`${trimmed} (${index})`)) index += 1;
  return `${trimmed} (${index})`;
}

function uniqueActiveId(brushes: readonly BrushDefinition[]): string {
  const ids = new Set(brushes.map((brush) => brush.id));
  if (ids.has(DEFAULT_BRUSH_ID)) return DEFAULT_BRUSH_ID;
  return brushes[0]?.id ?? DEFAULT_BRUSH_ID;
}

function storedPayload(brushes: readonly BrushDefinition[], activeBrushId: string): StoredLibrary {
  return {
    format: BRUSH_LIBRARY_FORMAT,
    version: BRUSH_LIBRARY_VERSION,
    activeBrushId,
    brushes: brushes
      .filter((brush) => !brush.builtin)
      .map((brush) => ({
        id: brush.id,
        name: brush.name,
        size: brush.size,
        alpha: encodeBrushAlpha(brush.alpha),
      })),
  };
}

function persist(brushes: readonly BrushDefinition[], activeBrushId: string): void {
  writeRaw(JSON.stringify(storedPayload(brushes, activeBrushId)));
}

export interface BrushLibraryState {
  brushes: BrushDefinition[];
  activeBrushId: string;

  setActiveBrush(id: string): void;
  /** Adds a drawn brush; `alpha` must be a square. Returns null when invalid. */
  addBrush(alpha: Uint8Array, name: string): BrushDefinition | null;
  /** Renames / replaces the pixels of a custom brush (built-ins are read-only). */
  updateBrush(id: string, patch: { name?: string; alpha?: Uint8Array }): boolean;
  removeBrush(id: string): boolean;
  /** Merges a `.lhbrush` JSON library; built-ins are cloned as custom brushes. */
  importLibrary(text: string): { ok: true; added: number } | { ok: false; error: string };
  /** Serialises brushes (default: custom brushes, or the active one if none). */
  exportLibrary(ids?: readonly string[]): string;
  /** Restores the built-in library (used by tests / a future reset button). */
  resetLibrary(): void;
}

const initial = loadLibrary();

export const useBrushStore = create<BrushLibraryState>((set, get) => ({
  brushes: initial.brushes,
  activeBrushId: initial.activeBrushId,

  setActiveBrush(id) {
    const state = get();
    if (!state.brushes.some((brush) => brush.id === id)) return;
    if (state.activeBrushId === id) return;
    set({ activeBrushId: id });
    persist(state.brushes, id);
  },

  addBrush(alpha, name) {
    if (!storableBrush(alpha)) return null;
    const state = get();
    const taken = new Set(state.brushes.map((brush) => brush.name));
    const brush = createCustomBrush(customId(), uniqueName(name, taken), alpha);
    const brushes = [...state.brushes, brush];
    set({ brushes, activeBrushId: brush.id });
    persist(brushes, brush.id);
    return brush;
  },

  updateBrush(id, patch) {
    const state = get();
    const index = state.brushes.findIndex((brush) => brush.id === id);
    const current = state.brushes[index];
    if (!current || current.builtin) return false;
    let next = current;
    if (patch.alpha) {
      if (!storableBrush(patch.alpha)) return false;
      next = createCustomBrush(current.id, current.name, patch.alpha);
    }
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) return false;
      const taken = new Set(state.brushes.filter((brush) => brush.id !== id).map((b) => b.name));
      next = { ...next, name: uniqueName(trimmed, taken) };
    }
    const brushes = state.brushes.slice();
    brushes[index] = next;
    set({ brushes });
    persist(brushes, state.activeBrushId);
    return true;
  },

  removeBrush(id) {
    const state = get();
    const target = state.brushes.find((brush) => brush.id === id);
    if (!target || target.builtin) return false;
    const brushes = state.brushes.filter((brush) => brush.id !== id);
    const activeBrushId =
      state.activeBrushId === id ? uniqueActiveId(brushes) : state.activeBrushId;
    set({ brushes, activeBrushId });
    persist(brushes, activeBrushId);
    return true;
  },

  importLibrary(text) {
    const parsed = parseBrushLibrary(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    if (parsed.brushes.length === 0) return { ok: false, error: '画笔库中没有画笔' };
    const state = get();
    const taken = new Set(state.brushes.map((brush) => brush.name));
    const added: BrushDefinition[] = [];
    for (const item of parsed.brushes) {
      const name = uniqueName(item.name, taken);
      taken.add(name);
      added.push(createCustomBrush(customId(), name, item.alpha));
    }
    const brushes = [...state.brushes, ...added];
    const activeBrushId = added[added.length - 1]?.id ?? state.activeBrushId;
    set({ brushes, activeBrushId });
    persist(brushes, activeBrushId);
    return { ok: true, added: added.length };
  },

  exportLibrary(ids) {
    const state = get();
    let chosen: BrushDefinition[];
    if (ids && ids.length > 0) {
      const wanted = new Set(ids);
      chosen = state.brushes.filter((brush) => wanted.has(brush.id));
    } else {
      chosen = state.brushes.filter((brush) => !brush.builtin);
      if (chosen.length === 0) {
        chosen = state.brushes.filter((brush) => brush.id === state.activeBrushId);
      }
      if (chosen.length === 0) chosen = [state.brushes[0]].filter(Boolean);
    }
    return serializeBrushLibrary(chosen);
  },

  resetLibrary() {
    const builtins = BUILTIN_BRUSHES.map((brush) => ({ ...brush }));
    set({ brushes: builtins, activeBrushId: DEFAULT_BRUSH_ID });
    persist(builtins, DEFAULT_BRUSH_ID);
  },
}));

/** Non-reactive active brush (always resolves to a real definition). */
export function getActiveBrush(): BrushDefinition {
  const state = useBrushStore.getState();
  return (
    state.brushes.find((brush) => brush.id === state.activeBrushId) ??
    state.brushes[0] ??
    BUILTIN_BRUSHES[0]
  );
}

/**
 * Resampled mask of the active brush at `size`, ready for `stampBrush`. This is
 * the single entry point used by the painting store and the canvas cursor.
 */
export function activeBrushMask(size: number): BrushMask {
  return getBrushMask(getActiveBrush(), size);
}

/** True when the id belongs to the immutable built-in set. */
export function isBuiltinBrushId(id: string): boolean {
  return builtinIds().has(id);
}
