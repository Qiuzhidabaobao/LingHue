import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BEDROCK_SAMPLES_VERSION_URL,
  bedrockSamplesPackUrls,
  compareBedrockVersions,
  loadBedrockVanillaIndex,
  parseBedrockSamplesVersion,
  parseJsonText,
  readLocalBedrockPack,
  type FetchLike,
} from '../src/main/services/bedrockVanillaService';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-bedrock-index-'));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

interface PackFixture {
  terrain?: unknown;
  item?: unknown;
  flipbook?: unknown;
  texturesList?: unknown;
  blocks?: unknown;
}

function fixture(overrides: PackFixture = {}): Required<PackFixture> {
  return {
    terrain: {
      resource_pack_name: 'vanilla',
      texture_name: 'atlas.terrain',
      padding: 8,
      num_mip_levels: 4,
      texture_data: {
        stone: ['textures/blocks/stone', 'textures/blocks/stone_granite'],
        granite: 'textures/blocks/stone_granite',
        grass_top: 'textures/blocks/grass_top',
      },
    },
    item: {
      resource_pack_name: 'vanilla',
      texture_name: 'atlas.items',
      texture_data: { apple: 'textures/items/apple' },
    },
    flipbook: [
      { flipbook_texture: 'textures/blocks/water_still', atlas_tile: 'still_water', ticks_per_frame: 2 },
    ],
    texturesList: [
      'textures/blocks/stone',
      'textures/blocks/stone_granite',
      'textures/blocks/grass_top',
      'textures/blocks/water_still',
      'textures/items/apple',
    ],
    blocks: {
      format_version: '1.19.30',
      'minecraft:stone': { textures: { up: 'stone' } },
    },
    ...overrides,
  };
}

