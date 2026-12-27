import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IPC } from '../src/shared/ipcChannels';
import type { FetchLike } from '../src/main/services/bedrockVanillaService';
import {
  BEDROCK_SAMPLES_MIRROR,
  VANILLA_ENTITY_MODEL_MAX_BYTES,
  VANILLA_ENTITY_MODEL_TIMEOUT_MS,
  VANILLA_ENTITY_MODEL_VERSION,
  VanillaEntityModelProvider,
  getVanillaEntityModelProvider,
  isValidVanillaEntityModelName,
  isValidVanillaEntityModelText,
  vanillaEntityModelUrls,
  vanillaEntityModelsCacheDir,
} from '../src/main/services/vanillaEntityModels';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function setup(): Promise<{ userDataDir: string; cacheDir: string }> {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-vanilla-entity-'));
  tempDirs.push(userDataDir);
  return { userDataDir, cacheDir: vanillaEntityModelsCacheDir(userDataDir) };
}

const PIG_TEXT = JSON.stringify({
  format_version: '1.12.0',
  'minecraft:geometry': [
    {
      description: {
        identifier: 'geometry.pig',
        texture_width: 64,
        texture_height: 32,
        visible_bounds_width: 2,
        visible_bounds_height: 2,
        visible_bounds_offset: [0, 0.75, 0],
      },
      bones: [{ name: 'body', pivot: [0, 12, 0] }],
    },
  ],
});

type FetchHandler = (input: string, init?: RequestInit) => Response | Promise<Response>;

function recordingFetch(handler: FetchHandler): { fetchImpl: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push(input);
    return handler(input, init);
  };
  return { fetchImpl, calls };
}

function providerWith(
  cacheDir: string,
  fetchImpl?: FetchLike,
  timeoutMs?: number,
): VanillaEntityModelProvider {
  return new VanillaEntityModelProvider({ cacheDir, fetchImpl, timeoutMs });
}

