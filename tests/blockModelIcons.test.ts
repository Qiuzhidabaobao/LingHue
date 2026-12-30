import { describe, expect, it } from 'vitest';
import {
  blockIconAssetPath,
  blockIconMaterial,
  buildBlockIconIndex,
  deriveBlockIconCacheKey,
  hasBlockIconGeometry,
  selectBlockIconChoice,
} from '../src/renderer/components/atlas/blockModelIconData';

const ROOT = 'assets/minecraft';
const textSource = (files: Record<string, string>) => ({
  readText: async (path: string) => Object.hasOwn(files, path) ? files[path]! : null,
});

describe('block icon index building', () => {
  it('shows the mature crop when the first stage has only a tiny sprout', async () => {
    const state = ROOT + '/blockstates/melon_stem.json';
    const model = JSON.stringify({ parent: 'minecraft:block/cube_all', textures: { all: 'block/melon_stem' } });
    const source = textSource({
      [state]: JSON.stringify({ variants: {
        'age=0': { model: 'block/melon_stem_stage0' },
        'age=7': { model: 'block/melon_stem_stage7' },
        'age=3': { model: 'block/melon_stem_stage3' },
      } }),
      [ROOT + '/models/block/melon_stem_stage0.json']: model,
      [ROOT + '/models/block/melon_stem_stage7.json']: model,
      [ROOT + '/models/block/melon_stem_stage3.json']: model,
    });
    const index = await buildBlockIconIndex(source, [state], { blockStatePath: state });
    const choice = selectBlockIconChoice(index, { groupId: 'minecraft:block:melon_stem', blockStatePath: state });
    expect(choice?.id).toContain('age=7');
  });

  it('assembles both door halves and reads blockstate-referenced models through the source', async () => {
    const state = ROOT + '/blockstates/oak_door.json';
    const bottom = ROOT + '/models/block/oak_door_bottom.json';
    const top = ROOT + '/models/block/oak_door_top.json';
    const source = textSource({
      [state]: JSON.stringify({ variants: {
        'facing=north,half=lower,hinge=left,open=false': { model: 'minecraft:block/oak_door_bottom' },
        'facing=north,half=upper,hinge=left,open=false': { model: 'minecraft:block/oak_door_top' },
        'facing=east,half=lower,hinge=left,open=false': { model: 'minecraft:block/oak_door_bottom', y: 90 },
        'facing=east,half=upper,hinge=left,open=false': { model: 'minecraft:block/oak_door_top', y: 90 },
      } }),
      // The parent models (block/door_bottom_left, block/door_top_left) are absent: shapeParent recovers them.
      [bottom]: JSON.stringify({ parent: 'minecraft:block/door_bottom_left', textures: { bottom: 'minecraft:block/oak_door_bottom' } }),
      [top]: JSON.stringify({ parent: 'minecraft:block/door_top_left', textures: { top: 'minecraft:block/oak_door_top' } }),
    });
    const index = await buildBlockIconIndex(source, [
      state,
      bottom,
      ROOT + '/textures/block/oak_door_bottom.png',
    ], { blockStatePath: state });

    // The upper model is not in `files`: it is reached through the blockstate.
    expect(index.states.has(state)).toBe(true);
    expect(index.models.has(top)).toBe(true);
    expect(index.models.get(bottom)!.elements).toHaveLength(1);
    expect(index.models.get(top)!.elements[0]!.faces.up!.texture).toBe('#top');
    expect(index.assets?.has(ROOT + '/textures/block/oak_door_top.png')).toBe(true);
    expect(index.paths.get(ROOT + '/textures/block/oak_door_bottom.png')).toBe(ROOT + '/textures/block/oak_door_bottom.png');

    const spec = {
      groupId: 'minecraft:block:oak_door',
      blockStatePath: state,
      coverPath: ROOT + '/textures/block/oak_door_bottom.png',
    };
    const choice = selectBlockIconChoice(index, spec)!;
    expect(choice).not.toBeNull();
    // The complete upper+lower assembly wins over the single-half variants.
    expect(choice.parts.map((part) => part.path)).toEqual([bottom, top]);
    expect(choice.parts[1]!.offset).toEqual([0, 1, 0]);
    expect(choice.parts[0]!.y).toBe(0);

    // Even without path hints the state named like the group is found.
    const named = selectBlockIconChoice(index, { groupId: 'minecraft:block:oak_door' })!;
    expect(named.parts).toHaveLength(2);
  });

  it('picks the multipart choice with the most parts', async () => {
    const state = ROOT + '/blockstates/oak_fence.json';
    const side = ROOT + '/models/block/oak_fence_side.json';
    const post = ROOT + '/models/block/oak_fence_post.json';
    const source = textSource({
      [state]: JSON.stringify({ multipart: [
        { when: { east: 'true' }, apply: { model: 'minecraft:block/oak_fence_side' } },
        { when: { north: 'true' }, apply: { model: 'minecraft:block/oak_fence_side' } },
        { apply: { model: 'minecraft:block/oak_fence_post' } },
      ] }),
      [side]: JSON.stringify({ parent: 'minecraft:block/fence_side', textures: { texture: 'minecraft:block/oak_planks' } }),
      [post]: JSON.stringify({ parent: 'minecraft:block/fence_post', textures: { texture: 'minecraft:block/oak_planks' } }),
    });
    const index = await buildBlockIconIndex(source, [state, side, post]);
    expect(index.models.get(side)!.elements.length).toBe(2);
    const choice = selectBlockIconChoice(index, { groupId: 'minecraft:block:oak_fence', blockStatePath: state })!;
    expect(choice.parts).toHaveLength(2);
    expect(choice.parts.map((part) => part.path).sort()).toEqual([side, post].sort());
  });

  it('skips malformed JSON but keeps valid models, their parents and resolved textures', async () => {
    const brokenState = ROOT + '/blockstates/broken.json';
    const brokenModel = ROOT + '/models/block/broken.json';
    const model = ROOT + '/models/block/oak_log.json';
    const source = textSource({
      [brokenState]: '{ not json',
      [brokenModel]: '[]',
      [model]: JSON.stringify({ parent: 'minecraft:block/cube_column', textures: { side: 'block/oak_log', end: 'block/oak_log_top' } }),
    });
    const index = await buildBlockIconIndex(source, [brokenState, brokenModel, model]);
    expect(index.states.has(brokenState)).toBe(false);
    expect(index.models.has(brokenModel)).toBe(false);
    expect(index.models.has(model)).toBe(true);
    // The vanilla parent is not readable but builtinPreviewModel supplies the geometry.
    const flat = index.models.get(model)!;
    expect(flat.elements[0]!.faces.up!.texture).toBe('#end');
    expect(flat.elements[0]!.faces.north!.texture).toBe('#side');
    expect(index.assets?.has(ROOT + '/textures/block/oak_log.png')).toBe(true);
    expect(index.assets?.has(ROOT + '/textures/block/oak_log_top.png')).toBe(true);
    const choice = selectBlockIconChoice(index, { groupId: 'minecraft:block:oak_log', modelPath: model })!;
    expect(choice.parts).toHaveLength(1);
    expect(choice.parts[0]!.path).toBe(model);
  });

  it('honours an explicit model hint (pack path or model ref) even when the group name differs', async () => {
    const model = ROOT + '/models/block/oak_log.json';
    const source = textSource({
      [model]: JSON.stringify({ parent: 'minecraft:block/cube_column', textures: { side: 'block/oak_log', end: 'block/oak_log_top' } }),
    });
    // The model is not in `files`; the explicit hint makes the index read it anyway.
    const index = await buildBlockIconIndex(source, [], { modelPath: model });
    expect(index.models.has(model)).toBe(true);
    const fromPath = selectBlockIconChoice(index, { groupId: 'minecraft:block:renamed_entry', modelPath: model })!;
    expect(fromPath.parts).toHaveLength(1);
    expect(fromPath.parts[0]!.path).toBe(model);
    const fromRef = selectBlockIconChoice(index, { groupId: 'minecraft:block:renamed_entry', modelPath: 'minecraft:block/oak_log' })!;
    expect(fromRef.parts[0]!.path).toBe(model);
  });

  it('recovers a custom parent that is only readable through the source', async () => {
    const state = ROOT + '/blockstates/custom_block.json';
    const model = ROOT + '/models/block/custom_block.json';
    const parent = ROOT + '/models/block/custom_base.json';
    const source = textSource({
      [state]: JSON.stringify({ variants: { '': { model: 'block/custom_block' } } }),
      [model]: JSON.stringify({ parent: 'block/custom_base', textures: { all: 'block/custom_block' } }),
      [parent]: JSON.stringify({ elements: [{ from: [0, 0, 0], to: [16, 8, 16], faces: { up: { texture: '#all' } } }] }),
    });
    const index = await buildBlockIconIndex(source, [state, model]);
    expect(index.models.has(parent)).toBe(true);
    expect(index.models.get(model)!.elements[0]!.to).toEqual([16, 8, 16]);
    const choice = selectBlockIconChoice(index, { groupId: 'minecraft:block:custom_block', blockStatePath: state })!;
    expect(choice.parts[0]!.path).toBe(model);
    expect(choice.parts[0]!.model.textures.all).toBe('block/custom_block');
  });
})

