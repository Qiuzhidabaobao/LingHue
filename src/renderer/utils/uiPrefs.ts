// Renderer-only UI preferences that should survive restarts.
//
// Kept in localStorage (not IPC) on purpose: these values are cosmetic, belong
// to the renderer, and must not add main-process dependencies. Theme colours are
// intentionally NOT duplicated here — `theme.ts` already persists accent and
// background. Project-scoped view state (active file, tree expansion, centre
// editor) keeps living in `.linghue/project.json` via `ProjectUiState`.

/** All keys are namespaced so they never collide with other localStorage users. */
const STORAGE_PREFIX = 'linghue.ui.';

export const UI_PREF_KEYS = {
  /** Pencil / eraser / fill — selected in the texture editor toolbar. */
  activeTool: 'activeTool',
  /** Project-tree side tab: `project` | `reference`. */
  fileView: 'fileView',
  /** Last settings-dialog tab (general / appearance / shortcuts / updates / logs / about). */
  settingsTab: 'settingsTab',
  /** Texture tool rail presentation: folded groups or every tool expanded. */
  toolbarMode: 'toolbarMode',
  /** Workspace sidebar tab (`board` | `props`); reserved for WorkspaceSidebar. */
  workspaceSidebarTab: 'workspaceSidebarTab',
} as const;

export type UiPrefKey = (typeof UI_PREF_KEYS)[keyof typeof UI_PREF_KEYS];

function storageKey(key: UiPrefKey): string {
  return `${STORAGE_PREFIX}${key}`;
}

/**
 * Reads an enumerated preference, falling back when the key is missing, storage
 * is unavailable (private mode) or the stored value is no longer supported.
 */
export function readUiPref<T extends string>(
  key: UiPrefKey,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    const raw = window.localStorage.getItem(storageKey(key));
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
    return fallback;
  } catch {
    return fallback;
  }
}

/** Persists a preference; storage failures must never break the UI. */
export function writeUiPref(key: UiPrefKey, value: string): void {
  try {
    window.localStorage.setItem(storageKey(key), value);
  } catch {
    // Private mode / quota exceeded — in-memory state still works.
  }
}
