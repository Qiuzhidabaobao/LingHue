import { describe, expect, it } from 'vitest';
import { PlayerRelatedFileResolver } from '@main/services/playerRelatedFiles';

function createResolver(
  files: Record<string, string>,
  known: Record<string, string[]>,
): PlayerRelatedFileResolver {
  return new PlayerRelatedFileResolver({
    files: Object.keys(files),
    readText: async (filePath) => files[filePath] ?? null,
    blockstateIdsByNamespace: new Map(
      Object.entries(known).map(([namespace, ids]) => [namespace, new Set(ids)]),
    ),
  });
}

function expectedPaths(paths: readonly string[]): Set<string> {
  return new Set(paths);
}

describe('PlayerRelatedFileResolver block family', () => {
  it('excludes independent item and texture prefixes even without another blockstate', async () => {
    const expected = [
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/textures/block/stone_top.png',
      'assets/minecraft/textures/block/stone_a.png',
      'assets/minecraft/textures/block/stone_b.png',
      'assets/minecraft/textures/block/stone_double1.png',
      'assets/minecraft/items/stone.json',
      'assets/minecraft/models/item/stone.json',
      'assets/minecraft/textures/item/stone.png',
    ];
    const unrelated = [
      'assets/minecraft/textures/block/stone_bricks.png',
      'assets/minecraft/textures/block/stone_bricks.png.mcmeta',
      'assets/minecraft/textures/block/stone_bricks_double.png',
      'assets/minecraft/textures/block/stone_wall.png',
      'assets/minecraft/textures/item/stone_axe.png',
      'assets/minecraft/textures/item/stone_sword.png',
      'assets/minecraft/models/item/stone_sword.json',
      'assets/minecraft/items/stone_sword.json',
      'assets/minecraft/models/item/stone_a.json',
      'assets/minecraft/items/stone2.json',
    ];
    const files = Object.fromEntries([...expected, ...unrelated].map(file => [file, '{}']));
    const resolver = createResolver(files, { minecraft: ['stone'] });
    const result = await resolver.expand({
      group: 'minecraft:block:stone',
      id: 'minecraft:stone',
      kind: 'block',
      files: ['assets/minecraft/blockstates/stone.json'],
    });
    expect(result).toEqual([...expected].sort());
  });

  it('follows explicit references to files outside the inferred block family', async () => {
    const files = {
      'assets/minecraft/blockstates/stone.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/stone_special_shape' } },
      }),
      'assets/minecraft/models/block/stone_special_shape.json': JSON.stringify({
        textures: { all: 'minecraft:block/stone_bricks' },
      }),
      'assets/minecraft/textures/block/stone_bricks.png': 'png',
      'assets/minecraft/items/stone.json': JSON.stringify({
        model: { type: 'minecraft:model', model: 'minecraft:item/stone_inventory_model' },
      }),
      'assets/minecraft/models/item/stone_inventory_model.json': JSON.stringify({
        textures: { layer0: 'minecraft:item/stone_inventory_art' },
      }),
      'assets/minecraft/textures/item/stone_inventory_art.png': 'png',
    };
    const resolver = createResolver(files, { minecraft: ['stone', 'stone_bricks'] });
    const result = await resolver.expand({
      group: 'minecraft:block:stone',
      id: 'minecraft:stone',
      kind: 'block',
      files: ['assets/minecraft/blockstates/stone.json'],
    });
    expect(result).toEqual(Object.keys(files).sort());
  });

  it('adds same-identity models, item forms, random variants and metadata without other blocks', async () => {
    const files: Record<string, string> = {
      'assets/minecraft/blockstates/stone.json': '{}',
      'assets/minecraft/models/block/stone.json': '{}',
      'assets/minecraft/models/block/stone_double.json': '{}',
      'assets/minecraft/models/item/stone.json': '{}',
      'assets/minecraft/items/stone.json': '{}',
      'assets/minecraft/textures/block/stone.png': 'png',
      'assets/minecraft/textures/block/stone2.png': 'png',
      'assets/minecraft/textures/block/stone_double.png': 'png',
      'assets/minecraft/textures/block/stone_double1.png': 'png',
      'assets/minecraft/textures/block/stone_double1.png.mcmeta': '{}',
      'assets/minecraft/textures/item/stone.png': 'png',
      'assets/minecraft/blockstates/stone_bricks.json': '{}',
      'assets/minecraft/models/block/stone_bricks.json': '{}',
      'assets/minecraft/models/block/stone_bricks_double.json': '{}',
      'assets/minecraft/textures/block/stone_bricks.png': 'png',
      'assets/minecraft/blockstates/stonecutter.json': '{}',
      'assets/minecraft/textures/block/stonecutter.png': 'png',
      'assets/minecraft/textures/block/uncrafted.png': 'png',
    };
    const resolver = createResolver(files, {
      minecraft: ['stone', 'stone_bricks', 'stonecutter'],
    });
    const result = await resolver.expand({
      group: 'minecraft:block:stone',
      id: 'minecraft:stone',
      kind: 'block',
      files: [
        'assets/minecraft/blockstates/stone.json',
        'assets/minecraft/models/block/stone.json',
      ],
    });
    expect(expectedPaths(result)).toEqual(expectedPaths([
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/models/block/stone_double.json',
      'assets/minecraft/models/item/stone.json',
      'assets/minecraft/items/stone.json',
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/textures/block/stone2.png',
      'assets/minecraft/textures/block/stone_double.png',
      'assets/minecraft/textures/block/stone_double1.png',
      'assets/minecraft/textures/block/stone_double1.png.mcmeta',
      'assets/minecraft/textures/item/stone.png',
    ]));
    expect(result).not.toContain('assets/minecraft/blockstates/stone_bricks.json');
    expect(result).not.toContain('assets/minecraft/models/block/stone_bricks_double.json');
    expect(result).not.toContain('assets/minecraft/blockstates/stonecutter.json');
    expect(result).not.toContain('assets/minecraft/textures/block/uncrafted.png');
  });

  it('keeps every weighted blockstate model and unreferenced variant with the same block id', async () => {
    const files: Record<string, string> = {
      'assets/minecraft/blockstates/acacia_planks.json': JSON.stringify({
        variants: {
          '': [
            { model: 'minecraft:block/acacia_planks', weight: 1 },
            { model: 'minecraft:block/acacia_planks_a', weight: 2 },
            { model: 'minecraft:block/acacia_planks_b', weight: 2 },
          ],
        },
      }),
      'assets/minecraft/models/block/acacia_planks_a.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'minecraft:block/acacia_planks_a' },
      }),
      'assets/minecraft/models/block/acacia_planks_b.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'minecraft:block/acacia_planks_b' },
      }),
      'assets/minecraft/models/block/acacia_planks_double.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'minecraft:block/acacia_planks_double' },
      }),
      'assets/minecraft/textures/block/acacia_planks.png': 'png',
      'assets/minecraft/textures/block/acacia_planks_a.png': 'png',
      'assets/minecraft/textures/block/acacia_planks_b.png': 'png',
      'assets/minecraft/textures/block/acacia_planks_double.png': 'png',
      'assets/minecraft/textures/block/acacia_planks_double1.png': 'png',
      'assets/minecraft/textures/block/acacia_planks_double2.png': 'png',
      'assets/minecraft/blockstates/acacia_slab.json': '{}',
      'assets/minecraft/models/block/acacia_slab.json': '{}',
      'assets/minecraft/textures/block/acacia_slab.png': 'png',
    };
    const resolver = createResolver(files, {
      minecraft: ['acacia_planks', 'acacia_slab'],
    });
    const result = await resolver.expand({
      group: 'minecraft:block:acacia_planks',
      id: 'minecraft:acacia_planks',
      kind: 'block',
      files: ['assets/minecraft/blockstates/acacia_planks.json'],
    });
    expect(expectedPaths(result)).toEqual(expectedPaths([
      'assets/minecraft/blockstates/acacia_planks.json',
      'assets/minecraft/models/block/acacia_planks_a.json',
      'assets/minecraft/models/block/acacia_planks_b.json',
      'assets/minecraft/models/block/acacia_planks_double.json',
      'assets/minecraft/textures/block/acacia_planks.png',
      'assets/minecraft/textures/block/acacia_planks_a.png',
      'assets/minecraft/textures/block/acacia_planks_b.png',
      'assets/minecraft/textures/block/acacia_planks_double.png',
      'assets/minecraft/textures/block/acacia_planks_double1.png',
      'assets/minecraft/textures/block/acacia_planks_double2.png',
    ]));
    expect(result).not.toContain('assets/minecraft/blockstates/acacia_slab.json');
    expect(result).not.toContain('assets/minecraft/models/block/acacia_slab.json');
  });
});

