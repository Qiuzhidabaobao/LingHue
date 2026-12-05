import { describe, expect, it } from 'vitest';
import type { VersionData } from '../src/shared/types';
import { BUILTIN_VERSION_DATA } from '../src/shared/data/versions';
import {
  ITEM_MODEL_FORMAT_SINCE,
  MIN_MAX_PACK_META_SINCE,
  resolveAdapterNotes,
  resolveItemModelFormat,
  resolvePackMetaFormatStyle,
  resolvePackMetaSchema,
  resolveVersionCapabilities,
} from '../src/shared/export/versionCapabilities';
import { compareVersionIds } from '../src/shared/export/versionOrder';

function data(patch: Partial<VersionData> = {}): VersionData {
  return { ...BUILTIN_VERSION_DATA, ...patch };
}

describe('version capabilities — 高版本能力解析', () => {
  it('按已知 Mojang 切换点解析 pack.mcmeta 格式', () => {
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '1.12.2')).toBe('legacy');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '1.21.3')).toBe('legacy');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '1.21.4')).toBe('legacy');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '1.21.8')).toBe('legacy');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, MIN_MAX_PACK_META_SINCE)).toBe('min_max');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '1.21.10')).toBe('min_max');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '1.21.11')).toBe('min_max');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '26.1')).toBe('min_max');
    expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, '26.3')).toBe('min_max');
  });

  it('按已知 Mojang 切换点解析物品模型格式', () => {
    expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, '1.12.2')).toBe('legacy');
    expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, '1.21.3')).toBe('legacy');
    expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, ITEM_MODEL_FORMAT_SINCE)).toBe('items');
    expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, '1.21.8')).toBe('items');
    expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, '1.21.9')).toBe('items');
    expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, '26.3')).toBe('items');
  });

  it('未知未来版本继承最近已知格式（min_max / items）', () => {
    for (const future of ['26.4', '27.0', '28.1.3', '99.0']) {
      expect(resolvePackMetaSchema(BUILTIN_VERSION_DATA, future)).toBe('min_max');
      expect(resolveItemModelFormat(BUILTIN_VERSION_DATA, future)).toBe('items');
    }
  });

  it('版本表被截断时不会把 1.21.4 误判为 min_max', () => {
    const truncated = data({
      java: BUILTIN_VERSION_DATA.java.filter((entry) => compareVersionIds(entry.id, '1.21.3') <= 0),
    });
    expect(resolvePackMetaSchema(truncated, '1.21.4')).toBe('legacy');
    expect(resolveItemModelFormat(truncated, '1.21.4')).toBe('items');
    expect(resolvePackMetaSchema(truncated, '27.0')).toBe('min_max');
    expect(resolveItemModelFormat(truncated, '27.0')).toBe('items');
  });

  it('显式 Java 版本字段优先于内置规则', () => {
    const custom = data({
      java: BUILTIN_VERSION_DATA.java.map((entry) =>
        entry.id === '1.21.9'
          ? { ...entry, packMetaSchema: 'legacy' as const, itemModelFormat: 'legacy' as const, adapterNotes: '测试用回退' }
          : entry,
      ),
    });
    expect(resolvePackMetaSchema(custom, '1.21.9')).toBe('legacy');
    expect(resolveItemModelFormat(custom, '1.21.9')).toBe('legacy');
    expect(resolveAdapterNotes(custom, '1.21.9')).toBe('测试用回退');
    // Newer releases inherit the explicit rule instead of the built-in one.
    expect(resolvePackMetaSchema(custom, '26.1')).toBe('legacy');
    expect(resolveItemModelFormat(custom, '26.1')).toBe('legacy');
  });

  it('在线 javaAdapters 可以覆盖内置规则并向后继承', () => {
    const custom = data({
      javaAdapters: [
        { version: '26.2', packMetaSchema: 'legacy', itemModelFormat: 'legacy', packMetaFormatStyle: 'pair', notes: '26.2 换回旧格式（测试）' },
      ],
    });
    expect(resolvePackMetaSchema(custom, '26.2')).toBe('legacy');
    expect(resolveItemModelFormat(custom, '26.2')).toBe('legacy');
    expect(resolvePackMetaFormatStyle(custom, '26.2')).toBe('pair');
    // Unknown future version inherits the newest known rule, not the hardcoded default.
    expect(resolvePackMetaSchema(custom, '27.0')).toBe('legacy');
    expect(resolveItemModelFormat(custom, '27.0')).toBe('legacy');
    // Older versions are unaffected.
    expect(resolvePackMetaSchema(custom, '1.21.9')).toBe('min_max');
  });

  it('只提供版本号和 pack_format 的未来版本也能继承能力', () => {
    const future = data({
      java: [
        ...BUILTIN_VERSION_DATA.java,
        { id: '27.0', label: '27.0', packFormat: 120, langFormat: 'json' as const, order: 999 },
      ],
    });
    expect(resolveVersionCapabilities(future, '27.0')).toMatchObject({
      packMetaSchema: 'min_max',
      itemModelFormat: 'items',
      packMetaFormatStyle: 'number',
    });
  });
});
