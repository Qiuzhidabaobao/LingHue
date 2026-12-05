import { describe, expect, it } from 'vitest';
import {
  legacyBlockName,
  legacyBlockstateModelRef,
  legacyBlockstateName,
  legacyJavaAssetPath,
  legacyModelFileName,
  legacyParentRef,
  legacyTextureName,
  legacyTextureRef,
} from '../src/shared/export/legacyNames';

describe('legacyNames — block/texture stems', () => {
  it('maps the documented block families', () => {
    const cases: Array<[string, string]> = [
      ['grass_block', 'grass'],
      ['oak_planks', 'planks_oak'],
      ['spruce_planks', 'planks_spruce'],
      ['dark_oak_planks', 'planks_big_oak'],
      ['oak_log', 'log_oak'],
      ['dark_oak_log', 'log_big_oak'],
      ['oak_leaves', 'leaves_oak'],
      ['dark_oak_leaves', 'leaves_big_oak'],
      ['oak_sapling', 'sapling_oak'],
      ['dark_oak_sapling', 'sapling_roofed_oak'],
      ['white_wool', 'wool_colored_white'],
      ['light_gray_wool', 'wool_colored_silver'],
      ['white_concrete', 'concrete_white'],
      ['white_concrete_powder', 'concrete_powder_white'],
      ['white_terracotta', 'hardened_clay_stained_white'],
      ['terracotta', 'hardened_clay'],
      ['white_glazed_terracotta', 'glazed_terracotta_white'],
      ['white_carpet', 'carpet_white'],
      ['white_stained_glass', 'glass_white'],
      ['stone_bricks', 'stonebrick'],
      ['chiseled_stone_bricks', 'stonebrick_carved'],
      ['bricks', 'brick'],
      ['nether_bricks', 'nether_brick'],
      ['short_grass', 'tallgrass'],
      ['sugar_cane', 'reeds'],
      ['lily_pad', 'waterlily'],
    ];
    for (const [input, expected] of cases) {
      const result = legacyBlockName(input);
      expect(result.name, input).toBe(expected);
      expect(result.changed, input).toBe(true);
      expect(result.unmapped, input).toBe(false);
    }
  });

  it('keeps identity blocks and custom namespaces untouched', () => {
    expect(legacyBlockName('stone')).toEqual({ name: 'stone', changed: false, unmapped: false });
    expect(legacyBlockName('oak_stairs')).toEqual({ name: 'oak_stairs', changed: false, unmapped: false });
    const custom = legacyBlockName('mypack:oak_planks');
    expect(custom.name).toBe('mypack:oak_planks');
    expect(custom.changed).toBe(false);
    expect(custom.customNamespace).toBe(true);
  });

  it('flags modern families with no 1.12.2 counterpart', () => {
    for (const name of ['mangrove_planks', 'cherry_door', 'stripped_oak_log', 'deepslate_bricks']) {
      const result = legacyBlockName(name);
      expect(result.unmapped, name).toBe(true);
      expect(result.name, name).toBe(name);
    }
    // Arbitrary custom texture names must not be reported.
    expect(legacyBlockName('my_cool_texture').unmapped).toBe(false);
  });

  it('handles suffixed texture stems and doors', () => {
    const cases: Array<[string, string]> = [
      ['grass_block_top', 'grass_top'],
      ['grass_block_side', 'grass_side'],
      ['grass_block_side_overlay', 'grass_side_overlay'],
      ['grass_block_snow', 'grass_side_snowed'],
      ['oak_log_top', 'log_oak_top'],
      ['dirt_path_top', 'grass_path_top'],
      ['dirt_path_side', 'grass_path_side'],
      ['oak_door_top', 'door_wood_upper'],
      ['oak_door_bottom', 'door_wood_lower'],
      ['dark_oak_door_top', 'door_dark_oak_upper'],
      ['iron_door_bottom', 'door_iron_lower'],
      ['oak_trapdoor', 'trapdoor'],
      ['white_stained_glass_pane_top', 'glass_pane_top_white'],
    ];
    for (const [input, expected] of cases) {
      const result = legacyTextureName('block', input);
      expect(result.name, input).toBe(expected);
      expect(result.changed, input).toBe(true);
    }

    expect(legacyTextureName('item', 'oak_door')).toMatchObject({ name: 'door_wood', changed: true });
    expect(legacyTextureName('item', 'spruce_door')).toMatchObject({ name: 'door_spruce', changed: true });
    expect(legacyTextureName('item', 'oak_sign')).toMatchObject({ name: 'sign', changed: true });
    expect(legacyTextureName('item', 'white_wool').name).toBe('wool_colored_white');
    // The existing version transform keeps mapping filled_map → map.
    expect(legacyTextureName('item', 'filled_map').changed).toBe(false);
  });
});