describe('block icon fallbacks', () => {
  it('builds an approximate slab for a texture-only group and picks the matching cover', async () => {
    const cover = ROOT + '/textures/block/oak_slab.png';
    const index = await buildBlockIconIndex(textSource({}), [ROOT + '/textures/block/oak_slab_top.png', cover]);
    const choice = selectBlockIconChoice(index, { groupId: 'minecraft:block:oak_slab', coverPath: cover })!;
    expect(choice).not.toBeNull();
    expect(choice.parts[0]!.path).toBe('shape:oak_slab');
    const heights = choice.parts[0]!.model.elements.flatMap((element) => [element.from[1], element.to[1]]);
    expect(Math.max(...heights)).toBe(8);
    expect(hasBlockIconGeometry(choice)).toBe(true);
    // Without a cover hint, the texture named like the group is used.
    const hinted = selectBlockIconChoice(index, { groupId: 'minecraft:block:oak_slab' })!;
    expect(hinted.id).toBe('shape:oak_slab');
    expect(hasBlockIconGeometry(hinted)).toBe(true);
  });

  it('uses the block identity, not a shared texture name, for texture-only stairs', async () => {
    const planks = ROOT + '/textures/block/oak_planks.png';
    const index = await buildBlockIconIndex(textSource({}), [planks]);
    const choice = selectBlockIconChoice(index, {
      groupId: 'minecraft:block:oak_stairs',
      coverPath: planks,
    })!;
    expect(choice.id).toBe('shape:oak_stairs');
    expect(choice.parts[0]!.model.elements).toHaveLength(2);
    // The synthetic oak_stairs texture is aliased to the pack's actual shared texture for rendering.
    expect(index.paths.get(ROOT + '/textures/block/oak_stairs.png')).toBe(planks);
  });

  it('returns null when the group has neither geometry nor a texture', async () => {
    const empty = await buildBlockIconIndex(textSource({}), []);
    expect(selectBlockIconChoice(empty, { groupId: 'minecraft:block:oak_planks' })).toBeNull();
    const stateOnly = await buildBlockIconIndex(textSource({
      [ROOT + '/blockstates/oak_planks.json']: JSON.stringify({ variants: { '': { model: 'block/oak_planks' } } }),
    }), [ROOT + '/blockstates/oak_planks.json']);
    // The model file is absent and nothing supplies a texture, so there is nothing meaningful to draw.
    expect(selectBlockIconChoice(stateOnly, { groupId: 'minecraft:block:oak_planks' })).toBeNull();
  });
})

