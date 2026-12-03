import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packZip } from '@main/utils/zip';
import { importPack } from '@main/services/packImporter';

let tempRoot: string;
let stores: Array<{ close(): Promise<void> }> = [];

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-import-'));
  stores = [];
});

afterEach(async () => {
  for (const store of stores) await store.close();
  await fs.rm(tempRoot, { recursive: true, force: true });
});

const encoder = new TextEncoder();

function resourcePackZipExtras(): Array<{ path: string; data: Uint8Array }> {
  return [
    {
      path: 'pack.mcmeta',
      data: encoder.encode(JSON.stringify({ pack: { pack_format: 15, description: 'zip pack' } })),
    },
    { path: 'assets/minecraft/textures/block/stone.png', data: new Uint8Array([1, 2, 3]) },
    { path: 'assets/minecraft/sounds/custom.ogg', data: new Uint8Array([4, 5]) },
    { path: 'assets/minecraft/lang/zh_cn.json', data: encoder.encode('{"a":"b"}') },
    { path: 'assets/minecraft/models/block/stone.json', data: encoder.encode('{"parent":"block/cube_all"}') },
    { path: 'assets/minecraft/blockstates/stone.json', data: encoder.encode('{"variants":{}}') },
  ];
}

describe('packImporter（导入已有材质包 / 目录即包）', () => {
  it('opens an existing pack folder in place', async () => {
    const packDir = path.join(tempRoot, 'MyExistingPack');
    await fs.mkdir(path.join(packDir, 'assets', 'minecraft', 'textures', 'block'), { recursive: true });
    await fs.mkdir(path.join(packDir, 'assets', 'minecraft', 'sounds'), { recursive: true });
    await fs.writeFile(path.join(packDir, 'assets', 'minecraft', 'textures', 'block', 'a.png'), new Uint8Array([7]));
    await fs.writeFile(path.join(packDir, 'pack.mcmeta'), JSON.stringify({ pack: { pack_format: 22, description: 'x' } }));
    await fs.writeFile(path.join(packDir, 'assets', 'minecraft', 'sounds', 'custom.ogg'), new Uint8Array([1]));

    const store = await importPack({ sourcePath: packDir, kind: 'folder' });
    stores.push(store);
    expect(store.filePath).toBe(packDir);
    expect(store.packFormat).toBe(22);
    const paths = store.listFiles().map((file) => file.path);
    expect(paths).toContain('assets/minecraft/textures/block/a.png');
    // Files outside LingHue's editable categories are preserved on folder import.
    expect(paths).toContain('assets/minecraft/sounds/custom.ogg');
    expect(await fs.readdir(path.join(packDir, '.linghue'))).toContain('project.json');
  });

  it('extracts a resource pack zip completely (sounds kept)', async () => {
    const zipPath = path.join(tempRoot, 'CoolPack.zip');
    await fs.writeFile(zipPath, packZip(resourcePackZipExtras()));
    const store = await importPack({ sourcePath: zipPath, kind: 'zip', destination: tempRoot });
    stores.push(store);

    expect(store.filePath).toBe(path.join(tempRoot, 'CoolPack'));
    const paths = store.listFiles().map((file) => file.path).sort();
    expect(paths).toContain('assets/minecraft/textures/block/stone.png');
    expect(paths).toContain('assets/minecraft/sounds/custom.ogg');
    expect(paths).toContain('assets/minecraft/lang/zh_cn.json');
    expect(paths).toContain('pack.mcmeta');
    expect(store.packFormat).toBe(15);
  });

  it('extracts only resource categories from a jar', async () => {
    const jarPath = path.join(tempRoot, 'client.jar');
    await fs.writeFile(
      jarPath,
      packZip([
        ...resourcePackZipExtras(),
        { path: 'net/minecraft/client/Main.class', data: new Uint8Array([0, 1]) },
        { path: 'assets/minecraft/shaders/core/x.vsh', data: new Uint8Array([2]) },
      ]),
    );
    const store = await importPack({ sourcePath: jarPath, kind: 'jar', destination: tempRoot });
    stores.push(store);

    const paths = store.listFiles().map((file) => file.path);
    expect(paths).toContain('assets/minecraft/textures/block/stone.png');
    expect(paths).toContain('assets/minecraft/models/block/stone.json');
    expect(paths).toContain('assets/minecraft/blockstates/stone.json');
    expect(paths).not.toContain('net/minecraft/client/Main.class');
    expect(paths).not.toContain('assets/minecraft/shaders/core/x.vsh');
    expect(paths).not.toContain('assets/minecraft/sounds/custom.ogg');
  });

  it('creates a unique destination when the name already exists', async () => {
    const zipPath = path.join(tempRoot, 'Dup.zip');
    await fs.writeFile(zipPath, packZip(resourcePackZipExtras()));
    const first = await importPack({ sourcePath: zipPath, kind: 'zip', destination: tempRoot });
    stores.push(first);
    const second = await importPack({ sourcePath: zipPath, kind: 'zip', destination: tempRoot });
    stores.push(second);
    expect(second.filePath).not.toBe(first.filePath);
    expect(second.filePath.startsWith(path.join(tempRoot, 'Dup-'))).toBe(true);
  });

  it('rejects archives without any pack content', async () => {
    const zipPath = path.join(tempRoot, 'Empty.zip');
    await fs.writeFile(zipPath, packZip([{ path: 'readme.txt', data: encoder.encode('hi') }]));
    await expect(importPack({ sourcePath: zipPath, kind: 'jar', destination: tempRoot })).rejects.toThrow();
  });
});
