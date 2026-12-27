import { describe, expect, it } from 'vitest';
import { pickBlockFaces } from '@shared/atlasBlock';

interface Entry {
  path: string;
  note: string;
}

const BLOCK = 'assets/minecraft/textures/block';
const ITEM = 'assets/minecraft/textures/item';

function png(name: string, dir = BLOCK): Entry {
  const path = `${dir}/${name}`;
  return { path, note: path };
}

function raw(name: string, dir = BLOCK): Entry {
  const path = `${dir}/${name}`;
  return { path, note: path };
}

function expectFaces(
  faces: { top: Entry; front: Entry; right: Entry } | null,
  expected: { top: Entry; front: Entry; right: Entry },
): void {
  expect(faces).not.toBeNull();
  if (faces === null) return;
  expect(faces.top).toBe(expected.top);
  expect(faces.front).toBe(expected.front);
  expect(faces.right).toBe(expected.right);
}

describe('pickBlockFaces — base ids', () => {
  it('uses the exact base texture for an ordinary block and ignores non-PNG entries', () => {
    const stone = png('stone.png');
    const files = [raw('stone.json'), stone, raw('stone.png.mcmeta')];
    for (const groupId of ['minecraft:stone', 'minecraft:block:stone', 'block:stone']) {
      expectFaces(pickBlockFaces(files, groupId), { top: stone, front: stone, right: stone });
    }
  });

  it('returns null when the group has no PNG texture', () => {
    expect(pickBlockFaces([], 'minecraft:stone')).toBeNull();
    expect(
      pickBlockFaces([raw('stone.json'), raw('stone.txt'), raw('stone.png.mcmeta')], 'minecraft:stone'),
    ).toBeNull();
  });

  it('uses the single base texture of an item for all three faces', () => {
    const sword = png('diamond_sword.png', ITEM);
    const files = [raw('diamond_sword.json', ITEM), sword];
    expectFaces(pickBlockFaces(files, 'minecraft:item:diamond_sword'), {
      top: sword,
      front: sword,
      right: sword,
    });
  });
});

describe('pickBlockFaces — block face layouts', () => {
  it('picks the top texture of an oak log and the base texture for front/right', () => {
    const top = png('oak_log_top.png');
    const base = png('oak_log.png');
    const light = raw('oak_log.json');
    expectFaces(pickBlockFaces([light, top, base], 'minecraft:oak_log'), {
      top,
      front: base,
      right: base,
    });
    // The exact base wins over an earlier entry regardless of input order.
    expectFaces(pickBlockFaces([top, base], 'minecraft:block:oak_log'), {
      top,
      front: base,
      right: base,
    });
  });

  it('picks a grass block top and falls back to the side texture for front and right', () => {
    const top = png('grass_block_top.png');
    const side = png('grass_block_side.png');
    const light = raw('grass_block.json');
    expectFaces(pickBlockFaces([light, side, top], 'minecraft:block:grass_block'), {
      top,
      front: side,
      right: side,
    });
    expectFaces(pickBlockFaces([top, side], 'minecraft:grass_block'), {
      top,
      front: side,
      right: side,
    });
  });

  it('picks top, front and side textures for a crafting table', () => {
    const top = png('crafting_table_top.png');
    const front = png('crafting_table_front.png');
    const side = png('crafting_table_side.png');
    const files = [side, front, top, raw('crafting_table.json')];
    expectFaces(pickBlockFaces(files, 'minecraft:crafting_table'), {
      top,
      front,
      right: side,
    });
  });

  it('prefers an exact face texture over another block\'s suffixed texture', () => {
    const slabTop = png('stone_slab_top.png');
    const slabSide = png('stone_slab_side.png');
    const top = png('stone_top.png');
    const side = png('stone_side.png');
    const stone = png('stone.png');
    const files = [slabTop, slabSide, top, side, stone];
    expectFaces(pickBlockFaces(files, 'minecraft:stone'), { top, front: side, right: side });
  });

  it('falls back to any matching suffix when the exact face texture is missing', () => {
    const slabTop = png('stone_slab_top.png');
    const slabSide = png('stone_slab_side.png');
    const stone = png('stone.png');
    const faces = pickBlockFaces([slabTop, slabSide, stone], 'minecraft:stone');
    expect(faces?.top).toBe(slabTop);
    expect(faces?.front).toBe(slabSide);
    expect(faces?.right).toBe(slabSide);
  });

  it('handles a base id that already carries a face suffix', () => {
    const base = png('oak_log_top.png');
    const side = png('oak_log_side.png');
    const otherTop = png('oak_log_slab_top.png');
    expectFaces(pickBlockFaces([otherTop, base, side], 'minecraft:block:oak_log_top'), {
      top: base,
      front: side,
      right: side,
    });
    const sideBase = png('furnace_side.png');
    const top = png('furnace_top.png');
    expectFaces(pickBlockFaces([sideBase, top], 'minecraft:furnace_side'), {
      top,
      front: sideBase,
      right: sideBase,
    });
  });
});