describe('block icon pure helpers', () => {
  it('normalizes asset paths and rejects non-assets, traversal and mismatched extensions', () => {
    expect(blockIconAssetPath('1.21.2/assets/minecraft/models/block/oak_slab.json')).toBe(
      'assets/minecraft/models/block/oak_slab.json');
    expect(blockIconAssetPath('assets\\minecraft\\textures\\block\\oak_slab.png')).toBe(
      'assets/minecraft/textures/block/oak_slab.png');
    expect(blockIconAssetPath('assets/minecraft/textures/block/oak_slab.png.mcmeta')).toBeNull();
    expect(blockIconAssetPath('assets/minecraft/textures/block/../../secret.png')).toBeNull();
    expect(blockIconAssetPath('assets/minecraft/models/block/oak_slab.png')).toBeNull();
    expect(blockIconAssetPath('textures/blocks/oak_slab.png')).toBeNull();
    expect(blockIconAssetPath(null)).toBeNull();
  });

  it('derives the same cache key regardless of file-list order', () => {
    const spec = {
      groupId: 'minecraft:block:oak_planks',
      files: ['assets/minecraft/models/block/oak_planks.json', 'assets/minecraft/textures/block/oak_planks.png'],
      coverPath: null,
    };
    expect(deriveBlockIconCacheKey(spec)).toBe(
      deriveBlockIconCacheKey({ ...spec, files: [...spec.files].reverse() }));
    expect(deriveBlockIconCacheKey(spec)).not.toBe(
      deriveBlockIconCacheKey({ ...spec, groupId: 'minecraft:block:oak_log' }));
  });

  it('maps well-known block groups to the sceneMeshes tint/translucency materials', () => {
    expect(blockIconMaterial('minecraft:block:grass_block')).toBe('moss');
    expect(blockIconMaterial('minecraft:block:oak_leaves')).toBe('leaves');
    expect(blockIconMaterial('minecraft:block:glass_pane')).toBe('glass');
    expect(blockIconMaterial('minecraft:block:oak_planks')).toBe('minecraft:block:oak_planks');
  });
})