describe('PlayerRelatedFileResolver forward references', () => {
  it('follows JSON model references through OBJ, MTL and their texture files', async () => {
    const files: Record<string, string> = {
      'assets/test/blockstates/arcane_sentry.json': JSON.stringify({
        variants: { '': { model: 'test:block/arcane_sentry' } },
      }),
      'assets/test/models/block/arcane_sentry.json': JSON.stringify({
        parent: 'forge:item/default',
        textures: { particle: 'test:block/particle' },
        parts: {
          ring: {
            loader: 'forge:obj',
            model: 'test:models/block/obj/rune_circle.obj',
          },
        },
      }),
      'assets/test/models/block/obj/rune_circle.obj': [
        'mtllib rune_circle.mtl',
        'v 0 0 0',
      ].join('\n'),
      'assets/test/models/block/obj/rune_circle.mtl': [
        'newmtl rune',
        'map_Kd ../../../textures/block/obj_only.png',
      ].join('\n'),
      'assets/test/textures/block/obj_only.png': 'png',
      'assets/test/textures/block/obj_only.png.mcmeta': '{}',
      'assets/test/textures/block/particle.png': 'png',
      'assets/test/textures/block/unused.png': 'png',
    };
    const resolver = createResolver(files, { test: ['arcane_sentry'] });
    const result = await resolver.expand({
      group: 'test:block:arcane_sentry',
      id: 'test:arcane_sentry',
      kind: 'block',
      files: [
        'assets/test/blockstates/arcane_sentry.json',
        'assets/test/models/block/arcane_sentry.json',
      ],
    });
    expect(expectedPaths(result)).toEqual(expectedPaths([
      'assets/test/blockstates/arcane_sentry.json',
      'assets/test/models/block/arcane_sentry.json',
      'assets/test/models/block/obj/rune_circle.obj',
      'assets/test/models/block/obj/rune_circle.mtl',
      'assets/test/textures/block/obj_only.png',
      'assets/test/textures/block/obj_only.png.mcmeta',
      'assets/test/textures/block/particle.png',
    ]));
    expect(result).not.toContain('assets/test/textures/block/unused.png');
  });
});

