import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PACK_VERSION,
  nextPackVersion,
  normalizePackVersion,
  packVersionFromName,
  resolvePackVersion,
  versionedPackName,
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

  it('从原包名称识别显式版本，并沿用原有段数', () => {
    expect(packVersionFromName('方块卡通Cartoon Blocks Texture v2.5.2.zip')).toBe('v2.5.2');
    expect(packVersionFromName('方块卡通v3.8')).toBe('v3.8');
    expect(packVersionFromName('CartoonBlocksv2.5.2 [1.21.4]')).toBe('v2.5.2');
    expect(packVersionFromName('Pack v1.2.3.4')).toBeNull();
    expect(packVersionFromName('适用于 Minecraft 1.21.4')).toBeNull();
    expect(nextPackVersion('v2.5.2')).toBe('v2.5.3');
  });

  it('导出沿用版本所在位置，去掉旧导出追加的版本和目标', () => {
    expect(versionedPackName('方块卡通 V2.5.2', 'v2.5.2')).toBe('方块卡通 V2.5.2');
    expect(versionedPackName('Packv2.5.2 高清', 'v2.5.3')).toBe('Packv2.5.3 高清');
    expect(versionedPackName('Pack v2.5.2-v1.6-java-1.21.4', 'v2.5.2')).toBe('Pack v2.5.2');
    expect(versionedPackName('Pack 1.21.4', 'v2.5.2')).toBe('Pack 1.21.4-v2.5.2');
  });
});
