import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8 } from 'fflate';
import type { WorkModeConversionFile } from '../src/shared/types';
import { ProjectStore } from '../src/main/services/projectStore';
import {
  conversionRecordPath,
  ensureWorkModeStore,
  ensureWorkModeWorkspace,
  fingerprintProject,
  mirrorRootFor,
  readConversionRecord,
  switchProjectWorkMode,
} from '../src/main/services/workMode';
import {
  materializeExportToFolder,
  runBatchExport,
  runExport,
  validateExport,
} from '../src/main/services/exportEngine';
import { hashFile } from '../src/main/utils/hash';
import { pathExists, walkFiles } from '../src/main/utils/fsx';
import { unpackZip } from '../src/main/utils/zip';
import { BUILTIN_VERSION_DATA } from '../src/shared/data/versions';

// 1×1 透明 PNG（含合法签名与 IHDR）。
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const encoder = new TextEncoder();
const tempDirs: string[] = [];
const stores: ProjectStore[] = [];

afterEach(async () => {
  while (stores.length > 0) await stores.pop()!.close();
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-workspace-'));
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

/** 根目录包文件快照（忽略 `.linghue`），用于验证「根目录绝不被改写」。 */
async function packHashes(root: string): Promise<Record<string, string>> {
  const files = (await walkFiles(root)).filter(
    (file) => file !== '.linghue' && !file.startsWith('.linghue/'),
  );
  const result: Record<string, string> = {};
  for (const file of files) {
    result[file] = await hashFile(path.join(root, ...file.split('/')));
  }
  return result;
}

function sortFiles(files: WorkModeConversionFile[]): WorkModeConversionFile[] {
  return [...files].sort((a, b) => {
    const sourceA = a.source ?? '';
    const sourceB = b.source ?? '';
    if (sourceA !== sourceB) return sourceA < sourceB ? -1 : 1;
    const targetA = a.target ?? '';
    const targetB = b.target ?? '';
    if (targetA !== targetB) return targetA < targetB ? -1 : 1;
    return a.action < b.action ? -1 : a.action > b.action ? 1 : 0;
  });
}

async function createJavaProject(
  dir: string,
  name = 'Java Pack',
): Promise<{ root: string; store: ProjectStore }> {
  const root = path.join(dir, name);
  const store = await track(await ProjectStore.create(root, 'Test Pack', 46));
  await store.writeFile('assets/minecraft/textures/block/demo_block.png', PNG_1X1);
  await store.writeFile(
    'assets/minecraft/models/block/demo_block.json',
    encoder.encode(JSON.stringify({ parent: 'block/cube_all' })),
  );
  await store.writeFile(
    'assets/minecraft/lang/en_us.json',
    encoder.encode(JSON.stringify({ 'block.demo_block': 'Demo Block' })),
  );
  return { root, store };
}

async function createBedrockProject(
  dir: string,
  name = 'Bedrock Pack',
): Promise<{ root: string; store: ProjectStore }> {
  const root = path.join(dir, name);
  const store = await track(
    await ProjectStore.create(root, 'Bedrock Pack', 46, {
      workMode: 'bedrock',
      description: '基岩测试包',
    }),
  );
  await store.writeFile('textures/blocks/stone_demo.png', PNG_1X1);
  await store.writeFile('textures/items/gem.png', PNG_1X1);
  await store.writeFile('texts/en_US.lang', encoder.encode('item.demo.gem=Gem\n'));
  await store.writeFile(
    'models/entity/demo.geo.json',
    encoder.encode(JSON.stringify({ format_version: '1.12.0' })),
  );
  await store.writeFile(
    'textures/terrain_texture.json',
    encoder.encode(JSON.stringify({ texture_data: {} })),
  );
  return { root, store };
}

describe('workMode 工作目录 — 打开 / 新建时登记', () => {
  it('新建 Java 项目：只生成基岩工作目录 + project.json + pending 记录，不转换内容', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const before = await packHashes(root);

    const info = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    const workspace = mirrorRootFor(root, 'bedrock');

    expect(info.target).toBe('bedrock');
    expect(path.resolve(info.path)).toBe(path.resolve(workspace));
    expect(info.created).toBe(true);
    expect(info.hasContent).toBe(false);
    expect(info.record.status).toBe('pending');
    expect(info.record.sourceMode).toBe('java');
    expect(info.record.targetMode).toBe('bedrock');
    expect(info.record.sourceRoot).toBe(path.resolve(root));
    expect(info.record.targetRoot).toBe(path.resolve(workspace));
    expect(info.record.sourceFingerprint).toBe(await fingerprintProject(store));
    expect(info.record.fileCount).toBe(0);
    expect(info.record.bytes).toBe(0);
    expect(info.record.files).toEqual([]);

    // project.json：workMode = target、modePairPath = 原项目、activePath = null。
    const config = await readJson<{
      workMode: string;
      modePairPath: string;
      name: string;
      uiState: { activePath: string | null };
    }>(path.join(workspace, '.linghue', 'project.json'));
    expect(config.workMode).toBe('bedrock');
    expect(path.resolve(config.modePairPath)).toBe(path.resolve(root));
    expect(config.name).toBe('Test Pack');
    expect(config.uiState.activePath).toBeNull();

    // 转换记录紧凑写盘。
    const rawRecord = await fs.readFile(conversionRecordPath(workspace), 'utf8');
    expect(rawRecord).not.toContain('\n');
    expect(JSON.parse(rawRecord).status).toBe('pending');
    expect(await readConversionRecord(workspace)).toMatchObject({ status: 'pending' });

    // 还没有 manifest.json / textures：首次切换时才转换。
    expect(await pathExists(path.join(workspace, 'manifest.json'))).toBe(false);
    expect(await pathExists(path.join(workspace, 'textures'))).toBe(false);
    // 根目录包文件完全不变。
    expect(await packHashes(root)).toEqual(before);
  });

  it('pending 记录会随源项目刷新指纹，但保持 pending（不提前转换）', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const first = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(first.record.status).toBe('pending');

    await store.writeFile('assets/minecraft/textures/block/later.png', PNG_1X1);
    const second = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(second.record.status).toBe('pending');
    expect(second.record.sourceFingerprint).toBe(await fingerprintProject(store));
    expect(second.record.sourceFingerprint).not.toBe(first.record.sourceFingerprint);
    expect(await pathExists(path.join(mirrorRootFor(root, 'bedrock'), 'manifest.json'))).toBe(false);
  });

  it('转换记录损坏时按无记录处理', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const info = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    const recordPath = conversionRecordPath(info.path);
    await fs.writeFile(recordPath, '{"version":2,"status":"complete"}');
    expect(await readConversionRecord(info.path)).toBeNull();

    const again = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(again.record.status).toBe('pending');
    expect(await pathExists(path.join(mirrorRootFor(root, 'bedrock'), 'manifest.json'))).toBe(false);
  });
});

