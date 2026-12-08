import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8 } from 'fflate';
import { ProjectStore } from '../src/main/services/projectStore';
import { mirrorRootFor, reverseBedrockPath, switchProjectWorkMode } from '../src/main/services/workMode';
import { importPack } from '../src/main/services/packImporter';
import { runExport, validateExport } from '../src/main/services/exportEngine';
import { BUILTIN_VERSION_DATA } from '../src/shared/data/versions';
import { packZip, unpackZip } from '../src/main/utils/zip';
import { pathExists } from '../src/main/utils/fsx';

// 1×1 透明 PNG（含合法签名与 IHDR）。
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

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-workmode-'));
  tempDirs.push(dir);
  return dir;
}

async function track(store: ProjectStore): Promise<ProjectStore> {
  stores.push(store);
  return store;
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
}

describe('workMode — Java 项目切到基岩镜像', () => {
  it('生成 .linghue/work-modes/bedrock 基岩包项目并打开它', async () => {
    const dir = await tempDir();
    const root = path.join(dir, 'java-pack');
    const javaStore = await track(await ProjectStore.create(root, 'Test Pack', 46));
    await javaStore.writeFile('assets/minecraft/textures/block/demo_block.png', PNG_1X1);
    await javaStore.writeFile(
      'assets/minecraft/models/block/demo_block.json',
      new TextEncoder().encode(JSON.stringify({ parent: 'block/cube_all' })),
    );
    await javaStore.writeFile(
      'assets/minecraft/lang/en_us.json',
      new TextEncoder().encode(JSON.stringify({ 'block.demo_block': 'Demo Block' })),
    );

    const result = await switchProjectWorkMode(
      javaStore,
      'bedrock',
      'assets/minecraft/textures/block/demo_block.png',
      BUILTIN_VERSION_DATA,
    );
    await track(result.store);

    const mirrorRoot = mirrorRootFor(root, 'bedrock');
    expect(result.store.workMode).toBe('bedrock');
    expect(path.resolve(result.store.filePath)).toBe(path.resolve(mirrorRoot));
    // 原项目保持 Java，不被原地改写。
    expect(await pathExists(path.join(root, 'pack.mcmeta'))).toBe(true);
    expect(await pathExists(path.join(mirrorRoot, 'pack.mcmeta'))).toBe(false);

    // manifest.json（UUID 沿用原 config.bedrock）
    const manifest = await readJson<{
      format_version: number;
      header: { name: string; uuid: string; version: number[]; min_engine_version: number[] };
      modules: Array<{ type: string; uuid: string }>;
    }>(path.join(mirrorRoot, 'manifest.json'));
    expect(manifest.format_version).toBe(2);
    expect(manifest.header.name).toBe('Test Pack');
    expect(manifest.header.uuid).toBe(javaStore.config.bedrock.headerUuid);
    expect(manifest.modules[0]!.uuid).toBe(javaStore.config.bedrock.moduleUuid);
    expect(manifest.modules[0]!.type).toBe('resources');

    // 贴图 / 语言按基岩布局生成，Java 模型被丢弃（D9）。
    expect(await pathExists(path.join(mirrorRoot, 'textures'))).toBe(true);
    expect(await pathExists(path.join(mirrorRoot, 'textures', 'blocks', 'demo_block.png'))).toBe(true);
    const lang = await fs.readFile(path.join(mirrorRoot, 'texts', 'en_US.lang'), 'utf8');
    expect(lang).toContain('block.demo_block=Demo Block');
    expect(await pathExists(path.join(mirrorRoot, 'models'))).toBe(false);
    expect(result.warnings.join('\n')).toContain('demo_block.json');

    // 镜像 config：目标模式 + 指回原项目 + 当前文件路径已映射。
    const mirrorConfig = await readJson<{
      workMode: string;
      modePairPath: string;
      name: string;
      uiState: { activePath: string | null };
    }>(path.join(mirrorRoot, '.linghue', 'project.json'));
    expect(mirrorConfig.workMode).toBe('bedrock');
    expect(path.resolve(mirrorConfig.modePairPath)).toBe(path.resolve(root));
    expect(mirrorConfig.name).toBe('Test Pack');
    expect(result.store.config.workMode).toBe('bedrock');
    expect(path.resolve(result.store.config.modePairPath!)).toBe(path.resolve(root));
    expect(result.store.config.uiState?.activePath).toBe('textures/blocks/demo_block.png');
  });

  it('切回 Java：只打开原项目，绝不把工作目录内容写回根目录', async () => {
    const dir = await tempDir();
    const root = path.join(dir, 'java-pack');
    const javaStore = await track(await ProjectStore.create(root, 'Sync Pack', 46));
    await javaStore.writeFile('assets/minecraft/textures/block/sync_me.png', PNG_1X1);
    await javaStore.writeFile(
      'assets/minecraft/lang/en_us.json',
      new TextEncoder().encode(JSON.stringify({ 'block.sync': 'Sync' })),
    );

    const mirror = await switchProjectWorkMode(
      javaStore,
      'bedrock',
      'assets/minecraft/textures/block/sync_me.png',
      BUILTIN_VERSION_DATA,
    );
    await track(mirror.store);
    expect(mirror.store.workMode).toBe('bedrock');

    // 在镜像里改贴图与语言：这些修改只属于工作目录。
    const editedPng = new Uint8Array([...PNG_1X1, 7, 7, 7]);
    await mirror.store.writeFile('textures/blocks/sync_me.png', editedPng);
    await mirror.store.writeFile(
      'texts/en_US.lang',
      new TextEncoder().encode('block.sync=Sync Updated\n'),
    );

    const back = await switchProjectWorkMode(
      mirror.store,
      'java',
      'textures/blocks/sync_me.png',
      BUILTIN_VERSION_DATA,
    );
    await track(back.store);

    expect(back.store.workMode).toBe('java');
    expect(path.resolve(back.store.filePath)).toBe(path.resolve(root));
    expect(back.store.config.modePairPath).toBeUndefined();
    // 根目录包文件绝不被改写：仍然是原来的贴图 / 语言。
    const rootPng = new Uint8Array(
      await fs.readFile(path.join(root, 'assets', 'minecraft', 'textures', 'block', 'sync_me.png')),
    );
    expect(Buffer.from(rootPng).equals(Buffer.from(PNG_1X1))).toBe(true);
    const rootLang = await readJson<Record<string, string>>(
      path.join(root, 'assets', 'minecraft', 'lang', 'en_us.json'),
    );
    expect(rootLang['block.sync']).toBe('Sync');
    // 工作目录里的修改保留在工作目录中。
    const workspacePng = new Uint8Array(
      await fs.readFile(
        path.join(root, '.linghue', 'work-modes', 'bedrock', 'textures', 'blocks', 'sync_me.png'),
      ),
    );
    expect(Buffer.from(workspacePng).equals(Buffer.from(editedPng))).toBe(true);
    expect(
      await fs.readFile(
        path.join(root, '.linghue', 'work-modes', 'bedrock', 'texts', 'en_US.lang'),
        'utf8',
      ),
    ).toContain('block.sync=Sync Updated');
    expect(back.warnings.join('\n')).toContain('不会写回根目录');
    // 文件树位置按路径映射保持。
    expect(back.store.config.uiState?.activePath).toBe(
      'assets/minecraft/textures/block/sync_me.png',
    );
    // 镜像本身没有被删除（只是切换回原项目）。
    expect(await pathExists(path.join(root, '.linghue', 'work-modes', 'bedrock', 'manifest.json'))).toBe(true);
  });
});

