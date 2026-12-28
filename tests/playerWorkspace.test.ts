import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packZip } from '@main/utils/zip';
import type { ZipEntry } from '@main/utils/zip';
import {
  PLAYER_PACKS_DIR,
  PLAYER_WORKSPACE_FILE,
  PLAYER_WORKSPACE_VERSION,
  PlayerWorkspaceService,
} from '@main/services/playerWorkspace';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';
import type { PlayerPackInfo } from '@shared/player';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-player-workspace-'));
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

function assetTotals(entries: readonly ZipEntry[]): { count: number; bytes: number } {
  const assets = entries.filter((entry) => entry.path.startsWith('assets/'));
  return {
    count: assets.length,
    bytes: assets.reduce((total, entry) => total + entry.data.byteLength, 0),
  };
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

function createService(name = 'workspace'): { dir: string; service: PlayerWorkspaceService } {
  const dir = path.join(tempRoot, name);
  return { dir, service: new PlayerWorkspaceService(dir) };
}

interface SetupResult {
  dir: string;
  service: PlayerWorkspaceService;
  packA: PlayerPackInfo;
  packB: PlayerPackInfo;
}

async function setup(name = 'workspace'): Promise<SetupResult> {
  const fixtures = await createFixtures();
  const { dir, service } = createService(name);
  const imported = await service.importPacks({ sourcePaths: [fixtures.zipA, fixtures.folderB] });
  const packA = imported.state.packs[0];
  const packB = imported.state.packs[1];
  if (!packA || !packB) throw new Error('测试材质包导入失败');
  return { dir, service, packA, packB };
}

describe('PlayerWorkspaceService load and import', () => {
  it('loads an empty workspace without creating workspace.json', async () => {
    const { dir, service } = createService();
    await service.load();
    expect(service.state()).toEqual({
      workspacePath: path.resolve(dir),
      packs: [],
      selections: {},
      duplicateSelections: {},
      mixedPackIds: [],
      mixedPackNames: [],
      defaultPackName: '',
      selectedFileCount: 0,
    });
    await expect(fs.access(path.join(dir, PLAYER_WORKSPACE_FILE))).rejects.toMatchObject({ code: 'ENOENT' });
    const catalog = await service.catalog();
    expect(catalog.groups).toEqual([]);
    expect(catalog.totalFiles).toBe(0);
    expect(catalog.selectedFileCount).toBe(0);
  });

  it('imports a ZIP and a folder together, persists, and reads exact bytes', async () => {
    const fixtures = await createFixtures();
    const { dir, service } = createService();
    const result = await service.importPacks({ sourcePaths: [fixtures.zipA, fixtures.folderB] });
    expect(result.failures).toEqual([]);
    expect(result.imported.map((pack) => pack.name)).toEqual(['PackA', 'PackB']);
    expect(result.imported.map((pack) => pack.sourceKind)).toEqual(['archive', 'folder']);
    expect(result.imported.map((pack) => pack.sourceName)).toEqual(['PackA.zip', 'PackB']);
    expect(result.imported.map((pack) => pack.sourcePath)).toEqual([
      path.resolve(fixtures.zipA),
      path.resolve(fixtures.folderB),
    ]);

    const [packA, packB] = result.state.packs;
    if (!packA || !packB) throw new Error('测试材质包导入失败');
    const assetsA = assetTotals(packAEntries());
    const assetsB = assetTotals(packBEntries());
    expect(packA).toMatchObject({
      name: 'PackA',
      description: 'Pack A',
      declaredFormats: [46],
      fileCount: assetsA.count,
      bytes: assetsA.bytes,
    });
    expect(packB).toMatchObject({
      name: 'PackB',
      description: 'Pack B',
      declaredFormats: [15],
      fileCount: assetsB.count,
      bytes: assetsB.bytes,
    });
    expect(result.state.selections).toEqual({});
    expect(result.state.defaultPackName).toBe('PackA+PackB');
    expect(result.state.selectedFileCount).toBe(0);

    const catalog = await service.catalog();
    expect(catalog.totalFiles).toBe(assetsA.count + assetsB.count);
    const fileStats = new Map<string, { count: number; bytes: number }>();
    const hashes = new Set<string>();
    for (const group of catalog.groups) {
      for (const candidate of group.candidates) {
        const stat = fileStats.get(candidate.packId) ?? { count: 0, bytes: 0 };
        for (const entry of candidate.files) {
          hashes.add(entry.hash);
          stat.count += 1;
          stat.bytes += entry.size;
        }
        fileStats.set(candidate.packId, stat);
      }
    }
    expect(fileStats.get(packA.id)).toEqual(assetsA);
    expect(fileStats.get(packB.id)).toEqual(assetsB);
    expect(hashes.size).toBeGreaterThan(0);
    for (const hash of hashes) expect(hash).toMatch(/^[0-9a-f]{64}$/);

    expect((await fs.readdir(path.join(dir, PLAYER_PACKS_DIR))).sort()).toEqual([packA.id, packB.id].sort());
    await expect(fs.stat(path.join(dir, PLAYER_WORKSPACE_FILE))).resolves.toBeTruthy();

    const reloaded = new PlayerWorkspaceService(dir);
    await reloaded.load();
    expect(reloaded.state()).toEqual(result.state);
    expect(Array.from(await reloaded.readFile(packA.id, 'assets/minecraft/textures/block/stone.png'))).toEqual(
      Array.from(STONE_A),
    );
    expect(Array.from(await reloaded.readFile(packB.id, 'assets/minecraft/textures/item/diamond_sword.png'))).toEqual(
      Array.from(SWORD_B),
    );

    await expect(reloaded.readFile(packA.id, 'assets/minecraft/textures/block/unknown.png')).rejects.toThrow();
    await expect(reloaded.readFile(packA.id, 'pack.mcmeta')).rejects.toThrow();
    await expect(reloaded.readFile(packA.id, '../workspace.json')).rejects.toThrow();
    await expect(reloaded.readFile(packA.id, 'assets/minecraft/../../workspace.json')).rejects.toThrow();
    await expect(reloaded.readFile('unknown-pack-id', 'assets/minecraft/textures/block/stone.png')).rejects.toThrow();
  });

  it('imports valid sources while failing a Bedrock pack and cleans up failed staging', async () => {
    const fixtures = await createFixtures();
    const bedrockFolder = path.join(tempRoot, 'BedrockFolder');
    await writePackFiles(bedrockFolder, [
      jsonEntry('manifest.json', {
        format_version: 2,
        header: { name: 'Bedrock' },
        modules: [{ type: 'resources' }],
      }),
      { path: 'textures/block/stone.png', data: new Uint8Array([1, 2, 3]) },
    ]);
    const { dir, service } = createService();
    const result = await service.importPacks({ sourcePaths: [bedrockFolder, fixtures.zipA] });
    expect(result.imported.map((pack) => pack.name)).toEqual(['PackA']);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.sourcePath).toBe(path.resolve(bedrockFolder));
    expect(result.failures[0]!.message).toContain('仅支持 Java');
    expect(result.state.packs.map((pack) => pack.name)).toEqual(['PackA']);
    expect(await fs.readdir(path.join(dir, PLAYER_PACKS_DIR))).toEqual([result.imported[0]!.id]);
    await expect(fs.stat(path.join(bedrockFolder, 'manifest.json'))).resolves.toBeTruthy();

    const bedrockZip = path.join(tempRoot, 'BedrockOnly.zip');
    await fs.writeFile(
      bedrockZip,
      packZip([
        jsonEntry('manifest.json', {
          format_version: 2,
          header: { name: 'Bedrock' },
          modules: [{ type: 'resources' }],
        }),
        { path: 'textures/block/stone.png', data: new Uint8Array([1, 2, 3]) },
      ]),
    );
    const noAssets = path.join(tempRoot, 'NoAssets');
    await writePackFiles(noAssets, [metaEntry(15, 'No assets')]);
    const missing = path.join(tempRoot, 'MissingPack');
    const workspaceFile = path.join(dir, PLAYER_WORKSPACE_FILE);
    const persistedBefore = await fs.readFile(workspaceFile, 'utf8');
    const stateBefore = result.state;

    const invalid = await service.importPacks({ sourcePaths: [bedrockZip, missing, noAssets] });
    expect(invalid.imported).toEqual([]);
    expect(invalid.failures.map((failure) => failure.sourcePath)).toEqual([
      path.resolve(bedrockZip),
      path.resolve(missing),
      path.resolve(noAssets),
    ]);
    expect(invalid.failures[0]!.message).toContain('仅支持 Java');
    expect(invalid.failures[1]!.message).toContain('路径不存在');
    expect(invalid.failures[2]!.message).toContain('assets');
    expect(invalid.state).toEqual(stateBefore);
    expect(await fs.readFile(workspaceFile, 'utf8')).toBe(persistedBefore);
    expect(await fs.readdir(path.join(dir, PLAYER_PACKS_DIR))).toEqual([result.imported[0]!.id]);
  });
});

