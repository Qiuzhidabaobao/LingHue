import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8 } from 'fflate';
import { ProjectStore } from '../src/main/services/projectStore';
import { runBatchExport, runExport, validateExport } from '../src/main/services/exportEngine';
import { BUILTIN_VERSION_DATA } from '../src/shared/data/versions';
import { unpackZip } from '../src/main/utils/zip';
import type { FileEntry, ReferenceManifest } from '../src/shared/types';

// 1×1 fully transparent PNG (valid signature + IHDR: width=1, height=1).
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const tempDirs: string[] = [];
const stores: ProjectStore[] = [];

afterEach(async () => {
  while (stores.length > 0) await stores.pop()!.close();
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function newProject(): Promise<{ store: ProjectStore; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-export-'));
  tempDirs.push(dir);
  const store = await ProjectStore.create(path.join(dir, 'test.mcproj'), 'Test Pack');
  stores.push(store);
  return { store, dir };
}

async function put(store: ProjectStore, relativePath: string, content: string | Uint8Array): Promise<void> {
  const data = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  await store.writeFile(relativePath, data);
}

async function seedProject(store: ProjectStore): Promise<void> {
  await put(store, 'assets/minecraft/textures/block/a.png', PNG_1X1);
  await put(store, 'assets/minecraft/textures/item/b.png', PNG_1X1);
  await put(store, 'assets/minecraft/textures/block/anim.png', PNG_1X1);
  await put(
    store,
    'assets/minecraft/textures/block/anim.png.mcmeta',
    JSON.stringify({ animation: { frametime: 2, frames: [0, 1], interpolate: true } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/cube_all.json',
    JSON.stringify({ textures: { all: 'block/a' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/a.json',
    JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/a' } }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/a.json',
    JSON.stringify({ variants: { '': { model: 'block/a' } } }),
  );
  await put(
    store,
    'assets/minecraft/lang/en_us.json',
    JSON.stringify({ 'block.minecraft.stone': 'Stone', 'item.test': 'Test' }),
  );
  await put(store, 'assets/minecraft/sounds/block/stone/break1.ogg', new Uint8Array([1, 2, 3]));
  await put(store, 'assets/minecraft/sounds.json', JSON.stringify({ block: {} }));
  await put(store, 'pack.png', PNG_1X1);
}

function outputPath(store: ProjectStore, name: string): string {
  return path.join(path.dirname(store.filePath), name);
}

async function readZip(filePath: string): Promise<Map<string, Uint8Array>> {
  return unpackZip(await fs.readFile(filePath));
}

function readJson(zip: Map<string, Uint8Array>, entryPath: string): any {
  const data = zip.get(entryPath);
  if (!data) throw new Error(`ZIP 中缺少 ${entryPath}`);
  return JSON.parse(strFromU8(data));
}

describe('exportEngine — Java', () => {
  it('打包 Java 1.21.4 全量包（pack.mcmeta / JSON lang / models / blockstates）', async () => {
    const { store } = await newProject();
    await seedProject(store);

    const out = outputPath(store, 'java-1.21.4.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );

    expect(result.fileCount).toBe(result.files.length);
    expect(result.fileCount).toBeGreaterThan(0);
    expect(result.issues).toEqual([]);

    const zip = await readZip(out);
    const mcmeta = readJson(zip, 'pack.mcmeta') as { pack: { pack_format: number } };
    expect(mcmeta.pack.pack_format).toBe(46);

    expect(zip.has('assets/minecraft/lang/en_us.json')).toBe(true);
    const lang = JSON.parse(strFromU8(zip.get('assets/minecraft/lang/en_us.json')!));
    expect(lang['block.minecraft.stone']).toBe('Stone');

    expect(zip.has('assets/minecraft/models/block/a.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/a.json')).toBe(true);
    expect(zip.has('assets/minecraft/textures/block/a.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/block/anim.png.mcmeta')).toBe(true);
    expect(zip.has('pack.png')).toBe(true);

    const modernModel = readJson(zip, 'assets/minecraft/models/block/a.json') as any;
    expect(modernModel.textures.all).toBe('block/a');
  });

  it('导出 Java 1.12.2 时应用 1.13 扁平化并把 lang 转为 .lang', async () => {
    const { store } = await newProject();
    await seedProject(store);

    const out = outputPath(store, 'java-1.12.2.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.12.2' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);

    const zip = await readZip(out);
    const mcmeta = readJson(zip, 'pack.mcmeta') as { pack: { pack_format: number } };
    expect(mcmeta.pack.pack_format).toBe(3);

    expect(zip.has('assets/minecraft/textures/blocks/a.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/block/a.png')).toBe(false);
    expect(zip.has('assets/minecraft/textures/items/b.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/item/b.png')).toBe(false);

    expect(zip.has('assets/minecraft/lang/en_us.lang')).toBe(true);
    expect(zip.has('assets/minecraft/lang/en_us.json')).toBe(false);
    const lang = strFromU8(zip.get('assets/minecraft/lang/en_us.lang')!);
    expect(lang).toContain('block.minecraft.stone=Stone');
    expect(lang).not.toContain('{');

    // Model texture slots must follow the flattened texture folders on 1.12.2.
    const legacyModel = readJson(zip, 'assets/minecraft/models/block/a.json') as any;
    expect(legacyModel.textures.all).toBe('blocks/a');
  });

  it('应用文件级改名（grass / dirt_path / map），并支持 .lang 源文件', async () => {
    const { store } = await newProject();
    await put(store, 'assets/minecraft/textures/block/grass_block_top.png', PNG_1X1);
    await put(store, 'assets/minecraft/textures/block/dirt_path_top.png', PNG_1X1);
    await put(store, 'assets/minecraft/textures/item/filled_map.png', PNG_1X1);
    await put(store, 'assets/minecraft/lang/zh_cn.lang', 'block.test=测试\n# 注释\n');

    const legacyOut = outputPath(store, 'legacy-renames.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.12.2' }, mode: 'full', outputPath: legacyOut },
      BUILTIN_VERSION_DATA,
    );
    const legacyZip = await readZip(legacyOut);
    expect(legacyZip.has('assets/minecraft/textures/blocks/grass_top.png')).toBe(true);
    expect(legacyZip.has('assets/minecraft/textures/blocks/grass_path_top.png')).toBe(true);
    expect(legacyZip.has('assets/minecraft/textures/items/map.png')).toBe(true);
    expect(legacyZip.has('assets/minecraft/lang/zh_cn.lang')).toBe(true);

    const modernOut = outputPath(store, 'modern-lang.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: modernOut },
      BUILTIN_VERSION_DATA,
    );
    const modernZip = await readZip(modernOut);
    expect(modernZip.has('assets/minecraft/lang/zh_cn.json')).toBe(true);
    const zh = JSON.parse(strFromU8(modernZip.get('assets/minecraft/lang/zh_cn.json')!));
    expect(zh['block.test']).toBe('测试');
  });
});

describe('exportEngine — Bedrock', () => {
  it('生成 manifest / terrain_texture / flipbook 并丢弃模型与跳过声音', async () => {
    const { store } = await newProject();
    await seedProject(store);
    await put(
      store,
      'assets/minecraft/textures/terrain_texture.json',
      JSON.stringify({ texture_data: { 'custom/old': { textures: 'textures/custom/old' } } }),
    );

    const config = store.config;
    const out = outputPath(store, 'bedrock-1.21.90.zip');
    const result = await runExport(
      store,
      { target: { edition: 'bedrock', version: '1.21.90' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );

    const zip = await readZip(out);
    const manifest = readJson(zip, 'manifest.json') as any;
    expect(manifest.format_version).toBe(2);
    expect(manifest.header.uuid).toBe(config.bedrock.headerUuid);
    expect(manifest.modules[0].uuid).toBe(config.bedrock.moduleUuid);
    expect(manifest.modules[0].type).toBe('resources');
    expect(manifest.header.version).toEqual([1, 21, 90]);
    expect(manifest.header.min_engine_version).toEqual([1, 21, 90]);

    expect(zip.has('textures/blocks/a.png')).toBe(true);
    expect(zip.has('textures/items/b.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/block/a.png')).toBe(false);

    const terrain = readJson(zip, 'textures/terrain_texture.json') as any;
    expect(terrain.texture_data['blocks/a']).toEqual({ textures: { path: 'textures/blocks/a' } });
    expect(terrain.texture_data['blocks/anim']).toEqual({ textures: { path: 'textures/blocks/anim' } });
    expect(terrain.texture_data['custom/old']).toEqual({ textures: 'textures/custom/old' });

    const flipbook = readJson(zip, 'textures/flipbook_textures.json') as any;
    expect(flipbook.flipbook_textures).toHaveLength(1);
    expect(flipbook.flipbook_textures[0].flipbook_texture).toBe('textures/blocks/anim');
    expect(flipbook.flipbook_textures[0].ticks_per_frame).toBe(2);

    expect(zip.has('assets/minecraft/models/block/a.json')).toBe(false);
    expect(zip.has('assets/minecraft/blockstates/a.json')).toBe(false);
    expect(result.dropped.length).toBeGreaterThan(0);
    expect(result.dropped).toContain('assets/minecraft/models/block/a.json');
    expect(result.skipped.some((entry) => entry.endsWith('sounds.json'))).toBe(true);
    expect(result.skipped.some((entry) => entry.endsWith('.ogg'))).toBe(true);

    expect(zip.has('texts/en_US.lang')).toBe(true);
    const lang = strFromU8(zip.get('texts/en_US.lang')!);
    expect(lang).toContain('block.minecraft.stone=Stone');
    expect(zip.has('pack_icon.png')).toBe(true);
  });
});

describe('exportEngine — incremental mode', () => {
  it('只导出标记 modified 的文件，并按 reference 哈希自动补入漏标文件', async () => {
    const { store } = await newProject();
    await seedProject(store);
    await store.setProgress('assets/minecraft/textures/block/a.png', 'modified');

    const reference: ReferenceManifest = {
      formatVersion: 1,
      sourceKind: 'folder',
      sourcePath: path.join(os.tmpdir(), 'linghue-missing-vanilla'),
      importedAt: new Date().toISOString(),
      files: [{ path: 'assets/minecraft/textures/item/b.png', size: 1, hash: '0'.repeat(64) }],
    };
    await store.saveReferenceManifest(reference);

    const target = { edition: 'java' as const, version: '1.21.4' };
    const validation = await validateExport(store, [target], 'incremental', BUILTIN_VERSION_DATA);
    expect(validation.autoIncluded).toContain('assets/minecraft/textures/item/b.png');
    expect(validation.counts.included).toBeGreaterThan(0);
    expect(validation.counts.included).toBeLessThan(validation.counts.total);

    const out = outputPath(store, 'java-incremental.zip');
    const result = await runExport(store, { target, mode: 'incremental', outputPath: out }, BUILTIN_VERSION_DATA);
    const zip = await readZip(out);

    expect(zip.has('assets/minecraft/textures/block/a.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/item/b.png')).toBe(true);
    expect(zip.has('pack.mcmeta')).toBe(true);
    // Unmarked files are not pulled in.
    expect(zip.has('assets/minecraft/models/block/a.json')).toBe(false);
    expect(zip.has('assets/minecraft/lang/en_us.json')).toBe(false);
    expect(zip.has('assets/minecraft/textures/block/anim.png')).toBe(false);
    expect(result.autoIncluded).toContain('assets/minecraft/textures/item/b.png');
  });
});

describe('exportEngine — 多版本批量导出', () => {
  it('一次写出多个 Java / 基岩 ZIP，已存在时自动追加序号', async () => {
    const { store, dir } = await newProject();
    await seedProject(store);
    const outputDir = path.join(dir, 'batch-output');
    const targets = [
      { edition: 'java' as const, version: '1.21.4' },
      { edition: 'java' as const, version: '1.12.2' },
      { edition: 'bedrock' as const, version: '1.21.0' },
    ];

    const first = await runBatchExport(
      store,
      { targets, mode: 'full', outputDir, namePrefix: '批量包' },
      BUILTIN_VERSION_DATA,
    );
    expect(first.failures).toEqual([]);
    expect(first.results).toHaveLength(3);
    expect(new Set(first.results.map((result) => result.outputPath)).size).toBe(3);
    for (const result of first.results) {
      expect(await fs.stat(result.outputPath)).toBeTruthy();
    }
    expect(path.basename(first.results[0]!.outputPath)).toBe('批量包-java-1.21.4.zip');
    expect(path.basename(first.results[1]!.outputPath)).toBe('批量包-java-1.12.2.zip');
    expect(path.basename(first.results[2]!.outputPath)).toBe('批量包-bedrock-1.21.0.zip');

    const second = await runBatchExport(
      store,
      { targets, mode: 'full', outputDir, namePrefix: '批量包' },
      BUILTIN_VERSION_DATA,
    );
    expect(second.failures).toEqual([]);
    // Never overwrite the previous batch: a numeric suffix is appended.
    expect(path.basename(second.results[0]!.outputPath)).toBe('批量包-java-1.21.4-2.zip');
  });

  it('空目标列表直接报错', async () => {
    const { store, dir } = await newProject();
    await expect(
      runBatchExport(store, { targets: [], mode: 'full', outputDir: path.join(dir, 'empty') }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('请至少选择一个导出目标');
  });
});

describe('exportEngine — validation', () => {
  it('发现大小写冲突、非法字符和模型贴图引用缺失', async () => {
    const { store } = await newProject();
    await seedProject(store);
    await put(
      store,
      'assets/minecraft/models/block/broken.json',
      JSON.stringify({ textures: { all: 'block/ghost' } }),
    );

    // Both cases cannot exist on a Windows worktree; inject the second index
    // entry directly to exercise the case-conflict check.
    const internal = store as unknown as { index: Map<string, FileEntry> };
    internal.index.set('assets/minecraft/textures/block/A.png', {
      path: 'assets/minecraft/textures/block/A.png',
      size: PNG_1X1.byteLength,
      hash: 'case-conflict',
    });
    internal.index.set('assets/minecraft/textures/block/bad?.png', {
      path: 'assets/minecraft/textures/block/bad?.png',
      size: 1,
      hash: 'illegal',
    });

    const validation = await validateExport(
      store,
      [{ edition: 'java', version: '1.21.4' }],
      'incremental',
      BUILTIN_VERSION_DATA,
    );
    const codes = validation.issues.map((issue) => issue.code);
    expect(codes).toContain('path.case-conflict');
    expect(codes).toContain('path.illegal-character');
    expect(codes).toContain('model.texture-missing');
    expect(
      validation.issues.some(
        (issue) => issue.code === 'model.texture-missing' && issue.path?.includes('broken.json'),
      ),
    ).toBe(true);
    expect(validation.canExport).toBe(false);
  });
});

describe('exportEngine — 多版本 overlay', () => {
  it('保留 overlays / supported_formats 并打包 overlay 文件（Java）', async () => {
    const { store } = await newProject();
    await seedProject(store);
    await put(store, '1.21.2/assets/minecraft/textures/block/a.png', PNG_1X1);
    await put(
      store,
      'pack.mcmeta',
      JSON.stringify({
        pack: { pack_format: 16, supported_formats: [16, 1024], description: 'multi-version pack' },
        overlays: { entries: [{ directory: '1.21.2', formats: [37, 1024] }] },
        author_note: 'keep me',
      }),
    );

    const out = outputPath(store, 'java-overlay.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    expect(result.fileCount).toBeGreaterThan(0);

    const zip = await readZip(out);
    expect(zip.has('1.21.2/assets/minecraft/textures/block/a.png')).toBe(true);
    const mcmeta = readJson(zip, 'pack.mcmeta');
    expect(mcmeta.author_note).toBe('keep me');
    expect(mcmeta.overlays.entries[0].directory).toBe('1.21.2');
    expect(mcmeta.pack.supported_formats[0]).toBe(16);
    expect(mcmeta.pack.supported_formats[1]).toBe(1024);
    expect(mcmeta.pack.pack_format).toBe(46);
  });

  it('基岩导出丢弃 Java overlay 并在 dropped 中说明', async () => {
    const { store } = await newProject();
    await seedProject(store);
    await put(store, '1.21.2/assets/minecraft/textures/block/a.png', PNG_1X1);
    await put(
      store,
      'pack.mcmeta',
      JSON.stringify({
        pack: { pack_format: 16, description: 'multi' },
        overlays: { entries: [{ directory: '1.21.2', formats: [37, 1024] }] },
      }),
    );
    const out = outputPath(store, 'bedrock-overlay.zip');
    const result = await runExport(
      store,
      { target: { edition: 'bedrock', version: '1.21.0' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const zip = await readZip(out);
    const overlayEntries = [...zip.keys()].filter((entry) => entry.startsWith('1.21.2/'));
    expect(overlayEntries).toHaveLength(0);
    expect(result.dropped.some((entry) => entry.includes('1.21.2/assets'))).toBe(true);
  });
});
