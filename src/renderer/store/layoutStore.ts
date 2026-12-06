import { create } from 'zustand';

// Workspace column widths (project tree / centre editor / right sidebar).
//
// These are cosmetic, renderer-local proportions, so they live in localStorage
// instead of `.linghue/project.json`: every project opens with the same
// workspace layout. Storage access is defensive because the vitest environment
// is plain node (no localStorage) and private-mode browsers may throw.

export const LAYOUT_STORAGE_KEY = 'linghue.layout.v1';

export const TREE_WIDTH_MIN = 180;
export const TREE_WIDTH_MAX = 480;
export const SIDEBAR_WIDTH_MIN = 240;
export const SIDEBAR_WIDTH_MAX = 640;

export const DEFAULT_TREE_WIDTH = 270;
export const DEFAULT_SIDEBAR_WIDTH = 340;

/** Coalesce drag-generated writes into a single localStorage write. */
const PERSIST_DELAY_MS = 150;

/** Pure clamp helpers — kept exported so the splitters and tests share them. */
export function clampTreeWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TREE_WIDTH;
  return Math.min(TREE_WIDTH_MAX, Math.max(TREE_WIDTH_MIN, value));
}

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, value));
}

interface LayoutState {
  treeWidth: number;
  sidebarWidth: number;
  setTreeWidth(value: number): void;
  setSidebarWidth(value: number): void;
  resetLayout(): void;
}

interface StoredLayout {
  treeWidth?: unknown;
  sidebarWidth?: unknown;
}

interface LayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** localStorage may be missing entirely (node tests) or throw (private mode). */
function layoutStorage(): LayoutStorage | null {
  try {
    return (globalThis as unknown as { localStorage?: LayoutStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function readStoredWidth(value: unknown, clamp: (width: number) => number, fallback: number): number {
  // Missing / corrupt / non-finite values fall back to the design default;
  // numeric values outside the allowed range are clamped to the nearest bound.
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value) : fallback;
}

function readStoredLayout(): { treeWidth: number; sidebarWidth: number } {
  const fallback = { treeWidth: DEFAULT_TREE_WIDTH, sidebarWidth: DEFAULT_SIDEBAR_WIDTH };
  let raw: string | null = null;
  try {
    raw = layoutStorage()?.getItem(LAYOUT_STORAGE_KEY) ?? null;
  } catch {
    return fallback;
  }
  if (!raw) return fallback;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;

  const stored = parsed as StoredLayout;
  return {
    treeWidth: readStoredWidth(stored.treeWidth, clampTreeWidth, DEFAULT_TREE_WIDTH),
    sidebarWidth: readStoredWidth(stored.sidebarWidth, clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH),
  };
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function writeLayout(treeWidth: number, sidebarWidth: number): void {
  try {
    layoutStorage()?.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({ treeWidth, sidebarWidth }),
    );
  } catch {
    // Private mode / quota exceeded — in-memory widths still work.
  }
}

/** Debounced write: dragging fires a setter on every pointermove. */
function schedulePersist(get: () => LayoutState): void {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const state = get();
    writeLayout(state.treeWidth, state.sidebarWidth);
  }, PERSIST_DELAY_MS);
}

export const useLayoutStore = create<LayoutState>((set, get) => ({
  ...readStoredLayout(),

  setTreeWidth(value) {
    set({ treeWidth: clampTreeWidth(value) });
    schedulePersist(get);
  },

  setSidebarWidth(value) {
    set({ sidebarWidth: clampSidebarWidth(value) });
    schedulePersist(get);
  },

  resetLayout() {
    // Drop a queued drag write so it cannot restore the old widths afterwards.
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    set({ treeWidth: DEFAULT_TREE_WIDTH, sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
    writeLayout(DEFAULT_TREE_WIDTH, DEFAULT_SIDEBAR_WIDTH);
  },
}));
