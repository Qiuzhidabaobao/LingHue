// Reactive shortcut bindings store.
//
// localStorage is the source of truth across restarts; defaults come from
// `actions.ts`. The store keeps every effective binding (including defaults)
// and writes the whole map after every change, so old versions can read it and
// new actions simply fall back to their default until the user edits them.

import { create } from 'zustand';
import {
  createDefaultBindings,
  findBindingConflict,
  bindingMatchesEvent,
  loadShortcuts,
  normalizeBinding,
  readStoredShortcutRaw,
  writeStoredShortcuts,
  type ShortcutEventLike,
} from './bindings';
import {
  SHORTCUT_ACTIONS,
  getShortcutAction,
  isShortcutEditable,
  type ShortcutAction,
} from './actions';

export type ShortcutUpdateError = 'unknown-action' | 'readonly' | 'invalid' | 'conflict';

export type ShortcutUpdateResult =
  | { ok: true; binding: string }
  | { ok: false; reason: ShortcutUpdateError; conflict?: ShortcutAction };

export interface ShortcutState {
  /** Effective binding for every registered action (`''` = unbound). */
  bindings: Record<string, string>;
  /** Issues found while loading the persisted map (shown in settings). */
  issues: string[];
  setBinding(id: string, combo: string): ShortcutUpdateResult;
  resetBinding(id: string): void;
  resetAll(): void;
  bindingOf(id: string): string;
  dismissIssues(): void;
}

const initial = loadShortcuts(readStoredShortcutRaw());
if (initial.issues.length > 0) {
  // Repair the stored map so a corrupted value does not keep warning forever.
  writeStoredShortcuts(initial.bindings);
  console.warn('[shortcuts] 已修正部分快捷键配置：', initial.issues.join(' '));
}

export const useShortcutStore = create<ShortcutState>((set, get) => ({
  bindings: initial.bindings,
  issues: initial.issues,

  setBinding(id, combo) {
    const action = getShortcutAction(id);
    if (!action) return { ok: false, reason: 'unknown-action' };
    if (!isShortcutEditable(action)) return { ok: false, reason: 'readonly' };

    const normalized = normalizeBinding(combo);
    if (normalized === null) return { ok: false, reason: 'invalid' };

    const current = get().bindings[id] ?? action.defaultBinding;
    if (normalized === current) return { ok: true, binding: normalized };

    if (normalized) {
      const conflict = findBindingConflict(get().bindings, id, normalized);
      if (conflict) return { ok: false, reason: 'conflict', conflict };
    }

    const next = { ...get().bindings, [id]: normalized };
    writeStoredShortcuts(next);
    set({ bindings: next });
    return { ok: true, binding: normalized };
  },

  resetBinding(id) {
    const action = getShortcutAction(id);
    if (!action) return;
    const fallback = normalizeBinding(action.defaultBinding) ?? action.defaultBinding;
    const next = { ...get().bindings, [id]: fallback };
    writeStoredShortcuts(next);
    set({ bindings: next });
  },

  resetAll() {
    const next = createDefaultBindings();
    writeStoredShortcuts(next);
    set({ bindings: next, issues: [] });
  },

  bindingOf(id) {
    const action = getShortcutAction(id);
    if (!action) return '';
    const value = get().bindings[id];
    return value ?? normalizeBinding(action.defaultBinding) ?? action.defaultBinding;
  },

  dismissIssues() {
    set({ issues: [] });
  },
}));

/** Non-reactive lookup for event handlers and non-React code. */
export function getBinding(id: string): string {
  return useShortcutStore.getState().bindingOf(id);
}

/**
 * Exact, binding-aware match. Ctrl and Meta are equivalent (Windows treats
 * Meta as Ctrl), the key is case-insensitive and modifier order is irrelevant.
 */
export function matchesShortcut(event: ShortcutEventLike, id: string): boolean {
  return bindingMatchesEvent(getBinding(id), event);
}

/** React hook for components that render the current binding. */
export function useShortcutBinding(id: string): string {
  return useShortcutStore((state) => state.bindingOf(id));
}

/** Every registered action id (useful for diagnostics / automation). */
export const SHORTCUT_ACTION_IDS: readonly string[] = SHORTCUT_ACTIONS.map((action) => action.id);
