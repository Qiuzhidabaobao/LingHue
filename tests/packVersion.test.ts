import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PACK_VERSION,
  nextPackVersion,
  normalizePackVersion,
  resolvePackVersion,
} from '../src/shared/packVersion';

describe('packVersion', () => {
  it('规范化 v 主版本.次版本 形式', () => {
    expect(normalizePackVersion('v1.0')).toBe('v1.0');
    expect(normalizePackVersion('1.2')).toBe('v1.2');
    expect(normalizePackVersion(' v 1.9 ')).toBe('v1.9');
    expect(normalizePackVersion('v1')).toBeNull();
    expect(normalizePackVersion('')).toBeNull();
  });

  it('缺失/非法版本回退 v1.0', () => {
    expect(resolvePackVersion(undefined)).toBe(DEFAULT_PACK_VERSION);
    expect(resolvePackVersion('garbage')).toBe('v1.0');
  });

  it('快照后次版本 +1', () => {
    expect(nextPackVersion('v1.0')).toBe('v1.1');
    expect(nextPackVersion('v1.9')).toBe('v1.10');
    expect(nextPackVersion(undefined)).toBe('v1.1');
  });
});
