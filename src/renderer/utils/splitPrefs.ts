// Renderer-only persistence for draggable horizontal pane sizes.
//
// The sizes are cosmetic layout preferences (a pixel height of the upper pane),
// so they live in localStorage next to the other UI preferences instead of the
// project file: every project opens with the user's usual panel proportions.
// Storage access is defensive because the vitest environment is plain node (no
// localStorage) and private-mode browsers may throw.

const STORAGE_PREFIX = 'linghue.split.';

/** Height of the horizontal divider strip in px. */
export const HSPLIT_BAR_HEIGHT = 7;

/**
 * Clamps an upper-pane height so both panes stay usable.
 *
 * Kept pure and DOM-free so the splitter arithmetic is unit-testable. When the
 * container height is unknown (0) the value is only clamped from below.
 */
export function clampSplitSize(
  value: number,
  totalHeight: number,
  minTop: number,
  minBottom: number,
  barHeight: number = HSPLIT_BAR_HEIGHT,
): number {
  const min = Math.max(0, minTop);
  if (!Number.isFinite(value)) return min;
  const max =
    totalHeight > 0 ? Math.max(min, totalHeight - Math.max(0, minBottom) - barHeight) : Infinity;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function storageKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`;
}

function storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Stored upper-pane height in px, or null when unset / corrupt / unavailable. */
export function readSplitSize(key: string): number | null {
  try {
    const raw = storage()?.getItem(storageKey(key)) ?? null;
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Persists an upper-pane height; failures must never break the drag. */
export function writeSplitSize(key: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) return;
  try {
    storage()?.setItem(storageKey(key), String(Math.round(value)));
  } catch {
    // Private mode / quota exceeded — the in-memory height still works.
  }
}

/** Drops the stored height so the pane returns to its content height. */
export function clearSplitSize(key: string): void {
  try {
    storage()?.removeItem(storageKey(key));
  } catch {
    // Ignore unavailable storage.
  }
}