describe('workMode 工作目录 — 首次转换与复用', () => {
  it('首次切换到基岩：转换内容、写 complete 记录、根目录不变', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const before = await packHashes(root);
    await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);

    const result = await switchProjectWorkMode(
      store,
      'bedrock',
      'assets/minecraft/textures/block/demo_block.png',
      BUILTIN_VERSION_DATA,
    );
    await track(result.store);
    const workspace = mirrorRootFor(root, 'bedrock');

    expect(path.resolve(result.store.filePath)).toBe(path.resolve(workspace));
    expect(await pathExists(path.join(workspace, 'manifest.json'))).toBe(true);
    expect(await pathExists(path.join(workspace, 'textures', 'blocks', 'demo_block.png'))).toBe(true);
    const lang = await fs.readFile(path.join(workspace, 'texts', 'en_US.lang'), 'utf8');
    expect(lang).toContain('block.demo_block=Demo Block');
    expect(await pathExists(path.join(workspace, 'models'))).toBe(false);

    const record = await readConversionRecord(workspace);
    expect(record?.status).toBe('complete');
    expect(record?.legacy).toBeUndefined();
    expect(record?.fileCount).toBeGreaterThan(0);
    expect(record?.bytes).toBeGreaterThan(0);
    expect(record?.createdAt).toBeTruthy();
    expect(record?.updatedAt).toBeTruthy();

    const textureEntry = record!.files.find(
      (entry) => entry.source === 'assets/minecraft/textures/block/demo_block.png',
    );
    expect(textureEntry).toMatchObject({
      target: 'textures/blocks/demo_block.png',
      action: 'converted',
    });
    expect(
      record!.files.find((entry) => entry.source === null && entry.target === 'manifest.json')?.action,
    ).toBe('generated');
    // Java 模型没有基岩对应能力，转换记录里明确标为 dropped（D9）。
    const modelEntry = record!.files.find(
      (entry) => entry.source === 'assets/minecraft/models/block/demo_block.json',
    );
    expect(modelEntry?.action).toBe('dropped');
    expect(modelEntry?.target).toBeNull();
    // 记录顺序稳定。
    expect(record!.files).toEqual(sortFiles(record!.files));

    // 根目录包文件完全不变。
    expect(await packHashes(root)).toEqual(before);
  });

  it('切回 Java：根目录哈希完全不变，工作目录里的修改仍在', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const before = await packHashes(root);

    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);
    const editedPng = new Uint8Array([...PNG_1X1, 9, 9, 9]);
    await mirror.store.writeFile('textures/blocks/demo_block.png', editedPng);
    await mirror.store.writeFile('texts/en_US.lang', encoder.encode('block.demo_block=Edited\n'));

    const back = await switchProjectWorkMode(mirror.store, 'java', undefined, BUILTIN_VERSION_DATA);
    await track(back.store);

    expect(back.store.workMode).toBe('java');
    expect(path.resolve(back.store.filePath)).toBe(path.resolve(root));
    expect(await packHashes(root)).toEqual(before);
    expect(back.warnings.join('\n')).toContain('不会写回根目录');

    const workspace = mirrorRootFor(root, 'bedrock');
    expect(
      Buffer.from(
        await fs.readFile(path.join(workspace, 'textures', 'blocks', 'demo_block.png')),
      ).equals(Buffer.from(editedPng)),
    ).toBe(true);
    expect(await fs.readFile(path.join(workspace, 'texts', 'en_US.lang'), 'utf8')).toContain(
      'block.demo_block=Edited',
    );
    expect(
      await readJson<Record<string, string>>(
        path.join(root, 'assets', 'minecraft', 'lang', 'en_us.json'),
      ),
    ).toEqual({ 'block.demo_block': 'Demo Block' });
  });

  it('再次切到基岩：复用完整工作目录，不重新转换、不重写记录', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);

    const first = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(first.store);
    const editedPng = new Uint8Array([...PNG_1X1, 4, 2]);
    await first.store.writeFile('textures/blocks/demo_block.png', editedPng);
    const back = await switchProjectWorkMode(first.store, 'java', undefined, BUILTIN_VERSION_DATA);
    await track(back.store);

    const workspace = mirrorRootFor(root, 'bedrock');
    const rawBefore = await fs.readFile(conversionRecordPath(workspace), 'utf8');
    const recordBefore = await readConversionRecord(workspace);

    const second = await switchProjectWorkMode(back.store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(second.store);

    expect(path.resolve(second.store.filePath)).toBe(path.resolve(workspace));
    expect(second.warnings).toEqual([]);
    // 工作目录里的修改仍在，说明没有重新转换。
    expect(
      Buffer.from(
        await fs.readFile(path.join(workspace, 'textures', 'blocks', 'demo_block.png')),
      ).equals(Buffer.from(editedPng)),
    ).toBe(true);
    // 转换记录没有被重写。
    expect(await fs.readFile(conversionRecordPath(workspace), 'utf8')).toBe(rawBefore);
    expect((await readConversionRecord(workspace))?.updatedAt).toBe(recordBefore?.updatedAt);
  });

  it('源项目变化后再次切到基岩：仍复用工作目录并给出 stale warning', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);

    const first = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(first.store);
    const editedPng = new Uint8Array([...PNG_1X1, 6, 6]);
    await first.store.writeFile('textures/blocks/demo_block.png', editedPng);
    const back = await switchProjectWorkMode(first.store, 'java', undefined, BUILTIN_VERSION_DATA);
    await track(back.store);

    // 源项目在首次转换之后又改了内容。
    await back.store.writeFile('assets/minecraft/textures/block/added_later.png', PNG_1X1);
    const workspace = mirrorRootFor(root, 'bedrock');
    const recordBefore = await readConversionRecord(workspace);

    const second = await switchProjectWorkMode(back.store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(second.store);

    expect(path.resolve(second.store.filePath)).toBe(path.resolve(workspace));
    expect(second.warnings.join('\n')).toContain('源项目内容自上次转换后有变化');
    expect(second.warnings.join('\n')).toContain('未重新转换');
    // 没有重新转换：新文件没有进入工作目录，旧修改仍在。
    expect(
      await pathExists(path.join(workspace, 'textures', 'blocks', 'added_later.png')),
    ).toBe(false);
    expect(
      Buffer.from(
        await fs.readFile(path.join(workspace, 'textures', 'blocks', 'demo_block.png')),
      ).equals(Buffer.from(editedPng)),
    ).toBe(true);
    expect((await readConversionRecord(workspace))?.updatedAt).toBe(recordBefore?.updatedAt);
  });
});