describe('vanillaEntityModels — 名称、地址与缓存布局', () => {
  it('使用 GitHub 主地址和 jsDelivr 镜像', () => {
    expect(vanillaEntityModelUrls('pig')).toEqual({
      primary: 'https://raw.githubusercontent.com/Mojang/bedrock-samples/main/resource_pack/models/entity/pig.geo.json',
      mirror: 'https://cdn.jsdelivr.net/gh/Mojang/bedrock-samples@main/resource_pack/models/entity/pig.geo.json',
    });
    expect(vanillaEntityModelUrls('horse_v3').primary.endsWith('/horse_v3.geo.json')).toBe(true);
    expect(BEDROCK_SAMPLES_MIRROR).toBe('https://cdn.jsdelivr.net/gh/Mojang/bedrock-samples@main');
    expect(VANILLA_ENTITY_MODEL_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(VANILLA_ENTITY_MODEL_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it('接受常见官方模型名与大小写，拒绝包含路径等非法名称', () => {
    for (const name of ['pig', 'chicken', 'zombie_pigman', 'horse_v3', 'Pig_Tag.2', 'a'.repeat(64)]) {
      expect(isValidVanillaEntityModelName(name)).toBe(true);
    }
    for (const name of [
      '',
      ' pig',
      'pig ',
      '../pig',
      'pig/leg',
      'pig\\leg',
      '.pig',
      '-pig',
      'pig geo',
      '猪',
      'a'.repeat(65),
      null,
      undefined,
      42,
      {},
      ['pig'],
    ]) {
      expect(isValidVanillaEntityModelName(name)).toBe(false);
    }
  });

  it('版本为 main，缓存目录位于 <userData>/vanilla-entity-models/main', () => {
    expect(VANILLA_ENTITY_MODEL_VERSION).toBe('main');
    expect(vanillaEntityModelsCacheDir(path.join('data', 'userData'))).toBe(
      path.join('data', 'userData', 'vanilla-entity-models', 'main'),
    );
  });

  it('暴露 player:vanilla-entity-model IPC 通道', () => {
    expect(IPC.playerVanillaEntityModel).toBe('player:vanilla-entity-model');
  });
});

describe('VanillaEntityModelProvider — 网络、缓存与回退', () => {
  it('成功拉取后写入磁盘缓存，后续调用（含新实例）不再联网', async () => {
    const { userDataDir, cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('pig');
    const { fetchImpl, calls } = recordingFetch((input) => {
      if (input === urls.primary) return new Response(PIG_TEXT, { status: 200 });
      return new Response('not found', { status: 404 });
    });
    const first = providerWith(cacheDir, fetchImpl);
    await expect(first.get('pig')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toEqual([urls.primary]);
    await expect(
      fs.readFile(path.join(userDataDir, 'vanilla-entity-models', 'main', 'pig.geo.json'), 'utf8'),
    ).resolves.toBe(PIG_TEXT);

    await expect(first.get('pig')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toHaveLength(1);

    const { fetchImpl: offlineFetch, calls: offlineCalls } = recordingFetch(() => {
      throw new Error('磁盘缓存命中时不应访问网络');
    });
    const offline = providerWith(cacheDir, offlineFetch);
    await expect(offline.get('pig')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(offlineCalls).toEqual([]);
  });

  it('磁盘缓存损坏时忽略它并重新拉取覆盖', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('pig');
    const file = path.join(cacheDir, 'pig.geo.json');
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(file, '<html>broken cache</html>');
    const { fetchImpl, calls } = recordingFetch(() => new Response(PIG_TEXT, { status: 200 }));
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('pig')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toEqual([urls.primary]);
    await expect(fs.readFile(file, 'utf8')).resolves.toBe(PIG_TEXT);
  });

  it('主地址 HTTP 失败时回退 jsDelivr 镜像', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('chicken');
    const { fetchImpl, calls } = recordingFetch((input) => {
      if (input === urls.primary) return new Response('upstream error', { status: 500 });
      if (input === urls.mirror) return new Response(PIG_TEXT, { status: 200 });
      return new Response('not found', { status: 404 });
    });
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('chicken')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toEqual([urls.primary, urls.mirror]);
    await expect(fs.readFile(path.join(cacheDir, 'chicken.geo.json'), 'utf8')).resolves.toBe(PIG_TEXT);
  });

  it('主地址网络异常时回退 jsDelivr 镜像', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('cow');
    const { fetchImpl, calls } = recordingFetch((input) => {
      if (input === urls.primary) throw new TypeError('fetch failed');
      return new Response(PIG_TEXT, { status: 200 });
    });
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('cow')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toEqual([urls.primary, urls.mirror]);
  });

  it('非法模型名直接返回 null 且不发起请求', async () => {
    const { cacheDir } = await setup();
    const { fetchImpl, calls } = recordingFetch(() => new Response(PIG_TEXT, { status: 200 }));
    const provider = providerWith(cacheDir, fetchImpl);
    for (const name of ['', ' pig', '../pig', 'pig/leg', 'pig\\leg', '.pig', '-pig', 'pig geo', '猪', 'a'.repeat(65), null, undefined, 42, {}, ['pig']]) {
      await expect(provider.get(name)).resolves.toBeNull();
    }
    expect(calls).toEqual([]);
  });

  it('两个地址都 404 时返回 null，不写缓存且下次仍会重试', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('missing_mob');
    const { fetchImpl, calls } = recordingFetch(() => new Response('not found', { status: 404 }));
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('missing_mob')).resolves.toBeNull();
    await expect(provider.get('missing_mob')).resolves.toBeNull();
    expect(calls).toEqual([urls.primary, urls.mirror, urls.primary, urls.mirror]);
    expect(await fs.readdir(cacheDir).catch(() => [])).toEqual([]);
  });

  it('两个地址都网络异常时返回 null', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('zombie_pigman');
    const { fetchImpl, calls } = recordingFetch(() => {
      throw new TypeError('fetch failed');
    });
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('zombie_pigman')).resolves.toBeNull();
    expect(calls).toEqual([urls.primary, urls.mirror]);
  });

  it('拒绝 HTML 错误页和截断的 JSON 内容', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('creeper');
    const { fetchImpl, calls } = recordingFetch((input) => {
      if (input === urls.primary) return new Response('<html>error</html>', { status: 200 });
      return new Response('{"format_version":"1.12.0"', { status: 200 });
    });
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('creeper')).resolves.toBeNull();
    expect(calls).toEqual([urls.primary, urls.mirror]);
    expect(await fs.readdir(cacheDir).catch(() => [])).toEqual([]);
  });

  it('主地址超过 2 MB 时回退镜像，两边都过大时返回 null', async () => {
    const { cacheDir } = await setup();
    const oversized = `{"format_version":"1.12.0","padding":"${'a'.repeat(VANILLA_ENTITY_MODEL_MAX_BYTES)}"}`;
    const urls = vanillaEntityModelUrls('sheep');
    let rejectAll = false;
    const { fetchImpl, calls } = recordingFetch((input) => {
      if (!rejectAll && input === urls.mirror) return new Response(PIG_TEXT, { status: 200 });
      return new Response(oversized, { status: 200 });
    });
    const provider = providerWith(cacheDir, fetchImpl);
    await expect(provider.get('sheep')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toEqual([urls.primary, urls.mirror]);
    await expect(fs.readFile(path.join(cacheDir, 'sheep.geo.json'), 'utf8')).resolves.toBe(PIG_TEXT);
    expect(await fs.readdir(cacheDir)).toEqual(['sheep.geo.json']);

    rejectAll = true;
    const otherUrls = vanillaEntityModelUrls('mooshroom');
    await expect(provider.get('mooshroom')).resolves.toBeNull();
    expect(calls).toEqual([urls.primary, urls.mirror, otherUrls.primary, otherUrls.mirror]);
    expect(await fs.readdir(cacheDir)).toEqual(['sheep.geo.json']);
  });

  it('同一模型的并发调用只发起一次网络请求', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('pig');
    const { fetchImpl, calls } = recordingFetch(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return input === urls.primary
        ? new Response(PIG_TEXT, { status: 200 })
        : new Response('not found', { status: 404 });
    });
    const provider = providerWith(cacheDir, fetchImpl);
    const [first, second, third] = await Promise.all([
      provider.get('pig'),
      provider.get('pig'),
      provider.get('pig'),
    ]);
    expect(first).toEqual({ version: 'main', text: PIG_TEXT });
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(calls).toEqual([urls.primary]);
  });

  it('单次尝试超时后回退镜像', async () => {
    const { cacheDir } = await setup();
    const urls = vanillaEntityModelUrls('wolf');
    const { fetchImpl, calls } = recordingFetch((input, init) => {
      if (input === urls.primary) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return new Response(PIG_TEXT, { status: 200 });
    });
    const provider = providerWith(cacheDir, fetchImpl, 20);
    await expect(provider.get('wolf')).resolves.toEqual({ version: 'main', text: PIG_TEXT });
    expect(calls).toEqual([urls.primary, urls.mirror]);
  });
});

