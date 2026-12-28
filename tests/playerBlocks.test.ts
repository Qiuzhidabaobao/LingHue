import { describe, expect, it } from 'vitest';
import { buildPlayerCatalog } from '@shared/player';
import type { PlayerPackFile } from '@shared/player';
import { atlasIndex } from '@shared/atlas';
import {
  analyzePlayerBlocks,
  playerEntityLabel,
  parsePlayerLangFile,
  playerBlockLabel,
  reconcilePlayerBlockSelections,
  stripMinecraftFormatting,
} from '@shared/playerBlocks';
import type {
  PlayerBlockAnalysis,
  PlayerBlockGroupDraft,
  PlayerBlockPackInput,
  PlayerBlockTextReader,
} from '@shared/playerBlocks';

const HASH = '0'.repeat(64);

function file(filePath: string): PlayerPackFile {
  return { path: filePath, size: 1, hash: HASH };
}

function pack(id: string, name: string, paths: string[]): PlayerBlockPackInput {
  return { info: { id, name }, files: paths.map(file) };
}

function reader(texts: Record<string, Record<string, string>>): PlayerBlockTextReader {
  return async (packId, filePath) => texts[packId]?.[filePath] ?? null;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function groupOf(analysis: PlayerBlockAnalysis, key: string): PlayerBlockGroupDraft {
  const group = analysis.groups.find((candidate) => candidate.group === key);
  if (!group) throw new Error(`missing group: ${key}`);
  return group;
}

function filesOf(group: PlayerBlockGroupDraft, packId: string): string[] {
  return group.packs.find((entry) => entry.packId === packId)?.files ?? [];
}

describe('player block analysis', () => {
  it('groups a blockstate through a differently named custom model and its textures', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/beehive.json',
      'assets/minecraft/models/block/bee_hive.json',
      'assets/minecraft/textures/block/bee_hive.png',
      'assets/minecraft/textures/block/bee_hive.png.mcmeta',
      'assets/minecraft/lang/zh_CN.lang',
      'assets/minecraft/lang/en_us.json',
    ]);
    const texts = {
      a: {
        'assets/minecraft/blockstates/beehive.json': json({
          variants: { '': { model: 'minecraft:block/bee_hive' } },
        }),
        'assets/minecraft/models/block/bee_hive.json': json({
          textures: { all: 'block/bee_hive', particle: '#all' },
          elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: '#all' } } }],
        }),
        'assets/minecraft/lang/zh_CN.lang': 'block.minecraft.beehive=§a蜂巢§r\n',
        'assets/minecraft/lang/en_us.json': json({ 'block.minecraft.beehive': 'Beehive' }),
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    expect(analysis.groups.map((group) => group.group)).toEqual(['minecraft:block:beehive']);
    const beehive = groupOf(analysis, 'minecraft:block:beehive');
    expect(beehive.label).toBe('蜂巢');
    expect(beehive.category).toBe('建筑方块');
    expect(filesOf(beehive, 'a')).toEqual([
      'assets/minecraft/blockstates/beehive.json',
      'assets/minecraft/lang/en_us.json',
      'assets/minecraft/lang/zh_CN.lang',
      'assets/minecraft/models/block/bee_hive.json',
      'assets/minecraft/textures/block/bee_hive.png',
      'assets/minecraft/textures/block/bee_hive.png.mcmeta',
    ].filter((entry) => !entry.includes('/lang/')));
    expect(filesOf(beehive, 'a')).not.toContain('assets/minecraft/lang/zh_CN.lang');
    // The model/texture name must not spawn a second block group.
    expect(analysis.groups.some((group) => group.group === 'minecraft:block:bee_hive')).toBe(false);
    // Old flat selections for the model-named group can still be remapped safely.
    expect(analysis.aliases['minecraft:block:bee_hive']).toEqual(['minecraft:block:beehive']);
  });

  it('groups doors, stairs and fences with all variants, parent chains and textures', async () => {
    const paths = [
      'assets/minecraft/blockstates/oak_door.json',
      'assets/minecraft/blockstates/oak_stairs.json',
      'assets/minecraft/blockstates/oak_fence.json',
      'assets/minecraft/models/block/oak_door_bottom_left.json',
      'assets/minecraft/models/block/oak_door_bottom_right.json',
      'assets/minecraft/models/block/oak_door_top_left.json',
      'assets/minecraft/models/block/oak_door_top_right.json',
      'assets/minecraft/models/block/door_bottom_left.json',
      'assets/minecraft/models/block/oak_stairs.json',
      'assets/minecraft/models/block/oak_stairs_inner.json',
      'assets/minecraft/models/block/oak_stairs_outer.json',
      'assets/minecraft/models/block/oak_fence_post.json',
      'assets/minecraft/models/block/oak_fence_side.json',
      'assets/minecraft/models/block/fence_post.json',
      'assets/minecraft/textures/block/oak_door_bottom.png',
      'assets/minecraft/textures/block/oak_door_top.png',
      'assets/minecraft/textures/block/oak_planks.png',
    ];
    const model = (parent: string | null, slot: string, texture: string) =>
      json({ ...(parent ? { parent } : {}), textures: { [slot]: texture } });
    const texts = {
      a: {
        'assets/minecraft/blockstates/oak_door.json': json({
          variants: {
            'facing=north,half=lower,hinge=left,open=false': {
              model: 'minecraft:block/oak_door_bottom_left',
            },
            'facing=north,half=lower,hinge=right,open=false': {
              model: 'minecraft:block/oak_door_bottom_right',
            },
            'facing=north,half=upper,hinge=left,open=false': {
              model: 'minecraft:block/oak_door_top_left',
            },
            'facing=north,half=upper,hinge=right,open=false': {
              model: 'minecraft:block/oak_door_top_right',
            },
          },
        }),
        'assets/minecraft/blockstates/oak_stairs.json': json({
          variants: {
            'facing=north,half=bottom,shape=straight': { model: 'minecraft:block/oak_stairs' },
            'facing=north,half=bottom,shape=inner_left': { model: 'minecraft:block/oak_stairs_inner' },
            'facing=north,half=bottom,shape=outer_left': { model: 'minecraft:block/oak_stairs_outer' },
          },
        }),
        'assets/minecraft/blockstates/oak_fence.json': json({
          multipart: [
            { apply: { model: 'minecraft:block/oak_fence_post' } },
            { when: { north: 'true' }, apply: { model: 'minecraft:block/oak_fence_side' } },
          ],
        }),
        'assets/minecraft/models/block/oak_door_bottom_left.json': model(
          'minecraft:block/door_bottom_left',
          'bottom',
          'block/oak_door_bottom',
        ),
        'assets/minecraft/models/block/oak_door_bottom_right.json': model(
          'minecraft:block/door_bottom_left',
          'bottom',
          'block/oak_door_bottom',
        ),
        'assets/minecraft/models/block/oak_door_top_left.json': model(
          'minecraft:block/door_bottom_left',
          'top',
          'block/oak_door_top',
        ),
        'assets/minecraft/models/block/oak_door_top_right.json': model(
          'minecraft:block/door_bottom_left',
          'top',
          'block/oak_door_top',
        ),
        'assets/minecraft/models/block/door_bottom_left.json': json({
          textures: { bottom: 'block/oak_door_bottom', top: 'block/oak_door_top' },
        }),
        'assets/minecraft/models/block/oak_stairs.json': model(null, 'all', 'block/oak_planks'),
        'assets/minecraft/models/block/oak_stairs_inner.json': model(
          'minecraft:block/oak_stairs',
          'all',
          'block/oak_planks',
        ),
        'assets/minecraft/models/block/oak_stairs_outer.json': model(
          'minecraft:block/oak_stairs',
          'all',
          'block/oak_planks',
        ),
        'assets/minecraft/models/block/oak_fence_post.json': model(
          'minecraft:block/fence_post',
          'all',
          'block/oak_planks',
        ),
        'assets/minecraft/models/block/oak_fence_side.json': model(
          'minecraft:block/fence_post',
          'all',
          'block/oak_planks',
        ),
        'assets/minecraft/models/block/fence_post.json': json({
          textures: { all: 'block/oak_planks' },
        }),
      },
    };

    const analysis = await analyzePlayerBlocks([pack('a', 'Pack A', paths)], reader(texts));
    expect(analysis.groups.map((group) => group.group).sort()).toEqual([
      'minecraft:block:oak_door',
      'minecraft:block:oak_fence',
      'minecraft:block:oak_stairs',
    ]);
    const door = filesOf(groupOf(analysis, 'minecraft:block:oak_door'), 'a');
    expect(door).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/oak_door.json',
        'assets/minecraft/models/block/oak_door_bottom_left.json',
        'assets/minecraft/models/block/oak_door_bottom_right.json',
        'assets/minecraft/models/block/oak_door_top_left.json',
        'assets/minecraft/models/block/oak_door_top_right.json',
        'assets/minecraft/models/block/door_bottom_left.json',
        'assets/minecraft/textures/block/oak_door_bottom.png',
        'assets/minecraft/textures/block/oak_door_top.png',
      ]),
    );
    const stairs = filesOf(groupOf(analysis, 'minecraft:block:oak_stairs'), 'a');
    expect(stairs).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/oak_stairs.json',
        'assets/minecraft/models/block/oak_stairs.json',
        'assets/minecraft/models/block/oak_stairs_inner.json',
        'assets/minecraft/models/block/oak_stairs_outer.json',
        'assets/minecraft/textures/block/oak_planks.png',
      ]),
    );
    const fence = filesOf(groupOf(analysis, 'minecraft:block:oak_fence'), 'a');
    expect(fence).toEqual(
      expect.arrayContaining([
        'assets/minecraft/blockstates/oak_fence.json',
        'assets/minecraft/models/block/oak_fence_post.json',
        'assets/minecraft/models/block/oak_fence_side.json',
        'assets/minecraft/models/block/fence_post.json',
        'assets/minecraft/textures/block/oak_planks.png',
      ]),
    );
    expect(analysis.groups.some((group) => group.group === 'minecraft:block:oak_stairs_inner')).toBe(
      false,
    );
    expect(analysis.groups.some((group) => group.group === 'minecraft:block:fence_post')).toBe(false);
  });

  it('merges cross-pack texture overrides into one block group and leaves unreferenced textures flat', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/textures/block/stone_shared.png',
    ]);
    const packB = pack('b', 'Pack B', [
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/textures/block/stone_shared.png',
      'assets/minecraft/textures/block/stone_shared.png.mcmeta',
      'assets/minecraft/textures/block/lamp_side.png',
    ]);
    const texts = {
      a: {
        'assets/minecraft/blockstates/stone.json': json({
          variants: { '': { model: 'minecraft:block/stone' } },
        }),
        'assets/minecraft/models/block/stone.json': json({ textures: { all: 'block/stone_shared' } }),
      },
      b: {},
    };

    const analysis = await analyzePlayerBlocks([packA, packB], reader(texts));
    expect(analysis.groups.map((group) => group.group)).toEqual(['minecraft:block:stone']);
    const stone = groupOf(analysis, 'minecraft:block:stone');
    expect(stone.packs.map((entry) => entry.packId)).toEqual(['a', 'b']);
    expect(filesOf(stone, 'a')).toEqual([
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/textures/block/stone_shared.png',
    ]);
    expect(filesOf(stone, 'b')).toEqual([
      'assets/minecraft/textures/block/stone.png',
    ]);
    // A bare texture with no blockstate/model anywhere stays flat instead of
    // inventing a block group (legacy textures/blocks can contain mob/item art).
    expect(analysis.groups.some((group) => group.group === 'minecraft:block:lamp')).toBe(false);
  });

  it('keeps differently named model dependencies and unreferenced textures local to each pack', async () => {
    const state = 'assets/minecraft/blockstates/stone.json';
    const model = 'assets/minecraft/models/block/stone.json';
    const parent = 'assets/minecraft/models/block/template.json';
    const stone = 'assets/minecraft/textures/block/stone.png';
    const dirt = 'assets/minecraft/textures/block/dirt.png';
    const packA = pack('a', 'A', [state, model, parent, stone, dirt, dirt + '.mcmeta']);
    const packB = pack('b', 'B', [state, model, parent, dirt, dirt + '.mcmeta']);
    const shared = {
      [state]: json({ variants: { '': { model: 'block/stone' } } }),
      [model]: json({ parent: 'block/template' }),
    };
    const read = reader({
      a: { ...shared, [parent]: json({ textures: { all: 'block/stone' } }) },
      b: { ...shared, [parent]: json({ textures: { all: 'block/dirt' } }) },
    });
    for (const packs of [[packA, packB], [packB, packA]]) {
      const analysis = await analyzePlayerBlocks(packs, read);
      const block = groupOf(analysis, 'minecraft:block:stone');
      expect(filesOf(block, 'a')).toEqual([state, model, parent, stone].sort());
      expect(filesOf(block, 'b')).toEqual([state, model, parent, dirt, dirt + '.mcmeta'].sort());
      const catalog = buildPlayerCatalog(packs, {}, analysis);
      const flat = catalog.groups.find((group) => group.group === 'minecraft:block:dirt');
      expect(flat?.candidates.map((entry) => entry.packId)).toEqual(['a']);
    }
  });

  it('does not let another pack claim independent models or supply missing parent references', async () => {
    const state = 'assets/minecraft/blockstates/lamp.json';
    const lamp = 'assets/minecraft/models/block/lamp.json';
    const ruby = 'assets/minecraft/models/block/ruby.json';
    const missing = 'assets/minecraft/models/block/missing.json';
    const unrelated = 'assets/minecraft/textures/block/other.png';
    const packA = pack('a', 'A', [state, lamp, ruby, unrelated]);
    const packB = pack('b', 'B', [state, ruby, missing, unrelated]);
    const analysis = await analyzePlayerBlocks([packA, packB], reader({
      a: {
        [state]: json({ variants: { '': { model: 'block/lamp' } } }),
        [lamp]: json({ parent: 'block/missing' }),
        [ruby]: json({ textures: { all: 'block/other' } }),
      },
      b: {
        [state]: json({ variants: { '': { model: 'block/ruby' } } }),
        [ruby]: json({ parent: 'block/missing' }),
        [missing]: json({ textures: { all: 'block/other' } }),
      },
    }));
    const lamps = groupOf(analysis, 'minecraft:block:lamp');
    expect(filesOf(lamps, 'a')).toEqual([state, lamp]);
    expect(filesOf(lamps, 'b')).toEqual([state, ruby, missing, unrelated].sort());
    expect(groupOf(analysis, 'minecraft:block:ruby').packs).toEqual([
      { packId: 'a', files: [ruby, unrelated] },
    ]);
  });

  it('does not make a pack with only a shared dependency texture a block candidate', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/textures/block/stone_shared.png',
    ]);
    const packC = pack('c', 'Pack C', [
      'assets/minecraft/textures/block/stone_shared.png',
      'assets/minecraft/textures/block/stone_shared.png.mcmeta',
    ]);
    const analysis = await analyzePlayerBlocks([packA, packC], reader({
      a: {
        'assets/minecraft/blockstates/stone.json': json({
          variants: { '': { model: 'minecraft:block/stone' } },
        }),
        'assets/minecraft/models/block/stone.json': json({ textures: { all: 'block/stone_shared' } }),
      },
      c: {},
    }));
    const stone = groupOf(analysis, 'minecraft:block:stone');
    expect(stone.packs.map((entry) => entry.packId)).toEqual(['a']);
  });

  it('does not claim a texture referenced by a differently named block as its own group', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/beetroots.json',
      'assets/minecraft/models/block/beetroots_stage0.json',
      'assets/minecraft/textures/block/beetroots_stage0.png',
    ]);
    const texts = {
      a: {
        'assets/minecraft/blockstates/beetroots.json': json({
          variants: { 'age=0': { model: 'minecraft:block/beetroots_stage0' } },
        }),
        'assets/minecraft/models/block/beetroots_stage0.json': json({
          textures: { crop: 'block/beetroots_stage0' },
        }),
      },
    };
    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    expect(analysis.groups.map((group) => group.group)).toEqual(['minecraft:block:beetroots']);
    const beetroots = groupOf(analysis, 'minecraft:block:beetroots');
    expect(beetroots.blockId).toBe('beetroots');
    expect(filesOf(beetroots, 'a')).toContain(
      'assets/minecraft/textures/block/beetroots_stage0.png',
    );
  });

  it('tolerates missing files, rejected reads and malformed JSON', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/broken.json',
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/textures/block/stone.png',
    ]);
    const texts = {
      a: {
        'assets/minecraft/blockstates/stone.json': json({
          variants: { '': { model: 'minecraft:block/stone' } },
        }),
        'assets/minecraft/models/block/stone.json': '{ broken json',
      },
    };
    const rejecting: PlayerBlockTextReader = async (packId, filePath) => {
      if (filePath === 'assets/minecraft/blockstates/broken.json') {
        throw new Error('disk read failed');
      }
      return reader(texts)(packId, filePath);
    };
    const analysis = await analyzePlayerBlocks([packA], rejecting);
    expect(analysis.groups.map((group) => group.group).sort()).toEqual([
      'minecraft:block:broken',
      'minecraft:block:stone',
    ]);
    expect(filesOf(groupOf(analysis, 'minecraft:block:broken'), 'a')).toEqual([
      'assets/minecraft/blockstates/broken.json',
    ]);
    // The malformed model yields no texture refs, but the base-id texture still
    // populates the stone group instead of creating a second group.
    expect(filesOf(groupOf(analysis, 'minecraft:block:stone'), 'a')).toEqual([
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/textures/block/stone.png',
    ]);
  });
});

