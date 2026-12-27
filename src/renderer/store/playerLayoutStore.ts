import { create } from 'zustand';

// Player workspace column widths (pack list / atlas centre / detail panel).
//
// The player workspace has its own proportions and remembers them separately
// from the creator workspace. Like the creator layout these are cosmetic,
// renderer-local preferences kept in localStorage; storage access is
// defensive because the vitest environment is plain node (no localStorage)
// and private-mode browsers may throw.

export const PLAYER_LAYOUT_STORAGE_KEY = 'linghue.player-layout.v1';

export const PLAYER_PACK_WIDTH_MIN = 180;
export const PLAYER_PACK_WIDTH_MAX = 480;
export const PLAYER_DETAIL_WIDTH_MIN = 240;
export const PLAYER_DETAIL_WIDTH_MAX = 640;

export const DEFAULT_PLAYER_PACK_WIDTH = 250;
export const DEFAULT_PLAYER_DETAIL_WIDTH = 320;

/** Coalesce drag-generated writes into a single localStorage write. */
const PERSIST_DELAY_MS = 150;

/** Pure clamp helpers — kept exported so the splitters and tests share them. */
export function clampPlayerPackWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PLAYER_PACK_WIDTH;
  return Math.min(PLAYER_PACK_WIDTH_MAX, Math.max(PLAYER_PACK_WIDTH_MIN, value));
}

export function clampPlayerDetailWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PLAYER_DETAIL_WIDTH;
  return Math.min(PLAYER_DETAIL_WIDTH_MAX, Math.max(PLAYER_DETAIL_WIDTH_MIN, value));
}

interface PlayerLayoutState {
  packWidth: number;
  detailWidth: number;
  setPackWidth(value: number): void;
  setDetailWidth(value: number): void;
  resetLayout(): void;
}

interface StoredPlayerLayout {
  packWidth?: unknown;
  detailWidth?: unknown;
}

interface PlayerLayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** localStorage may be missing entirely (node tests) or throw (private mode). */
function playerLayoutStorage(): PlayerLayoutStorage | null {
  try {
    return (globalThis as unknown as { localStorage?: PlayerLayoutStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function readStoredWidth(value: unknown, clamp: (width: number) => number, fallback: number): number {
  // Missing / corrupt / non-finite values fall back to the design default;
  // numeric values outside the allowed range are clamped to the nearest bound.
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value) : fallback;
}

function readStoredPlayerLayout(): { packWidth: number; detailWidth: number } {
  const fallback = { packWidth: DEFAULT_PLAYER_PACK_WIDTH, detailWidth: DEFAULT_PLAYER_DETAIL_WIDTH };
  let raw: string | null = null;
  try {
    raw = playerLayoutStorage()?.getItem(PLAYER_LAYOUT_STORAGE_KEY) ?? null;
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

  const stored = parsed as StoredPlayerLayout;
  return {
    packWidth: readStoredWidth(stored.packWidth, clampPlayerPackWidth, DEFAULT_PLAYER_PACK_WIDTH),
    detailWidth: readStoredWidth(stored.detailWidth, clampPlayerDetailWidth, DEFAULT_PLAYER_DETAIL_WIDTH),
  };
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function writePlayerLayout(packWidth: number, detailWidth: number): void {
  try {
    playerLayoutStorage()?.setItem(
      PLAYER_LAYOUT_STORAGE_KEY,
      JSON.stringify({ packWidth, detailWidth }),
    );
  } catch {
    // Private mode / quota exceeded — in-memory widths still work.
  }
}

/** Debounced write: dragging fires a setter on every pointermove. */
function schedulePersist(get: () => PlayerLayoutState): void {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const state = get();
    writePlayerLayout(state.packWidth, state.detailWidth);
  }, PERSIST_DELAY_MS);
}

export const usePlayerLayoutStore = create<PlayerLayoutState>((set, get) => ({
  ...readStoredPlayerLayout(),

  setPackWidth(value) {
    set({ packWidth: clampPlayerPackWidth(value) });
    schedulePersist(get);
  },

  setDetailWidth(value) {
    set({ detailWidth: clampPlayerDetailWidth(value) });
    schedulePersist(get);
  },

  resetLayout() {
    // Drop a queued drag write so it cannot restore the old widths afterwards.
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    set({ packWidth: DEFAULT_PLAYER_PACK_WIDTH, detailWidth: DEFAULT_PLAYER_DETAIL_WIDTH });
    writePlayerLayout(DEFAULT_PLAYER_PACK_WIDTH, DEFAULT_PLAYER_DETAIL_WIDTH);
  },
}));