describe('pickBlockFaces — overlay and emissive variants', () => {
  it('ignores overlay, snow and emissive variants when primary textures exist', () => {
    const leaves = png('oak_leaves.png');
    const overlay = png('oak_leaves_overlay.png');
    const snow = png('oak_leaves_snow.png');
    const emissive = png('oak_leaves_emissive.png');
    expectFaces(pickBlockFaces([overlay, snow, emissive, leaves], 'minecraft:oak_leaves'), {
      top: leaves,
      front: leaves,
      right: leaves,
    });
  });

  it('ignores a snow variant when choosing the main and side faces', () => {
    const snow = png('grass_block_snow.png');
    const top = png('grass_block_top.png');
    const side = png('grass_block_side.png');
    expectFaces(pickBlockFaces([snow, top, side], 'minecraft:grass_block'), {
      top,
      front: side,
      right: side,
    });
  });

  it('falls back to any PNG when every texture is an overlay variant', () => {
    const overlay = png('oak_leaves_overlay.png');
    const emissive = png('oak_leaves_emissive.png');
    expectFaces(pickBlockFaces([overlay, emissive], 'minecraft:oak_leaves'), {
      top: overlay,
      front: overlay,
      right: overlay,
    });
  });

  it('keeps a base texture whose name ends with an overlay word primary', () => {
    const base = png('powder_snow.png');
    const side = png('powder_snow_side.png');
    expectFaces(pickBlockFaces([side, base], 'minecraft:powder_snow'), {
      top: base,
      front: side,
      right: side,
    });
  });
});

describe('pickBlockFaces — group ids and determinism', () => {
  it('resolves full group keys, resource ids and bare block keys to the same faces', () => {
    const top = png('oak_log_top.png');
    const base = png('oak_log.png');
    const files = [top, base];
    for (const groupId of [
      'minecraft:block:oak_log',
      'minecraft:oak_log',
      'block:oak_log',
      'minecraft:assets/minecraft/textures/block:oak_log',
      'minecraft:item:oak_log',
    ]) {
      expectFaces(pickBlockFaces(files, groupId), { top, front: base, right: base });
    }
  });

  it('keeps the first matching object reference for project/reference duplicates', () => {
    const reference = { path: `${BLOCK}/stone.png`, note: 'reference' };
    const project = { path: 'project/assets/minecraft/textures/block/stone.png', note: 'project' };
    const files = [reference, project];
    expectFaces(pickBlockFaces(files, 'minecraft:block:stone'), {
      top: reference,
      front: reference,
      right: reference,
    });
    // Repeated calls are stable and return the original objects, not copies.
    const first = pickBlockFaces(files, 'minecraft:block:stone');
    const second = pickBlockFaces(files, 'minecraft:stone');
    expect(second?.top).toBe(reference);
    expect(first?.front).toBe(reference);
    expect(first?.right).toBe(reference);
  });

  it('keeps display order among duplicate face candidates', () => {
    const firstTop = png('oak_log_top.png');
    const secondTop = { path: 'project/assets/minecraft/textures/block/oak_log_top.png', note: 'project' };
    const firstSide = png('oak_log_side.png');
    const secondSide = { path: 'project/assets/minecraft/textures/block/oak_log_side.png', note: 'project' };
    const base = png('oak_log.png');
    expectFaces(
      pickBlockFaces([firstTop, secondTop, firstSide, secondSide, base], 'minecraft:oak_log'),
      { top: firstTop, front: firstSide, right: firstSide },
    );
  });
});