describe('legacyNames — blockstate / model file names', () => {
  it('renames only blockstate files whose block ID changed', () => {
    expect(legacyBlockstateName('grass_block')).toMatchObject({ name: 'grass', changed: true });
    expect(legacyBlockstateName('oak_door')).toMatchObject({ name: 'wooden_door', changed: true });
    expect(legacyBlockstateName('oak_fence')).toMatchObject({ name: 'fence', changed: true });
    expect(legacyBlockstateName('bricks')).toMatchObject({ name: 'brick_block', changed: true });
    expect(legacyBlockstateName('white_terracotta')).toMatchObject({
      name: 'white_stained_hardened_clay',
      changed: true,
    });
    expect(legacyBlockstateName('light_gray_wool')).toMatchObject({ name: 'silver_wool', changed: true });
    // 1.12.2 signs are block entities: no blockstate asset exists.
    expect(legacyBlockstateName('oak_sign')).toMatchObject({ name: 'oak_sign', changed: false, unmapped: true });
    // All-bark "wood" blocks were only added in 1.13.
    expect(legacyBlockstateName('oak_wood')).toMatchObject({ name: 'oak_wood', changed: false, unmapped: true });

    // These keep their modern blockstate file name in 1.12.2.
    for (const name of ['oak_planks', 'white_wool', 'white_concrete', 'white_carpet', 'oak_slab', 'stone_pressure_plate']) {
      expect(legacyBlockstateName(name), name).toMatchObject({ name, changed: false, unmapped: false });
    }
  });

  it('renames model files including colours, slabs, stairs and doors', () => {
    const cases: Array<[string, string]> = [
      ['grass_block', 'grass_normal'],
      ['grass_block_snow', 'grass_snowed'],
      ['white_carpet', 'carpet_white'],
      ['light_gray_carpet', 'carpet_silver'],
      ['white_terracotta', 'hardened_clay_white'],
      ['oak_slab', 'half_slab_oak'],
      ['oak_slab_top', 'upper_slab_oak'],
      ['cobblestone_slab', 'half_slab_cobblestone'],
      ['oak_stairs_inner', 'oak_inner_stairs'],
      ['oak_stairs_outer', 'oak_outer_stairs'],
      ['cobblestone_stairs', 'stone_stairs'],
      ['cobblestone_stairs_inner', 'stone_inner_stairs'],
      ['stone_bricks', 'stonebrick_normal'],
      ['chiseled_stone_bricks', 'stonebrick_chiseled'],
      ['bricks', 'brick'],
      ['oak_door_bottom_left', 'wooden_door_bottom'],
      ['oak_door_bottom_right', 'wooden_door_bottom_rh'],
      ['oak_door_bottom_left_open', 'wooden_door_bottom_rh'],
      ['oak_door_bottom', 'wooden_door_bottom'],
      ['spruce_door_bottom', 'spruce_door_bottom'],
      ['oak_door_top_rh', 'wooden_door_top_rh'],
      ['spruce_door_bottom_left', 'spruce_door_bottom'],
      ['iron_door_top_right', 'iron_door_top_rh'],
      ['oak_trapdoor_bottom', 'wooden_trapdoor_bottom'],
      ['oak_fence_post', 'fence_post'],
      ['oak_fence_gate', 'oak_fence_gate_closed'],
      ['oak_fence_gate_wall', 'oak_wall_gate_closed'],
      ['spruce_fence_gate_open', 'spruce_fence_gate_open'],
      ['oak_button', 'wooden_button'],
      ['oak_pressure_plate', 'wooden_pressure_plate_up'],
      ['stone_pressure_plate', 'stone_pressure_plate_up'],
      ['heavy_weighted_pressure_plate', 'heavy_pressure_plate_up'],
      ['light_weighted_pressure_plate_down', 'light_pressure_plate_down'],
      ['short_grass', 'tall_grass'],
    ];
    for (const [input, expected] of cases) {
      expect(legacyModelFileName(input).name, input).toBe(expected);
    }

    // Plain wood models already use the modern name in 1.12.2.
    expect(legacyModelFileName('oak_planks')).toMatchObject({ name: 'oak_planks', changed: false });
    expect(legacyModelFileName('spruce_log')).toMatchObject({ name: 'spruce_log', changed: false });

    // Unsupported model families are flagged, not silently renamed.
    expect(legacyModelFileName('oak_sign').unmapped).toBe(true);
    expect(legacyModelFileName('oak_wood').unmapped).toBe(true);
    expect(legacyModelFileName('mangrove_slab').unmapped).toBe(true);
  });
});

