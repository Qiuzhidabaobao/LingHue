import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectStore } from '@main/services/projectStore';
import {
  MAX_REFERENCE_BYTES,
  clearReference,
  copyReferenceToProject,
  importReference,
  listReferenceFiles,
  readReferenceFile,
} from '@main/services/referenceService';
import { packZip } from '@main/utils/zip';

let tempRoot: string;
let store: ProjectStore | null = null;

function bytes(values: number[]): Uint8Array {
  return new Uint8Array(values);
}

async function tmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(tempRoot, prefix));
}

async function newStore(): Promise<ProjectStore> {
  const dir = await tmpDir('project-');
  store = await ProjectStore.create(path.join(dir, 'demo.mcproj'), 'demo');
  return store;
}

async function writeZip(
  fileName: string,
  entries: Array<{ path: string; data: Uint8Array }>,
): Promise<string> {
  const dir = await tmpDir('pack-');
  const target = path.join(dir, fileName);
  await fs.writeFile(target, packZip(entries));
  return target;
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-reference-'));
});

afterEach(async () => {
  if (store) {
    await store.close();
    store = null;
  }
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('referenceService (M5 §4.5 原版包导入)', () => {
  it('shares a single cold reference load across model, texture and blockstate requests', async () => {
    const current = await newStore();
    const paths = ['textures/block/test.png','models/block/test.json','blockstates/test.json']
      .map(file=>'assets/minecraft/'+file);
    const zip = await writeZip('sample.zip',paths.map((path, i)=>({path,data:bytes([10+i])})));
    await importReference(current,'zip',zip);
    current.setReferenceCache(null);
    const install = vi.spyOn(current,'setReferenceCache');
    const result = await Promise.all(paths.map(file=>readReferenceFile(current,file)));
    expect(install).toHaveBeenCalledTimes(1);
    expect(result.map(data=>data[0])).toEqual([10,11,12]);
  });
  it('enforces the shared 500 MB archive ceiling', () => {
    expect(MAX_REFERENCE_BYTES).toBe(500_000_000);
  });

  it('rejects an unsafe reference archive without replacing the current reference', async () => {
    const current = await newStore();
    const filename = 'assets/minecraft/textures/block/stone.png';
    const normal = await writeZip('normal.zip', [{ path: filename, data: bytes([1, 2, 3]) }]);
    await importReference(current, 'zip', normal);
    const unsafe = await writeZip('unsafe.zip', [
      { path: filename, data: bytes([4, 5, 6]) },
      { path: 'assets/minecraft/textures/setup.ps1', data: bytes([1]) },
    ]);

    await expect(importReference(current, 'zip', unsafe)).rejects.toThrow('setup.ps1');
    expect(await readReferenceFile(current, filename)).toEqual(bytes([1, 2, 3]));
  });

  it('indexes every non-sound asset, root pack files and normalises paths', async () => {
    const current = await newStore();
    const jarPath = await writeZip('vanilla.jar', [
      { path: 'assets/minecraft/textures/block/stone.png', data: bytes([1, 2, 3]) },
      { path: 'assets/minecraft/textures/block/dirt.png', data: bytes([4]) },
      { path: 'assets/minecraft/textures/block/Stone.png', data: bytes([9, 9]) },
      { path: 'assets/minecraft/lang/zh_cn.json', data: bytes([123, 125]) },
      { path: 'assets/minecraft/models/block/stone.json', data: bytes([123, 125]) },
      { path: 'assets/minecraft/blockstates/stone.json', data: bytes([123, 125]) },
      { path: 'assets/minecraft/font/default.json', data: bytes([123, 125]) },
      { path: 'assets/minecraft/icons.png', data: bytes([7]) },
      { path: 'assets/minecraft/shaders/core/position.vsh', data: bytes([35]) },
      { path: 'assets/minecraft/sounds.json', data: bytes([123, 125]) },
      { path: 'assets/minecraft/sounds/block/stone.ogg', data: bytes([0]) },
      { path: 'assets/mymod/textures/gui/icon.png', data: bytes([5]) },
      { path: 'textures/block/legacy.png', data: bytes([6]) },
      { path: 'META-INF/MANIFEST.MF', data: bytes([0]) },
      { path: 'net/minecraft/Some.class', data: bytes([0]) },
      { path: 'pack.mcmeta', data: bytes([0]) },
      { path: 'pack.png', data: bytes([1]) },
      { path: 'README.md', data: bytes([0]) },
    ]);

    const summary = await importReference(current, 'jar', jarPath);
    expect(summary.available).toBe(true);
    expect(summary.sourceKind).toBe('jar');
    expect(summary.readable).toBe(true);
    expect(summary.fileCount).toBe(13);

    const files = await listReferenceFiles(current);
    const paths = files.map((entry) => entry.path);
    expect(paths.slice().sort()).toEqual(
      [
        'assets/minecraft/blockstates/stone.json',
        'assets/minecraft/font/default.json',
        'assets/minecraft/icons.png',
        'assets/minecraft/lang/zh_cn.json',
        'assets/minecraft/models/block/stone.json',
        'assets/minecraft/shaders/core/position.vsh',
        'assets/minecraft/sounds.json',
        'assets/minecraft/textures/block/dirt.png',
        'assets/minecraft/textures/block/legacy.png',
        'assets/minecraft/textures/block/stone.png',
        'assets/mymod/textures/gui/icon.png',
        'pack.mcmeta',
        'pack.png',
      ].sort(),
    );
    expect(paths.some((entry) => entry.startsWith('META-INF') || entry.endsWith('.class'))).toBe(false);
    expect(paths.some((entry) => entry.includes('/sounds/'))).toBe(false);

    // Same path with different casing is de-duplicated (one kept).
    const caseInsensitiveStone = paths.filter(
      (entry) => entry.toLowerCase() === 'assets/minecraft/textures/block/stone.png',
    );
    expect(caseInsensitiveStone).toHaveLength(1);

    const dirt = await readReferenceFile(current, 'assets/minecraft/textures/block/dirt.png');
    expect(Array.from(dirt)).toEqual([4]);
    const font = await readReferenceFile(current, 'assets/minecraft/font/default.json');
    expect(Array.from(font)).toEqual([123, 125]);
    expect(Array.from(await readReferenceFile(current, 'pack.mcmeta'))).toEqual([0]);
    await expect(readReferenceFile(current, 'assets/minecraft/textures/block/missing.png')).rejects.toThrow(
      /没有该文件/,
    );

    await clearReference(current);
    expect(await listReferenceFiles(current)).toEqual([]);
    expect(current.getReferenceCache()).toBeNull();
    await expect(readReferenceFile(current, 'assets/minecraft/textures/block/dirt.png')).rejects.toThrow(
      /尚未导入/,
    );
  });

  it('normalises an unpacked textures/ folder to assets/minecraft', async () => {
    const current = await newStore();
    const packRoot = await tmpDir('unpacked-');
    const textures = path.join(packRoot, 'textures');
    const block = path.join(textures, 'block');
    await fs.mkdir(block, { recursive: true });
    await fs.writeFile(path.join(block, 'dirt.png'), bytes([7, 8, 9]));
    // Case conflict inside the folder: only one entry may survive.
    await fs.writeFile(path.join(block, 'Dirt.png'), bytes([10]));

    const summary = await importReference(current, 'folder', textures);
    expect(summary.sourceKind).toBe('folder');
    expect(summary.fileCount).toBe(1);

    const files = await listReferenceFiles(current);
    expect(files).toHaveLength(1);
    expect(files[0].path.toLowerCase()).toBe('assets/minecraft/textures/block/dirt.png');
    const data = await readReferenceFile(current, files[0].path);
    // Either casing may win; both bytes are valid and only one file is kept.
    expect([[7, 8, 9], [10]]).toContainEqual(Array.from(data));
  });

  it('also accepts the assets/ folder itself', async () => {
    const current = await newStore();
    const packRoot = await tmpDir('assets-root-');
    const assets = path.join(packRoot, 'assets');
    const item = path.join(assets, 'minecraft', 'textures', 'item');
    await fs.mkdir(item, { recursive: true });
    await fs.writeFile(path.join(item, 'stick.png'), bytes([3, 2, 1]));

    const summary = await importReference(current, 'folder', assets);
    expect(summary.fileCount).toBe(1);
    expect((await listReferenceFiles(current)).map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/item/stick.png',
    ]);
    expect(Array.from(await readReferenceFile(current, 'assets/minecraft/textures/item/stick.png'))).toEqual([
      3, 2, 1,
    ]);
  });

  it('rejects an empty zip with a clear error', async () => {
    const current = await newStore();
    const empty = await writeZip('empty.zip', []);
    await expect(importReference(current, 'zip', empty)).rejects.toThrow(/为空/);
  });

  it('rejects a non-zip file with a clear error', async () => {
    const current = await newStore();
    const dir = await tmpDir('bogus-');
    const bogus = path.join(dir, 'not-a-pack.jar');
    await fs.writeFile(bogus, new Uint8Array(Buffer.from('this is not a zip archive')));
    await expect(importReference(current, 'jar', bogus)).rejects.toThrow(/无法读取压缩包/);
  });

  it('rejects an archive without any relevant resources', async () => {
    const current = await newStore();
    const jarPath = await writeZip('sounds.jar', [
      { path: 'assets/minecraft/sounds/a.ogg', data: bytes([1]) },
      { path: 'META-INF/MANIFEST.MF', data: bytes([1]) },
    ]);
    await expect(importReference(current, 'jar', jarPath)).rejects.toThrow(/可索引的资源文件/);
  });

  it('copies reference files and folders into the project', async () => {
    const current = await newStore();
    const jarPath = await writeZip('copy.jar', [
      { path: 'assets/minecraft/textures/block/stone.png', data: bytes([1, 2, 3]) },
      { path: 'assets/minecraft/textures/block/dirt.png', data: bytes([4]) },
      { path: 'assets/minecraft/font/default.json', data: bytes([123, 125]) },
      { path: 'pack.mcmeta', data: bytes([9]) },
    ]);
    await importReference(current, 'jar', jarPath);

    // Single file copy.
    const single = await copyReferenceToProject(current, [
      'assets/minecraft/textures/block/stone.png',
    ]);
    expect(single.copied).toEqual(['assets/minecraft/textures/block/stone.png']);
    expect(single.skipped).toEqual([]);
    expect(Array.from(await current.readFile('assets/minecraft/textures/block/stone.png'))).toEqual([
      1, 2, 3,
    ]);
    const session = await current.sessionInfo();
    expect(session.config.progress['assets/minecraft/textures/block/stone.png']?.state).toBe('modified');

    // Second copy skips the existing project file.
    const skipped = await copyReferenceToProject(current, [
      'assets/minecraft/textures/block/stone.png',
    ]);
    expect(skipped.copied).toEqual([]);
    expect(skipped.skipped).toEqual(['assets/minecraft/textures/block/stone.png']);

    // Overwrite restores the vanilla bytes.
    await current.writeFile('assets/minecraft/textures/block/stone.png', bytes([7]));
    const overwritten = await copyReferenceToProject(
      current,
      ['assets/minecraft/textures/block/stone.png'],
      { overwrite: true },
    );
    expect(overwritten.overwritten).toEqual(['assets/minecraft/textures/block/stone.png']);
    expect(Array.from(await current.readFile('assets/minecraft/textures/block/stone.png'))).toEqual([
      1, 2, 3,
    ]);

    // Directory copy copies every file below the prefix.
    const folder = await copyReferenceToProject(current, ['assets/minecraft/font']);
    expect(folder.copied).toEqual(['assets/minecraft/font/default.json']);
    expect(Array.from(await current.readFile('assets/minecraft/font/default.json'))).toEqual([
      123, 125,
    ]);

    // Root pack files can be copied too (the project already has its own
    // pack.mcmeta, so an overwrite is required).
    const root = await copyReferenceToProject(current, ['pack.mcmeta'], { overwrite: true });
    expect(root.copied).toEqual(['pack.mcmeta']);
    const copiedMeta = JSON.parse(new TextDecoder().decode(await current.readFile('pack.mcmeta')));
    expect(copiedMeta.pack.version).toBe('v1.0');
    expect(copiedMeta.pack.game_version).toBe('1.21.4');
  });

  it('rejects copying when the reference pack is missing', async () => {
    const current = await newStore();
    await expect(
      copyReferenceToProject(current, ['assets/minecraft/textures/block/stone.png']),
    ).rejects.toThrow(/尚未导入/);
  });

  it('rejects an archive larger than the 200 MB limit before reading it', async () => {
    const current = await newStore();
    const dir = await tmpDir('huge-');
    const huge = path.join(dir, 'huge.jar');
    const handle = await fs.open(huge, 'w');
    try {
      await handle.truncate(MAX_REFERENCE_BYTES + 1);
    } finally {
      await handle.close();
    }
    await expect(importReference(current, 'jar', huge)).rejects.toThrow(/过大/);
  });

  it('indexes a 5000-file jar in a few seconds', async () => {
    const current = await newStore();
    const entries = Array.from({ length: 5000 }, (_, index) => ({
      path: `assets/minecraft/textures/block/t${index}.png`,
      data: bytes([index % 256, index % 17]),
    }));
    const jarPath = await writeZip('big.jar', entries);
    const startedAt = Date.now();
    const summary = await importReference(current, 'zip', jarPath);
    const elapsed = Date.now() - startedAt;
    expect(summary.fileCount).toBe(5000);
    expect(elapsed).toBeLessThan(10000);
  });
});