describe('PlayerWorkspaceService catalog', () => {
  it('shows one stone group with a candidate per pack and PNG covers', async () => {
    const { service, packA, packB } = await setup();
    const catalog = await service.catalog();
    expect(catalog.totalFiles).toBe(assetTotals(packAEntries()).count + assetTotals(packBEntries()).count);
    expect(catalog.selectedGroupCount).toBe(0);
    expect(catalog.selectedFileCount).toBe(0);

    const stone = catalog.groups.find((group) => group.group === 'minecraft:block:stone');
    expect(stone).toBeDefined();
    expect(stone!.kind).toBe('block');
    expect(stone!.category).toBe('建筑方块');
    expect(stone!.candidates).toHaveLength(2);
    expect(stone!.candidates.map((candidate) => candidate.packId).sort()).toEqual([packA.id, packB.id].sort());
    expect(stone!.candidates.map((candidate) => candidate.packName).sort()).toEqual(['PackA', 'PackB']);
    for (const candidate of stone!.candidates) {
      expect(candidate.coverPath).toMatch(/\.png$/);
      expect(candidate.files.some((entry) => entry.path === candidate.coverPath)).toBe(true);
    }
    const candidateA = stone!.candidates.find((candidate) => candidate.packId === packA.id)!;
    expect(candidateA.files.map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/block/shared.png',
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
    ]);
    expect(candidateA.coverPath).toBe('assets/minecraft/textures/block/stone.png');
    const candidateB = stone!.candidates.find((candidate) => candidate.packId === packB.id)!;
    expect(candidateB.files.map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/block/stone.png',
    ]);
    expect(stone!.selectedPackId).toBeNull();

    const sword = catalog.groups.find((group) => group.group === 'minecraft:item:diamond_sword')!;
    expect(sword.candidates).toHaveLength(1);
    expect(sword.candidates[0]!.packId).toBe(packB.id);
    expect(sword.candidates[0]!.files.map((entry) => entry.path).sort()).toEqual([
      'assets/minecraft/items/diamond_sword.json',
      'assets/minecraft/models/item/diamond_sword.json',
      'assets/minecraft/textures/item/diamond_sword.png',
    ]);
    expect(sword.candidates[0]!.coverPath).toBe('assets/minecraft/textures/item/diamond_sword.png');
    expect(sword.selectedPackId).toBeNull();

    const dirt = catalog.groups.find((group) => group.group === 'minecraft:block:dirt')!;
    expect(dirt.kind).toBeUndefined();
    expect(dirt.candidates.map((candidate) => candidate.packId)).toEqual([packA.id]);
    // A texture referenced by a block model is consumed by that block group instead
    // of forming a separate flat block group.
    expect(catalog.groups.some((group) => group.group === 'minecraft:block:shared')).toBe(false);
  });
});