describe('workMode 工作目录 — 旧目录迁移与基岩项目', () => {
  it('restores the previous workspace if the final rename fails and backs it up on retry', async () => {
    const dir = await tempDir();
    const { store } = await createJavaProject(dir);
    const workspace = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    const existing = path.join(workspace.path, 'manual-edit.txt');
    await fs.writeFile(existing, 'keep me');
    const rename = fs.rename;
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === workspace.path && path.basename(String(from)).startsWith('.linghue-convert-')) {
        throw new Error('simulated rename failure');
      }
      await rename(from, to);
    });
    try {
      await expect(ensureWorkModeStore(store, 'bedrock', BUILTIN_VERSION_DATA)).rejects.toThrow('simulated rename failure');
      expect(await fs.readFile(existing, 'utf8')).toBe('keep me');
    } finally {
      spy.mockRestore();
    }
    const converted = await ensureWorkModeStore(store, 'bedrock', BUILTIN_VERSION_DATA);
    await track(converted.store);
    const parent = path.dirname(workspace.path);
    const backup = (await fs.readdir(parent)).find((name) => name.startsWith('.linghue-backup-'));
    expect(backup).toBeDefined();
    expect(await fs.readFile(path.join(parent, backup!, 'bedrock', 'manual-edit.txt'), 'utf8')).toBe('keep me');
  });

  it('旧镜像目录（有内容、无记录）登记为 legacy complete 并直接复用', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const before = await packHashes(root);

    // 预先创建一个 0.6.0.1 风格的基岩镜像目录：有 project.json / 内容，没有 conversion.json。
    const workspace = mirrorRootFor(root, 'bedrock');
    const legacy = await track(
      await ProjectStore.create(workspace, 'Test Pack', 46, { workMode: 'bedrock' }),
    );
    await legacy.updateConfig({ modePairPath: path.resolve(root) });
    const legacyPng = new Uint8Array([...PNG_1X1, 3, 1, 4]);
    await legacy.writeFile('textures/blocks/legacy_keep.png', legacyPng);
    await legacy.writeFile('texts/en_US.lang', encoder.encode('legacy.keep=Keep\n'));
    expect(await pathExists(conversionRecordPath(workspace))).toBe(false);

    const info = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(info.target).toBe('bedrock');
    expect(info.hasContent).toBe(true);
    expect(info.record.status).toBe('complete');
    expect(info.record.legacy).toBe(true);
    expect(info.record.files).toEqual([]);
    expect(info.record.sourceFingerprint).toBe(await fingerprintProject(store));
    expect(info.record.fileCount).toBeGreaterThan(0);
    expect(info.record.bytes).toBeGreaterThan(0);
    expect(info.record.warnings.join('\n')).toContain('旧工作目录没有转换记录');

    const rawBefore = await fs.readFile(conversionRecordPath(workspace), 'utf8');
    const result = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(result.store);

    // 直接复用：内容一字节都没被覆盖，记录也没被重写。
    expect(path.resolve(result.store.filePath)).toBe(path.resolve(workspace));
    expect(
      Buffer.from(
        await fs.readFile(path.join(workspace, 'textures', 'blocks', 'legacy_keep.png')),
      ).equals(Buffer.from(legacyPng)),
    ).toBe(true);
    expect(await fs.readFile(path.join(workspace, 'texts', 'en_US.lang'), 'utf8')).toContain(
      'legacy.keep=Keep',
    );
    expect(await fs.readFile(conversionRecordPath(workspace), 'utf8')).toBe(rawBefore);
    // 根目录也没被改写。
    expect(await packHashes(root)).toEqual(before);
  });

  it('基岩项目 → Java 工作目录：pending、转换、complete，根目录 manifest 不变', async () => {
    const dir = await tempDir();
    const { root, store } = await createBedrockProject(dir);
    const before = await packHashes(root);
    const manifestBefore = await fs.readFile(path.join(root, 'manifest.json'), 'utf8');

    const info = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(info.target).toBe('java');
    expect(info.record.status).toBe('pending');
    expect(await pathExists(path.join(info.path, 'pack.mcmeta'))).toBe(false);
    expect(await pathExists(path.join(info.path, 'assets'))).toBe(false);

    const result = await switchProjectWorkMode(
      store,
      'java',
      'textures/blocks/stone_demo.png',
      BUILTIN_VERSION_DATA,
    );
    await track(result.store);
    const workspace = mirrorRootFor(root, 'java');

    expect(path.resolve(result.store.filePath)).toBe(path.resolve(workspace));
    expect(await pathExists(path.join(workspace, 'pack.mcmeta'))).toBe(true);
    expect(
      await pathExists(
        path.join(workspace, 'assets', 'minecraft', 'textures', 'block', 'stone_demo.png'),
      ),
    ).toBe(true);
    expect(
      await pathExists(path.join(workspace, 'assets', 'minecraft', 'textures', 'item', 'gem.png')),
    ).toBe(true);
    expect(
      await pathExists(path.join(workspace, 'assets', 'minecraft', 'lang', 'en_us.json')),
    ).toBe(true);
    expect(await pathExists(path.join(workspace, 'models'))).toBe(false);
    expect(await pathExists(path.join(workspace, 'textures', 'terrain_texture.json'))).toBe(false);

    const record = await readConversionRecord(workspace);
    expect(record?.status).toBe('complete');
    expect(record?.sourceMode).toBe('bedrock');
    expect(record?.targetMode).toBe('java');
    expect(
      record!.files.find((entry) => entry.source === null && entry.target === 'pack.mcmeta')?.action,
    ).toBe('generated');
    expect(
      record!.files.find((entry) => entry.source === 'models/entity/demo.geo.json')?.action,
    ).toBe('skipped');
    expect(record!.files).toEqual(sortFiles(record!.files));
    const writtenTargets = record!.files.filter((entry) => entry.target !== null);
    expect(new Set(writtenTargets.map((entry) => entry.target!.toLowerCase())).size).toBe(
      writtenTargets.length,
    );
    let actualBytes = 0;
    for (const entry of writtenTargets) {
      const stat = await fs.stat(path.join(workspace, ...entry.target!.split('/')));
      actualBytes += stat.size;
    }
    expect(record!.fileCount).toBe(writtenTargets.length);
    expect(record!.bytes).toBe(actualBytes);

    // 根目录 manifest 及所有包文件不变。
    expect(await packHashes(root)).toEqual(before);
    expect(await fs.readFile(path.join(root, 'manifest.json'), 'utf8')).toBe(manifestBefore);
  });
});