describe('workMode — 基岩项目切到 Java 镜像', () => {
  it('生成 pack.mcmeta + assets 结构，基岩 models/ 被跳过并提示 D9', async () => {
    const dir = await tempDir();
    const root = path.join(dir, 'bedrock-pack');
    const bedrockStore = await track(
      await ProjectStore.create(root, 'Bedrock Pack', 46, { workMode: 'bedrock', description: '基岩测试包' }),
    );
    // 新建基岩项目：manifest + 骨架 + 包图标
    expect(await pathExists(path.join(root, 'manifest.json'))).toBe(true);
    expect(await pathExists(path.join(root, 'pack.mcmeta'))).toBe(false);
    expect(await pathExists(path.join(root, 'pack_icon.png'))).toBe(true);
    expect(await pathExists(path.join(root, 'textures', 'blocks'))).toBe(true);
    expect(await pathExists(path.join(root, 'texts'))).toBe(true);

    await bedrockStore.writeFile('textures/blocks/stone_demo.png', PNG_1X1);
    await bedrockStore.writeFile('textures/items/gem.png', PNG_1X1);
    await bedrockStore.writeFile(
      'texts/en_US.lang',
      new TextEncoder().encode('item.demo.gem=Gem\n'),
    );
    await bedrockStore.writeFile(
      'models/entity/demo.geo.json',
      new TextEncoder().encode(JSON.stringify({ format_version: '1.12.0' })),
    );
    await bedrockStore.writeFile(
      'textures/terrain_texture.json',
      new TextEncoder().encode(JSON.stringify({ texture_data: {} })),
    );

    const result = await switchProjectWorkMode(
      bedrockStore,
      'java',
      'textures/blocks/stone_demo.png',
      BUILTIN_VERSION_DATA,
    );
    await track(result.store);

    const mirrorRoot = mirrorRootFor(root, 'java');
    expect(result.store.workMode).toBe('java');
    expect(path.resolve(result.store.filePath)).toBe(path.resolve(mirrorRoot));

    // pack.mcmeta 使用版本表里的 1.21.4 pack_format = 46，描述沿用 Java 配置。
    const mcmeta = await readJson<{ pack: { pack_format: number; description: string } }>(
      path.join(mirrorRoot, 'pack.mcmeta'),
    );
    expect(mcmeta.pack.pack_format).toBe(46);
    expect(mcmeta.pack.description).toBe('基岩测试包');
    expect(await pathExists(path.join(mirrorRoot, 'assets', 'minecraft', 'textures'))).toBe(true);
    expect(
      await pathExists(path.join(mirrorRoot, 'assets', 'minecraft', 'textures', 'block', 'stone_demo.png')),
    ).toBe(true);
    expect(
      await pathExists(path.join(mirrorRoot, 'assets', 'minecraft', 'textures', 'item', 'gem.png')),
    ).toBe(true);
    const lang = await readJson<Record<string, string>>(
      path.join(mirrorRoot, 'assets', 'minecraft', 'lang', 'en_us.json'),
    );
    expect(lang['item.demo.gem']).toBe('Gem');

    // models / 图集 / manifest 不搬进 Java 项目。
    expect(await pathExists(path.join(mirrorRoot, 'models'))).toBe(false);
    expect(await pathExists(path.join(mirrorRoot, 'manifest.json'))).toBe(false);
    expect(await pathExists(path.join(mirrorRoot, 'textures', 'terrain_texture.json'))).toBe(false);
    expect(result.warnings.join('\n')).toContain('D9');
    expect(result.store.config.uiState?.activePath).toBe(
      'assets/minecraft/textures/block/stone_demo.png',
    );
  });
});

