/** Pure colour helpers shared by the renderer theme and tests (no DOM access). */
export const DEFAULT_ACCENT = '#6cc07d';

export interface AccentPreset {
  label: string;
  value: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { label: '翡翠（默认）', value: '#6cc07d' },
  { label: '天青', value: '#63a8e8' },
  { label: '紫水晶', value: '#a78bfa' },
  { label: '琥珀', value: '#e2b455' },
  { label: '珊瑚', value: '#e2686c' },
  { label: '青碧', value: '#4fd1c5' },
  { label: '樱粉', value: '#f472b6' },
  { label: '岩浆', value: '#f97316' },
];

export function normalizeHex(hex: string, fallback = DEFAULT_ACCENT): string {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(clean)) return `#${clean.toLowerCase()}`;
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return `#${clean
      .split('')
      .map((char) => char + char)
      .join('')
      .toLowerCase()}`;
  }
  return fallback;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex).slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

/** Darkens (`amount < 0`) or lightens (`amount > 0`) by a fraction. */
export function shade(hex: string, amount: number): string {
  const rgb = hexToRgb(hex);
  const target = amount < 0 ? 0 : 255;
  const ratio = Math.abs(amount);
  const mixed = rgb.map((value) => Math.round(value + (target - value) * ratio));
  return `#${mixed.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const channels = hexToRgb(hex).map((value) => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function isLightColor(hex: string): boolean {
  return relativeLuminance(hex) > 0.45;
}

/** Picks near-black or near-white text with the stronger contrast. */
export function readableTextColor(hex: string): '#101214' | '#f8fafc' {
  const luminance = relativeLuminance(hex);
  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithBlack = (luminance + 0.05) / 0.05;
  return contrastWithBlack >= contrastWithWhite ? '#101214' : '#f8fafc';
}

/** Linear mix between two colours; `amount` 0 → a, 1 → b. */
export function mixColor(a: string, b: string, amount: number): string {
  const left = hexToRgb(a);
  const right = hexToRgb(b);
  const ratio = Math.max(0, Math.min(1, amount));
  const mixed = left.map((value, index) => Math.round(value + (right[index]! - value) * ratio));
  return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}
