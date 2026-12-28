import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packZip, unpackZip } from '@main/utils/zip';
import type { ZipEntry } from '@main/utils/zip';
import { exportPlayerPack } from '@main/services/playerExport';
import { PlayerWorkspaceService } from '@main/services/playerWorkspace';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';
import type { PlayerExportProgress, PlayerExportRequest, PlayerPackInfo } from '@shared/player';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-player-export-'));
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

const encoder = new TextEncoder();

const STONE_A = new Uint8Array([0x41, 0x01, 0x02, 0x03]);
const SHARED_A = new Uint8Array([0x53, 0x0a, 0x0b]);
const DIRT_A = new Uint8Array([0x44, 0x0c]);
const STONE_B = new Uint8Array([0x42, 0x11, 0x12, 0x13]);
const SWORD_B = new Uint8Array([0x57, 0x14, 0x15]);

function jsonEntry(entryPath: string, value: unknown): ZipEntry {
  return { path: entryPath, data: encoder.encode(JSON.stringify(value)) };
}

function metaEntry(packFormat: number, description: string): ZipEntry {
  return jsonEntry('pack.mcmeta', { pack: { pack_format: packFormat, description } });
}

function packAEntries(): ZipEntry[] {
  return [
    metaEntry(46, 'Pack A'),
    { path: 'assets/minecraft/textures/block/stone.png', data: STONE_A },
    { path: 'assets/minecraft/textures/block/shared.png', data: SHARED_A },
    { path: 'assets/minecraft/textures/block/dirt.png', data: DIRT_A },
    jsonEntry('assets/minecraft/blockstates/stone.json', {
      variants: { '': { model: 'minecraft:block/stone' } },
    }),
    jsonEntry('assets/minecraft/models/block/stone.json', {
      parent: 'minecraft:block/cube_all',
      textures: { all: 'block/shared' },
    }),
  ];
}

function packBEntries(): ZipEntry[] {
  return [
    metaEntry(15, 'Pack B'),
    { path: 'assets/minecraft/textures/block/stone.png', data: STONE_B },
    { path: 'assets/minecraft/textures/item/diamond_sword.png', data: SWORD_B },
    jsonEntry('assets/minecraft/models/item/diamond_sword.json', {
      parent: 'minecraft:item/generated',
      textures: { layer0: 'minecraft:item/diamond_sword' },
    }),
    jsonEntry('assets/minecraft/items/diamond_sword.json', {
      model: { type: 'minecraft:model', model: 'minecraft:item/diamond_sword' },
    }),
  ];
}

async function writePackFiles(root: string, entries: readonly ZipEntry[]): Promise<void> {
  for (const entry of entries) {
    const target = path.join(root, ...entry.path.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, entry.data);
  }
}

interface Fixtures {
  zipA: string;
  folderB: string;
}

async function createFixtures(): Promise<Fixtures> {
  const sources = path.join(tempRoot, 'sources');
  await fs.mkdir(sources, { recursive: true });
  const folderB = path.join(sources, 'PackB');
  await writePackFiles(folderB, packBEntries());
  const zipA = path.join(sources, 'PackA.zip');
  await fs.writeFile(zipA, packZip(packAEntries()));
  return { zipA, folderB };
}

interface SelectedWorkspace {
  service: PlayerWorkspaceService;
  packA: PlayerPackInfo;
  packB: PlayerPackInfo;
}

async function setup(select: boolean): Promise<SelectedWorkspace> {
  const fixtures = await createFixtures();
  const service = new PlayerWorkspaceService(path.join(tempRoot, 'workspace'));
  const imported = await service.importPacks({ sourcePaths: [fixtures.zipA, fixtures.folderB] });
  const packA = imported.state.packs[0];
  const packB = imported.state.packs[1];
  if (!packA || !packB) throw new Error('测试材质包导入失败');
  if (select) {
    await service.setSelections({
      'minecraft:block:stone': packA.id,
      'minecraft:item:diamond_sword': packB.id,
    });
  }
  return { service, packA, packB };
}

