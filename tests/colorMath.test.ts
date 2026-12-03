import { describe, expect, it } from 'vitest';
import {
  COLOR_PICKER_PRESETS,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  hsvToRgb,
  normalizeHexInput,
  rgbToHex,
  rgbToHsv,
  wrapHue,
} from '../src/renderer/components/ui/ColorPicker';

describe('rgb / hsv 转换', () => {
  it('黑、白、红、绿的 HSV 往返', () => {
    const cases = [
      { hex: '#000000', h: 0, s: 0, v: 0 },
      { hex: '#ffffff', h: 0, s: 0, v: 1 },
      { hex: '#ff0000', h: 0, s: 1, v: 1 },
      { hex: '#00ff00', h: 120, s: 1, v: 1 },
    ];

    for (const item of cases) {
      const hsv = hexToHsv(item.hex);
      expect(hsv.h).toBeCloseTo(item.h, 6);
      expect(hsv.s).toBeCloseTo(item.s, 6);
      expect(hsv.v).toBeCloseTo(item.v, 6);
      expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe(item.hex);
    }
  });

  it('常见颜色的 hex → hsv → hex 无损', () => {
    for (const hex of ['#6cc07d', '#e2b455', '#4a90d9', '#123456', '#abcdef', '#010203']) {
      const hsv = hexToHsv(hex);
      expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe(hex);
    }
  });

  it('灰色没有饱和度，色相归零', () => {
    const hsv = rgbToHsv(90, 90, 90);
    expect(hsv.h).toBe(0);
    expect(hsv.s).toBe(0);
    expect(hsv.v).toBeCloseTo(90 / 255, 6);
  });

  it('rgbToHex 会夹取并取整通道', () => {
    expect(rgbToHex(300, -5, 127.6)).toBe('#ff0080');
    expect(rgbToHex(0, 0, 0)).toBe('#000000');
    expect(rgbToHex(255, 255, 255)).toBe('#ffffff');
  });

  it('hexToRgb 对非法输入返回 null', () => {
    expect(hexToRgb('#12345')).toBeNull();
    expect(hexToRgb('not-a-color')).toBeNull();
    expect(hexToRgb('#zzzzzz')).toBeNull();
    expect(hexToRgb('#0f0')).toEqual({ r: 0, g: 255, b: 0 });
  });
});

describe('十六进制规范化', () => {
  it('展开三位简写并接受省略 # 的输入', () => {
    expect(normalizeHexInput('#abc', '#000000')).toBe('#aabbcc');
    expect(normalizeHexInput('ABC', '#000000')).toBe('#aabbcc');
    expect(normalizeHexInput('  #aabbcc  ', '#000000')).toBe('#aabbcc');
    expect(normalizeHexInput('0x6CC07D', '#000000')).toBe('#6cc07d');
  });

  it('非法输入回退到给定值，且不抛错', () => {
    expect(normalizeHexInput('nope', '#123456')).toBe('#123456');
    expect(normalizeHexInput('#12', '#123456')).toBe('#123456');
    expect(normalizeHexInput('', '#123456')).toBe('#123456');
    expect(normalizeHexInput('#ggg', '#abcdef')).toBe('#abcdef');
  });

  it('回退值也非法时使用黑色', () => {
    expect(normalizeHexInput('zzz', 'also-bad')).toBe('#000000');
  });

  it('八位十六进制会忽略 alpha（组件契约是 #rrggbb）', () => {
    expect(normalizeHexInput('#ff000080', '#000000')).toBe('#ff0000');
    expect(hexToRgb('#00ff0080')).toEqual({ r: 0, g: 255, b: 0 });
  });
});

describe('色相环绕', () => {
  it('wrapHue 把任意角度折算到 [0, 360)', () => {
    expect(wrapHue(0)).toBe(0);
    expect(wrapHue(360)).toBe(0);
    expect(wrapHue(480)).toBe(120);
    expect(wrapHue(-120)).toBe(240);
    expect(wrapHue(720)).toBe(0);
    expect(wrapHue(Number.NaN)).toBe(0);
  });

  it('hsvToRgb 在角度越界时与等价角度一致', () => {
    expect(hsvToRgb(360, 1, 1)).toEqual(hsvToRgb(0, 1, 1));
    expect(hsvToRgb(-120, 1, 1)).toEqual(hsvToRgb(240, 1, 1));
    expect(hsvToHex(360, 1, 1)).toBe('#ff0000');
    expect(hsvToHex(-120, 1, 1)).toBe('#0000ff');
    expect(hsvToHex(-60, 1, 1)).toBe('#ff00ff');
    expect(hsvToHex(120, 0, 1)).toBe('#ffffff');
    expect(hsvToHex(200, 1, 0)).toBe('#000000');
  });
});

describe('预设色板', () => {
  it('至少 12 个颜色且全部是合法的 #rrggbb', () => {
    expect(COLOR_PICKER_PRESETS.length).toBeGreaterThanOrEqual(12);
    for (const hex of COLOR_PICKER_PRESETS) {
      expect(hex).toMatch(/^#[0-9a-f]{6}$/);
      expect(hexToRgb(hex)).not.toBeNull();
    }
  });
});
