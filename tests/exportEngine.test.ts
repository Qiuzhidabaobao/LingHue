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
    const mcmeta = readJson(zip, 'pack.mcmeta') as {
      pack: { pack_format: number; version: string; game_version: string };
    };
    expect(mcmeta.pack.pack_format).toBe(46);
    expect(mcmeta.pack.version).toBe('v1.0');
    expect(mcmeta.pack.game_version).toBe('1.21.4');
    expect(Object.keys(mcmeta.pack).indexOf('version')).toBeLessThan(
      Object.keys(mcmeta.pack).indexOf('game_version'),
    );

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

async function seedLegacyRenames(store: ProjectStore): Promise<void> {
  const blockTextures = [
    'dirt',
    'oak_planks',
    'oak_log',
    'oak_log_top',
    'grass_block_top',
    'grass_block_side',
    'grass_block_side_overlay',
    'grass_block_snow',
    'white_wool',
    'white_concrete',
    'white_concrete_powder',
    'white_terracotta',
    'white_carpet',
    'white_glazed_terracotta',
    'light_gray_wool',
  ];
  for (const name of blockTextures) {
    await put(store, `assets/minecraft/textures/block/${name}.png`, PNG_1X1);
  }
  await put(
    store,
    'assets/minecraft/textures/block/grass_block_top.png.mcmeta',
    JSON.stringify({ animation: { frametime: 1, frames: [0] } }),
  );

  await put(
    store,
    'assets/minecraft/models/block/oak_planks.json',
    JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/oak_planks' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/white_wool.json',
    JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/white_wool' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/white_terracotta.json',
    JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/white_terracotta' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/white_carpet.json',
    JSON.stringify({ parent: 'block/carpet', textures: { wool: 'block/white_wool' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/grass_block.json',
    JSON.stringify({
      parent: 'block/block',
      textures: {
        bottom: 'block/dirt',
        top: 'block/grass_block_top',
        side: 'block/grass_block_side',
        overlay: 'block/grass_block_side_overlay',
      },
    }),
  );
  await put(
    store,
    'assets/minecraft/models/block/grass_block_snow.json',
    JSON.stringify({ parent: 'block/cube_bottom_top', textures: { top: 'block/grass_block_snow' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/oak_slab.json',
    JSON.stringify({
      parent: 'block/slab',
      textures: { bottom: 'block/oak_planks', side: 'block/oak_planks', top: 'block/oak_planks' },
    }),
  );
  await put(
    store,
    'assets/minecraft/models/block/oak_slab_top.json',
    JSON.stringify({
      parent: 'block/slab_top',
      textures: { bottom: 'block/oak_planks', side: 'block/oak_planks', top: 'block/oak_planks' },
    }),
  );
  await put(
    store,
    'assets/minecraft/models/block/oak_fence_gate.json',
    JSON.stringify({ parent: 'block/template_fence_gate', textures: { texture: 'block/oak_planks' } }),
  );
  await put(
    store,
    'assets/minecraft/models/block/oak_fence_gate_wall.json',
    JSON.stringify({ parent: 'block/template_fence_gate_wall', textures: { texture: 'block/oak_planks' } }),
  );

  await put(
    store,
    'assets/minecraft/blockstates/oak_planks.json',
    JSON.stringify({ variants: { '': { model: 'minecraft:block/oak_planks' } } }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/white_wool.json',
    JSON.stringify({ variants: { '': { model: 'minecraft:block/white_wool' } } }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/white_terracotta.json',
    JSON.stringify({ variants: { '': { model: 'block/white_terracotta' } } }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/white_carpet.json',
    JSON.stringify({ variants: { '': { model: 'block/white_carpet' } } }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/oak_slab.json',
    JSON.stringify({
      variants: {
        'type=bottom': { model: 'block/oak_slab' },
        'type=top': { model: 'block/oak_slab_top' },
        'type=double': { model: 'block/oak_planks' },
      },
    }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/oak_fence_gate.json',
    JSON.stringify({
      variants: {
        'facing=south,in_wall=false,open=false': { model: 'block/oak_fence_gate' },
        'facing=south,in_wall=false,open=true': { model: 'block/oak_fence_gate_open' },
        'facing=south,in_wall=true,open=false': { model: 'block/oak_fence_gate_wall' },
        'facing=south,in_wall=true,open=true': { model: 'block/oak_fence_gate_wall_open' },
      },
    }),
  );
  await put(
    store,
    'assets/minecraft/blockstates/grass_block.json',
    JSON.stringify({
      variants: {
        'snowy=false': [
          { model: 'minecraft:block/grass_block' },
          { model: 'minecraft:block/grass_block', y: 90 },
        ],
        'snowy=true': { model: 'minecraft:block/grass_block_snow' },
      },
    }),
  );

  // Custom namespaces are never renamed.
  await put(store, 'assets/custom/textures/block/oak_planks.png', PNG_1X1);
  // A modern vanilla block with no 1.12.2 equivalent → warning, not a failure.
  await put(store, 'assets/minecraft/textures/block/mangrove_planks.png', PNG_1X1);
}

describe('exportEngine — Java 1.12.2 legacy renames', () => {
  it('按方块/贴图对应关系重命名贴图、模型与 blockstate 引用', async () => {
    const { store } = await newProject();
    await seedLegacyRenames(store);

    // UI validation already shows the unmapped suggestions; it does not block.
    const validation = await validateExport(
      store,
      [{ edition: 'java', version: '1.12.2' }],
      'full',
      BUILTIN_VERSION_DATA,
    );
    expect(validation.canExport).toBe(true);
    expect(
      validation.issues.some(
        (issue) =>
          issue.code === 'legacy.unmapped-name' &&
          issue.path?.includes('mangrove_planks.png') &&
          issue.message.includes('mangrove_planks'),
      ),
    ).toBe(true);

    const out = outputPath(store, 'java-1.12.2-legacy.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.12.2' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    // Unmappable modern content is a suggestion, it must not block the export.
    const unmapped = result.issues.filter((issue) => issue.code === 'legacy.unmapped-name');
    expect(unmapped.some((issue) => issue.message.includes('mangrove_planks'))).toBe(true);
    expect(unmapped.every((issue) => Boolean(issue.path))).toBe(true);

    const zip = await readZip(out);

    // Texture names (per-family renames, light gray → silver, dark oak → big oak).
    for (const expected of [
      'assets/minecraft/textures/blocks/planks_oak.png',
      'assets/minecraft/textures/blocks/log_oak.png',
      'assets/minecraft/textures/blocks/log_oak_top.png',
      'assets/minecraft/textures/blocks/grass_top.png',
      'assets/minecraft/textures/blocks/grass_side.png',
      'assets/minecraft/textures/blocks/grass_side_overlay.png',
      'assets/minecraft/textures/blocks/wool_colored_white.png',
      'assets/minecraft/textures/blocks/wool_colored_silver.png',
      'assets/minecraft/textures/blocks/concrete_white.png',
      'assets/minecraft/textures/blocks/concrete_powder_white.png',
      'assets/minecraft/textures/blocks/hardened_clay_stained_white.png',
      'assets/minecraft/textures/blocks/carpet_white.png',
      'assets/minecraft/textures/blocks/glazed_terracotta_white.png',
      'assets/minecraft/textures/blocks/grass_top.png.mcmeta',
    ]) {
      expect(zip.has(expected), `缺少 ${expected}`).toBe(true);
    }
    expect(zip.has('assets/minecraft/textures/block/oak_planks.png')).toBe(false);
    expect(zip.has('assets/minecraft/textures/blocks/oak_planks.png')).toBe(false);
    // Custom namespace keeps its original path.
    expect(zip.has('assets/custom/textures/block/oak_planks.png')).toBe(true);

    // File renames only happen where the 1.12.2 block/model name actually differs;
    // oak_planks / white_wool keep their names, white_carpet's model is carpet_white.
    expect(zip.has('assets/minecraft/blockstates/grass.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/grass_block.json')).toBe(false);
    expect(zip.has('assets/minecraft/blockstates/oak_planks.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/white_wool.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/white_carpet.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/white_stained_hardened_clay.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/white_terracotta.json')).toBe(false);

    expect(zip.has('assets/minecraft/models/block/grass_normal.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/grass_snowed.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/grass_block.json')).toBe(false);
    expect(zip.has('assets/minecraft/models/block/oak_planks.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/white_wool.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/carpet_white.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/white_carpet.json')).toBe(false);
    expect(zip.has('assets/minecraft/models/block/hardened_clay_white.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/half_slab_oak.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/upper_slab_oak.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/oak_slab.json')).toBe(false);

    // Model JSON: texture slots and parents follow the renamed resources.
    const planksModel = readJson(zip, 'assets/minecraft/models/block/oak_planks.json');
    expect(planksModel.parent).toBe('block/cube_all');
    expect(planksModel.textures.all).toBe('blocks/planks_oak');

    const woolModel = readJson(zip, 'assets/minecraft/models/block/white_wool.json');
    expect(woolModel.textures.all).toBe('blocks/wool_colored_white');

    const carpetModel = readJson(zip, 'assets/minecraft/models/block/carpet_white.json');
    expect(carpetModel.parent).toBe('block/carpet');
    expect(carpetModel.textures.wool).toBe('blocks/wool_colored_white');

    const grassModel = readJson(zip, 'assets/minecraft/models/block/grass_normal.json');
    expect(grassModel.parent).toBe('block/block');
    expect(grassModel.textures).toMatchObject({
      bottom: 'blocks/dirt',
      top: 'blocks/grass_top',
      side: 'blocks/grass_side',
      overlay: 'blocks/grass_side_overlay',
    });

    const slabModel = readJson(zip, 'assets/minecraft/models/block/half_slab_oak.json');
    expect(slabModel.parent).toBe('block/half_slab');
    expect(slabModel.textures.top).toBe('blocks/planks_oak');
    const slabTopModel = readJson(zip, 'assets/minecraft/models/block/upper_slab_oak.json');
    expect(slabTopModel.parent).toBe('block/upper_slab');

    // Blockstate JSON: flat legacy model references, arrays and rotations kept.
    const grassState = readJson(zip, 'assets/minecraft/blockstates/grass.json');
    expect(grassState.variants['snowy=false'][0].model).toBe('grass_normal');
    expect(grassState.variants['snowy=false'][1].model).toBe('grass_normal');
    expect(grassState.variants['snowy=false'][1].y).toBe(90);
    expect(grassState.variants['snowy=true'].model).toBe('grass_snowed');

    const slabState = readJson(zip, 'assets/minecraft/blockstates/oak_slab.json');
    expect(slabState.variants['type=bottom'].model).toBe('half_slab_oak');
    expect(slabState.variants['type=top'].model).toBe('upper_slab_oak');
    expect(slabState.variants['type=double'].model).toBe('oak_planks');

    // Fence gates use 1.13 template parents and *_wall_* model names.
    expect(zip.has('assets/minecraft/blockstates/fence_gate.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/oak_fence_gate.json')).toBe(false);
    expect(zip.has('assets/minecraft/models/block/oak_fence_gate_closed.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/oak_wall_gate_closed.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/oak_fence_gate.json')).toBe(false);
    const fenceGateModel = readJson(zip, 'assets/minecraft/models/block/oak_fence_gate_closed.json');
    expect(fenceGateModel.parent).toBe('block/fence_gate_closed');
    expect(fenceGateModel.textures.texture).toBe('blocks/planks_oak');
    const wallGateModel = readJson(zip, 'assets/minecraft/models/block/oak_wall_gate_closed.json');
    expect(wallGateModel.parent).toBe('block/wall_gate_closed');
    const fenceGateState = readJson(zip, 'assets/minecraft/blockstates/fence_gate.json');
    expect(fenceGateState.variants['facing=south,in_wall=false,open=false'].model).toBe('oak_fence_gate_closed');
    expect(fenceGateState.variants['facing=south,in_wall=false,open=true'].model).toBe('oak_fence_gate_open');
    expect(fenceGateState.variants['facing=south,in_wall=true,open=false'].model).toBe('oak_wall_gate_closed');
    expect(fenceGateState.variants['facing=south,in_wall=true,open=true'].model).toBe('oak_wall_gate_open');

    const carpetState = readJson(zip, 'assets/minecraft/blockstates/white_carpet.json');
    expect(carpetState.variants[''].model).toBe('carpet_white');

    const woolState = readJson(zip, 'assets/minecraft/blockstates/white_wool.json');
    expect(woolState.variants[''].model).toBe('white_wool');
  });

  it('现代 Java 导出不受旧版映射影响', async () => {
    const { store } = await newProject();
    await seedLegacyRenames(store);

    const out = outputPath(store, 'java-1.21.4-modern.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const zip = await readZip(out);

    expect(zip.has('assets/minecraft/textures/block/oak_planks.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/block/grass_block_top.png')).toBe(true);
    expect(zip.has('assets/minecraft/textures/blocks/planks_oak.png')).toBe(false);
    expect(zip.has('assets/minecraft/blockstates/grass_block.json')).toBe(true);
    expect(zip.has('assets/minecraft/blockstates/grass.json')).toBe(false);
    expect(zip.has('assets/minecraft/models/block/grass_block.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/block/grass_normal.json')).toBe(false);

    const modernGrass = readJson(zip, 'assets/minecraft/blockstates/grass_block.json');
    expect(modernGrass.variants['snowy=false'][0].model).toBe('minecraft:block/grass_block');
    const modernPlanks = readJson(zip, 'assets/minecraft/models/block/oak_planks.json');
    expect(modernPlanks.textures.all).toBe('block/oak_planks');
  });

  it('多个现代名映射到同一旧版名时报告冲突而不是静默覆盖', async () => {
    const { store } = await newProject();
    await put(store, 'assets/minecraft/textures/block/oak_log.png', PNG_1X1);
    await put(store, 'assets/minecraft/textures/block/oak_wood.png', PNG_1X1);

    const validation = await validateExport(
      store,
      [{ edition: 'java', version: '1.12.2' }],
      'full',
      BUILTIN_VERSION_DATA,
    );
    const codes = validation.issues.map((issue) => issue.code);
    expect(codes).toContain('path.duplicate');
    expect(codes).toContain('legacy.name-collision');
    expect(validation.canExport).toBe(false);
  });
});

describe('exportEngine — 高版本 pack.mcmeta / items 模型适配', () => {
  it('1.21.9 / 26.1 写出 min_format / max_format 且不写 legacy 字段', async () => {
    const { store } = await newProject();
    await seedProject(store);

    const out191 = outputPath(store, 'java-1.21.9.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.21.9' }, mode: 'full', outputPath: out191 },
      BUILTIN_VERSION_DATA,
    );
    const mcmeta191 = readJson(await readZip(out191), 'pack.mcmeta') as any;
    expect(mcmeta191.pack.min_format).toBe(69);
    expect(mcmeta191.pack.max_format).toBe(69);
    expect(mcmeta191.pack.pack_format).toBeUndefined();
    expect(mcmeta191.pack.supported_formats).toBeUndefined();

    const out261 = outputPath(store, 'java-26.1.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '26.1' }, mode: 'full', outputPath: out261 },
      BUILTIN_VERSION_DATA,
    );
    const mcmeta261 = readJson(await readZip(out261), 'pack.mcmeta') as any;
    expect(mcmeta261.pack.min_format).toBe(84);
    expect(mcmeta261.pack.max_format).toBe(84);
    expect(mcmeta261.pack.pack_format).toBeUndefined();
    expect(mcmeta261.pack.supported_formats).toBeUndefined();
  });

  it('1.21.9 保留 supported range / overlays / 未知字段，并移除 legacy 字段', async () => {
    const { store } = await newProject();
    await seedProject(store);
    await put(
      store,
      'pack.mcmeta',
      JSON.stringify({
        pack: { pack_format: 16, supported_formats: [16, 1024], description: 'multi', author_pack_field: 'keep-me' },
        overlays: { entries: [{ directory: '1.21.2', formats: [37, 1024] }] },
        author_note: 'keep me',
      }),
    );

    const out = outputPath(store, 'java-1.21.9-range.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.21.9' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const mcmeta = readJson(await readZip(out), 'pack.mcmeta') as any;
    expect(mcmeta.pack.min_format).toBe(16);
    expect(mcmeta.pack.max_format).toBe(1024);
    expect(mcmeta.pack.pack_format).toBeUndefined();
    expect(mcmeta.pack.supported_formats).toBeUndefined();
    expect(mcmeta.pack.author_pack_field).toBe('keep-me');
    expect(mcmeta.author_note).toBe('keep me');
    expect(mcmeta.overlays.entries[0].directory).toBe('1.21.2');
  });

  it('1.21.9 项目用 [major, minor] 声明范围时，导出仍保留覆盖目标的范围', async () => {
    const { store } = await newProject();
    await put(store, 'assets/minecraft/textures/block/a.png', PNG_1X1);
    await put(
      store,
      'pack.mcmeta',
      JSON.stringify({ pack: { min_format: [69, 0], max_format: [84, 0], description: 'pair range' } }),
    );

    const out = outputPath(store, 'java-1.21.11-pair-range.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.21.11' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const mcmeta = readJson(await readZip(out), 'pack.mcmeta') as any;
    expect(mcmeta.pack.min_format).toBe(69);
    expect(mcmeta.pack.max_format).toBe(84);
    expect(mcmeta.pack.pack_format).toBeUndefined();
    expect(mcmeta.pack.supported_formats).toBeUndefined();
  });

  it('在线规则可指定 min_format / max_format 的数组形式', async () => {
    const { store } = await newProject();
    await seedProject(store);
    const versions = {
      ...BUILTIN_VERSION_DATA,
      javaAdapters: [
        ...(BUILTIN_VERSION_DATA.javaAdapters ?? []),
        { version: '1.21.9', packMetaSchema: 'min_max' as const, packMetaFormatStyle: 'pair' as const },
      ],
    };

    const out = outputPath(store, 'java-1.21.9-pair.zip');
    await runExport(
      store,
      { target: { edition: 'java', version: '1.21.9' }, mode: 'full', outputPath: out },
      versions,
    );
    const mcmeta = readJson(await readZip(out), 'pack.mcmeta') as any;
    expect(mcmeta.pack.min_format).toEqual([69, 0]);
    expect(mcmeta.pack.max_format).toEqual([69, 0]);
    expect(mcmeta.pack.pack_format).toBeUndefined();
  });

  it('1.21.4 只为含 overrides 的旧模型补齐 items 定义，普通模型不覆盖原版分发', async () => {
    const { store } = await newProject();
    await put(store, 'assets/minecraft/models/item/apple.json', JSON.stringify({ parent: 'item/generated' }));
    await put(store, 'assets/minecraft/models/item/generated.json', JSON.stringify({ parent: 'builtin/generated' }));
    await put(
      store,
      'assets/minecraft/models/item/template_helmet.json',
      JSON.stringify({ parent: 'item/generated' }),
    );
    await put(store, 'assets/custom/models/item/ruby.json', JSON.stringify({ parent: 'item/generated' }));
    await put(store, 'assets/minecraft/models/item/emerald.json', JSON.stringify({ parent: 'item/generated' }));
    await put(
      store,
      'assets/minecraft/items/emerald.json',
      JSON.stringify({ model: { type: 'minecraft:model', model: 'minecraft:item/emerald' } }),
    );

    const out = outputPath(store, 'java-1.21.4-items.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const zip = await readZip(out);

    // Ordinary model overrides keep using vanilla/mod-provided items
    // definitions; generating one for every model would replace special
    // dispatch (bow, crossbow, trim, …) with a plain model.
    expect(zip.has('assets/minecraft/items/apple.json')).toBe(false);
    expect(zip.has('assets/custom/items/ruby.json')).toBe(false);
    expect(zip.has('assets/minecraft/items/generated.json')).toBe(false);
    expect(zip.has('assets/minecraft/items/template_helmet.json')).toBe(false);
    // Author-provided definitions are passed through untouched.
    expect(readJson(zip, 'assets/minecraft/items/emerald.json')).toEqual({
      model: { type: 'minecraft:model', model: 'minecraft:item/emerald' },
    });
    expect(
      result.files.some(
        (file) => file.path === 'assets/minecraft/items/apple.json' && file.sourcePath === '(generated)',
      ),
    ).toBe(false);
  });

  it('含 overrides 的模型仍生成基础定义，但给出 item-model.overrides-manual warning', async () => {
    const { store } = await newProject();
    await put(
      store,
      'assets/minecraft/models/item/compass.json',
      JSON.stringify({
        parent: 'item/generated',
        textures: { layer0: 'item/compass' },
        overrides: [{ predicate: { custom_model_data: 1 }, model: 'item/compass_1' }],
      }),
    );

    const out = outputPath(store, 'java-1.21.4-overrides.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const zip = await readZip(out);
    expect(readJson(zip, 'assets/minecraft/items/compass.json')).toEqual({
      model: { type: 'minecraft:model', model: 'minecraft:item/compass' },
    });
    const warning = result.issues.find((issue) => issue.code === 'item-model.overrides-manual');
    expect(warning?.severity).toBe('warning');
    expect(warning?.path).toBe('assets/minecraft/models/item/compass.json');
    expect(warning?.message).toContain('overrides');
  });

  it('≤1.21.3 目标对项目里的 items 定义报警告，且不生成错误模型', async () => {
    const { store } = await newProject();
    await put(store, 'assets/minecraft/models/item/apple.json', JSON.stringify({ parent: 'item/generated' }));
    await put(
      store,
      'assets/minecraft/items/apple.json',
      JSON.stringify({ model: { type: 'minecraft:model', model: 'minecraft:item/apple' } }),
    );

    const out = outputPath(store, 'java-1.21.3-items.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.21.3' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    const warning = result.issues.find((issue) => issue.code === 'item-model.definitions-unsupported');
    expect(warning?.severity).toBe('warning');
    expect(warning?.path).toBe('assets/minecraft/items/apple.json');
    expect(warning?.message).toContain('手工转换');

    const zip = await readZip(out);
    // The author's file is exported as-is for inspection; no wrong 1.21.4+
    // definition is synthesized for the legacy target.
    expect(zip.has('assets/minecraft/items/apple.json')).toBe(true);
    expect(zip.has('assets/minecraft/models/item/apple.json')).toBe(true);
  });

  it('低版本 1.12.2 仍可使用 items 项目文件并得到同样的旧版警告', async () => {
    const { store } = await newProject();
    await put(store, 'assets/minecraft/items/apple.json', JSON.stringify({ model: { type: 'minecraft:model', model: 'minecraft:item/apple' } }));

    const out = outputPath(store, 'java-1.12.2-items.zip');
    const result = await runExport(
      store,
      { target: { edition: 'java', version: '1.12.2' }, mode: 'full', outputPath: out },
      BUILTIN_VERSION_DATA,
    );
    expect(result.issues.some((issue) => issue.code === 'item-model.definitions-unsupported')).toBe(true);
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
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
  it('一次写出多个 Java / 基岩导出包，已存在时自动追加序号', async () => {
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
    expect(path.basename(first.results[0]!.outputPath)).toBe('批量包-v1.0-java-1.21.4.zip');
    expect(path.basename(first.results[1]!.outputPath)).toBe('批量包-v1.0-java-1.12.2.zip');
    expect(path.basename(first.results[2]!.outputPath)).toBe('批量包-v1.0-bedrock-1.21.0.mcpack');
    // Bedrock archives are still ZIP containers, just with the `.mcpack` name.
    const bedrockArchive = await readZip(first.results[2]!.outputPath);
    expect(bedrockArchive.has('manifest.json')).toBe(true);

    const second = await runBatchExport(
      store,
      { targets, mode: 'full', outputDir, namePrefix: '批量包' },
      BUILTIN_VERSION_DATA,
    );
    expect(second.failures).toEqual([]);
    // Never overwrite the previous batch: a numeric suffix is appended.
    expect(path.basename(second.results[0]!.outputPath)).toBe('批量包-v1.0-java-1.21.4-2.zip');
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