describe('PlayerWorkspaceService block groups', () => {
  it('groups custom-model blockstates, door/stairs/fence variants and applies language labels', async () => {
    const folder = path.join(tempRoot, 'BlockPack');
    await writePackFiles(folder, [
      metaEntry(46, 'Block Pack'),
      jsonEntry('assets/minecraft/blockstates/beehive.json', {
        variants: { '': { model: 'minecraft:block/bee_hive' } },
      }),
      jsonEntry('assets/minecraft/models/block/bee_hive.json', {
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block/bee_hive' },
      }),
      { path: 'assets/minecraft/textures/block/bee_hive.png', data: new Uint8Array([1, 2, 3]) },
      {
        path: 'assets/minecraft/textures/block/bee_hive.png.mcmeta',
        data: encoder.encode(JSON.stringify({ animation: {} })),
      },
      jsonEntry('assets/minecraft/blockstates/oak_door.json', {
        variants: {
          'facing=north,half=lower,hinge=left,open=false': {
            model: 'minecraft:block/oak_door_bottom_left',
          },
          'facing=north,half=upper,hinge=right,open=true': {
            model: 'minecraft:block/oak_door_top_right',
          },
        },
      }),
      jsonEntry('assets/minecraft/models/block/oak_door_bottom_left.json', {
        parent: 'minecraft:block/door_bottom_left',
        textures: { bottom: 'block/oak_door_bottom' },
      }),
      jsonEntry('assets/minecraft/models/block/oak_door_top_right.json', {
        parent: 'minecraft:block/door_bottom_left',
        textures: { top: 'block/oak_door_top' },
      }),
      jsonEntry('assets/minecraft/models/block/door_bottom_left.json', {
        textures: { bottom: 'block/oak_door_bottom', top: 'block/oak_door_top' },
      }),
      { path: 'assets/minecraft/textures/block/oak_door_bottom.png', data: new Uint8Array([4]) },
      { path: 'assets/minecraft/textures/block/oak_door_top.png', data: new Uint8Array([5]) },
      jsonEntry('assets/minecraft/blockstates/oak_stairs.json', {
        variants: { '': { model: 'minecraft:block/oak_stairs' } },
      }),
      jsonEntry('assets/minecraft/models/block/oak_stairs.json', {
        textures: { all: 'block/oak_planks' },
      }),
      jsonEntry('assets/minecraft/blockstates/oak_fence.json', {
        multipart: [{ apply: { model: 'minecraft:block/oak_fence_post' } }],
      }),
      jsonEntry('assets/minecraft/models/block/oak_fence_post.json', {
        parent: 'minecraft:block/oak_stairs',
        textures: { all: 'block/oak_planks' },
      }),
      { path: 'assets/minecraft/textures/block/oak_planks.png', data: new Uint8Array([6]) },
      jsonEntry('assets/minecraft/lang/zh_cn.json', {
        'block.minecraft.beehive': '§a蜂巢§r',
        'block.minecraft.oak_stairs': '橡木楼梯',
      }),
      jsonEntry('assets/minecraft/lang/en_us.json', {
        'block.minecraft.beehive': 'Beehive',
        'block.minecraft.oak_door': 'Oak Door',
      }),
      jsonEntry('assets/minecraft/models/item/ruby.json', {
        parent: 'minecraft:item/generated',
        textures: { layer0: 'item/ruby' },
      }),
      { path: 'assets/minecraft/textures/item/ruby.png', data: new Uint8Array([7]) },
      jsonEntry('assets/minecraft/items/ruby.json', {
        model: { type: 'minecraft:model', model: 'minecraft:item/ruby' },
      }),
    ]);

    const { service } = createService('workspace-blocks');
    const imported = await service.importPacks({ sourcePaths: [folder] });
    const pack = imported.state.packs[0]!;
    const catalog = await service.catalog();
    const byGroup = (key: string) => {
      const group = catalog.groups.find((item) => item.group === key);
      if (!group) throw new Error('missing group: ' + key);
      return group;
    };
    const filesOf = (group: (typeof catalog.groups)[number]): string[] =>
      group.candidates.find((candidate) => candidate.packId === pack.id)?.files.map((entry) => entry.path) ?? [];

    const beehive = byGroup('minecraft:block:beehive');
    expect(beehive.kind).toBe('block');
    expect(beehive.label).toBe('蜂巢');
    expect(beehive.category).toBe('建筑方块');
    expect(filesOf(beehive)).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/beehive.json',
        'assets/minecraft/models/block/bee_hive.json',
        'assets/minecraft/textures/block/bee_hive.png',
        'assets/minecraft/textures/block/bee_hive.png.mcmeta',
      ]),
    );
    expect(catalog.groups.some((group) => group.group === 'minecraft:block:bee_hive')).toBe(false);

    const door = byGroup('minecraft:block:oak_door');
    expect(door.label).toBe('Oak Door');
    expect(filesOf(door)).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/oak_door.json',
        'assets/minecraft/models/block/oak_door_bottom_left.json',
        'assets/minecraft/models/block/oak_door_top_right.json',
        'assets/minecraft/models/block/door_bottom_left.json',
        'assets/minecraft/textures/block/oak_door_bottom.png',
        'assets/minecraft/textures/block/oak_door_top.png',
      ]),
    );

    const stairs = byGroup('minecraft:block:oak_stairs');
    expect(stairs.label).toBe('橡木楼梯');
    expect(filesOf(stairs)).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/oak_stairs.json',
        'assets/minecraft/models/block/oak_stairs.json',
        'assets/minecraft/textures/block/oak_planks.png',
      ]),
    );

    const fence = byGroup('minecraft:block:oak_fence');
    expect(fence.label).toBe('橡木栅栏');
    // The parent model is shared explicitly between the fence and stairs groups.
    expect(filesOf(fence)).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/oak_fence.json',
        'assets/minecraft/models/block/oak_fence_post.json',
        'assets/minecraft/models/block/oak_stairs.json',
        'assets/minecraft/textures/block/oak_planks.png',
      ]),
    );
    expect(filesOf(stairs)).toContain('assets/minecraft/models/block/oak_stairs.json');

    const ruby = byGroup('minecraft:item:ruby');
    expect(ruby.kind).toBeUndefined();
    expect(ruby.label).toBe('ruby');
    expect(filesOf(ruby).sort()).toEqual([
      'assets/minecraft/items/ruby.json',
      'assets/minecraft/models/item/ruby.json',
      'assets/minecraft/textures/item/ruby.png',
    ]);
  });

  it('reuses cached block analysis across selection patches without rereading packs', async () => {
    const folder = path.join(tempRoot, 'CachePack');
    await writePackFiles(folder, [
      metaEntry(46, 'Cache Pack'),
      jsonEntry('assets/minecraft/blockstates/stone.json', {
        variants: { '': { model: 'minecraft:block/stone' } },
      }),
      jsonEntry('assets/minecraft/models/block/stone.json', {
        textures: { all: 'block/stone' },
      }),
      { path: 'assets/minecraft/textures/block/stone.png', data: new Uint8Array([1]) },
    ]);
    const { dir, service } = createService('workspace-cache');
    const imported = await service.importPacks({ sourcePaths: [folder] });
    const pack = imported.state.packs[0]!;
    expect((await service.catalog()).groups.some((group) => group.group === 'minecraft:block:stone')).toBe(
      true,
    );

    // Remove the model from the workspace copy; the cached analysis must stay
    // intact because a selection patch must not re-read pack files.
    await fs.rm(path.join(dir, PLAYER_PACKS_DIR, pack.id, 'assets/minecraft/models/block/stone.json'));
    const state = await service.setSelections({ 'minecraft:block:stone': pack.id });
    expect(state.selectedFileCount).toBe(3);
    const stone = (await service.catalog()).groups.find(
      (group) => group.group === 'minecraft:block:stone',
    )!;
    expect(stone.candidates[0]!.files.map((entry) => entry.path)).toContain(
      'assets/minecraft/models/block/stone.json',
    );
  });
});

