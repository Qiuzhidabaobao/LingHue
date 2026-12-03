import { DEFAULT_ACCENT, normalizeHex, shade, withAlpha } from '@shared/color';

export { ACCENT_PRESETS, DEFAULT_ACCENT, normalizeHex, shade, withAlpha } from '@shared/color';

const STORAGE_KEY = 'linghue.accent';

export function readStoredAccent(): string {
  try {
    return normalizeHex(window.localStorage.getItem(STORAGE_KEY) ?? DEFAULT_ACCENT);
  } catch {
    return DEFAULT_ACCENT;
  }
}

/** Applies the accent to the CSS variables used across the UI. */
export function applyAccent(value: string): void {
  const hex = normalizeHex(value);
  const root = document.documentElement;
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-strong', shade(hex, -0.16));
  root.style.setProperty('--accent-soft', withAlpha(hex, 0.14));
  try {
    window.localStorage.setItem(STORAGE_KEY, hex);
  } catch {
    /* ignore quota errors */
  }
}

export function resetAccent(): void {
  applyAccent(DEFAULT_ACCENT);
}