function makeFetch(version: string, pack: Required<PackFixture>): { fetch: FetchLike; calls: string[] } {
  const urls = bedrockSamplesPackUrls(version);
  const calls: string[] = [];
  const fetch: FetchLike = async (input) => {
    calls.push(input);
    if (input === BEDROCK_SAMPLES_VERSION_URL) return jsonResponse({ latest: { version } });
    if (input === urls.terrain) return jsonResponse(pack.terrain);
    if (input === urls.item) return jsonResponse(pack.item);
    if (input === urls.flipbook) return jsonResponse(pack.flipbook);
    if (input === urls.texturesList) return jsonResponse(pack.texturesList);
    if (input === urls.blocks) return jsonResponse(pack.blocks);
    return new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}

describe('bedrockVanillaService — 官方版本与地址', () => {
  it('解析带 // 注释的 Mojang samples JSON', () => {
    expect(
      parseJsonText('// Do not copy this file directly\n{ "a": "http://x//y", "b": [1, 2] }'),
    ).toEqual({ a: 'http://x//y', b: [1, 2] });
  });

  it('解析 bedrock-samples version.json 的 latest 与退化键', () => {
    expect(parseBedrockSamplesVersion({ latest: { version: '1.26.60.5' } })).toBe('1.26.60.5');
    expect(parseBedrockSamplesVersion({ '1.21.90.3': {}, '1.26.50.4': {} })).toBe('1.26.50.4');
    expect(parseBedrockSamplesVersion(null)).toBeNull();
  });

  it('比较四段版本号', () => {
    expect(compareBedrockVersions('1.26.60.5', '1.26.50.4')).toBeGreaterThan(0);
    expect(compareBedrockVersions('1.21', '1.21.0')).toBe(0);
  });

  it('官方仓库地址带 v 前缀与 resource_pack 目录', () => {
    const urls = bedrockSamplesPackUrls('1.26.60.5');
    expect(urls.terrain).toContain('/v1.26.60.5/resource_pack/textures/terrain_texture.json');
    expect(urls.blocks).toContain('/v1.26.60.5/resource_pack/blocks.json');
  });
});

describe('bedrockVanillaService — 联网与缓存', () => {
  it('首次联网构建索引并写缓存，之后离线可读', async () => {
    const cacheDir = await tempDir();
    const { fetch, calls } = makeFetch('1.26.60.5', fixture());

    const first = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: fetch,
      now: () => 1000,
      localRoots: [],
    });
    expect(first.source).toBe('github');
    expect(first.updated).toBe(false);
    expect(first.previousVersion).toBeNull();
    expect(first.index?.version).toBe('1.26.60.5');
    expect(first.index?.terrainKeys.granite).toEqual(['textures/blocks/stone_granite']);
    expect(calls).toContain(BEDROCK_SAMPLES_VERSION_URL);
    expect(await fs.stat(path.join(cacheDir, 'vanilla-index.json'))).toBeTruthy();

    const second = await loadBedrockVanillaIndex({ cacheDir, localRoots: [], now: () => 2000 });
    expect(second.source).toBe('cache');
    expect(second.index?.version).toBe('1.26.60.5');
    expect(second.updated).toBe(false);
  });

  it('版本未变时只核对 version.json，不重复下载索引', async () => {
    const cacheDir = await tempDir();
    const { fetch, calls } = makeFetch('1.26.60.5', fixture());
    await loadBedrockVanillaIndex({ cacheDir, fetchImpl: fetch, now: () => 1000, localRoots: [] });

    calls.length = 0;
    const second = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: fetch,
      now: () => 1000 + 7 * 60 * 60 * 1000,
      localRoots: [],
    });
    expect(second.updated).toBe(false);
    expect(calls).toEqual([BEDROCK_SAMPLES_VERSION_URL]);
  });

  it('强制刷新时即使版本号相同也检测 flipbook 变化', async () => {
    const cacheDir = await tempDir();
    const firstPack = fixture();
    await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: makeFetch('1.26.60.5', firstPack).fetch,
      now: () => 1000,
      localRoots: [],
    });

    const changed = fixture({
      flipbook: [
        { flipbook_texture: 'textures/blocks/water_still', atlas_tile: 'still_water', ticks_per_frame: 3 },
      ],
    });
    const second = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: makeFetch('1.26.60.5', changed).fetch,
      now: () => 2000,
      forceRefresh: true,
      localRoots: [],
    });
    expect(second.updated).toBe(true);
    expect(second.diff?.changedFlipbooks).toContain('textures/blocks/water_still');
  });

  it('缓存版本低于导出目标时自动刷新索引', async () => {
    const cacheDir = await tempDir();
    const old = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: makeFetch('1.21.90.3', fixture()).fetch,
      now: () => 1000,
      localRoots: [],
    });
    expect(old.index?.version).toBe('1.21.90.3');

    const result = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: makeFetch('1.26.60.5', fixture()).fetch,
      now: () => 1100,
      localRoots: [],
      minVersion: '1.26.0',
    });
    expect(result.index?.version).toBe('1.26.60.5');
    expect(result.updated).toBe(true);
    expect(result.previousVersion).toBe('1.21.90.3');
  });

  it('minVersion 只比较前三段，不因补丁号重复联网', async () => {
    const cacheDir = await tempDir();
    const { fetch, calls } = makeFetch('1.21.90.3', fixture());
    await loadBedrockVanillaIndex({ cacheDir, fetchImpl: fetch, now: () => 1000, localRoots: [] });
    calls.length = 0;

    const result = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: fetch,
      now: () => 1100,
      localRoots: [],
      minVersion: '1.21.90',
    });
    expect(result.index?.version).toBe('1.21.90.3');
    expect(calls).toEqual([]);
  });

  it('损坏的缓存索引会被拒绝而不是产出错误路径', async () => {
    const cacheDir = await tempDir();
    await fs.writeFile(
      path.join(cacheDir, 'vanilla-index.json'),
      JSON.stringify({
        formatVersion: 1,
        checkedAt: 1000,
        fingerprint: 'broken',
        index: {
          formatVersion: 1,
          version: '1.26.60.5',
          source: 'cache',
          fetchedAt: '2026-01-01T00:00:00.000Z',
          // 字符串而不是字符串数组：旧校验会通过，随后 paths[0] 变成 "t"。
          terrainKeys: { stone: 'textures/blocks/stone' },
          itemKeys: {},
          terrainKeysByPath: {},
          itemKeysByPath: {},
          textureFiles: ['textures/blocks/stone'],
          flipbooks: {},
          blockTextures: {},
          stats: { terrainKeys: 1, itemKeys: 0, textureFiles: 1, flipbooks: 0, blockIds: 0 },
        },
      }),
    );
    const result = await loadBedrockVanillaIndex({
      cacheDir,
      now: () => 1100,
      localRoots: [],
      allowNetwork: false,
    });
    expect(result.index).toBeNull();
    expect(result.source).toBe('none');
  });

  it('网络失败时返回缓存并带上错误信息', async () => {
    const cacheDir = await tempDir();
    await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: makeFetch('1.26.60.5', fixture()).fetch,
      now: () => 1000,
      localRoots: [],
    });

    const failing: FetchLike = async () => {
      throw new Error('offline');
    };
    const result = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: failing,
      now: () => 1000 + 7 * 60 * 60 * 1000,
      localRoots: [],
    });
    expect(result.index?.version).toBe('1.26.60.5');
    expect(result.source).toBe('cache');
    expect(result.error).toContain('offline');
  });
});