describe('PlayerWorkspaceService selections', () => {
  it('keeps the separated post when a flat fence texture still uses the original group key', async () => {
    const { service } = createService();
    const textures = path.join(tempRoot, 'Textures');
    const models = path.join(tempRoot, 'Models');
    await writePackFiles(textures, [
      { path: 'assets/minecraft/textures/block/oak_fence.png', data: STONE_A },
      { path: 'assets/minecraft/textures/block/oak_fence_post.png', data: STONE_B },
    ]);
    await writePackFiles(models, [jsonEntry('assets/minecraft/blockstates/oak_fence.json', {})]);
    const imported = await service.importPacks({ sourcePaths: [textures, models] });
    const [a, b] = imported.imported;
    await service.setSelections({ 'minecraft:block:oak_fence': a!.id });
    const before = await service.exportSelectionPlan();
    expect(before.files).toHaveLength(2);
    await service.removePack(b!.id);
    const after = await service.exportSelectionPlan();
    expect(after.files.map(file => file.path)).toEqual(before.files.map(file => file.path));
  });

  it('retains all selected versions across regrouping, reload, and removal of the defining pack', async () => {
    const { dir, service } = createService();
    const post = 'assets/minecraft/textures/block/oak_fence_post.png';
    const oldKey = 'minecraft:block:oak_fence_post';
    const fence = 'minecraft:block:oak_fence';
    const paths = ['A', 'B', 'C'].map(name => path.join(tempRoot, 'sources', name));
    await writePackFiles(paths[0]!, [{ path: post, data: STONE_A }]);
    await writePackFiles(paths[1]!, [{ path: post, data: STONE_B }]);
    await writePackFiles(paths[2]!, [
      jsonEntry('assets/minecraft/blockstates/oak_fence.json', {
        variants: { '': { model: 'block/oak_fence_post' } },
      }),
      jsonEntry('assets/minecraft/models/block/oak_fence_post.json', {}),
    ]);
    const first = await service.importPacks({ sourcePaths: paths.slice(0, 2) });
    const [a, b] = first.imported.map(pack => pack.id);
    await service.setSelections({ [oldKey]: [b!, a!] });
    const added = await service.importPacks({ sourcePaths: paths.slice(2) });
    expect(added.state.selections).toEqual({ [fence]: b });
    expect(added.state.duplicateSelections).toEqual({ [fence]: [a] });
    await expect(service.exportSelectionPlan()).rejects.toThrow('重复');

    const reloaded = new PlayerWorkspaceService(dir);
    await reloaded.load();
    expect(reloaded.state()).toEqual(added.state);
    const restored = await reloaded.removePack(added.imported[0]!.id);
    expect(restored.selections).toEqual({ [oldKey]: b });
    expect(restored.duplicateSelections).toEqual({ [oldKey]: [a] });
    expect((await reloaded.catalog()).duplicateGroupCount).toBe(1);
    const promoted = await reloaded.removePack(b!);
    expect(promoted.selections).toEqual({ [oldKey]: a });
    expect(promoted.duplicateSelections).toEqual({});
    expect((await reloaded.exportSelectionPlan()).files).toMatchObject([{ packId: a, path: post }]);
  });

  it('stores selections, derives the fallback mix name, and rejects invalid updates atomically', async () => {
    const { dir, service, packA, packB } = await setup();
    const first = await service.setSelections({ 'minecraft:block:stone': packA.id });
    expect(first.selections).toEqual({ 'minecraft:block:stone': packA.id });
    expect(first.mixedPackIds).toEqual([packA.id]);
    expect(first.mixedPackNames).toEqual(['PackA']);
    expect(first.defaultPackName).toBe('PackA');
    expect(first.selectedFileCount).toBe(4);

    const second = await service.setSelections({ 'minecraft:item:diamond_sword': packB.id });
    expect(second.selections).toEqual({
      'minecraft:block:stone': packA.id,
      'minecraft:item:diamond_sword': packB.id,
    });
    expect(second.mixedPackIds).toEqual([packA.id, packB.id]);
    expect(second.mixedPackNames).toEqual(['PackA', 'PackB']);
    expect(second.defaultPackName).toBe('PackA+PackB');
    expect(second.selectedFileCount).toBe(7);

    const catalog = await service.catalog();
    expect(catalog.groups.find((group) => group.group === 'minecraft:block:stone')!.selectedPackId).toBe(packA.id);
    expect(catalog.groups.find((group) => group.group === 'minecraft:item:diamond_sword')!.selectedPackId).toBe(packB.id);
    expect(catalog.groups.find((group) => group.group === 'minecraft:block:dirt')!.selectedPackId).toBeNull();
    expect(catalog.selectedGroupCount).toBe(2);
    expect(catalog.selectedFileCount).toBe(7);

    const reloaded = new PlayerWorkspaceService(dir);
    await reloaded.load();
    expect(reloaded.state()).toEqual(second);
    expect((await reloaded.catalog()).selectedFileCount).toBe(7);

    const workspaceFile = path.join(dir, PLAYER_WORKSPACE_FILE);
    const persisted = await fs.readFile(workspaceFile, 'utf8');
    await expect(service.setSelections({ 'minecraft:missing:group': packA.id })).rejects.toThrow('不存在该内容分组');
    expect(service.state()).toEqual(second);
    expect(await fs.readFile(workspaceFile, 'utf8')).toBe(persisted);
    await expect(service.setSelections({ 'minecraft:block:stone': 'not-a-pack' })).rejects.toThrow(
      '材质包不存在或不包含该内容分组',
    );
    expect(service.state()).toEqual(second);
    expect(await fs.readFile(workspaceFile, 'utf8')).toBe(persisted);
    await expect(
      service.setSelections({ 'minecraft:block:stone': null, 'minecraft:item:diamond_sword': 'not-a-pack' }),
    ).rejects.toThrow('材质包不存在或不包含该内容分组');
    expect(service.state()).toEqual(second);
    expect(await fs.readFile(workspaceFile, 'utf8')).toBe(persisted);

    const clearedStone = await service.setSelections({ 'minecraft:block:stone': null });
    expect(clearedStone.selections).toEqual({ 'minecraft:item:diamond_sword': packB.id });
    expect(clearedStone.mixedPackIds).toEqual([packB.id]);
    expect(clearedStone.mixedPackNames).toEqual(['PackB']);
    expect(clearedStone.defaultPackName).toBe('PackB');
    expect(clearedStone.selectedFileCount).toBe(3);

    const clearedAll = await service.setSelections({ 'minecraft:item:diamond_sword': null });
    expect(clearedAll.selections).toEqual({});
    expect(clearedAll.mixedPackIds).toEqual([]);
    expect(clearedAll.mixedPackNames).toEqual([]);
    expect(clearedAll.defaultPackName).toBe('PackA+PackB');
    expect(clearedAll.selectedFileCount).toBe(0);
    const afterClear = new PlayerWorkspaceService(dir);
    await afterClear.load();
    expect(afterClear.state()).toEqual(clearedAll);
  });

  it('treats selecting the same group from two packs as an unresolved conflict', async () => {
    const { dir, service, packA, packB } = await setup();
    const groupKey = 'minecraft:block:stone';
    const conflict = await service.setSelections({ [groupKey]: [packA.id, packB.id] });
    expect(conflict.selections).toEqual({ [groupKey]: packA.id });
    expect(conflict.duplicateSelections).toEqual({ [groupKey]: [packB.id] });
    expect(conflict.mixedPackIds).toEqual([packA.id, packB.id]);
    const conflicted = await service.catalog();
    const stone = conflicted.groups.find((group) => group.group === groupKey)!;
    expect(stone.selectedPackId).toBe(packA.id);
    expect(stone.selectedPackIds).toEqual([packA.id, packB.id]);
    expect(conflicted.duplicateGroupCount).toBe(1);
    const blocked = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(blocked.canExport).toBe(false);
    expect(blocked.reason).toContain('重复');
    await expect(service.exportSelectionPlan()).rejects.toThrow();

    const reloaded = new PlayerWorkspaceService(dir);
    await reloaded.load();
    expect(reloaded.state()).toEqual(conflict);
    expect((await reloaded.catalog()).groups.find((group) => group.group === groupKey)?.selectedPackIds).toEqual([
      packA.id,
      packB.id,
    ]);

    const resolved = await service.setSelections({ [groupKey]: packB.id });
    expect(resolved.selections).toEqual({ [groupKey]: packB.id });
    expect(resolved.duplicateSelections).toEqual({});
    expect((await service.catalog()).duplicateGroupCount ?? 0).toBe(0);
    expect((await service.exportDefaults(BUILTIN_VERSION_DATA)).canExport).toBe(true);
    await expect(service.exportSelectionPlan()).resolves.toBeTruthy();
  });

  it('does not flag a single selected version even when another pack offers the same group', async () => {
    const { service, packA } = await setup();
    await service.setSelections({ 'minecraft:block:stone': packA.id });
    const catalog = await service.catalog();
    const stone = catalog.groups.find((group) => group.group === 'minecraft:block:stone')!;
    expect(stone.candidates).toHaveLength(2);
    expect(stone.selectedPackIds).toEqual([packA.id]);
    expect(catalog.duplicateGroupCount ?? 0).toBe(0);
    expect((await service.exportDefaults(BUILTIN_VERSION_DATA)).canExport).toBe(true);
  });

  it('clears the conflict when a selected extra pack is removed', async () => {
    const { service, packA, packB } = await setup();
    const groupKey = 'minecraft:block:stone';
    await service.setSelections({ [groupKey]: [packA.id, packB.id] });
    const afterRemove = await service.removePack(packB.id);
    expect(afterRemove.selections).toEqual({ [groupKey]: packA.id });
    expect(afterRemove.duplicateSelections).toEqual({});
    expect((await service.catalog()).duplicateGroupCount ?? 0).toBe(0);
    await expect(service.exportSelectionPlan()).resolves.toBeTruthy();
  });

  it('rejects an array selection atomically when any pack is not a candidate', async () => {
    const { service, packA } = await setup();
    const groupKey = 'minecraft:block:stone';
    await service.setSelections({ [groupKey]: packA.id });
    const before = service.state();
    await expect(
      service.setSelections({ [groupKey]: [packA.id, 'missing-pack'] }),
    ).rejects.toThrow('材质包不存在或不包含该内容分组');
    expect(service.state()).toEqual(before);
  });

  it('removes a pack with its selections and clears the whole workspace persistently', async () => {
    const { dir, service, packA, packB } = await setup();
    await service.setSelections({
      'minecraft:block:stone': packA.id,
      'minecraft:item:diamond_sword': packB.id,
    });
    const packADirectory = path.join(dir, PLAYER_PACKS_DIR, packA.id);
    await expect(fs.stat(packADirectory)).resolves.toBeTruthy();

    const afterRemove = await service.removePack(packA.id);
    expect(afterRemove.packs.map((pack) => pack.id)).toEqual([packB.id]);
    expect(afterRemove.selections).toEqual({ 'minecraft:item:diamond_sword': packB.id });
    expect(afterRemove.mixedPackIds).toEqual([packB.id]);
    expect(afterRemove.mixedPackNames).toEqual(['PackB']);
    expect(afterRemove.defaultPackName).toBe('PackB');
    expect(afterRemove.selectedFileCount).toBe(3);
    await expect(fs.access(packADirectory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(path.join(dir, PLAYER_PACKS_DIR))).toEqual([packB.id]);
    const afterRemoveReload = new PlayerWorkspaceService(dir);
    await afterRemoveReload.load();
    expect(afterRemoveReload.state()).toEqual(afterRemove);

    const cleared = await service.clear();
    expect(cleared.packs).toEqual([]);
    expect(cleared.selections).toEqual({});
    expect(cleared.mixedPackIds).toEqual([]);
    expect(cleared.mixedPackNames).toEqual([]);
    expect(cleared.defaultPackName).toBe('');
    expect(cleared.selectedFileCount).toBe(0);
    expect(await fs.readdir(path.join(dir, PLAYER_PACKS_DIR))).toEqual([]);
    const persisted = JSON.parse(await fs.readFile(path.join(dir, PLAYER_WORKSPACE_FILE), 'utf8')) as {
      version: number;
      packs: unknown[];
      selections: Record<string, string>;
    };
    expect(persisted.version).toBe(PLAYER_WORKSPACE_VERSION);
    expect(persisted.packs).toEqual([]);
    expect(persisted.selections).toEqual({});
    const afterClearReload = new PlayerWorkspaceService(dir);
    await afterClearReload.load();
    expect(afterClearReload.state()).toEqual(cleared);
  });
});

describe('PlayerWorkspaceService export defaults', () => {
  it('reports an empty workspace in export defaults', async () => {
    const { service } = createService('empty');
    const defaults = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(defaults.canExport).toBe(false);
    expect(defaults.reason).toBe('请先导入材质包');
    expect(defaults.packName).toBe('');
    expect(defaults.contributingPackIds).toEqual([]);
  });

  it('requires a selection and derives versions from the selected packs', async () => {
    const { service, packA, packB } = await setup();
    const beforeSelection = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(beforeSelection.canExport).toBe(false);
    expect(beforeSelection.reason).toBe('请先在图鉴中选择要混搭的内容');
    expect(beforeSelection.packName).toBe('PackA+PackB');
    expect(beforeSelection.versions).toEqual(['1.20.1', '1.21.4']);
    expect(beforeSelection.contributingPackIds).toEqual([packA.id, packB.id]);
    expect(beforeSelection.contributingPackNames).toEqual(['PackA', 'PackB']);

    await service.setSelections({ 'minecraft:block:stone': packA.id });
    const stoneOnly = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(stoneOnly.canExport).toBe(true);
    expect(stoneOnly.packName).toBe('PackA');
    expect(stoneOnly.versions).toEqual(['1.21.4']);
    expect(stoneOnly.contributingPackIds).toEqual([packA.id]);
    expect(stoneOnly.contributingPackNames).toEqual(['PackA']);

    await service.setSelections({ 'minecraft:item:diamond_sword': packB.id });
    const both = await service.exportDefaults(BUILTIN_VERSION_DATA);
    expect(both.canExport).toBe(true);
    expect(both.packName).toBe('PackA+PackB');
    expect(both.versions).toEqual(['1.20.1', '1.21.4']);
    expect(both.contributingPackIds).toEqual([packA.id, packB.id]);
    expect(both.contributingPackNames).toEqual(['PackA', 'PackB']);
    expect(both.availableVersions.length).toBe(BUILTIN_VERSION_DATA.java.length);
    for (let index = 1; index < both.availableVersions.length; index += 1) {
      expect(both.availableVersions[index]!.order).toBeGreaterThanOrEqual(
        both.availableVersions[index - 1]!.order,
      );
    }
  });
});