describe('player entity model grouping', () => {
  it('attaches a pig CEM model to pig and saddle textures and consumes its flat model group', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/textures/entity/pig/pig.png',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
      'assets/minecraft/textures/entity/pig/pig_saddle.png',
      'assets/minecraft/textures/entity/piglin/piglin.png',
      'assets/minecraft/lang/zh_cn.json',
    ]);
    const texts = {
      a: {
        'assets/minecraft/optifine/cem/pig.jem': json({ models: [] }),
        'assets/minecraft/lang/zh_cn.json': json({ 'entity.minecraft.pig': '§a小猪§r' }),
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const pigKey = 'minecraft:assets/minecraft/textures/entity/pig:pig';
    const saddleKey = 'minecraft:assets/minecraft/textures/entity/pig:pig_saddle';
    const pig = groupOf(analysis, pigKey);
    expect(pig.kind).toBe('entity');
    expect(pig.id).toBe('minecraft:pig');
    expect(pig.label).toBe('小猪');
    expect(pig.category).toBe('生物');
    expect(filesOf(pig, 'a')).toEqual([
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/textures/entity/pig/pig.png',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
    ]);
    const saddle = groupOf(analysis, saddleKey);
    expect(saddle.kind).toBe('entity');
    expect(saddle.label).toBe('小猪');
    expect(filesOf(saddle, 'a')).toEqual([
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/textures/entity/pig/pig_saddle.png',
    ]);
    // `pig` must not swallow the unrelated `piglin` texture.
    expect(analysis.groups.some((group) => group.group.includes('piglin'))).toBe(false);

    const pigFile = file('assets/minecraft/optifine/cem/pig.jem');
    const modelGroup = atlasIndex([pigFile], [], {}).get(pigFile.path)!.group;
    expect(analysis.aliases[modelGroup]).toEqual([pigKey, saddleKey]);

    const catalog = buildPlayerCatalog([packA], {}, analysis);
    const catalogPig = catalog.groups.find((group) => group.group === pigKey)!;
    expect(catalogPig.kind).toBe('entity');
    expect(catalogPig.id).toBe('minecraft:pig');
    expect(catalogPig.label).toBe('小猪');
    expect(catalogPig.candidates[0]!.files.map((entry) => entry.path).slice().sort()).toEqual(
      filesOf(pig, 'a').slice().sort(),
    );
    expect(catalog.groups.some((group) => group.group.includes('/optifine/cem:'))).toBe(false);
    const piglin = catalog.groups.find(
      (group) => group.group === 'minecraft:assets/minecraft/textures/entity/piglin:piglin',
    )!;
    expect(piglin.kind).toBeUndefined();
  });

  it('includes the referenced chicken jpm parts and falls back to sibling parts for broken jem files', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/optifine/cem/chicken.jem',
      'assets/minecraft/optifine/cem/chicken_head.jpm',
      'assets/minecraft/optifine/cem/chicken_bill.jpm',
      'assets/minecraft/optifine/cem/chicken_extra.jpm',
      'assets/minecraft/textures/entity/chicken.png',
      'assets/minecraft/optifine/cem/cow.jem',
      'assets/minecraft/optifine/cem/cow_body.jpm',
      'assets/minecraft/textures/entity/cow.png',
    ]);
    const texts = {
      a: {
        'assets/minecraft/optifine/cem/chicken.jem': json({
          models: [{ model: 'chicken_head.jpm' }, { model: 'chicken_bill.jpm' }],
        }),
        'assets/minecraft/optifine/cem/cow.jem': '{ broken',
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const chicken = groupOf(analysis, 'minecraft:assets/minecraft/textures/entity:chicken');
    expect(chicken.kind).toBe('entity');
    expect(filesOf(chicken, 'a')).toEqual([
      'assets/minecraft/optifine/cem/chicken.jem',
      'assets/minecraft/optifine/cem/chicken_bill.jpm',
      'assets/minecraft/optifine/cem/chicken_head.jpm',
      'assets/minecraft/textures/entity/chicken.png',
    ]);
    const cow = groupOf(analysis, 'minecraft:assets/minecraft/textures/entity:cow');
    expect(cow.kind).toBe('entity');
    expect(filesOf(cow, 'a')).toEqual([
      'assets/minecraft/optifine/cem/cow.jem',
      'assets/minecraft/optifine/cem/cow_body.jpm',
      'assets/minecraft/textures/entity/cow.png',
    ]);
  });

  it('attaches a GeckoLib geo model to underscore texture variants and uses entity lang labels', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/mana-and-artifice/geo/demon_imp.geo.json',
      'assets/mana-and-artifice/textures/entity/demon_imp_t1.png',
      'assets/mana-and-artifice/textures/entity/demon_imp_t2.png',
      'assets/mana-and-artifice/textures/entity/demon_imp_t3.png',
      'assets/mana-and-artifice/textures/entity/other_mob.png',
      'assets/mana-and-artifice/lang/zh_cn.json',
      'assets/mana-and-artifice/lang/en_us.json',
    ]);
    const texts = {
      a: {
        'assets/mana-and-artifice/lang/zh_cn.json': json({
          'entity.mana-and-artifice.demon_imp': '小恶魔',
        }),
        'assets/mana-and-artifice/lang/en_us.json': json({
          'entity.mana-and-artifice.demon_imp': 'Imp',
        }),
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const namespace = 'mana-and-artifice:assets/mana-and-artifice/textures/entity';
    for (const variant of ['demon_imp_t1', 'demon_imp_t2', 'demon_imp_t3']) {
      const group = groupOf(analysis, `${namespace}:${variant}`);
      expect(group.kind).toBe('entity');
      expect(group.label).toBe('小恶魔');
      expect(filesOf(group, 'a')).toEqual([
        'assets/mana-and-artifice/geo/demon_imp.geo.json',
        `assets/mana-and-artifice/textures/entity/${variant}.png`,
      ]);
    }
    expect(analysis.groups.some((group) => group.group.endsWith(':other_mob'))).toBe(false);
    expect(playerEntityLabel('mana-and-artifice', 'demon_imp', [])).toBeNull();
    expect(playerEntityLabel('minecraft', 'chest', [{ 'block.minecraft.chest': '箱子' }])).toBe('箱子');
    expect(playerEntityLabel('minecraft', 'pig', [{ 'block.minecraft.pig': '错误', 'entity.minecraft.pig': '猪' }])).toBe('猪');

    const catalog = buildPlayerCatalog([packA], {}, analysis);
    expect(catalog.groups.some((group) => group.group.includes('/geo:'))).toBe(false);
    const other = catalog.groups.find((group) => group.group === `${namespace}:other_mob`)!;
    expect(other.kind).toBeUndefined();
  });

  it('keeps the anchor label when models with different entity names match one texture group', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/geo/pig.geo.json',
      'assets/minecraft/geo/pig_zombie.geo.json',
      'assets/minecraft/textures/entity/pig_zombie.png',
      'assets/minecraft/lang/zh_cn.json',
    ]);
    const texts = {
      a: {
        'assets/minecraft/lang/zh_cn.json': json({
          'entity.minecraft.pig': '猪',
          'entity.minecraft.pig_zombie': '僵尸猪人',
        }),
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const group = groupOf(analysis, 'minecraft:assets/minecraft/textures/entity:pig_zombie');
    expect(group.kind).toBe('entity');
    // Both geo models match (`pig` by underscore suffix, `pig_zombie` exactly), but
    // their different lang names must not overwrite the anchor label.
    expect(group.label).toBe('pig zombie');
    expect(filesOf(group, 'a')).toEqual([
      'assets/minecraft/geo/pig.geo.json',
      'assets/minecraft/geo/pig_zombie.geo.json',
      'assets/minecraft/textures/entity/pig_zombie.png',
    ]);
  });

  it('keeps the anchor label when one matching model has no entity translation', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/geo/pig.geo.json',
      'assets/minecraft/geo/pig_zombie.geo.json',
      'assets/minecraft/textures/entity/pig_zombie.png',
      'assets/minecraft/lang/zh_cn.json',
    ]);
    const texts = {
      a: {
        'assets/minecraft/lang/zh_cn.json': json({ 'entity.minecraft.pig': '猪' }),
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const group = groupOf(analysis, 'minecraft:assets/minecraft/textures/entity:pig_zombie');
    expect(group.kind).toBe('entity');
    expect(group.label).toBe('pig zombie');
  });

  it('associates chest, ender chest and trapped chest models with their own chest textures', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/optifine/cem/chest.jem',
      'assets/minecraft/optifine/cem/chest_base.jpm',
      'assets/minecraft/optifine/cem/chest_lid.jpm',
      'assets/minecraft/optifine/cem/chest_knob.jpm',
      'assets/minecraft/optifine/cem/ender_chest.jem',
      'assets/minecraft/optifine/cem/ender_chest_base.jpm',
      'assets/minecraft/optifine/cem/trapped_chest.jem',
      'assets/minecraft/optifine/cem/trapped_chest_base.jpm',
      'assets/minecraft/textures/entity/chest/normal.png',
      'assets/minecraft/textures/entity/chest/normal_left.png',
      'assets/minecraft/textures/entity/chest/normal_right.png',
      'assets/minecraft/textures/entity/chest/ender.png',
      'assets/minecraft/textures/entity/chest/trapped.png',
      'assets/minecraft/textures/entity/chest/christmas.png',
    ]);
    const texts = {
      a: {
        'assets/minecraft/optifine/cem/chest.jem': json({
          models: [
            { model: 'chest_base.jpm' },
            { model: 'chest_lid.jpm' },
            { model: 'chest_knob.jpm' },
          ],
        }),
        'assets/minecraft/optifine/cem/ender_chest.jem': json({
          models: [{ model: 'ender_chest_base.jpm' }],
        }),
        'assets/minecraft/optifine/cem/trapped_chest.jem': json({
          models: [{ model: 'trapped_chest_base.jpm' }],
        }),
      },
    };

    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const base = 'minecraft:assets/minecraft/textures/entity/chest';
    const normal = groupOf(analysis, `${base}:normal`);
    expect(normal.kind).toBe('entity');
    expect(normal.id).toBe('minecraft:normal');
    expect(filesOf(normal, 'a')).toEqual([
      'assets/minecraft/optifine/cem/chest.jem',
      'assets/minecraft/optifine/cem/chest_base.jpm',
      'assets/minecraft/optifine/cem/chest_knob.jpm',
      'assets/minecraft/optifine/cem/chest_lid.jpm',
      'assets/minecraft/textures/entity/chest/normal.png',
      'assets/minecraft/textures/entity/chest/normal_left.png',
      'assets/minecraft/textures/entity/chest/normal_right.png',
    ]);
    const ender = groupOf(analysis, `${base}:ender`);
    expect(ender.kind).toBe('entity');
    expect(filesOf(ender, 'a')).toEqual([
      'assets/minecraft/optifine/cem/ender_chest.jem',
      'assets/minecraft/optifine/cem/ender_chest_base.jpm',
      'assets/minecraft/textures/entity/chest/ender.png',
    ]);
    const trapped = groupOf(analysis, `${base}:trapped`);
    expect(trapped.kind).toBe('entity');
    expect(filesOf(trapped, 'a')).toEqual([
      'assets/minecraft/optifine/cem/trapped_chest.jem',
      'assets/minecraft/optifine/cem/trapped_chest_base.jpm',
      'assets/minecraft/textures/entity/chest/trapped.png',
    ]);
    expect(analysis.groups.some((group) => group.group === `${base}:christmas`)).toBe(false);

    const chestFile = file('assets/minecraft/optifine/cem/chest.jem');
    const chestModelGroup = atlasIndex([chestFile], [], {}).get(chestFile.path)!.group;
    expect(analysis.aliases[chestModelGroup]).toEqual([`${base}:normal`]);

    const catalog = buildPlayerCatalog([packA], {}, analysis);
    const christmas = catalog.groups.find((group) => group.group === `${base}:christmas`)!;
    expect(christmas.kind).toBeUndefined();
    expect(catalog.groups.some((group) => group.group.includes('/optifine/cem:'))).toBe(false);
  });

  it('merges entity group files across packs by the existing texture group key', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/textures/entity/pig/pig.png',
    ]);
    const packB = pack('b', 'Pack B', [
      'assets/minecraft/textures/entity/pig/pig.png',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
    ]);
    const texts = { a: { 'assets/minecraft/optifine/cem/pig.jem': json({ models: [] }) }, b: {} };

    const analysis = await analyzePlayerBlocks([packA, packB], reader(texts));
    const pig = groupOf(analysis, 'minecraft:assets/minecraft/textures/entity/pig:pig');
    expect(pig.packs.map((entry) => entry.packId)).toEqual(['a', 'b']);
    expect(filesOf(pig, 'a')).toEqual([
      'assets/minecraft/optifine/cem/pig.jem',
      'assets/minecraft/textures/entity/pig/pig.png',
    ]);
    expect(filesOf(pig, 'b')).toEqual([
      'assets/minecraft/textures/entity/pig/pig.png',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
    ]);
  });
});

