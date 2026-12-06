import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BEDROCK_SAMPLES_VERSION_URL,
  bedrockSamplesPackUrls,
  compareBedrockVersions,
  defaultLocalBedrockPackRoots,
  loadBedrockVanillaIndex,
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

function fixture() {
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
  };
}

async function writeLocalPack(root: string, version: string, pack = fixture()): Promise<void> {
  await fs.mkdir(path.join(root, 'textures'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'manifest.json'),
    JSON.stringify({ format_version: 2, header: { version: [0, 0, 1], min_engine_version: version.split('.').map(Number) } }),
  );
  await fs.writeFile(path.join(root, 'textures', 'terrain_texture.json'), JSON.stringify(pack.terrain));
  await fs.writeFile(path.join(root, 'textures', 'item_texture.json'), JSON.stringify(pack.item));
  await fs.writeFile(path.join(root, 'textures', 'flipbook_textures.json'), JSON.stringify(pack.flipbook));
  await fs.writeFile(path.join(root, 'textures', 'textures_list.json'), JSON.stringify(pack.texturesList));
  await fs.writeFile(path.join(root, 'blocks.json'), JSON.stringify(pack.blocks));
}

function githubFetch(version: string, pack = fixture()): { fetch: FetchLike; calls: string[] } {
  const urls = bedrockSamplesPackUrls(version);
  const calls: string[] = [];
  const fetch: FetchLike = async (input) => {
    calls.push(input);
    if (input === BEDROCK_SAMPLES_VERSION_URL) {
      return new Response(JSON.stringify({ latest: { version } }), { status: 200 });
    }
    const values: Record<string, unknown> = {
      [urls.terrain]: pack.terrain,
      [urls.item]: pack.item,
      [urls.flipbook]: pack.flipbook,
      [urls.texturesList]: pack.texturesList,
      [urls.blocks]: pack.blocks,
    };
    if (Object.hasOwn(values, input)) {
      return new Response(JSON.stringify(values[input]), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}

describe('bedrockVanillaService — 官方本地原版包', () => {
  it('解析带 // 注释的官方 JSON', () => {
    expect(
      parseJsonText('// Do not copy this file directly\n{ "a": "http://x//y", "b": [1, 2] }'),
    ).toEqual({ a: 'http://x//y', b: [1, 2] });
  });

  it('比较四段版本号', () => {
    expect(compareBedrockVersions('1.26.66.1', '1.26.50.4')).toBeGreaterThan(0);
    expect(compareBedrockVersions('1.21', '1.21.0')).toBe(0);
  });

  it('默认探测用户与官方客户端资源包目录', () => {
    const roots = defaultLocalBedrockPackRoots({
      ProgramFiles: 'C:\\Program Files',
      APPDATA: 'C:\\Users\\x\\AppData\\Roaming',
    });
    expect(roots.some((root) => root.includes('Minecraft Bedrock') && root.includes('Users\\*'))).toBe(true);
  });

  it('本地包以 min_engine_version 作为游戏版本，而不是资源包自身版本', async () => {
    const root = await tempDir();
    await writeLocalPack(root, '1.26.66.1');
    const local = await readLocalBedrockPack(root);
    expect(local?.version).toBe('1.26.66.1');
    expect(local?.source).toBe('local-client');
    expect(local?.terrainKeys.granite).toEqual(['textures/blocks/stone_granite']);
  });

  it('构建索引后写入缓存，下一次离线可读', async () => {
    const root = await tempDir();
    await writeLocalPack(root, '1.26.66.1');
    const cacheDir = await tempDir();
    const first = await loadBedrockVanillaIndex({
      cacheDir,
      localRoots: [root],
      now: () => 1000,
    });
    expect(first.source).toBe('local-client');
    expect(first.index?.version).toBe('1.26.66.1');
    expect(first.updated).toBe(false);
    expect(await fs.stat(path.join(cacheDir, 'vanilla-index.json'))).toBeTruthy();

    const second = await loadBedrockVanillaIndex({ cacheDir, localRoots: [], now: () => 2000 });
    expect(second.source).toBe('cache');
    expect(second.index?.version).toBe('1.26.66.1');
    expect(second.updated).toBe(false);
  });

  it('本地客户端更新后替换缓存并给出差异', async () => {
    const oldRoot = await tempDir();
    await writeLocalPack(oldRoot, '1.21.90.3');
    const cacheDir = await tempDir();
    const old = await loadBedrockVanillaIndex({ cacheDir, localRoots: [oldRoot], now: () => 1000 });
    expect(old.index?.version).toBe('1.21.90.3');

    const newRoot = await tempDir();
    const changed = fixture();
    changed.terrain.texture_data.grass_top = 'textures/blocks/grass_block_top';
    (changed.terrain.texture_data as Record<string, unknown>).new_block = 'textures/blocks/new_block';
    await writeLocalPack(newRoot, '1.26.66.1', changed);
    const result = await loadBedrockVanillaIndex({ cacheDir, localRoots: [newRoot], now: () => 2000 });
    expect(result.source).toBe('local-client');
    expect(result.updated).toBe(true);
    expect(result.previousVersion).toBe('1.21.90.3');
    expect(result.index?.version).toBe('1.26.66.1');
    expect(result.diff?.addedTerrainKeys).toContain('new_block');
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
          version: '1.26.66.1',
          source: 'cache',
          fetchedAt: '2026-01-01T00:00:00.000Z',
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

  it('本机客户端优先时不访问 GitHub', async () => {
    const root = await tempDir();
    await writeLocalPack(root, '1.26.66.1');
    const cacheDir = await tempDir();
    let called = 0;
    const result = await loadBedrockVanillaIndex({
      cacheDir,
      localRoots: [root],
      source: 'auto',
      fetchImpl: async () => {
        called += 1;
        throw new Error('must not fetch');
      },
      now: () => 1000,
    });
    expect(result.source).toBe('local-client');
    expect(called).toBe(0);
  });

  it('本机没有时自动回退 Mojang 官方 GitHub 模板', async () => {
    const cacheDir = await tempDir();
    const { fetch, calls } = githubFetch('1.26.66.1');
    const result = await loadBedrockVanillaIndex({
      cacheDir,
      localRoots: [],
      source: 'auto',
      fetchImpl: fetch,
      now: () => 1000,
    });
    expect(result.source).toBe('github');
    expect(result.index?.version).toBe('1.26.66.1');
    expect(result.index?.terrainKeys.granite).toEqual(['textures/blocks/stone_granite']);
    expect(calls).toContain(BEDROCK_SAMPLES_VERSION_URL);
  });

  it('仅本机模式不会联网；仅在线模式跳过本机', async () => {
    const root = await tempDir();
    await writeLocalPack(root, '1.26.66.1');
    const cacheDir = await tempDir();
    const offline = await loadBedrockVanillaIndex({
      cacheDir,
      localRoots: [root],
      source: 'local',
      fetchImpl: async () => {
        throw new Error('must not fetch');
      },
      now: () => 1000,
    });
    expect(offline.source).toBe('local-client');

    const online = await loadBedrockVanillaIndex({
      cacheDir: await tempDir(),
      localRoots: [root],
      source: 'online',
      fetchImpl: githubFetch('1.26.66.1').fetch,
      now: () => 1000,
    });
    expect(online.source).toBe('github');
  });

  it('缺少 manifest / 索引文件时返回 null', async () => {
    const root = await tempDir();
    expect(await readLocalBedrockPack(root)).toBeNull();
  });
});
