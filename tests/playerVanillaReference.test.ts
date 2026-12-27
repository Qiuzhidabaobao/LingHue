import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packZip } from '@main/utils/zip';
import type { FetchLike } from '../src/main/services/bedrockVanillaService';
import { PlayerVanillaReferenceStore } from '../src/main/services/playerVanillaReference';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

async function setup(version = '1.21.4') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-player-reference-'));
  tempDirs.push(dir);
  const cacheDir = path.join(dir, 'minecraft');
  await fs.mkdir(cacheDir, { recursive: true });
  const jarPath = path.join(cacheDir, `vanilla-${version}.jar`);
  const archive = packZip([
    {
      path: 'pack.mcmeta',
      data: encode(JSON.stringify({ pack: { pack_format: 61, description: 'test' } })),
    },
    {
      path: 'assets/minecraft/blockstates/anvil.json',
      data: encode('{"variants":{"normal":{"model":"minecraft:block/anvil"}}}'),
    },
    {
      path: 'assets/minecraft/models/block/anvil.json',
      data: encode('{"parent":"minecraft:block/block"}'),
    },
    {
      path: 'assets/minecraft/textures/block/anvil.png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    },
    {
      path: 'assets/minecraft/textures/block/anvil.png.mcmeta',
      data: encode('{"animation":{}}'),
    },
    {
      path: 'assets/minecraft/lang/en_us.json',
      data: encode('{"block.minecraft.anvil":"Anvil"}'),
    },
  ]);
  await fs.writeFile(jarPath, archive);
  return { dir, cacheDir, jarPath };
}

function noFetch(): { fetchImpl: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input) => {
    calls.push(input);
    throw new Error('unexpected network');
  };
  return { fetchImpl, calls };
}

describe('PlayerVanillaReferenceStore', () => {
  it('uses an already cached jar offline and reads assets case-insensitively', async () => {
    const { cacheDir } = await setup();
    const store = new PlayerVanillaReferenceStore();
    const { fetchImpl, calls } = noFetch();
    await expect(
      store.info({
        preferredVersion: '1.21.4',
        source: 'local',
        cacheDir,
        fetchImpl,
        allowNetwork: false,
        env: {},
      }),
    ).resolves.toEqual({ version: '1.21.4' });
    expect(calls).toEqual([]);
    const state = store.read('1.21.4', 'assets/minecraft/blockstates/anvil.json');
    expect(state).not.toBeNull();
    expect(new TextDecoder().decode(state!)).toContain('block/anvil');
    const model = store.read('1.21.4', 'ASSETS/MINECRAFT/MODELS/BLOCK/ANVIL.JSON');
    expect(model).not.toBeNull();
    expect(new TextDecoder().decode(model!)).toContain('parent');
    expect(store.read('1.21.4', 'assets/minecraft/textures/block/anvil.png')).not.toBeNull();
    expect(store.read('1.21.4', 'assets/minecraft/textures/block/missing.png')).toBeNull();
    expect(store.read('other-version', 'assets/minecraft/blockstates/anvil.json')).toBeNull();
  });

  it('falls back to another cached jar when the preferred version is unavailable', async () => {
    const { cacheDir } = await setup('1.21.4');
    const store = new PlayerVanillaReferenceStore();
    const { fetchImpl, calls } = noFetch();
    await expect(
      store.info({
        preferredVersion: '1.22.0',
        source: 'local',
        cacheDir,
        fetchImpl,
        allowNetwork: false,
        env: {},
      }),
    ).resolves.toEqual({ version: '1.21.4' });
    expect(calls).toEqual([]);
    expect(store.read('1.21.4', 'assets/minecraft/models/block/anvil.json')).not.toBeNull();
  });

  it('returns null for a missing cache without trying the network when network is disallowed', async () => {
    const { cacheDir } = await setup('1.21.4');
    await fs.rm(path.join(cacheDir, 'vanilla-1.21.4.jar'));
    const store = new PlayerVanillaReferenceStore();
    const { fetchImpl, calls } = noFetch();
    await expect(
      store.info({
        preferredVersion: '1.22.0',
        source: 'local',
        cacheDir,
        fetchImpl,
        allowNetwork: false,
        env: {},
      }),
    ).resolves.toBeNull();
    expect(calls).toEqual([]);
  });
});
