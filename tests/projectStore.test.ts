import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectStore, defaultProjectConfig } from '@main/services/projectStore';
import { packZip } from '@main/utils/zip';
import { hashBytes } from '@main/utils/hash';
import { parsePackMeta, createOverlayEntry, withOverlays, withSupportedFormats } from '@shared/packmeta';

let tempRoot: string;
let store: ProjectStore | null = null;

async function tmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(tempRoot, prefix));
}

async function readMcmeta(root: string): Promise<{
  pack: { pack_format: number; description: string; version?: string; game_version?: string };
}> {
  return JSON.parse(await fs.readFile(path.join(root, 'pack.mcmeta'), 'utf8'));
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-test-'));
});

afterEach(async () => {
  if (store) {
    await store.close();
    store = null;
  }
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('ProjectStore — 目录即材质包（M1）', () => {
  it('旧项目描述中的三段版本优先于过期的目录标记和自动版本', async () => {
    const root = path.join(tempRoot, 'Cartoon v2.5.2');
    await fs.mkdir(path.join(root, '.linghue'), { recursive: true });
    const config = { ...defaultProjectConfig('Cartoon v2.5.2'), packVersion: 'v1.6' };
    await fs.writeFile(path.join(root, '.linghue/project.json'), JSON.stringify(config));
    await fs.writeFile(path.join(root, 'pack.mcmeta'), JSON.stringify({
      pack: { pack_format: 46, version: 'v1.6', description: '§a卡通 v2.5.3\n§3Cartoon V2.5.3' },
    }));
    store = await ProjectStore.open(root);
    expect(store.config.packVersion).toBe('v2.5.3');
    expect((await readMcmeta(root)).pack.version).toBe('v2.5.3');
  });

  it('旧项目自动生成的 v1.x 恢复为原包版本，手动设置的版本保持不变', async () => {
    const root = path.join(tempRoot, 'Cartoonv2.5.2');
    await fs.mkdir(path.join(root, '.linghue'), { recursive: true });
    const config = { ...defaultProjectConfig('Cartoonv2.5.2'), packVersion: 'v1.6' };
    await fs.writeFile(path.join(root, '.linghue/project.json'), JSON.stringify(config));
    await fs.writeFile(path.join(root, 'pack.mcmeta'), JSON.stringify({
      pack: { pack_format: 46, version: 'v1.6', description: '卡通' },
    }));
    store = await ProjectStore.open(root);
    expect(store.config.packVersion).toBe('v2.5.2');
    expect((await readMcmeta(root)).pack.version).toBe('v2.5.2');
    await store.updateConfig({ packVersion: 'v1.0' });
    await store.close();
    store = await ProjectStore.open(root);
    expect(store.config.packVersion).toBe('v1.0');
  });

  it('打开已有材质包时识别名称里的版本，并让新版格式和表单修改在重开后生效', async () => {
    const root = path.join(tempRoot, '方块卡通 v2.5.2');
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'pack.mcmeta'), JSON.stringify({
      pack: { min_format: [69, 0], max_format: 84, description: '已有介绍' },
      custom: { preserve: true },
    }));
    store = await ProjectStore.open(root);
    expect(store.config.packVersion).toBe('v2.5.2');
    expect(store.packMeta.pack.version).toBe('v2.5.2');
    expect(store.packMeta.pack.pack_format).toBeUndefined();
    await store.updatePackMeta({
      ...store.packMeta,
      pack: { ...store.packMeta.pack, version: 'v2.7.3', game_version: '1.21.11' },
    });
    await store.close();
    store = await ProjectStore.open(root);
    expect(store.packMeta.pack).toMatchObject({
      version: 'v2.7.3', game_version: '1.21.11', min_format: [69, 0], max_format: 84,
    });
    expect(store.packMeta.pack.pack_format).toBeUndefined();
    expect(store.packMeta.custom).toEqual({ preserve: true });
    expect(await store.bumpPackVersion()).toBe('v2.7.4');
    expect(store.packMeta.pack.version).toBe('v2.7.4');
  });

  it('creates a Java resource-pack folder layout', async () => {
    const dir = await tmpDir('create-');
    const root = path.join(dir, 'MyPack');
    store = await ProjectStore.create(root, '我的材质包', 46);

    const names = (await fs.readdir(root)).sort();
    expect(names).toContain('pack.mcmeta');
    expect(names).toContain('.linghue');

    const mcmeta = await readMcmeta(root);
    expect(mcmeta.pack.pack_format).toBe(46);
    expect(mcmeta.pack.description).toBeTruthy();

    const config = JSON.parse(await fs.readFile(path.join(root, '.linghue', 'project.json'), 'utf8'));
    expect(config.name).toBe('我的材质包');
    expect(config.packVersion).toBe('v1.0');
    expect(config.bedrock.headerUuid).toMatch(/^[0-9a-f-]{36}$/i);
    expect(mcmeta.pack.version).toBe('v1.0');
    expect(mcmeta.pack.game_version).toBe('1.21.4');
    expect(Object.keys(mcmeta.pack)).toContain('version');
    expect(Object.keys(mcmeta.pack).indexOf('version')).toBeLessThan(
      Object.keys(mcmeta.pack).indexOf('game_version'),
    );

    const info = await store.sessionInfo();
    expect(info.structure).toBe('pack-folder');
    expect(info.packFormat).toBe(46);
    expect(info.filePath).toBe(root);
    expect(store.dirty).toBe(false);
  });

  it('bumpPackVersion 同步 project.json 与 pack.mcmeta', async () => {
    const dir = await tmpDir('bump-');
    const root = path.join(dir, 'Pack');
    store = await ProjectStore.create(root, '版本测试');

    expect(await store.bumpPackVersion()).toBe('v1.1');
    expect(store.config.packVersion).toBe('v1.1');
    const mcmeta = await readMcmeta(root);
    expect(mcmeta.pack.version).toBe('v1.1');
    expect(mcmeta.pack.game_version).toBe('1.21.4');
    const config = JSON.parse(await fs.readFile(path.join(root, '.linghue', 'project.json'), 'utf8'));
    expect(config.packVersion).toBe('v1.1');
  });

  it('旧项目没有版本号时迁移为 v1.0 并写入 pack.mcmeta', async () => {
    const dir = await tmpDir('legacy-version-');
    const root = path.join(dir, 'Pack');
    store = await ProjectStore.create(root, '旧项目');
    const configPath = path.join(root, '.linghue', 'project.json');
    const legacyConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
    delete legacyConfig.packVersion;
    await fs.writeFile(configPath, JSON.stringify(legacyConfig));
    const legacyMeta = await readMcmeta(root);
    delete legacyMeta.pack.version;
    delete legacyMeta.pack.game_version;
    await fs.writeFile(path.join(root, 'pack.mcmeta'), JSON.stringify(legacyMeta));

    await store.close();
    store = await ProjectStore.open(root);
    expect(store.config.packVersion).toBe('v1.0');
    const meta = await readMcmeta(root);
    expect(meta.pack.version).toBe('v1.0');
    expect(meta.pack.game_version).toBe('1.21.4');
  });

  it('持久化上次打开位置与文件树展开状态', async () => {
    const dir = await tmpDir('ui-state-');
    const root = path.join(dir, 'Pack');
    store = await ProjectStore.create(root, 'UI 状态');
    const uiState = {
      activePath: 'assets/minecraft/textures/block/a.png',
      activeSource: 'project' as const,
      expandedProject: ['assets', 'assets/minecraft', 'assets/minecraft/textures'],
      expandedReference: [],
      expandedInitialized: true,
      fileView: 'project' as const,
      treeView: 'gallery' as const,
      collapsedGalleryDirs: ['assets/minecraft/textures'],
      activeEditor: 'model' as const,
    };
    await store.updateConfig({ uiState });
    await store.writeFile(
      'assets/minecraft/textures/block/a.png',
      new Uint8Array([1, 2, 3]),
    );
    await store.close();
    store = await ProjectStore.open(root);
    expect(store.config.uiState).toEqual(uiState);
  });

  it('旧项目没有 UI 状态时补默认值', async () => {
    const dir = await tmpDir('ui-legacy-');
    const root = path.join(dir, 'Pack');
    store = await ProjectStore.create(root, '旧 UI');
    const configPath = path.join(root, '.linghue', 'project.json');
    const legacy = JSON.parse(await fs.readFile(configPath, 'utf8'));
    delete legacy.uiState;
    await fs.writeFile(configPath, JSON.stringify(legacy));
    await store.close();
    store = await ProjectStore.open(root);
    expect(store.config.uiState).toEqual({
      activePath: null,
      activeSource: 'project',
      expandedProject: [],
      expandedReference: [],
      expandedInitialized: false,
      fileView: 'project',
      treeView: 'list',
      collapsedGalleryDirs: [],
      activeEditor: 'texture',
    });
  });

  it('refuses to overwrite a non-empty folder', async () => {    const dir = await tmpDir('occupied-');
    const root = path.join(dir, 'Pack');
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, 'keep.txt'), 'x');
    await expect(ProjectStore.create(root, 'x')).rejects.toThrow();
  });

  it('writes files straight to disk and indexes them with blake3', async () => {
    const dir = await tmpDir('roundtrip-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo');

    const data = new TextEncoder().encode('hello');
    const entry = await store.writeFile('assets/minecraft/lang/zh_cn.json', data);
    expect(entry.hash).toBe(hashBytes(data));

    // Direct write: visible on disk without an explicit save (hot reload).
    const onDisk = await fs.readFile(path.join(store.filePath, 'assets/minecraft/lang/zh_cn.json'));
    expect(new TextDecoder().decode(onDisk)).toBe('hello');

    expect(store.listFiles().map((f) => f.path)).toEqual([
      'assets/minecraft/lang/zh_cn.json',
      'pack.mcmeta',
    ]);
    expect(store.dirty).toBe(true);
  });

  it('indexes empty folders and creates overlay directory skeletons', async () => {
    const dir = await tmpDir('folders-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'folders');
    await store.createFolder('assets/minecraft/empty_folder');
    let info = await store.sessionInfo();
    expect(info.directories).toContain('assets/minecraft/empty_folder');
    expect(info.files.some((file) => file.path.includes('empty_folder'))).toBe(false);

    const meta = withOverlays(
      withSupportedFormats({ pack: { pack_format: 46, description: 'x' } }, { min: 46, max: 100 }),
      [createOverlayEntry('1.21.2', { min: 60, max: 100 })],
    );
    await store.updatePackMeta(meta);
    info = await store.sessionInfo();
    expect(info.directories).toContain('1.21.2/assets/minecraft');
    expect(info.directories).toEqual(expect.arrayContaining([
      '1.21.2/assets/minecraft/textures/block',
      '1.21.2/assets/minecraft/textures/item',
      '1.21.2/assets/minecraft/models/block',
      '1.21.2/assets/minecraft/models/item',
      '1.21.2/assets/minecraft/blockstates',
      '1.21.2/assets/minecraft/lang',
    ]));
    expect(info.files.some((file) => file.path.startsWith('1.21.2/'))).toBe(false);
    expect(await fs.readdir(path.join(store.filePath, '1.21.2', 'assets'))).toContain('minecraft');
  });

  it('opens an existing resource pack folder in place and adopts its pack_format', async () => {    const dir = await tmpDir('import-');
    const root = path.join(dir, 'ExistingPack');
    await fs.mkdir(path.join(root, 'assets', 'minecraft', 'textures', 'block'), { recursive: true });
    await fs.writeFile(path.join(root, 'assets', 'minecraft', 'textures', 'block', 'stone.png'), new Uint8Array([1, 2]));
    await fs.writeFile(
      path.join(root, 'pack.mcmeta'),
      JSON.stringify({ pack: { pack_format: 15, description: '我的手做包' } }),
    );

    store = await ProjectStore.open(root);
    expect(store.packFormat).toBe(15);
    expect((await store.sessionInfo()).config.name).toBe('ExistingPack');
    expect(await fs.readdir(path.join(root, '.linghue'))).toContain('project.json');
    expect(store.listFiles().map((f) => f.path)).toEqual([
      'assets/minecraft/textures/block/stone.png',
      'pack.mcmeta',
    ]);
  });

  it('rejects folders that are neither a project nor a resource pack', async () => {
    const dir = await tmpDir('bogus-');
    const root = path.join(dir, 'NotAPack');
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'readme.txt'), 'hi');
    await expect(ProjectStore.open(root)).rejects.toThrow(/pack\.mcmeta|assets/);
  });

  it('migrates a legacy .mcproj ZIP into a pack folder', async () => {
    const dir = await tmpDir('legacy-');
    const zipPath = path.join(dir, 'old.mcproj');
    const config = defaultProjectConfig('旧项目');
    const archive = packZip([
      { path: 'project.json', data: new TextEncoder().encode(JSON.stringify(config)) },
      { path: 'source/assets/minecraft/textures/block/a.png', data: new Uint8Array([9, 9, 9]) },
    ]);
    await fs.writeFile(zipPath, archive);

    store = await ProjectStore.open(zipPath);
    expect(store.filePath).toBe(path.join(dir, 'old'));
    expect(store.config.name).toBe('旧项目');
    expect(store.listFiles().map((f) => f.path)).toContain('assets/minecraft/textures/block/a.png');
    expect(await fs.readFile(path.join(store.filePath, 'pack.mcmeta'), 'utf8')).toContain('pack_format');
  });

  it('syncs pack.mcmeta when the target version changes', async () => {
    const dir = await tmpDir('sync-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo', 46);
    await store.syncPackFormat(15);
    const mcmeta = await readMcmeta(store.filePath);
    expect(mcmeta.pack.pack_format).toBe(15);
    // Export uses the target version table; only the on-disk pack.mcmeta changes.
    expect(store.config.java.packFormat).toBeUndefined();
    expect(store.packFormat).toBe(15);
  });

  it('renames and deletes files on disk', async () => {
    const dir = await tmpDir('rename-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo');
    await store.writeFile('assets/minecraft/textures/block/old.png', new Uint8Array([1, 2, 3]));

    const renamed = await store.renameFile(
      'assets/minecraft/textures/block/old.png',
      'assets/minecraft/textures/block/new.png',
    );
    expect(renamed.path).toBe('assets/minecraft/textures/block/new.png');
    expect(await fs.readFile(path.join(store.filePath, renamed.path))).toEqual(Buffer.from([1, 2, 3]));
    await expect(fs.access(path.join(store.filePath, 'assets/minecraft/textures/block/old.png'))).rejects.toThrow();

    await store.deleteFile('assets/minecraft/textures/block/new.png');
    expect(store.listFiles().map((f) => f.path)).toEqual(['pack.mcmeta']);
  });

  it('rejects path traversal, invalid names and internal files', async () => {
    const dir = await tmpDir('safe-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo');

    await expect(store.writeFile('../escape.png', new Uint8Array([1]))).rejects.toThrow();
    await expect(store.writeFile('/abs.png', new Uint8Array([1]))).rejects.toThrow();
    await expect(store.writeFile('assets/../escape.png', new Uint8Array([1]))).rejects.toThrow();
    await expect(store.writeFile('assets/con.png', new Uint8Array([1]))).rejects.toThrow();
    await expect(store.writeFile('assets/bad:name.png', new Uint8Array([1]))).rejects.toThrow();
    await expect(store.writeFile('.linghue/project.json', new Uint8Array([1]))).rejects.toThrow();
    await expect(store.readFile('.linghue/project.json')).rejects.toThrow();
    expect(store.listFiles()).toHaveLength(1);
  });

  it('restores file sets without touching .linghue', async () => {
    const dir = await tmpDir('replace-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo');
    await store.writeFile('assets/minecraft/textures/block/a.png', new Uint8Array([1]));
    await store.writeFile('assets/minecraft/textures/block/b.png', new Uint8Array([2]));

    await store.replaceAllFiles([{ path: 'assets/minecraft/textures/block/a.png', data: new Uint8Array([7]) }]);
    expect(store.listFiles().map((f) => f.path)).toEqual(['assets/minecraft/textures/block/a.png']);
    await expect(fs.access(path.join(store.filePath, '.linghue', 'project.json'))).resolves.toBeUndefined();
  });

  it('saveAs copies the pack to a new folder', async () => {
    const dir = await tmpDir('saveas-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo');
    await store.writeFile('assets/minecraft/textures/block/a.png', new Uint8Array([1]));

    const target = path.join(dir, 'PackCopy');
    await store.saveAs(target);
    expect(store.filePath).toBe(target);
    expect(await fs.readFile(path.join(target, 'assets/minecraft/textures/block/a.png'))).toEqual(Buffer.from([1]));
    expect(await fs.readdir(path.join(target, '.linghue'))).toContain('project.json');
  });

  it('updates pack.mcmeta with multi-version fields and preserves other keys', async () => {
    const dir = await tmpDir('packmeta-');
    store = await ProjectStore.create(path.join(dir, 'Pack'), 'demo', 46);
    const meta = parsePackMeta({
      pack: { description: '自定义描述', pack_format: 46, custom_key: 1 },
      overlays: { entries: [{ directory: '1.21.2', formats: [37, 1024] }] },
    });
    const next = withOverlays(withSupportedFormats(meta, { min: 16, max: 1024 }), meta.overlays!.entries!);
    await store.updatePackMeta(next);

    const onDisk = JSON.parse(await fs.readFile(path.join(store.filePath, 'pack.mcmeta'), 'utf8'));
    expect(onDisk.pack.supported_formats).toEqual([16, 1024]);
    expect(onDisk.pack.custom_key).toBe(1);
    expect(onDisk.pack.description).toBe('自定义描述');
    expect(onDisk.overlays.entries[0].directory).toBe('1.21.2');

    const info = await store.sessionInfo();
    expect(info.supportedFormats).toEqual({ min: 16, max: 1024 });
    expect(info.overlays).toEqual([{ directory: '1.21.2', minFormat: 37, maxFormat: 1024 }]);
    expect(info.packMeta.pack.pack_format).toBe(46);
  });

  it('keeps a user-edited pack.mcmeta description when syncing format', async () => {
    const dir = await tmpDir('desc-');
    const root = path.join(dir, 'Pack');
    store = await ProjectStore.create(root, 'demo', 46);
    const doc = JSON.parse(await fs.readFile(path.join(root, 'pack.mcmeta'), 'utf8'));
    doc.pack.description = '自定义描述';
    doc.pack.supported_formats = { min_inclusive: 46, max_inclusive: 99 };
    await fs.writeFile(path.join(root, 'pack.mcmeta'), JSON.stringify(doc));

    await store.syncPackFormat(55);
    const mcmeta = await readMcmeta(root);
    expect(mcmeta.pack.pack_format).toBe(55);
    expect(mcmeta.pack.description).toBe('自定义描述');
    expect((mcmeta.pack as unknown as { supported_formats?: unknown }).supported_formats).toBeTruthy();
  });
});

describe('ProjectStore — 导出默认值', () => {
  it('新项目默认全量导出', () => {
    expect(defaultProjectConfig('默认全量').settings.exportMode).toBe('full');
  });
});
