import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ACCENT,
  isLightColor,
  normalizeHex,
  readableTextColor,
  relativeLuminance,
  shade,
  withAlpha,
} from '@shared/color';
import { buildThemePalette } from '@shared/theme';

describe('主题色调工具', () => {
  it('normalizes hex colours and falls back on invalid input', () => {
    expect(normalizeHex('#6CC07D')).toBe('#6cc07d');
    expect(normalizeHex('6cc07d')).toBe('#6cc07d');
    expect(normalizeHex('#abc')).toBe('#aabbcc');
    expect(normalizeHex('nope')).toBe(DEFAULT_ACCENT);
    expect(normalizeHex('')).toBe(DEFAULT_ACCENT);
  });

  it('shades towards black and white', () => {
    expect(shade('#6cc07d', -1)).toBe('#000000');
    expect(shade('#6cc07d', 1)).toBe('#ffffff');
    const darker = shade('#6cc07d', -0.16);
    expect(darker).toMatch(/^#[0-9a-f]{6}$/);
    expect(Number.parseInt(darker.slice(1, 3), 16)).toBeLessThan(0x6c);
  });

  it('builds rgba strings for the soft accent', () => {
    expect(withAlpha('#6cc07d', 0.14)).toBe('rgba(108, 192, 125, 0.14)');
    expect(withAlpha('#000000', 2)).toBe('rgba(0, 0, 0, 1)');
  });

  it('detects light backgrounds and picks readable text', () => {
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1);
    expect(relativeLuminance('#000000')).toBeCloseTo(0);
    expect(isLightColor('#f3efe6')).toBe(true);
    expect(isLightColor('#07131d')).toBe(false);
    expect(readableTextColor('#f3efe6')).toBe('#101214');
    expect(readableTextColor('#07131d')).toBe('#f8fafc');
  });

  it('derives a full palette from accent + background', () => {
    const dark = buildThemePalette('#6cc07d', '#07131d');
    expect(dark.light).toBe(false);
    expect(dark.text).toMatch(/^#e/);
    expect(dark.accent).toBe('#6cc07d');
    expect(dark.onAccent).toBe('#101214');

    const light = buildThemePalette('#6cc07d', '#f3efe6');
    expect(light.light).toBe(true);
    expect(light.text).toMatch(/^#1/);
    expect(light.panel).not.toBe(light.background);
  });
});