describe('legacyNames — JSON references', () => {
  it('rewrites texture references with the legacy folder', () => {
    expect(legacyTextureRef('block/oak_planks')).toMatchObject({ name: 'blocks/planks_oak', changed: true });
    expect(legacyTextureRef('minecraft:block/white_wool')).toMatchObject({
      name: 'minecraft:blocks/wool_colored_white',
    });
    expect(legacyTextureRef('block/grass_block_top')).toMatchObject({ name: 'blocks/grass_top' });
    expect(legacyTextureRef('item/oak_door')).toMatchObject({ name: 'items/door_wood' });
    expect(legacyTextureRef('block/stone')).toMatchObject({ name: 'blocks/stone', changed: true });
    expect(legacyTextureRef('#all')).toEqual({ name: '#all', changed: false, unmapped: false });
    expect(legacyTextureRef('mypack:block/stone').name).toBe('mypack:block/stone');
  });

  it('rewrites blockstate model refs to flat 1.12.2 names', () => {
    expect(legacyBlockstateModelRef('minecraft:block/oak_planks')).toMatchObject({
      name: 'oak_planks',
      changed: true,
    });
    expect(legacyBlockstateModelRef('block/white_carpet')).toMatchObject({ name: 'carpet_white' });
    expect(legacyBlockstateModelRef('block/oak_slab')).toMatchObject({ name: 'half_slab_oak' });
    expect(legacyBlockstateModelRef('block/oak_slab_top')).toMatchObject({ name: 'upper_slab_oak' });
    expect(legacyBlockstateModelRef('block/grass_block')).toMatchObject({ name: 'grass_normal' });
    expect(legacyBlockstateModelRef('block/oak_fence_gate_wall')).toMatchObject({
      name: 'oak_wall_gate_closed',
    });
    expect(legacyBlockstateModelRef('block/oak_planks')).toMatchObject({ name: 'oak_planks' });
    expect(legacyBlockstateModelRef('item/generated')).toMatchObject({ name: 'item/generated', changed: false });
    expect(legacyBlockstateModelRef('mypack:block/x').name).toBe('mypack:block/x');
  });

  it('rewrites parent refs while keeping generic parents and the block/ folder', () => {
    expect(legacyParentRef('minecraft:block/cube_all')).toMatchObject({
      name: 'minecraft:block/cube_all',
      changed: false,
    });
    expect(legacyParentRef('block/block')).toMatchObject({ name: 'block/block', changed: false });
    expect(legacyParentRef('item/generated')).toMatchObject({ name: 'item/generated', changed: false });
    expect(legacyParentRef('block/slab')).toMatchObject({ name: 'block/half_slab', changed: true });
    expect(legacyParentRef('block/slab_top')).toMatchObject({ name: 'block/upper_slab', changed: true });
    expect(legacyParentRef('block/white_carpet')).toMatchObject({ name: 'block/carpet_white', changed: true });
    expect(legacyParentRef('block/grass_block')).toMatchObject({ name: 'block/grass_normal', changed: true });
    expect(legacyParentRef('block/template_trapdoor_bottom')).toMatchObject({
      name: 'block/trapdoor_bottom',
      changed: true,
    });
    expect(legacyParentRef('block/template_fence_gate')).toMatchObject({
      name: 'block/fence_gate_closed',
      changed: true,
    });
    expect(legacyParentRef('block/template_fence_gate_wall')).toMatchObject({
      name: 'block/wall_gate_closed',
      changed: true,
    });
    expect(legacyParentRef('block/template_piston')).toMatchObject({ unmapped: true });
  });
});

describe('legacyNames — asset paths', () => {
  it('renames textures, blockstates and block models but keeps folders for pathMap', () => {
    expect(legacyJavaAssetPath('assets/minecraft/textures/block/oak_planks.png')).toMatchObject({
      path: 'assets/minecraft/textures/block/planks_oak.png',
      changed: true,
    });
    expect(legacyJavaAssetPath('assets/minecraft/textures/block/grass_block_top.png.mcmeta')).toMatchObject({
      path: 'assets/minecraft/textures/block/grass_top.png.mcmeta',
      changed: true,
    });
    expect(legacyJavaAssetPath('assets/minecraft/textures/item/oak_door.png')).toMatchObject({
      path: 'assets/minecraft/textures/item/door_wood.png',
    });
    expect(legacyJavaAssetPath('assets/minecraft/blockstates/grass_block.json')).toMatchObject({
      path: 'assets/minecraft/blockstates/grass.json',
    });
    expect(legacyJavaAssetPath('assets/minecraft/blockstates/oak_planks.json')).toMatchObject({
      path: 'assets/minecraft/blockstates/oak_planks.json',
      changed: false,
    });
    expect(legacyJavaAssetPath('assets/minecraft/models/block/white_carpet.json')).toMatchObject({
      path: 'assets/minecraft/models/block/carpet_white.json',
    });
    expect(legacyJavaAssetPath('assets/minecraft/models/item/oak_planks.json').changed).toBe(false);
  });

  it('leaves custom namespaces alone and reports unmapped vanilla names', () => {
    expect(legacyJavaAssetPath('assets/custom/textures/block/oak_planks.png')).toMatchObject({
      path: 'assets/custom/textures/block/oak_planks.png',
      changed: false,
    });
    const unmapped = legacyJavaAssetPath('assets/minecraft/textures/block/mangrove_planks.png');
    expect(unmapped.changed).toBe(false);
    expect(unmapped.path).toBe('assets/minecraft/textures/block/mangrove_planks.png');
    expect(unmapped.unmappedName).toBe('mangrove_planks');
  });
});