describe('PlayerRelatedFileResolver OptiFine metadata', () => {
  it('adds CTM properties and their tiles for the selected block only', async () => {
    const files: Record<string, string> = {
      'assets/minecraft/blockstates/cobblestone.json': '{}',
      'assets/minecraft/models/block/cobblestone.json': '{}',
      'assets/minecraft/textures/block/cobblestone.png': 'png',
      'assets/minecraft/optifine/ctm/cobblestone/cobblestone.properties': [
        'matchBlocks=cobblestone',
        'method=ctm_compact',
        'tiles=0-1',
      ].join('\n'),
      'assets/minecraft/optifine/ctm/cobblestone/0.png': 'png',
      'assets/minecraft/optifine/ctm/cobblestone/1.png': 'png',
      'assets/minecraft/optifine/ctm/cobblestone/unused.png': 'png',
      'assets/minecraft/optifine/ctm/cobblestone/cobblestone2.png': 'png',
      'assets/minecraft/optifine/ctm/cobblestone/cobblestone_wall.properties': 'matchBlocks=cobblestone_wall',
      'assets/minecraft/optifine/ctm/cobblestone/cobblestone_wall.png': 'png',
      'assets/minecraft/optifine/ctm/numeric.properties': [
        'matchTiles=textures/blocks/cobblestone',
        'tiles=cobble_fix',
      ].join('\n'),
      'assets/minecraft/optifine/ctm/cobble_fix.png': 'png',
      'assets/minecraft/optifine/ctm/other.properties': [
        'matchBlocks=stone',
        'tiles=stone_fix',
      ].join('\n'),
      'assets/minecraft/optifine/ctm/stone_fix.png': 'png',
    };
    const resolver = createResolver(files, { minecraft: ['cobblestone', 'stone'] });
    const result = await resolver.expand({
      group: 'minecraft:block:cobblestone',
      id: 'minecraft:cobblestone',
      kind: 'block',
      files: [
        'assets/minecraft/blockstates/cobblestone.json',
        'assets/minecraft/models/block/cobblestone.json',
        'assets/minecraft/textures/block/cobblestone.png',
      ],
    });
    expect(expectedPaths(result)).toEqual(expectedPaths([
      'assets/minecraft/blockstates/cobblestone.json',
      'assets/minecraft/models/block/cobblestone.json',
      'assets/minecraft/textures/block/cobblestone.png',
      'assets/minecraft/optifine/ctm/cobblestone/cobblestone.properties',
      'assets/minecraft/optifine/ctm/cobblestone/0.png',
      'assets/minecraft/optifine/ctm/cobblestone/1.png',
      'assets/minecraft/optifine/ctm/cobblestone/cobblestone2.png',
      'assets/minecraft/optifine/ctm/numeric.properties',
      'assets/minecraft/optifine/ctm/cobble_fix.png',
    ]));
    expect(result).not.toContain('assets/minecraft/optifine/ctm/cobblestone/unused.png');
    expect(result).not.toContain('assets/minecraft/optifine/ctm/other.properties');
    expect(result).not.toContain('assets/minecraft/optifine/ctm/stone_fix.png');
  });

  it('adds OptiFine random entity variants and animation metadata for a selected texture', async () => {
    const files: Record<string, string> = {
      'assets/minecraft/textures/entity/chicken/chicken.png': 'png',
      'assets/minecraft/textures/entity/chicken/chicken.png.mcmeta': '{}',
      'assets/minecraft/optifine/random/entity/chicken.properties': 'skins.1=3\n',
      'assets/minecraft/optifine/random/entity/chicken2.png': 'png',
      'assets/minecraft/optifine/random/entity/chicken3.png': 'png',
      'assets/minecraft/optifine/random/entity/cow.properties': 'skins.1=2\n',
      'assets/minecraft/optifine/random/entity/cow2.png': 'png',
    };
    const resolver = createResolver(files, {});
    const result = await resolver.expand({
      group: 'minecraft:assets/minecraft/textures/entity/chicken:chicken',
      id: 'minecraft:chicken',
      files: ['assets/minecraft/textures/entity/chicken/chicken.png'],
    });
    expect(expectedPaths(result)).toEqual(expectedPaths([
      'assets/minecraft/textures/entity/chicken/chicken.png',
      'assets/minecraft/textures/entity/chicken/chicken.png.mcmeta',
      'assets/minecraft/optifine/random/entity/chicken.properties',
      'assets/minecraft/optifine/random/entity/chicken2.png',
      'assets/minecraft/optifine/random/entity/chicken3.png',
    ]));
    expect(result).not.toContain('assets/minecraft/optifine/random/entity/cow.properties');
    expect(result).not.toContain('assets/minecraft/optifine/random/entity/cow2.png');
  });

  it('does not attach entity random metadata to a block or item with the same base name', async () => {
    const files: Record<string, string> = {
      'assets/minecraft/blockstates/chicken.json': '{}',
      'assets/minecraft/models/block/chicken.json': '{}',
      'assets/minecraft/textures/block/chicken.png': 'png',
      'assets/minecraft/models/item/chicken.json': '{}',
      'assets/minecraft/textures/item/chicken.png': 'png',
      'assets/minecraft/textures/entity/chicken/chicken.png': 'png',
      'assets/minecraft/optifine/random/entity/chicken.properties': 'skins.1=2\n',
      'assets/minecraft/optifine/random/entity/chicken2.png': 'png',
      'assets/minecraft/optifine/anim/chicken/chicken.properties': [
        'from=~/anim/chicken/chicken.png',
        'to=textures/entity/chicken/chicken.png',
      ].join('\n'),
      'assets/minecraft/optifine/anim/chicken/chicken.png': 'png',
    };
    const resolver = createResolver(files, { minecraft: ['chicken'] });
    const block = await resolver.expand({
      group: 'minecraft:block:chicken',
      id: 'minecraft:chicken',
      kind: 'block',
      files: [
        'assets/minecraft/blockstates/chicken.json',
        'assets/minecraft/models/block/chicken.json',
        'assets/minecraft/textures/block/chicken.png',
      ],
    });
    const item = await resolver.expand({
      group: 'minecraft:item:chicken',
      id: 'minecraft:chicken',
      files: [
        'assets/minecraft/models/item/chicken.json',
        'assets/minecraft/textures/item/chicken.png',
      ],
    });
    const entity = await resolver.expand({
      group: 'minecraft:assets/minecraft/textures/entity/chicken:chicken',
      id: 'minecraft:chicken',
      files: ['assets/minecraft/textures/entity/chicken/chicken.png'],
    });
    for (const result of [block, item]) {
      expect(result).not.toContain('assets/minecraft/optifine/random/entity/chicken.properties');
      expect(result).not.toContain('assets/minecraft/optifine/random/entity/chicken2.png');
      expect(result).not.toContain('assets/minecraft/optifine/anim/chicken/chicken.properties');
    }
    expect(entity).toContain('assets/minecraft/optifine/random/entity/chicken.properties');
    expect(entity).toContain('assets/minecraft/optifine/random/entity/chicken2.png');
    expect(entity).toContain('assets/minecraft/optifine/anim/chicken/chicken.properties');
  });
});