describe('workMode — 同模式与路径映射', () => {
  it('同模式直接返回原 store，不产生镜像目录', async () => {
    const dir = await tempDir();
    const root = path.join(dir, 'same-mode');
    const store = await track(await ProjectStore.create(root, 'Same Mode', 46));
    const result = await switchProjectWorkMode(store, 'java', undefined, BUILTIN_VERSION_DATA);
    expect(result.store).toBe(store);
    expect(result.warnings).toEqual([]);
    expect(await pathExists(path.join(root, '.linghue', 'work-modes'))).toBe(false);
  });

  it('reverseBedrockPath 映射贴图 / 语言 / 图标 / 声音', () => {
    expect(reverseBedrockPath('textures/blocks/stone.png')).toBe(
      'assets/minecraft/textures/block/stone.png',
    );
    expect(reverseBedrockPath('textures/items/gem.png')).toBe(
      'assets/minecraft/textures/item/gem.png',
    );
    expect(reverseBedrockPath('textures/environment/clouds.png')).toBe(
      'assets/minecraft/textures/environment/clouds.png',
    );
    expect(reverseBedrockPath('texts/zh_CN.lang')).toBe('assets/minecraft/lang/zh_cn.json');
    expect(reverseBedrockPath('pack_icon.png')).toBe('pack.png');
    expect(reverseBedrockPath('sounds/block/stone/break1.ogg')).toBe(
      'assets/minecraft/sounds/block/stone/break1.ogg',
    );
    expect(reverseBedrockPath('models/entity/demo.geo.json')).toBeNull();
  });
});