describe('player block labels', () => {
  it('strips formatting codes and prefers zh_cn, then en_us, then legacy keys', () => {
    expect(stripMinecraftFormatting('§a石头§r')).toBe('石头');
    expect(stripMinecraftFormatting('§x§1§2§3§4§5§6Stone')).toBe('Stone');
    const zh = { 'block.minecraft.stone': '§a石头§r' };
    const en = { 'block.minecraft.stone': 'Stone' };
    expect(playerBlockLabel('minecraft', 'stone', [zh, en])).toBe('石头');
    expect(playerBlockLabel('minecraft', 'stone', [{}, en])).toBe('Stone');
    expect(
      playerBlockLabel('minecraft', 'oak_log', [{ 'tile.oak_log.name': '旧原木' }, en]),
    ).toBe('旧原木');
    expect(
      playerBlockLabel('modid', 'chair', [{ 'item.modid.chair.name': 'Legacy Chair' }]),
    ).toBe('Legacy Chair');
    expect(playerBlockLabel('minecraft', 'stone', [])).toBe('石头');
    expect(playerBlockLabel('minecraft', 'mystery_block', [])).toBe('mystery block');
  });

  it('parses legacy .lang and JSON language files', () => {
    expect(parsePlayerLangFile('assets/minecraft/lang/zh_CN.lang', 'block.minecraft.stone=§a石头\n')).toEqual({
      'block.minecraft.stone': '§a石头',
    });
    expect(
      parsePlayerLangFile('assets/minecraft/lang/en_us.json', json({ 'block.minecraft.stone': 'Stone' })),
    ).toEqual({ 'block.minecraft.stone': 'Stone' });
    expect(parsePlayerLangFile('assets/minecraft/lang/en_us.json', '{ broken')).toEqual({});
    expect(
      parsePlayerLangFile('assets/minecraft/lang/en_us.lang', 'block.minecraft.stone=Line\\nTwo'),
    ).toEqual({ 'block.minecraft.stone': 'Line\nTwo' });
  });
});