async function createOutputDir(name: string): Promise<string> {
  const dir = path.join(tempRoot, 'out', name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

interface ParsedMeta {
  pack: Record<string, unknown>;
  [key: string]: unknown;
}

function readMeta(files: Map<string, Uint8Array>): ParsedMeta {
  const data = files.get('pack.mcmeta');
  if (!data) throw new Error('导出的 ZIP 中没有 pack.mcmeta');
  return JSON.parse(Buffer.from(data).toString('utf8')) as ParsedMeta;
}

function centralDirectoryNames(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = -1;
  for (let offset = data.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new Error('ZIP 缺少结束记录');
  const total = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const names: string[] = [];
  for (let index = 0; index < total; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    names.push(Buffer.from(data.subarray(cursor + 46, cursor + 46 + nameLength)).toString('utf8'));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

describe('exportPlayerPack full flow', () => {
  it('exports the selected mix with the fallback name, legacy range, and dependency closure', async () => {
    const { service, packA, packB } = await setup(true);
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(defaults.canExport).toBe(true);
    expect(defaults.versions).toEqual(['1.20.1', '1.21.4']);
    const outputDir = await createOutputDir('full');
    const result = await exportPlayerPack(
      service,
      { versions: defaults.versions, outputDir },
      BUILTIN_VERSION_DATA,
    );

    expect(result.packName).toBe('PackA+PackB');
    expect(result.zipFileName).toBe('PackA+PackB.zip');
    expect(result.outputPath).toBe(path.join(outputDir, 'PackA+PackB.zip'));
    expect(result.zipFileName).not.toContain('1.20.1');
    expect(result.zipFileName).not.toContain('1.21.4');
    const stat = await fs.stat(result.outputPath);
    expect(stat.isFile()).toBe(true);
    expect(stat.size).toBe(result.bytes);
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.versions).toEqual(['1.20.1', '1.21.4']);
    expect(result.fileCount).toBe(8);
    expect(result.packs).toEqual([
      { packId: packA.id, packName: 'PackA', fileCount: 4 },
      { packId: packB.id, packName: 'PackB', fileCount: 3 },
    ]);

    const archive = new Uint8Array(await fs.readFile(result.outputPath));
    expect(archive.byteLength).toBe(result.bytes);
    const expectedPaths = [
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/items/diamond_sword.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/models/item/diamond_sword.json',
      'assets/minecraft/textures/block/shared.png',
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/textures/item/diamond_sword.png',
      'pack.mcmeta',
    ];
    const names = centralDirectoryNames(archive);
    expect(names).toHaveLength(result.fileCount);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(expectedPaths);
    const files = unpackZip(archive);
    expect([...files.keys()].sort()).toEqual(expectedPaths);

    expect(Array.from(files.get('assets/minecraft/textures/block/stone.png')!)).toEqual(Array.from(STONE_A));
    expect(Array.from(files.get('assets/minecraft/textures/block/shared.png')!)).toEqual(Array.from(SHARED_A));
    expect(Array.from(files.get('assets/minecraft/textures/item/diamond_sword.png')!)).toEqual(Array.from(SWORD_B));
    expect(files.has('assets/minecraft/textures/block/dirt.png')).toBe(false);
    expect(files.has('assets/minecraft/textures/block/stone.png.mcmeta')).toBe(false);
    expect(files.has('pack.png')).toBe(false);

    const rawMeta = Buffer.from(files.get('pack.mcmeta')!).toString('utf8');
    expect(rawMeta).not.toContain('game_version');
    expect(rawMeta).not.toContain('"version"');
    const meta = readMeta(files);
    expect(meta).toEqual({
      pack: { description: 'PackA+PackB', pack_format: 15, supported_formats: [15, 46] },
    });
    expect(Object.keys(meta)).toEqual(['pack']);
    expect(Object.keys(meta.pack).sort()).toEqual(['description', 'pack_format', 'supported_formats']);
    expect(meta.pack).not.toHaveProperty('version');
    expect(meta.pack).not.toHaveProperty('game_version');
    expect(result.packMeta).toEqual(meta);
  });

  it('accepts a custom name ending in .zip and writes only modern format bounds', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('custom');
    const result = await exportPlayerPack(
      service,
      { name: '我的混搭.zip', versions: ['1.21.9'], outputDir },
      BUILTIN_VERSION_DATA,
    );
    expect(result.packName).toBe('我的混搭');
    expect(result.zipFileName).toBe('我的混搭.zip');
    expect(result.outputPath).toBe(path.join(outputDir, '我的混搭.zip'));
    expect(result.versions).toEqual(['1.21.9']);

    const meta = readMeta(unpackZip(new Uint8Array(await fs.readFile(result.outputPath))));
    expect(meta).toEqual({ pack: { description: '我的混搭', min_format: 69, max_format: 69 } });
    expect(Object.keys(meta)).toEqual(['pack']);
    expect(Object.keys(meta.pack).sort()).toEqual(['description', 'max_format', 'min_format']);
    expect(meta.pack).not.toHaveProperty('pack_format');
    expect(meta.pack).not.toHaveProperty('version');
    expect(meta.pack).not.toHaveProperty('game_version');
    expect(result.packMeta).toEqual(meta);
  });

  it('sorts requested versions and writes the compatibility range for reversed order', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('reversed');
    const result = await exportPlayerPack(
      service,
      { versions: ['1.21.4', '1.20.1'], outputDir },
      BUILTIN_VERSION_DATA,
    );
    expect(result.versions).toEqual(['1.20.1', '1.21.4']);
    const meta = readMeta(unpackZip(new Uint8Array(await fs.readFile(result.outputPath))));
    expect(meta).toEqual({
      pack: { description: 'PackA+PackB', pack_format: 15, supported_formats: [15, 46] },
    });
  });

  it('deduplicates repeated version ids', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('duplicates');
    const result = await exportPlayerPack(
      service,
      { versions: ['1.20.1', '1.20.1', '1.21.4', '1.20.1'], outputDir },
      BUILTIN_VERSION_DATA,
    );
    expect(result.versions).toEqual(['1.20.1', '1.21.4']);
    const meta = readMeta(unpackZip(new Uint8Array(await fs.readFile(result.outputPath))));
    expect(meta).toEqual({
      pack: { description: 'PackA+PackB', pack_format: 15, supported_formats: [15, 46] },
    });
  });

  it('exports every file of a selected custom-model block group', async () => {
    const folder = path.join(tempRoot, 'sources', 'BeetPack');
    await writePackFiles(folder, [
      metaEntry(15, 'Beet Pack'),
      jsonEntry('assets/minecraft/blockstates/beetroots.json', {
        variants: { 'age=0': { model: 'minecraft:block/beetroots_stage0' } },
      }),
      jsonEntry('assets/minecraft/models/block/beetroots_stage0.json', {
        parent: 'minecraft:block/crop',
        textures: { crop: 'block/beetroots_stage0' },
      }),
      jsonEntry('assets/minecraft/models/block/crop.json', {
        textures: { crop: 'block/beetroots_stage0' },
      }),
      { path: 'assets/minecraft/textures/block/beetroots_stage0.png', data: new Uint8Array([9, 8, 7]) },
      {
        path: 'assets/minecraft/textures/block/beetroots_stage0.png.mcmeta',
        data: encoder.encode(JSON.stringify({ animation: { frametime: 10 } })),
      },
      { path: 'assets/minecraft/textures/block/uncrafted.png', data: new Uint8Array([1]) },
    ]);
    const service = new PlayerWorkspaceService(path.join(tempRoot, 'workspace-custom-block'));
    const imported = await service.importPacks({ sourcePaths: [folder] });
    const pack = imported.state.packs[0]!;
    const catalog = await service.catalog();
    const group = catalog.groups.find((item) => item.group === 'minecraft:block:beetroots')!;
    expect(group.kind).toBe('block');
    expect(group.candidates.map((candidate) => candidate.packId)).toEqual([pack.id]);
    expect(catalog.groups.some((item) => item.group === 'minecraft:block:beetroots_stage0')).toBe(
      false,
    );
    await service.setSelections({ 'minecraft:block:beetroots': pack.id });
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(defaults.versions).toEqual(['1.20.1']);
    const outputDir = await createOutputDir('custom-block');
    const result = await exportPlayerPack(
      service,
      { versions: defaults.versions, outputDir },
      BUILTIN_VERSION_DATA,
    );
    expect(result.packName).toBe('BeetPack');
    expect(result.fileCount).toBe(6);
    const files = unpackZip(new Uint8Array(await fs.readFile(result.outputPath)));
    expect([...files.keys()].sort()).toEqual([
      'assets/minecraft/blockstates/beetroots.json',
      'assets/minecraft/models/block/beetroots_stage0.json',
      'assets/minecraft/models/block/crop.json',
      'assets/minecraft/textures/block/beetroots_stage0.png',
      'assets/minecraft/textures/block/beetroots_stage0.png.mcmeta',
      'pack.mcmeta',
    ]);
    expect(files.has('assets/minecraft/textures/block/uncrafted.png')).toBe(false);
  });

  it('exports the model, its parts and textures of a selected entity group', async () => {
    const folder = path.join(tempRoot, 'sources', 'PigPack');
    await writePackFiles(folder, [
      metaEntry(15, 'Pig Pack'),
      jsonEntry('assets/minecraft/optifine/cem/pig.jem', {
        models: [{ model: 'pig_body.jpm' }],
      }),
      {
        path: 'assets/minecraft/optifine/cem/pig_body.jpm',
        data: encoder.encode(JSON.stringify({ textureSize: [64, 32], boxes: [] })),
      },
      { path: 'assets/minecraft/textures/entity/pig/pig.png', data: new Uint8Array([1, 2, 3]) },
      {
        path: 'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
        data: encoder.encode(JSON.stringify({ animation: { frametime: 10 } })),
      },
      { path: 'assets/minecraft/textures/entity/pig/pig_saddle.png', data: new Uint8Array([4]) },
      { path: 'assets/minecraft/textures/entity/piglin/piglin.png', data: new Uint8Array([5]) },
    ]);
    const service = new PlayerWorkspaceService(path.join(tempRoot, 'workspace-entity-group'));
    const imported = await service.importPacks({ sourcePaths: [folder] });
    const pack = imported.state.packs[0]!;
    const catalog = await service.catalog();
    const groupKey = 'minecraft:assets/minecraft/textures/entity/pig:pig';
    const pig = catalog.groups.find((item) => item.group === groupKey)!;
    expect(pig.kind).toBe('entity');
    expect(pig.id).toBe('minecraft:pig');
    expect(pig.candidates.find((candidate) => candidate.packId === pack.id)!.files.map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/entity/pig/pig.png',
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/optifine/cem/pig_body.jpm',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
    ]);
    expect(catalog.groups.some((item) => item.group.includes('/optifine/cem:'))).toBe(false);
    const saddle = catalog.groups.find(
      (item) => item.group === 'minecraft:assets/minecraft/textures/entity/pig:pig_saddle',
    );
    expect(saddle?.kind).toBe('entity');

    await service.setSelections({ [groupKey]: pack.id });
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(defaults.versions).toEqual(['1.20.1']);
    const outputDir = await createOutputDir('entity-group');
    const result = await exportPlayerPack(
      service,
      { versions: defaults.versions, outputDir },
      BUILTIN_VERSION_DATA,
    );
    expect(result.fileCount).toBe(5);
    const files = unpackZip(new Uint8Array(await fs.readFile(result.outputPath)));
    expect([...files.keys()].sort()).toEqual([
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/optifine/cem/pig_body.jpm',
      'assets/minecraft/textures/entity/pig/pig.png',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
      'pack.mcmeta',
    ]);
  });

  it('exports extra same-block variants and excludes other block identities', async () => {
    const folder = path.join(tempRoot, 'sources', 'RandomPack');
    await writePackFiles(folder, [
      metaEntry(15, 'Random Pack'),
      jsonEntry('assets/minecraft/blockstates/stone.json', {
        variants: {
          '': [
            { model: 'minecraft:block/stone_a', weight: 1 },
            { model: 'minecraft:block/stone_b', weight: 1 },
          ],
        },
      }),
      jsonEntry('assets/minecraft/models/block/stone_a.json', {
        parent: 'minecraft:block/cube_all',
        textures: { all: 'minecraft:block/stone_a' },
      }),
      jsonEntry('assets/minecraft/models/block/stone_b.json', {
        parent: 'minecraft:block/cube_all',
        textures: { all: 'minecraft:block/stone_b' },
      }),
      { path: 'assets/minecraft/textures/block/stone_a.png', data: new Uint8Array([1]) },
      { path: 'assets/minecraft/textures/block/stone_b.png', data: new Uint8Array([2]) },
      { path: 'assets/minecraft/textures/block/stone_double.png', data: new Uint8Array([3]) },
      { path: 'assets/minecraft/textures/block/stone_double1.png', data: new Uint8Array([4]) },
      {
        path: 'assets/minecraft/textures/block/stone_double1.png.mcmeta',
        data: encoder.encode('{}'),
      },
      jsonEntry('assets/minecraft/blockstates/stone_bricks.json', {
        variants: { '': { model: 'minecraft:block/stone_bricks' } },
      }),
      jsonEntry('assets/minecraft/models/block/stone_bricks.json', {
        parent: 'minecraft:block/cube_all',
        textures: { all: 'minecraft:block/stone_bricks' },
      }),
      {
        path: 'assets/minecraft/textures/block/stone_bricks.png',
        data: new Uint8Array([5]),
      },
      { path: 'assets/minecraft/textures/block/uncrafted.png', data: new Uint8Array([6]) },
    ]);
    const service = new PlayerWorkspaceService(path.join(tempRoot, 'workspace-random-related'));
    const imported = await service.importPacks({ sourcePaths: [folder] });
    const pack = imported.state.packs[0]!;
    await service.setSelections({ 'minecraft:block:stone': pack.id });
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    const plan = await service.exportSelectionPlan();
    const item = plan.items.find((entry) => entry.group === 'minecraft:block:stone')!;
    expect(item.fileCount).toBe(plan.files.length);
    const outputDir = await createOutputDir('random-related');
    const result = await exportPlayerPack(
      service,
      { versions: defaults.versions, outputDir },
      BUILTIN_VERSION_DATA,
    );
    expect(result.fileCount).toBe(plan.files.length + 1);
    const files = unpackZip(new Uint8Array(await fs.readFile(result.outputPath)));
    for (const expected of [
      'assets/minecraft/models/block/stone_a.json',
      'assets/minecraft/models/block/stone_b.json',
      'assets/minecraft/textures/block/stone_double.png',
      'assets/minecraft/textures/block/stone_double1.png',
      'assets/minecraft/textures/block/stone_double1.png.mcmeta',
    ]) {
      expect(files.has(expected)).toBe(true);
    }
    for (const excluded of [
      'assets/minecraft/blockstates/stone_bricks.json',
      'assets/minecraft/models/block/stone_bricks.json',
      'assets/minecraft/textures/block/stone_bricks.png',
      'assets/minecraft/textures/block/uncrafted.png',
    ]) {
      expect(files.has(excluded)).toBe(false);
    }
  });
});