describe('workMode — 打开 / 导入已有基岩包', () => {
  const encoder = new TextEncoder();

  it('open 自动识别没有 .linghue 的基岩包文件夹', async () => {
    const dir = await tempDir();
    const packDir = path.join(dir, 'BedrockImport');
    await fs.mkdir(path.join(packDir, 'textures', 'blocks'), { recursive: true });
    await fs.mkdir(path.join(packDir, 'texts'), { recursive: true });
    await fs.writeFile(
      path.join(packDir, 'manifest.json'),
      JSON.stringify({ format_version: 2, header: { name: 'Import' }, modules: [] }),
    );
    await fs.writeFile(path.join(packDir, 'textures', 'blocks', 'x.png'), PNG_1X1);
    await fs.writeFile(path.join(packDir, 'texts', 'en_US.lang'), 'block.x=X\n');

    const store = await track(await ProjectStore.open(packDir));
    expect(store.workMode).toBe('bedrock');
    // 基岩项目不会补出 pack.mcmeta。
    expect(await pathExists(path.join(packDir, 'pack.mcmeta'))).toBe(false);
    const info = await store.sessionInfo();
    expect(info.workMode).toBe('bedrock');
    expect(path.resolve(info.workRoot)).toBe(path.resolve(packDir));
    expect(info.packMeta).toEqual({ pack: {} });
    const config = await readJson<{ workMode: string }>(
      path.join(packDir, '.linghue', 'project.json'),
    );
    expect(config.workMode).toBe('bedrock');
  });

  it('导入基岩 zip：保留 manifest / textures / texts / models / sounds / 图标', async () => {
    const dir = await tempDir();
    const zipPath = path.join(dir, 'BedrockPack.zip');
    await fs.writeFile(
      zipPath,
      packZip([
        {
          path: 'manifest.json',
          data: encoder.encode(JSON.stringify({ format_version: 2, header: { name: 'B' }, modules: [] })),
        },
        { path: 'textures/blocks/x.png', data: PNG_1X1 },
        { path: 'texts/en_US.lang', data: encoder.encode('block.x=X\n') },
        { path: 'models/entity/m.geo.json', data: encoder.encode('{}') },
        { path: 'sounds/block/x.ogg', data: new Uint8Array([1, 2]) },
        { path: 'pack_icon.png', data: PNG_1X1 },
      ]),
    );
    const store = await track(await importPack({ sourcePath: zipPath, kind: 'zip', destination: dir }));
    expect(store.workMode).toBe('bedrock');
    const paths = store.listFiles().map((file) => file.path);
    expect(paths).toContain('manifest.json');
    expect(paths).toContain('textures/blocks/x.png');
    expect(paths).toContain('texts/en_US.lang');
    expect(paths).toContain('models/entity/m.geo.json');
    expect(paths).toContain('sounds/block/x.ogg');
    expect(paths).toContain('pack_icon.png');
    expect(await pathExists(path.join(store.filePath, 'pack.mcmeta'))).toBe(false);
  });
});

describe('workMode — 基岩工作模式导出', () => {
  it('直接打包当前项目根，并拒绝导出 Java 包', async () => {
    const dir = await tempDir();
    const root = path.join(dir, 'bedrock-export');
    const store = await track(
      await ProjectStore.create(root, 'Bedrock Export', 46, { workMode: 'bedrock' }),
    );
    await store.writeFile('textures/blocks/export_me.png', PNG_1X1);
    await store.writeFile('texts/en_US.lang', new TextEncoder().encode('block.export=Export\n'));

    const outputPath = path.join(dir, 'bedrock-export.mcpack');
    const result = await runExport(
      store,
      { target: { edition: 'bedrock', version: '1.21.0' }, mode: 'full', outputPath },
      BUILTIN_VERSION_DATA,
    );
    expect(result.target.edition).toBe('bedrock');
    expect(result.dropped).toEqual([]);
    expect(result.skipped).toEqual([]);

    const zip = unpackZip(await fs.readFile(outputPath));
    expect(zip.has('manifest.json')).toBe(true);
    expect(zip.has('textures/blocks/export_me.png')).toBe(true);
    expect(zip.has('texts/en_US.lang')).toBe(true);
    expect(zip.has('pack_icon.png')).toBe(true);
    expect([...zip.keys()].some((entry) => entry.startsWith('.linghue'))).toBe(false);
    // manifest.json 内容就是项目根里的那份，没有重新转换。
    expect(strFromU8(zip.get('manifest.json')!)).toBe(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));

    // 校验与导出规则一致：基岩包可以直接导出，Java 目标被拒绝。
    const validation = await validateExport(
      store,
      [{ edition: 'bedrock', version: '1.21.0' }],
      'full',
      BUILTIN_VERSION_DATA,
    );
    expect(validation.canExport).toBe(true);
    expect(validation.counts.included).toBe(store.listFiles().length);
    const javaValidation = await validateExport(
      store,
      [{ edition: 'java', version: '1.21.4' }],
      'full',
      BUILTIN_VERSION_DATA,
    );
    expect(javaValidation.canExport).toBe(false);

    await expect(
      runExport(
        store,
        { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: path.join(dir, 'bad.zip') },
        BUILTIN_VERSION_DATA,
      ),
    ).rejects.toThrow(/基岩工作模式/);
  });
});