describe('player catalog block integration', () => {
  it('keeps flat item groups visible while block groups own their shared block textures', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/models/block/stone.json',
      'assets/minecraft/models/item/apple.json',
      'assets/minecraft/textures/item/apple.png',
      'assets/minecraft/items/apple.json',
      'assets/minecraft/textures/block/stone_shared.png',
    ]);
    const packB = pack('b', 'Pack B', [
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/textures/block/stone_shared.png',
      'assets/minecraft/textures/block/lamp_side.png',
    ]);
    const texts = {
      a: {
        'assets/minecraft/blockstates/stone.json': json({
          variants: { '': { model: 'minecraft:block/stone' } },
        }),
        'assets/minecraft/models/block/stone.json': json({ textures: { all: 'block/stone_shared' } }),
        'assets/minecraft/models/item/apple.json': json({
          parent: 'minecraft:item/generated',
          textures: { layer0: 'minecraft:item/apple' },
        }),
      },
      b: {},
    };
    const analysis = await analyzePlayerBlocks([packA, packB], reader(texts));
    const catalog = buildPlayerCatalog([packA, packB], {}, analysis);
    const stone = catalog.groups.find((group) => group.group === 'minecraft:block:stone')!;
    expect(stone.kind).toBe('block');
    expect(stone.candidates.map((candidate) => candidate.packId)).toEqual(['a', 'b']);
    expect(
      stone.candidates.find((candidate) => candidate.packId === 'b')!.files.map((entry) => entry.path),
    ).toEqual([
      'assets/minecraft/textures/block/stone.png',
    ]);
    const lamp = catalog.groups.find((group) => group.group === 'minecraft:block:lamp')!;
    expect(lamp.kind).toBeUndefined();
    const apple = catalog.groups.find((group) => group.group === 'minecraft:item:apple')!;
    expect(apple.kind).toBeUndefined();
    expect(apple.candidates[0]!.files.map((entry) => entry.path).sort()).toEqual([
      'assets/minecraft/items/apple.json',
      'assets/minecraft/models/item/apple.json',
      'assets/minecraft/textures/item/apple.png',
    ]);
    // The pack with an actual block model owns its shared texture; another pack
    // that only copies that dependency texture leaves it as a flat texture group.
    expect(catalog.groups.find((group) => group.group === 'minecraft:block:stone_shared')?.kind).toBeUndefined();
  });

  it('keeps item models/textures flat even when a block model references an item texture', async () => {
    const packA = pack('a', 'Pack A', [
      'assets/minecraft/blockstates/bar.json',
      'assets/minecraft/models/block/bar.json',
      'assets/minecraft/models/item/apple.json',
      'assets/minecraft/textures/item/apple.png',
      'assets/minecraft/items/apple.json',
    ]);
    const texts = {
      a: {
        'assets/minecraft/blockstates/bar.json': json({
          variants: { '': { model: 'minecraft:block/bar' } },
        }),
        'assets/minecraft/models/block/bar.json': json({ textures: { all: 'item/apple' } }),
        'assets/minecraft/models/item/apple.json': json({ textures: { layer0: 'item/apple' } }),
      },
    };
    const analysis = await analyzePlayerBlocks([packA], reader(texts));
    const catalog = buildPlayerCatalog([packA], {}, analysis);
    const bar = catalog.groups.find((group) => group.group === 'minecraft:block:bar')!;
    expect(bar.kind).toBe('block');
    expect(bar.candidates[0]!.files.map((entry) => entry.path)).toContain(
      'assets/minecraft/textures/item/apple.png',
    );
    const apple = catalog.groups.find((group) => group.group === 'minecraft:item:apple')!;
    expect(apple.kind).toBeUndefined();
    expect(apple.candidates[0]!.files.map((entry) => entry.path).sort()).toEqual([
      'assets/minecraft/items/apple.json',
      'assets/minecraft/models/item/apple.json',
      'assets/minecraft/textures/item/apple.png',
    ]);
  });
});

