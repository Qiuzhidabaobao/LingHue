import {
  DEFAULT_ACCENT,
  isLightColor,
  mixColor,
  normalizeHex,
  readableTextColor,
  shade,
  withAlpha,
} from './color';

export const DEFAULT_BACKGROUND = '#07131d';

export interface BackgroundPreset {
  label: string;
  value: string;
}

/** Background presets keep the default dark design first, then add light options. */
export const BACKGROUND_PRESETS: BackgroundPreset[] = [
  { label: '深海（默认）', value: '#07131d' },
  { label: '午夜蓝', value: '#0b1020' },
  { label: '炭黑', value: '#141414' },
  { label: '暖纸', value: '#f3efe6' },
  { label: '米白', value: '#f7f7f5' },
  { label: '浅沙', value: '#f2e8dc' },
];

export interface ThemePalette {
  accent: string;
  accentStrong: string;
  accentHover: string;
  accentSoft: string;
  onAccent: string;
  background: string;
  panel: string;
  panel2: string;
  panel3: string;
  hover: string;
  border: string;
  frame: string;
  inputBorder: string;
  text: string;
  textDim: string;
  textWeak: string;
  strongText: string;
  light: boolean;
}

/** Derives every UI surface/text colour from the user's background + accent. */
export function buildThemePalette(accentValue: string, backgroundValue: string): ThemePalette {
  const accent = normalizeHex(accentValue, DEFAULT_ACCENT);
  const background = normalizeHex(backgroundValue, DEFAULT_BACKGROUND);
  const light = isLightColor(background);
  const text = light ? '#1b1e22' : '#e5e9e8';
  const textDim = light ? '#4b5563' : '#bdc0c3';
  const textWeak = light ? '#6b7280' : '#7b8186';
  return {
    accent,
    accentStrong: shade(accent, light ? 0.08 : -0.16),
    accentHover: shade(accent, light ? -0.1 : 0.09),
    accentSoft: withAlpha(accent, light ? 0.18 : 0.16),
    onAccent: readableTextColor(accent),
    background,
    panel: mixColor(background, light ? '#000000' : '#ffffff', 0.035),
    panel2: mixColor(background, light ? '#000000' : '#ffffff', light ? 0.075 : 0.07),
    panel3: mixColor(background, light ? '#000000' : '#ffffff', light ? 0.12 : 0.11),
    hover: mixColor(background, light ? '#000000' : '#ffffff', light ? 0.1 : 0.12),
    border: mixColor(background, light ? '#000000' : '#ffffff', light ? 0.18 : 0.16),
    frame: mixColor(background, light ? '#000000' : '#ffffff', light ? 0.3 : 0.26),
    inputBorder: mixColor(background, light ? '#000000' : '#ffffff', light ? 0.24 : 0.22),
    text,
    textDim,
    textWeak,
    strongText: light ? '#0b0d0f' : '#ffffff',
    light,
  };
}