describe('VanillaEntityModelProvider — 内容校验', () => {
  it('只接受不超过 2 MB 的 JSON 对象文本', () => {
    expect(isValidVanillaEntityModelText(PIG_TEXT)).toBe(true);
    expect(isValidVanillaEntityModelText(`\uFEFF${PIG_TEXT}`)).toBe(true);
    expect(isValidVanillaEntityModelText(`// official sample\n${PIG_TEXT}`)).toBe(true);
    for (const bad of [
      '',
      '   ',
      '<html></html>',
      '[]',
      'null',
      '123',
      '"text"',
      '{"format_version":',
      '{"a":1} trailing',
    ]) {
      expect(isValidVanillaEntityModelText(bad)).toBe(false);
    }
    const oversized = `{"data":"${'a'.repeat(VANILLA_ENTITY_MODEL_MAX_BYTES)}"}`;
    expect(Buffer.byteLength(oversized, 'utf8')).toBeGreaterThan(VANILLA_ENTITY_MODEL_MAX_BYTES);
    expect(isValidVanillaEntityModelText(oversized)).toBe(false);
  });
});

describe('getVanillaEntityModelProvider', () => {
  it('同一缓存目录复用共享提供器', async () => {
    const { cacheDir } = await setup();
    const first = getVanillaEntityModelProvider({ cacheDir });
    const second = getVanillaEntityModelProvider({ cacheDir: path.resolve(cacheDir) });
    expect(second).toBe(first);
  });
});
