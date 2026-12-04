import { DEFAULT_ACCENT, mixColor, normalizeHex } from '@shared/color';
import { buildThemePalette, DEFAULT_BACKGROUND, type ThemePalette } from '@shared/theme';

export {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  isLightColor,
  normalizeHex,
  readableTextColor,
  relativeLuminance,
  shade,
  withAlpha,
} from '@shared/color';
export {
  BACKGROUND_PRESETS,
  DEFAULT_BACKGROUND,
  buildThemePalette,
  type BackgroundPreset,
  type ThemePalette,
} from '@shared/theme';

const ACCENT_STORAGE_KEY = 'linghue.accent';
const BACKGROUND_STORAGE_KEY = 'linghue.background';

export function readStoredAccent(): string {
  try {
    return normalizeHex(window.localStorage.getItem(ACCENT_STORAGE_KEY) ?? DEFAULT_ACCENT);
  } catch {
    return DEFAULT_ACCENT;
  }
}

export function readStoredBackground(): string {
  try {
    return normalizeHex(
      window.localStorage.getItem(BACKGROUND_STORAGE_KEY) ?? DEFAULT_BACKGROUND,
      DEFAULT_BACKGROUND,
    );
  } catch {
    return DEFAULT_BACKGROUND;
  }
}

/** Applies the full theme (accent + custom background + auto contrast text). */
export function applyTheme(accentValue: string, backgroundValue = readStoredBackground()): ThemePalette {
  const palette = buildThemePalette(accentValue, backgroundValue);
  const root = document.documentElement;
  const set = (name: string, value: string): void => root.style.setProperty(name, value);

  // Shared legacy tokens.
  set('--bg-0', palette.background);
  set('--bg-1', palette.panel);
  set('--bg-2', palette.panel2);
  set('--bg-3', palette.panel3);
  set('--bg-hover', palette.hover);
  set('--border', palette.border);
  set('--border-strong', palette.frame);
  set('--text', palette.text);
  set('--text-dim', palette.textDim);
  set('--text-faint', palette.textWeak);
  set('--accent', palette.accent);
  set('--accent-strong', palette.accentStrong);
  set('--accent-soft', palette.accentSoft);
  set('--gold', palette.light ? '#9a6b00' : '#c9a86a');
  set('--info', palette.light ? '#2563eb' : '#6f9cb8');
  set('--danger', palette.light ? '#b42318' : '#e2686c');

  // v0.2/v0.3 design tokens used by the launch page, workspace, dialogs and panels.
  set('--lh-app-bg', palette.background);
  set('--lh-dialog-bg', mixColor(palette.background, '#000000', palette.light ? 0.02 : 0.05));
  set('--lh-panel-bg', palette.panel);
  set('--lh-panel-2', palette.panel2);
  set('--lh-panel-3', palette.panel3);
  set('--lh-hover', palette.hover);
  set('--lh-border', palette.border);
  set('--lh-frame', palette.frame);
  set('--lh-input-border', palette.inputBorder);
  set('--lh-sage', palette.accent);
  set('--lh-sage-hover', palette.accentHover);
  set('--lh-accent-strong', palette.accentStrong);
  set('--lh-accent-soft', palette.accentSoft);
  set('--lh-on-accent', palette.onAccent);
  set('--lh-text', palette.text);
  set('--lh-text-dim', palette.textDim);
  set('--lh-text-weak', palette.textWeak);
  set('--lh-strong-text', palette.strongText);

  root.dataset.theme = palette.light ? 'light' : 'dark';
  root.style.colorScheme = palette.light ? 'light' : 'dark';
  root.style.setProperty(
    '--lh-shadow',
    palette.light ? '0 12px 30px rgba(0,0,0,0.16)' : '0 14px 34px rgba(0,0,0,0.55)',
  );

  try {
    window.localStorage.setItem(ACCENT_STORAGE_KEY, palette.accent);
    window.localStorage.setItem(BACKGROUND_STORAGE_KEY, palette.background);
  } catch {
    /* ignore quota errors */
  }
  return palette;
}

/** Backwards-compatible helper (keeps the stored background). */
export function applyAccent(value: string): ThemePalette {
  return applyTheme(value, readStoredBackground());
}

export function resetAccent(): void {
  applyAccent(DEFAULT_ACCENT);
}