describe('cross-pack export ownership', () => {
  const png = 'assets/minecraft/textures/block/oak_planks.png';
  const metadata = jsonEntry(png + '.mcmeta', { animation: { frametime: 3 } });

  async function add(service: PlayerWorkspaceService, name: string, data: Uint8Array, animated = false) {
    const folder = path.join(tempRoot, 'sources', name);
    await writePackFiles(folder, [
      metaEntry(46, name),
      jsonEntry('assets/minecraft/blockstates/' + name + '.json', {
        variants: { '': { model: 'block/' + name } },
      }),
      jsonEntry('assets/minecraft/models/block/' + name + '.json', {
        textures: { all: 'minecraft:block/oak_planks' },
      }),
      { path: png, data },
      ...(animated ? [metadata] : []),
    ]);
    const result = await service.importPacks({ sourcePaths: [folder] });
    expect(result.failures).toEqual([]);
    return result.imported[0]!.id;
  }

  it.each([true, false])('uses the explicitly chosen PNG and its own metadata (animated = %s)', async animated => {
    const service = new PlayerWorkspaceService(path.join(tempRoot, 'mix'));
    const stairs = await add(service, 'oak_stairs', STONE_B, !animated);
    const planks = await add(service, 'oak_planks', STONE_A, animated);
    await service.setSelections({'minecraft:block:oak_stairs': stairs, 'minecraft:block:oak_planks': planks});
    const plan = await service.exportSelectionPlan();
    expect(plan.files.filter(file => file.path.startsWith(png)).map(file => file.packId))
      .toEqual(animated ? [planks, planks] : [planks]);
    expect(plan.items.map(item => item.fileCount)).toEqual([animated ? 4 : 3, 2]);
    const result = await exportPlayerPack(service, {outputDir: tempRoot, versions: ['1.21.4']}, BUILTIN_VERSION_DATA);
    const files = unpackZip(await fs.readFile(result.outputPath));
    expect(Array.from(files.get(png)!)).toEqual(Array.from(STONE_A));
    expect(files.has(metadata.path)).toBe(animated);
    if (animated) expect(Array.from(files.get(metadata.path)!)).toEqual(Array.from(metadata.data));
  });

  it('detects unresolved shared dependencies and accepts a later explicit choice', async () => {
    const service = new PlayerWorkspaceService(path.join(tempRoot, 'mix'));
    const a = await add(service, 'bench', STONE_A);
    const b = await add(service, 'chair', STONE_B);
    await service.setSelections({'minecraft:block:bench': a, 'minecraft:block:chair': b});
    const outputDir = await createOutputDir('conflict');
    await expect(exportPlayerPack(service, {outputDir, versions: ['1.21.4']}, BUILTIN_VERSION_DATA))
      .rejects.toThrow(/文件冲突.*oak_planks\.png.*bench.*chair/);
    expect(await fs.readdir(outputDir)).toEqual([]);
    const c = await add(service, 'oak_planks', SHARED_A);
    await service.setSelections({'minecraft:block:oak_planks': c});
    const plan = await service.exportSelectionPlan();
    expect(plan.files.filter(file => file.path === png)).toMatchObject([{packId: c}]);
  });

  it('deduplicates identical dependencies but checks animation metadata too', async () => {
    const service = new PlayerWorkspaceService(path.join(tempRoot, 'mix'));
    const a = await add(service, 'bench', STONE_A);
    const b = await add(service, 'chair', STONE_A);
    const c = await add(service, 'table', STONE_A, true);
    await service.setSelections({'minecraft:block:bench': a, 'minecraft:block:chair': b});
    const plan = await service.exportSelectionPlan();
    expect(plan.files.filter(file => file.path === png)).toMatchObject([{packId: a}]);
    expect(plan.items.map(item => item.fileCount)).toEqual([3, 2]);
    await service.setSelections({'minecraft:block:table': c});
    await expect(service.exportSelectionPlan()).rejects.toThrow(/文件冲突.*oak_planks\.png/);
  });
});