describe('stale block selection reconciliation', () => {
  const catalog = {
    groups: [
      { group: 'minecraft:block:beehive', candidates: [{ packId: 'a' }, { packId: 'b' }] },
      { group: 'minecraft:block:ambiguous', candidates: [{ packId: 'a' }] },
      { group: 'minecraft:item:apple', candidates: [{ packId: 'a' }] },
    ],
  };
  const aliases = {
    'minecraft:block:bee_hive': ['minecraft:block:beehive'],
    'minecraft:block:wide': ['minecraft:block:beehive', 'minecraft:block:ambiguous'],
    'minecraft:block:gone': [],
  };

  it('remaps an unambiguous consumed flat group and clears everything else', () => {
    expect(
      reconcilePlayerBlockSelections(catalog, aliases, {
        'minecraft:block:bee_hive': 'a',
        'minecraft:block:wide': 'a',
        'minecraft:block:gone': 'a',
        'minecraft:item:apple': 'a',
      }),
    ).toEqual({
      'minecraft:block:beehive': 'a',
      'minecraft:item:apple': 'a',
    });
  });

  it('never remaps to a group the selected pack does not own or overwrite an existing target', () => {
    expect(
      reconcilePlayerBlockSelections(catalog, aliases, {
        'minecraft:block:bee_hive': 'missing-pack',
      }),
    ).toEqual({});
    expect(
      reconcilePlayerBlockSelections(catalog, aliases, {
        'minecraft:block:bee_hive': 'a',
        'minecraft:block:beehive': 'b',
      }),
    ).toEqual({ 'minecraft:block:beehive': 'b' });
    expect(
      reconcilePlayerBlockSelections(catalog, aliases, {
        'minecraft:block:bee_hive': 'a',
        'minecraft:block:beehive': 'a',
      }),
    ).toEqual({ 'minecraft:block:beehive': 'a' });
  });
});