describe('bedrockVanillaService — 本地原版包', () => {
  it('本地包以 min_engine_version 作为游戏版本，而不是资源包自身版本', async () => {
    const root = await tempDir();
    const pack = fixture();
    await fs.writeFile(
      path.join(root, 'manifest.json'),
      JSON.stringify({
        format_version: 2,
        header: { version: [0, 0, 1], min_engine_version: [1, 21, 90] },
      }),
    );
    await fs.mkdir(path.join(root, 'textures'), { recursive: true });
    await fs.writeFile(path.join(root, 'textures', 'terrain_texture.json'), JSON.stringify(pack.terrain));
    await fs.writeFile(path.join(root, 'textures', 'item_texture.json'), JSON.stringify(pack.item));

    const local = await readLocalBedrockPack(root);
    expect(local?.version).toBe('1.21.90');
  });

  it('读取本地 vanilla 目录并优先于缓存（版本更高时）', async () => {
    const root = await tempDir();
    const pack = fixture();
    await fs.writeFile(
      path.join(root, 'manifest.json'),
      JSON.stringify({ format_version: 2, header: { version: [1, 26, 70] } }),
    );
    await fs.mkdir(path.join(root, 'textures'), { recursive: true });
    await fs.writeFile(path.join(root, 'textures', 'terrain_texture.json'), JSON.stringify(pack.terrain));
    await fs.writeFile(path.join(root, 'textures', 'item_texture.json'), JSON.stringify(pack.item));
    await fs.writeFile(path.join(root, 'textures', 'flipbook_textures.json'), JSON.stringify(pack.flipbook));
    await fs.writeFile(path.join(root, 'textures', 'textures_list.json'), JSON.stringify(pack.texturesList));
    await fs.writeFile(path.join(root, 'blocks.json'), JSON.stringify(pack.blocks));

    const local = await readLocalBedrockPack(root);
    expect(local?.version).toBe('1.26.70');
    expect(local?.textureFiles.length).toBeGreaterThan(0);

    const cacheDir = await tempDir();
    const { fetch } = makeFetch('1.26.60.5', fixture());
    const result = await loadBedrockVanillaIndex({
      cacheDir,
      fetchImpl: fetch,
      now: () => 1000,
      localRoots: [root],
      allowNetwork: false,
    });
    expect(result.source).toBe('local-client');
    expect(result.index?.version).toBe('1.26.70');
  });

  it('缺少 manifest / 索引文件时返回 null', async () => {
    const root = await tempDir();
    expect(await readLocalBedrockPack(root)).toBeNull();
  });
});