describe('exportPlayerPack progress', () => {
  it('reports item counts, file progress and completion for the selected mix', async () => {
    const { service } = await setup(true);
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    const outputDir = await createOutputDir('progress');
    const events: PlayerExportProgress[] = [];
    const result = await exportPlayerPack(
      service,
      { versions: defaults.versions, outputDir },
      BUILTIN_VERSION_DATA,
      (progress) => events.push(progress),
    );
    expect(events[0]?.phase).toBe('preparing');
    expect(events[0]?.total).toBe(0);
    const planned = events.find((event) => event.items !== undefined);
    expect(planned?.phase).toBe('preparing');
    expect(planned?.items).toHaveLength(2);
    expect(planned?.items?.map((item) => item.packName).sort()).toEqual(['PackA', 'PackB']);
    expect(planned?.items?.reduce((sum, item) => sum + item.fileCount, 0)).toBe(planned?.total);
    expect(planned?.total).toBe(result.fileCount - 1);
    const reading = events.filter((event) => event.phase === 'reading');
    expect(reading).toHaveLength(planned?.total ?? -1);
    expect(reading[0]?.completed).toBe(0);
    expect(reading.at(-1)?.completed).toBe((planned?.total ?? 1) - 1);
    expect(
      reading.some((event) => event.currentPath === 'assets/minecraft/blockstates/stone.json'),
    ).toBe(true);
    expect(events.map((event) => event.phase)).toEqual(expect.arrayContaining(['packing', 'writing', 'done']));
    expect(events.at(-1)?.phase).toBe('done');
    expect(events.at(-1)?.percent).toBe(100);
    expect(events.at(-1)?.outputPath).toBe(result.outputPath);
    expect(events.at(-1)?.items).toBeUndefined();
  });
});

