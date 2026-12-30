import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_ARCHIVE_BYTES, packZip } from '@main/utils/zip';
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
  it.each([
    ['普通包', { description: { text: '§a作者版 v', extra: [{ text: '§b3.2.1' }] } }, 'v3.2.1'],
    ['内部目录V2.5.2', { description: 'Minecraft 1.21.4' }, 'v2.5.2'],
    ['内部目录v2.5.2', { version: 'v2.5.3' }, 'v2.5.3'],
    ['内部目录', { description: 'Minecraft 1.21.4' }, 'v1.0'],
  ] as const)('从 ZIP 内部目录或介绍识别版本 %s → %s', async (folder, pack, expected) => {
    const sourcePath = path.join(tempRoot, '下载.zip');
    await fs.writeFile(sourcePath, packZip([{
      path: folder + '/pack.mcmeta',
      data: encoder.encode(JSON.stringify({ pack: { pack_format: 46, ...pack } })),
    }]));
    const store = await importPack({ kind: 'zip', sourcePath });
    stores.push(store);
    expect(store.config.packVersion).toBe(expected);
    expect(store.packMeta.pack.version).toBe(expected);
  });

  it('读取基岩清单标题里的材质包版本，不使用引擎版本', async () => {
    const sourcePath = path.join(tempRoot, '下载.mcpack');
    await fs.writeFile(sourcePath, packZip([
      { path: 'manifest.json', data: encoder.encode(JSON.stringify({
        header: { name: 'Packv3.4.5', min_engine_version: [1, 21, 0] },
        modules: [{ type: 'resources' }],
      })) },
      { path: 'ui/test.json', data: encoder.encode('{}') },
    ]));
    const store = await importPack({ kind: 'drop', sourcePath });
    stores.push(store);
    expect(store.config.packVersion).toBe('v3.4.5');
  });

  it('拖入文件夹时复制到文档目录，保留源包，不复用旧项目设置或覆盖同名目录', async () => {
    const sourcePath = path.join(tempRoot, '方块卡通 v2.5.2');
    const destination = path.join(tempRoot, '文档');
    await fs.mkdir(path.join(sourcePath, 'assets', 'minecraft', 'textures'), { recursive: true });
    await fs.mkdir(path.join(sourcePath, '.linghue'));
    await fs.writeFile(path.join(sourcePath, '.linghue', 'project.json'), 'old config');
    await fs.writeFile(path.join(sourcePath, 'pack.png'), 'pixels');
    for (const suffix of ['', '-2']) {
      const store = await importPack({ kind: 'drop', sourcePath, destination });
      stores.push(store);
      expect(store.filePath).toBe(path.join(destination, path.basename(sourcePath) + suffix));
      expect(store.config.name).toBe(path.basename(store.filePath));
      expect(await fs.readFile(path.join(store.filePath, 'pack.png'), 'utf8')).toBe('pixels');
      expect(await fs.stat(path.join(store.filePath, 'assets/minecraft/textures'))).toBeTruthy();
    }
    await expect(fs.stat(path.join(sourcePath, 'pack.mcmeta'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(sourcePath, '.linghue/project.json'), 'utf8')).toBe('old config');
  });

  it('拖入套有一层文件夹的 ZIP 时用外部文件名创建基岩版项目', async () => {
    const sourcePath = path.join(tempRoot, '界面 1.2.ZIP');
    await fs.writeFile(sourcePath, packZip([
      { path: '内部目录/manifest.json', data: encoder.encode('{"modules":[{"type":"resources"}]}') },
      { path: '内部目录/ui/test.json', data: encoder.encode('{}') },
      { path: '内部目录/.linghue/project.json', data: encoder.encode('bad') },
    ]));
    const store = await importPack({ kind: 'drop', sourcePath, destination: tempRoot });
    stores.push(store);
    expect(store.workMode).toBe('bedrock');
    expect(store.config.name).toBe('界面 1.2');
    expect(store.listFiles().map(f => f.path)).toContain('ui/test.json');
  });

  it('拒绝包含程序的文件夹、超大文件夹、自身目录和伪装的 ZIP，清理中间文件', async () => {
    const sourcePath = path.join(tempRoot, '包');
    const destination = path.join(tempRoot, '文档');
    await fs.mkdir(path.join(sourcePath, 'assets'), { recursive: true });
    const drop = () => importPack({ kind: 'drop', sourcePath, destination });
    await fs.writeFile(path.join(sourcePath, 'run.cmd'), 'blocked');
    await expect(drop()).rejects.toThrow('安全检查');
    await fs.unlink(path.join(sourcePath, 'run.cmd'));
    await fs.writeFile(path.join(sourcePath, 'image.png'), '');
    await fs.truncate(path.join(sourcePath, 'image.png'), MAX_ARCHIVE_BYTES + 1);
    await expect(drop()).rejects.toThrow('500 MB');
    await expect(importPack({ kind:'drop', sourcePath, destination:sourcePath })).rejects.toThrow('自身');
    const invalid = path.join(tempRoot, '伪装.zip');
    await fs.writeFile(invalid, 'not zip');
    await expect(importPack({ kind:'drop', sourcePath:invalid, destination })).rejects.toThrow();
    expect(await fs.readdir(destination)).toEqual([]);
  });

  it('rejects archives whose total unpacked size exceeds 500 MB before creating the destination', async () => {
    const zip = Buffer.from(packZip(resourcePackZipExtras()));
    const centralDirectory = zip.readUInt32LE(zip.length - 6);
    zip.writeUInt32LE(MAX_ARCHIVE_BYTES, centralDirectory + 24);
    const file = path.join(tempRoot, 'oversized.zip');
    await fs.writeFile(file, zip);

    await expect(importPack({ sourcePath: file, kind: 'zip' })).rejects.toThrow('500 MB');
    expect(await fs.readdir(tempRoot)).toEqual(['oversized.zip']);
  });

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

  it('warns about unfamiliar file types and keeps ordinary pack metadata', async () => {
    const zipPath = path.join(tempRoot, 'unusual.zip');
    await fs.writeFile(zipPath, packZip([
      ...resourcePackZipExtras(),
      { path: 'assets/minecraft/extra.custom', data: encoder.encode('notes') },
    ]));
    const warnings: string[] = [];
    const store = await importPack({ sourcePath: zipPath, kind: 'zip' }, undefined, (warning) => warnings.push(warning));
    stores.push(store);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('extra.custom');
    expect(store.getFileEntry('assets/minecraft/extra.custom')).toBeDefined();
  });

  it.each([
    ['assets/minecraft/textures/setup.CMD', encoder.encode('echo blocked')],
    ['assets/minecraft/textures/stone.png', Uint8Array.of(0x7f, 0x45, 0x4c, 0x46)],
    ['assets/minecraft/functions/example.mcfunction', encoder.encode('say blocked')],
    ['manifest.json', encoder.encode('{"modules":[{"type":"script"}]}')],
  ])('blocks unsafe archive entry %s before creating the project', async (file, data) => {
    const zipPath = path.join(tempRoot, 'unsafe.zip');
    await fs.writeFile(zipPath, packZip([
      ...resourcePackZipExtras(),
      { path: file, data },
    ]));
    await expect(importPack({ sourcePath: zipPath, kind: 'zip' })).rejects.toThrow('安全检查已阻止');
    expect(await fs.readdir(tempRoot)).toEqual(['unsafe.zip']);
  });

  it('blocks linked directories in imported folders and in an already open project', async () => {
    const folder = path.join(tempRoot, 'pack');
    const outside = path.join(tempRoot, 'outside');
    await fs.mkdir(folder);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(folder, 'pack.mcmeta'), '{"pack":{"pack_format":15,"description":"pack"}}');
    const store = await importPack({ sourcePath: folder, kind: 'folder' });
    stores.push(store);
    await fs.symlink(outside, path.join(folder, 'linked'), 'junction');
    await expect(importPack({ sourcePath: folder, kind: 'folder' })).rejects.toThrow('目录联接');
    await expect(store.writeFile('linked/escape.txt', encoder.encode('blocked'))).rejects.toThrow('目录联接');
    expect(await fs.readdir(outside)).toEqual([]);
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
