import { describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  BUILTIN_VERSIONS,
  VersionService,
  compareVersionIds,
  mergePathTransforms,
  mergeVersionData,
  parsePathTransforms,
  parseRemoteVersionData,
  parseVersionAdapterPayload,
} from '@main/services/versionService';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';
import { resolveItemModelFormat, resolvePackMetaSchema } from '@shared/export/versionCapabilities';

describe('version data (§4.2)', () => {
  it('orders versions numerically, including 26.x', () => {
    expect(compareVersionIds('1.21.9', '1.21.10')).toBeLessThan(0);
    expect(compareVersionIds('1.13', '1.12.2')).toBeGreaterThan(0);
    expect(compareVersionIds('26.3', '1.21.11')).toBeGreaterThan(0);
    expect(compareVersionIds('26.1', '26.2')).toBeLessThan(0);
  });

  it('parses a mcmeta-shaped release list', () => {
    const parsed = parseRemoteVersionData([
      { id: '26.3', type: 'release', resource_pack_version: 97 },
      { id: '1.21.11', type: 'release', resource_pack_version: 75 },
      { id: '26.4-pre-1', type: 'snapshot', resource_pack_version: 104 },
      { id: '1.21.10', type: 'release', resource_pack_version: 69 },
    ])!;
    expect(parsed.java?.map((v) => v.id)).toEqual(['1.21.10', '1.21.11', '26.3']);
    expect(parsed.java?.find((v) => v.id === '26.3')?.packFormat).toBe(97);
    expect(parsed.java?.find((v) => v.id === '1.21.10')?.langFormat).toBe('json');
    expect(parsed.java?.map((v) => v.order)).toEqual([1, 2, 3]);
  });

  it('parses our own version-data schema', () => {
    const parsed = parseRemoteVersionData({
      formatVersion: 1,
      source: 'test',
      java: [{ id: '99.1', label: '99.1', packFormat: 999, langFormat: 'json', order: 1 }],
      bedrock: [],
    })!;
    expect(parsed.java?.[0]?.packFormat).toBe(999);
  });

  it('accepts a future Java entry with only id + pack_format', () => {
    const parsed = parseRemoteVersionData({
      java: [{ id: '27.0', packFormat: 120 }],
      bedrock: [],
    })!;
    expect(parsed.java?.[0]).toMatchObject({
      id: '27.0',
      label: '27.0',
      packFormat: 120,
      langFormat: 'json',
    });
    expect(parsed.java?.[0]?.order).toBe(1);
  });

  it('returns null for unrecognizable payloads', () => {
    expect(parseRemoteVersionData({ hello: 'world' })).toBeNull();
    expect(parseRemoteVersionData(null)).toBeNull();
  });

  it('merges remote entries without dropping built-in older versions', () => {
    const remote = parseRemoteVersionData([
      { id: '1.21.11', type: 'release', resource_pack_version: 75 },
      { id: '26.3', type: 'release', resource_pack_version: 97 },
    ])!;
    const merged = mergeVersionData(BUILTIN_VERSION_DATA, remote, 'https://example.test/data.json');
    expect(merged.source).toBe('https://example.test/data.json');
    expect(merged.java.some((v) => v.id === '1.8')).toBe(true);
    expect(merged.java.some((v) => v.id === '26.3')).toBe(true);
    expect(merged.java.find((v) => v.id === '26.3')?.packFormat).toBe(97);
    expect(merged.java.map((v) => v.order)).toEqual(merged.java.map((_, index) => index + 1));
    expect(merged.pathTransforms.length).toBeGreaterThan(0);
  });

  it('parses the standalone version-adapters.json rule file', () => {
    const payload = parseVersionAdapterPayload({
      formatVersion: 1,
      source: 'https://example.test/version-adapters.json',
      javaAdapters: [
        { version: '1.21.4', itemModelFormat: 'items', notes: 'items 切换' },
        { version: '1.21.9', packMetaSchema: 'min_max' },
        { version: '26.2', packMetaSchema: 'legacy', itemModelFormat: 'legacy', packMetaFormatStyle: 'pair' },
        { version: '', packMetaSchema: 'legacy' },
        { version: '26.3', packMetaSchema: 'not-a-schema' },
      ],
      pathTransforms: [
        {
          id: 'future-up',
          description: '未来目录改名',
          minVersion: '26.2',
          direction: 'up',
          replacements: [{ type: 'prefix', from: 'assets/old/', to: 'assets/new/' }],
        },
      ],
    })!;
    expect(payload.source).toBe('https://example.test/version-adapters.json');
    expect(payload.javaAdapters.map((adapter) => adapter.version)).toEqual(['1.21.4', '1.21.9', '26.2']);
    expect(payload.javaAdapters.find((adapter) => adapter.version === '26.2')).toMatchObject({
      packMetaSchema: 'legacy',
      itemModelFormat: 'legacy',
      packMetaFormatStyle: 'pair',
    });
    expect(payload.pathTransforms?.[0]).toMatchObject({ id: 'future-up', minVersion: '26.2', direction: 'up' });
    expect(parseVersionAdapterPayload({ hello: 'world' })).toBeNull();
  });

  it('merges online adapter rules and bidirectional path transforms over the built-ins', () => {
    const merged = mergeVersionData(
      BUILTIN_VERSION_DATA,
      {
        javaAdapters: [{ version: '26.2', packMetaSchema: 'legacy', itemModelFormat: 'legacy', notes: '测试用回退' }],
        pathTransforms: [
          {
            id: 'custom-up-26',
            description: '26.2 新路径',
            minVersion: '26.2',
            direction: 'up',
            replacements: [{ type: 'prefix', from: 'assets/legacy/', to: 'assets/modern/' }],
          },
        ],
      },
      'https://example.test/version-adapters.json',
    );
    // Built-in switches survive the merge.
    expect(merged.javaAdapters?.some((adapter) => adapter.version === '1.21.4')).toBe(true);
    expect(merged.javaAdapters?.some((adapter) => adapter.version === '1.21.9')).toBe(true);
    // Online override wins for the same version and future versions inherit it.
    expect(merged.javaAdapters?.find((adapter) => adapter.version === '26.2')?.packMetaSchema).toBe('legacy');
    expect(resolvePackMetaSchema(merged, '26.2')).toBe('legacy');
    expect(resolvePackMetaSchema(merged, '27.0')).toBe('legacy');
    expect(resolveItemModelFormat(merged, '27.0')).toBe('legacy');
    // Both the low-version built-in rules and the new high-version rule remain available.
    expect(merged.pathTransforms.some((transform) => transform.id === 'pre-1.13-flattening')).toBe(true);
    expect(merged.pathTransforms.some((transform) => transform.id === 'pre-1.17-dirt-path')).toBe(true);
    expect(merged.pathTransforms.some((transform) => transform.id === 'custom-up-26')).toBe(true);
  });

  it('merges path transforms by id instead of dropping older rules', () => {
    const merged = mergePathTransforms(BUILTIN_VERSIONS.transforms, [
      {
        id: 'pre-1.13-flattening',
        description: '在线覆盖的说明',
        maxVersion: '1.12.2',
        replacements: [{ type: 'prefix', from: 'assets/minecraft/textures/block/', to: 'assets/minecraft/textures/blocks/' }],
      },
      {
        id: 'online-up',
        description: '',
        minVersion: '26.1',
        direction: 'up',
        replacements: [{ type: 'suffix', from: '_old', to: '_new' }],
      },
    ]);
    const flattening = merged.find((transform) => transform.id === 'pre-1.13-flattening');
    expect(flattening?.description).toBe('在线覆盖的说明');
    expect(flattening?.replacements).toHaveLength(1);
    expect(merged.some((transform) => transform.id === 'pre-1.17-dirt-path')).toBe(true);
    expect(merged.some((transform) => transform.id === 'online-up')).toBe(true);
  });

  it('parses capability fields on our own Java entries and sanitizes bad values', () => {
    const parsed = parseRemoteVersionData({
      java: [
        {
          id: '1.21.9',
          label: '1.21.9',
          packFormat: 69,
          langFormat: 'json',
          order: 1,
          packMetaSchema: 'min_max',
          itemModelFormat: 'items',
          adapterNotes: '1.21.9 新格式',
        },
        {
          id: '26.4',
          label: '26.4',
          packFormat: 120,
          langFormat: 'json',
          order: 2,
          packMetaSchema: 'nonsense',
          itemModelFormat: 'also-nonsense',
        },
      ],
      bedrock: [],
    })!;
    expect(parsed.java?.[0]).toMatchObject({
      packMetaSchema: 'min_max',
      itemModelFormat: 'items',
      adapterNotes: '1.21.9 新格式',
    });
    expect(parsed.java?.[1]?.packMetaSchema).toBeUndefined();
    expect(parsed.java?.[1]?.itemModelFormat).toBeUndefined();
  });

  it('rejects malformed remote path transforms instead of trusting them', () => {
    expect(parsePathTransforms(null)).toBeNull();
    expect(parsePathTransforms([])).toEqual([]);
    expect(parsePathTransforms([{ id: 'no-bounds', replacements: [{ type: 'prefix', from: 'a', to: 'b' }] }])).toBeNull();
    expect(
      parsePathTransforms([
        { id: 'bad-type', maxVersion: '1.12.2', replacements: [{ type: 'regex', from: 'a', to: 'b' }] },
        { id: 'ok', maxVersion: '1.12.2', replacements: [{ type: 'prefix', from: 'a', to: 'b' }] },
      ]),
    ).toHaveLength(1);
  });

  it('loads an old cache without adapters and still resolves high-version capabilities', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-versions-cache-'));
    const legacyCache = {
      ...BUILTIN_VERSION_DATA,
      javaAdapters: undefined,
      pathTransforms: BUILTIN_VERSION_DATA.pathTransforms,
    };
    await fs.writeFile(path.join(dir, 'version-data.json'), JSON.stringify(legacyCache), 'utf8');
    const service = new VersionService(dir);
    const data = await service.load();
    expect(data.javaAdapters?.some((adapter) => adapter.version === '1.21.4')).toBe(true);
    expect(resolvePackMetaSchema(data, '1.21.9')).toBe('min_max');
    expect(resolveItemModelFormat(data, '1.21.4')).toBe('items');
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('update() 同时拉取版本表与在线适配规则并合并（纯 JSON，不执行远程代码）', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-versions-update-'));
    const service = new VersionService(dir);
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      const payload = url.includes('version-adapters.json')
        ? {
            formatVersion: 1,
            javaAdapters: [{ version: '26.2', packMetaSchema: 'legacy', notes: '在线规则' }],
            pathTransforms: [],
          }
        : { data: [{ id: '26.2', type: 'release', resource_pack_version: 88 }] };
      return {
        ok: true,
        status: 200,
        json: async () => payload,
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await service.update(true);
      expect(result.updated).toBe(true);
      expect(service.data.java.some((entry) => entry.id === '26.2')).toBe(true);
      expect(service.data.javaAdapters?.find((adapter) => adapter.version === '26.2')?.packMetaSchema).toBe('legacy');
      // Built-in switches are kept, online rules override/extend them.
      expect(service.data.javaAdapters?.some((adapter) => adapter.version === '1.21.4')).toBe(true);
      expect(resolvePackMetaSchema(service.data, '26.2')).toBe('legacy');
      const cache = JSON.parse(await fs.readFile(path.join(dir, 'version-data.json'), 'utf8'));
      expect(cache.javaAdapters.some((adapter: { version: string }) => adapter.version === '26.2')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('仓库根 version-adapters.json 是可解析的在线规则文件', async () => {
    const raw = JSON.parse(await fs.readFile(path.join(process.cwd(), 'version-adapters.json'), 'utf8'));
    const payload = parseVersionAdapterPayload(raw)!;
    expect(payload.javaAdapters.map((adapter) => adapter.version)).toEqual(
      expect.arrayContaining(['1.21.4', '1.21.9']),
    );
    expect(payload.javaAdapters.find((adapter) => adapter.version === '1.21.4')?.itemModelFormat).toBe('items');
    expect(payload.javaAdapters.find((adapter) => adapter.version === '1.21.9')?.packMetaSchema).toBe('min_max');
  });

  it('falls back to the built-in table when the cache is empty', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-versions-'));
    const service = new VersionService(dir);
    const data = await service.load();
    expect(data.java.length).toBe(BUILTIN_VERSIONS.java.length);
    expect(data.source).toBe('builtin');
    expect(service.findJava('1.21.4')?.packFormat).toBe(46);
    expect(service.findJava('26.3')?.packFormat).toBe(97);
    expect(service.findBedrock('1.21.0')).toBeTruthy();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('validates the live community source when reachable', async () => {
    let raw: unknown;
    try {
      const response = await fetch(
        'https://raw.githubusercontent.com/misode/mcmeta/summary/versions/data.json',
        { signal: AbortSignal.timeout(8000) },
      );
      if (!response.ok) return;
      raw = await response.json();
    } catch {
      return; // offline: the built-in fallback is covered above
    }
    const parsed = parseRemoteVersionData(raw);
    expect(parsed).not.toBeNull();
    expect((parsed!.java ?? []).length).toBeGreaterThan(30);
  });
});