describe('exportPlayerPack validation', () => {
  it('rejects missing, empty, and unknown versions without writing anything', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('invalid-versions');
    const missing: PlayerExportRequest = { outputDir } as unknown as PlayerExportRequest;
    await expect(exportPlayerPack(service, missing, BUILTIN_VERSION_DATA)).rejects.toThrow('请至少选择一个兼容版本');
    await expect(
      exportPlayerPack(service, { versions: [], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('请至少选择一个兼容版本');
    await expect(
      exportPlayerPack(
        service,
        { versions: undefined, outputDir } as unknown as PlayerExportRequest,
        BUILTIN_VERSION_DATA,
      ),
    ).rejects.toThrow('请至少选择一个兼容版本');
    await expect(
      exportPlayerPack(service, { versions: ['1.99'], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('未知的游戏版本');
    await expect(
      exportPlayerPack(service, { versions: ['1.20.1', ''], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('未知的游戏版本');
    await expect(
      exportPlayerPack(service, { versions: ['1.20.1', 1 as unknown as string], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('未知的游戏版本');
    expect(await fs.readdir(outputDir)).toEqual([]);
  });

  it('rejects illegal pack names without writing anything', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('invalid-names');
    await expect(
      exportPlayerPack(service, { name: 'bad:name', versions: ['1.20.1'], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('材质包名称不能包含');
    await expect(
      exportPlayerPack(service, { name: 'CON', versions: ['1.20.1'], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('Windows 保留设备名');
    await expect(
      exportPlayerPack(service, { name: 'bad/name', versions: ['1.20.1'], outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('材质包名称不能包含');
    expect(await fs.readdir(outputDir)).toEqual([]);
  });

  it('refuses to export when nothing has been selected', async () => {
    const { service } = await setup(false);
    const outputDir = await createOutputDir('no-selection');
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(defaults.canExport).toBe(false);
    expect(defaults.reason).toBe('请先在图鉴中选择要混搭的内容');
    await expect(
      exportPlayerPack(service, { versions: defaults.versions, outputDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('请先在图鉴中选择要混搭的内容');
    expect(await fs.readdir(outputDir)).toEqual([]);
  });

  it('validates that the output directory is supplied, exists, and is a directory', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('output-validation');
    const missingDir = path.join(outputDir, 'missing');
    const filePath = path.join(outputDir, 'not-a-directory.txt');
    await fs.writeFile(filePath, 'x');
    const versions = ['1.20.1'];
    await expect(exportPlayerPack(service, { versions }, BUILTIN_VERSION_DATA)).rejects.toThrow('未指定导出文件夹');
    await expect(
      exportPlayerPack(service, { versions, outputDir: '' }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('未指定导出文件夹');
    await expect(
      exportPlayerPack(service, { versions, outputDir: missingDir }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('导出文件夹不存在');
    await expect(
      exportPlayerPack(service, { versions, outputDir: filePath }, BUILTIN_VERSION_DATA),
    ).rejects.toThrow('导出路径不是文件夹');
    expect(await fs.readdir(outputDir)).toEqual(['not-a-directory.txt']);
  });

  it('never overwrites an existing export and uses a (2) suffix', async () => {
    const { service } = await setup(true);
    const outputDir = await createOutputDir('repeat');
    const request: PlayerExportRequest = { versions: ['1.20.1', '1.21.4'], outputDir };
    const first = await exportPlayerPack(service, request, BUILTIN_VERSION_DATA);
    expect(first.zipFileName).toBe('PackA+PackB.zip');
    const firstBytes = await fs.readFile(first.outputPath);
    const second = await exportPlayerPack(service, request, BUILTIN_VERSION_DATA);
    expect(second.zipFileName).toBe('PackA+PackB (2).zip');
    expect(second.outputPath).toBe(path.join(outputDir, 'PackA+PackB (2).zip'));
    expect(second.packName).toBe('PackA+PackB');
    expect(second.fileCount).toBe(first.fileCount);
    expect(second.bytes).toBe(first.bytes);
    expect(second.packs).toEqual(first.packs);
    expect((await fs.readFile(first.outputPath)).equals(firstBytes)).toBe(true);
    await expect(fs.stat(second.outputPath)).resolves.toBeTruthy();
    expect((await fs.readdir(outputDir)).sort()).toEqual(['PackA+PackB (2).zip', 'PackA+PackB.zip']);
  });
});