describe('workMode 工作目录 — 导出复用', () => {
  it('ensureWorkModeStore 返回已有基岩工作目录，runExport 直接打包编辑后的内容', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);

    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);
    const editedPng = new Uint8Array([...PNG_1X1, 8, 8, 8, 8]);
    await mirror.store.writeFile('textures/blocks/demo_block.png', editedPng);
    const back = await switchProjectWorkMode(mirror.store, 'java', undefined, BUILTIN_VERSION_DATA);
    await track(back.store);

    const workspace = mirrorRootFor(root, 'bedrock');
    const recordBefore = await readConversionRecord(workspace);
    const resolved = await ensureWorkModeStore(back.store, 'bedrock', BUILTIN_VERSION_DATA);
    await track(resolved.store);

    expect(path.resolve(resolved.store.filePath)).toBe(path.resolve(workspace));
    expect(resolved.reused).toBe(true);
    expect(resolved.created).toBe(false);
    expect((await readConversionRecord(workspace))?.updatedAt).toBe(recordBefore?.updatedAt);

    const outputPath = path.join(dir, 'reused-bedrock.mcpack');
    await runExport(
      resolved.store,
      { target: { edition: 'bedrock', version: '1.21.0' }, mode: 'full', outputPath },
      BUILTIN_VERSION_DATA,
    );
    const archive = unpackZip(await fs.readFile(outputPath));
    expect(archive.has('manifest.json')).toBe(true);
    expect(
      Buffer.from(archive.get('textures/blocks/demo_block.png')!).equals(Buffer.from(editedPng)),
    ).toBe(true);
    // 没有写回根目录。
    expect(
      Buffer.from(
        await fs.readFile(
          path.join(root, 'assets', 'minecraft', 'textures', 'block', 'demo_block.png'),
        ),
      ).equals(Buffer.from(PNG_1X1)),
    ).toBe(true);
  });

  it('validateExport / runBatchExport 通过 resolveStore 使用目标模式工作目录', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);
    const editedPng = new Uint8Array([...PNG_1X1, 1, 2, 3]);
    await mirror.store.writeFile('textures/blocks/demo_block.png', editedPng);

    const resolver = (target: { edition: 'java' | 'bedrock' }) =>
      target.edition === 'bedrock' ? mirror.store : store;

    const validation = await validateExport(
      store,
      [
        { edition: 'java', version: '1.21.4' },
        { edition: 'bedrock', version: '1.21.0' },
      ],
      'full',
      BUILTIN_VERSION_DATA,
      undefined,
      resolver,
    );
    expect(validation.canExport).toBe(true);
    // full 模式下 Java 计划全部入选；基岩工作目录按直接打包统计。
    expect(validation.counts.included).toBe(validation.counts.total);
    expect(validation.counts.included).toBeGreaterThanOrEqual(mirror.store.listFiles().length);

    const outputDir = path.join(dir, 'batch-resolved');
    const batch = await runBatchExport(
      store,
      {
        targets: [
          { edition: 'java', version: '1.21.4' },
          { edition: 'bedrock', version: '1.21.0' },
        ],
        mode: 'full',
        outputDir,
        namePrefix: '复用',
      },
      BUILTIN_VERSION_DATA,
      undefined,
      undefined,
      resolver,
    );
    expect(batch.failures).toEqual([]);
    const bedrockResult = batch.results.find((result) => result.target.edition === 'bedrock');
    expect(bedrockResult).toBeTruthy();
    expect(path.basename(bedrockResult!.outputPath)).toBe('复用-v1.0-bedrock-1.21.0.mcpack');
    const archive = unpackZip(await fs.readFile(bedrockResult!.outputPath));
    expect(
      Buffer.from(archive.get('textures/blocks/demo_block.png')!).equals(Buffer.from(editedPng)),
    ).toBe(true);
    // 根目录包文件没有被工作目录覆盖。
    expect(
      Buffer.from(
        await fs.readFile(
          path.join(root, 'assets', 'minecraft', 'textures', 'block', 'demo_block.png'),
        ),
      ).equals(Buffer.from(PNG_1X1)),
    ).toBe(true);
  });

  it('项目移动/复制后，工作目录配置与记录里的绝对路径自动修复', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);

    const movedRoot = path.join(dir, 'moved-pack');
    await fs.cp(root, movedRoot, { recursive: true });
    // 副本里的工作目录配置和记录仍指向旧根目录（模拟整体移动/复制）。
    const moved = await track(await ProjectStore.open(movedRoot));
    const workspace = mirrorRootFor(movedRoot, 'bedrock');
    const info = await ensureWorkModeWorkspace(moved, BUILTIN_VERSION_DATA);

    expect(info.record.status).toBe('complete');
    const config = await readJson<{ workMode: string; modePairPath: string }>(
      path.join(workspace, '.linghue', 'project.json'),
    );
    expect(config.workMode).toBe('bedrock');
    expect(path.resolve(config.modePairPath)).toBe(path.resolve(movedRoot));
    const record = await readConversionRecord(workspace);
    expect(record?.sourceRoot).toBe(path.resolve(movedRoot));
    expect(record?.targetRoot).toBe(path.resolve(workspace));

    // 从副本的工作目录切回时，必须打开副本根目录，而不是旧位置。
    const movedMirror = await track(await ProjectStore.open(workspace));
    const back = await switchProjectWorkMode(
      movedMirror,
      'java',
      undefined,
      BUILTIN_VERSION_DATA,
    );
    await track(back.store);
    expect(path.resolve(back.store.filePath)).toBe(path.resolve(movedRoot));
  });

  it('工作目录另存为后成为独立项目，不再指回原项目', async () => {
    const dir = await tempDir();
    const { store } = await createJavaProject(dir);
    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);

    const copyRoot = path.join(dir, 'bedrock-copy');
    await mirror.store.saveAs(copyRoot);
    expect(mirror.store.config.modePairPath).toBeUndefined();
    expect(await pathExists(path.join(copyRoot, '.linghue', 'work-modes'))).toBe(false);
    expect(await pathExists(path.join(copyRoot, '.linghue', 'conversion.json'))).toBe(false);
    const config = await readJson<{ workMode: string; modePairPath?: string }>(
      path.join(copyRoot, '.linghue', 'project.json'),
    );
    expect(config.workMode).toBe('bedrock');
    expect(config.modePairPath).toBeUndefined();

    // 打开副本时会在它自己下面创建 Java 工作目录，而不是把它当成原项目的工作目录。
    const copy = await track(await ProjectStore.open(copyRoot));
    const info = await ensureWorkModeWorkspace(copy, BUILTIN_VERSION_DATA);
    expect(info.target).toBe('java');
    expect(path.resolve(info.path)).toBe(path.resolve(copyRoot, '.linghue', 'work-modes', 'java'));
  });

  it('基岩工作目录导出时按本次目标版本生成 manifest，且不改写工作目录', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);
    const workspace = mirrorRootFor(root, 'bedrock');
    const manifestPath = path.join(workspace, 'manifest.json');
    const diskBefore = await fs.readFile(manifestPath, 'utf8');

    const outputPath = path.join(dir, 'bedrock-1.20.mcpack');
    const result = await runExport(
      mirror.store,
      { target: { edition: 'bedrock', version: '1.20.0' }, mode: 'full', outputPath },
      BUILTIN_VERSION_DATA,
    );
    expect(result.target).toEqual({ edition: 'bedrock', version: '1.20.0' });

    const archive = unpackZip(await fs.readFile(outputPath));
    const manifest = JSON.parse(strFromU8(archive.get('manifest.json')!)) as {
      header: { version: number[]; min_engine_version: number[] };
    };
    expect(manifest.header.version).toEqual([1, 20, 0]);
    expect(manifest.header.min_engine_version).toEqual([1, 20, 0]);
    // 只替换导出包里的 manifest，工作目录里的转换结果原样保留。
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(diskBefore);
  });

  it('工作目录 project.json 损坏时保留内容并只重建配置', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);
    const workspace = mirrorRootFor(root, 'bedrock');
    const manifestBefore = await fs.readFile(path.join(workspace, 'manifest.json'), 'utf8');
    await fs.writeFile(path.join(workspace, '.linghue', 'project.json'), '{broken', 'utf8');

    const info = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(info.record.status).toBe('complete');
    const config = await readJson<{ workMode: string; modePairPath: string }>(
      path.join(workspace, '.linghue', 'project.json'),
    );
    expect(config.workMode).toBe('bedrock');
    expect(path.resolve(config.modePairPath)).toBe(path.resolve(root));
    expect(await fs.readFile(path.join(workspace, 'manifest.json'), 'utf8')).toBe(manifestBefore);

    const reopened = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(reopened.store);
    expect(reopened.store.workMode).toBe('bedrock');
    expect(path.resolve(reopened.store.filePath)).toBe(path.resolve(workspace));
  });

  it('单独复制出来的工作目录不会再切回旧项目根', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const mirror = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(mirror.store);
    const workspace = mirrorRootFor(root, 'bedrock');
    const copiedRoot = path.join(dir, 'copied-bedrock');
    await fs.cp(workspace, copiedRoot, { recursive: true });
    const copied = await track(await ProjectStore.open(copiedRoot));
    expect(copied.config.modePairPath).toBeDefined();

    const result = await switchProjectWorkMode(
      copied,
      'java',
      undefined,
      BUILTIN_VERSION_DATA,
    );
    await track(result.store);
    expect(result.store.workMode).toBe('java');
    expect(path.resolve(result.store.filePath)).not.toBe(path.resolve(root));
    expect(path.resolve(result.store.filePath)).toBe(
      path.resolve(copiedRoot, '.linghue', 'work-modes', 'java'),
    );
    // 当前工作目录不再指回旧项目根。
    expect(copied.config.modePairPath).toBeUndefined();
  });

  it('没有目标模式标志文件的残留目录不会被登记为 legacy complete', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const workspace = mirrorRootFor(root, 'bedrock');
    await fs.mkdir(path.join(workspace, '.linghue'), { recursive: true });
    await fs.writeFile(
      path.join(workspace, '.linghue', 'project.json'),
      JSON.stringify({ workMode: 'bedrock', modePairPath: path.resolve(root) }),
    );
    await fs.writeFile(path.join(workspace, 'junk.txt'), 'partial', 'utf8');

    const info = await ensureWorkModeWorkspace(store, BUILTIN_VERSION_DATA);
    expect(info.record.status).toBe('pending');
    expect(info.record.legacy).toBeUndefined();

    const result = await switchProjectWorkMode(store, 'bedrock', undefined, BUILTIN_VERSION_DATA);
    await track(result.store);
    expect(await pathExists(path.join(workspace, 'manifest.json'))).toBe(true);
    expect(await pathExists(path.join(workspace, 'junk.txt'))).toBe(false);
    expect((await readConversionRecord(workspace))?.status).toBe('complete');
  });

  it('materializeExportToFolder 返回的 files / bytes 与实际写入一致', async () => {
    const dir = await tempDir();
    const { root, store } = await createJavaProject(dir);
    const outDir = path.join(dir, 'materialized');

    const result = await materializeExportToFolder(
      store,
      { edition: 'bedrock', version: '1.21.0' },
      BUILTIN_VERSION_DATA,
      outDir,
    );

    const written = result.files.filter((file) => file.target !== null);
    expect(written).toHaveLength(result.fileCount);
    expect(new Set(written.map((file) => file.target!.toLowerCase())).size).toBe(written.length);
    expect(result.files).toEqual(sortFiles(result.files));

    let bytes = 0;
    for (const file of written) {
      const stats = await fs.stat(path.join(outDir, ...file.target!.split('/')));
      bytes += stats.size;
    }
    expect(bytes).toBe(result.bytes);

    expect(result.files.find((file) => file.target === 'manifest.json')?.action).toBe('generated');
    expect(
      result.files.find((file) => file.source === 'assets/minecraft/textures/block/demo_block.png'),
    ).toMatchObject({ target: 'textures/blocks/demo_block.png', action: 'converted' });
    expect(
      result.files.find((file) => file.source === 'assets/minecraft/models/block/demo_block.json'),
    ).toMatchObject({ action: 'dropped' });
    // 根目录没有因为 materialize 被改写。
    expect(await pathExists(path.join(root, 'manifest.json'))).toBe(false);
    expect(strFromU8(await fs.readFile(path.join(outDir, 'manifest.json')))).toContain('format_version');
  });
});
