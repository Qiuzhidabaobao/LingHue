import { describe, expect, it } from 'vitest';
import {
  buildVanillaIndex,
  diffVanillaIndex,
  fingerprintVanillaIndex,
  isVanillaTexturePath,
  normalizeTexturePath,
  parseBlockTextures,
  parseFlipbookEntries,
  parseTextureData,
  parseTexturesList,
  resolveVanillaTexture,
  summarizeVanillaIndex,
} from '../src/shared/bedrock/vanillaIndex';

const baseIndex = buildVanillaIndex({
  version: '1.26.60.5',
  source: 'github',
  fetchedAt: '2026-01-02T03:04:05.000Z',
  terrain: {
    texture_data: {
      stone: ['textures/blocks/stone', 'textures/blocks/stone.png'],
      granite: 'textures/blocks/stone_granite',
    },
  },
  item: {
    texture_data: {
      apple: { textures: 'textures/items/apple' },
    },
  },
  flipbook: {
    flipbook_textures: [{ flipbook_texture: 'textures/blocks/fire_0', atlas_tile: 'fire_0', replicate: 2 }],
  },
  texturesList: ['textures/blocks/stone', 'blocks/dirt'],
  textureFiles: ['textures/blocks/extra.png'],
  blocks: {
    format_version: [1, 1, 0],
    'minecraft:stone': { textures: { up: 'stone' } },
  },
});

describe('normalizeTexturePath', () => {
  it('normalizes bedrock, java and prefix-less paths', () => {
    expect(normalizeTexturePath('textures/blocks/stone')).toBe('textures/blocks/stone');
    expect(normalizeTexturePath('textures/blocks/stone.png')).toBe('textures/blocks/stone');
    expect(normalizeTexturePath('blocks/stone')).toBe('textures/blocks/stone');
    expect(normalizeTexturePath('textures/block/stone')).toBe('textures/blocks/stone');
    expect(normalizeTexturePath('assets/minecraft/textures/block/stone.png')).toBe('textures/blocks/stone');
    expect(normalizeTexturePath('assets/minecraft/textures/item/diamond')).toBe('textures/items/diamond');
    expect(normalizeTexturePath('TEXTURES\\Blocks\\Stone.PNG')).toBe('textures/blocks/stone');
    expect(normalizeTexturePath('minecraft/textures/blocks/stone')).toBe('textures/blocks/stone');
  });

  it('rejects values without a usable texture folder', () => {
    expect(normalizeTexturePath('stone')).toBeNull();
    expect(normalizeTexturePath('')).toBeNull();
    expect(normalizeTexturePath('assets/minecraft/models/block/stone')).toBeNull();
    expect(normalizeTexturePath('textures/blocks')).toBeNull();
  });
});

describe('parseTextureData', () => {
  it('parses strings, arrays, objects, overlay entries and variations', () => {
    const raw = {
      resource_pack_name: 'vanilla',
      texture_name: 'atlas.terrain',
      texture_data: {
        stone: 'textures/blocks/stone',
        granite: 'blocks/stone_granite',
        planks: { textures: 'textures/blocks/planks_oak' },
        dirt: {
          textures: [
            'textures/blocks/dirt',
            { path: 'textures/blocks/dirt', overlay_color: '#7f7f7f' },
          ],
        },
        grass_top: { textures: { path: 'textures/blocks/grass_top' } },
        tall_grass: [
          { path: 'textures/blocks/tall_grass', overlay_color: '#00ff00' },
          'textures/blocks/tall_grass',
          'textures/blocks/tall_grass.png',
        ],
        mixed: ['blocks/custom', { path: 'textures/blocks/custom2' }],
        random_stone: {
          textures: {
            variations: [
              { path: 'textures/blocks/stone', weight: 2 },
              { path: 'blocks/stone.png', weight: 1 },
            ],
          },
        },
        deepslate: {
          variations: [{ path: 'textures/blocks/deepslate', weight: 3 }],
        },
        broken: 42,
        empty: [],
        color_only: { overlay_color: '#ffffff' },
        quad_only: { quad: 'textures/blocks/quad_ignored' },
      },
    };

    const data = parseTextureData(raw);
    expect(data.stone).toEqual(['textures/blocks/stone']);
    expect(data.granite).toEqual(['textures/blocks/stone_granite']);
    expect(data.planks).toEqual(['textures/blocks/planks_oak']);
    expect(data.dirt).toEqual(['textures/blocks/dirt']);
    expect(data.grass_top).toEqual(['textures/blocks/grass_top']);
    expect(data.tall_grass).toEqual(['textures/blocks/tall_grass']);
    expect(data.mixed).toEqual(['textures/blocks/custom', 'textures/blocks/custom2']);
    expect(data.random_stone).toEqual(['textures/blocks/stone']);
    expect(data.deepslate).toEqual(['textures/blocks/deepslate']);
    expect(data.broken).toBeUndefined();
    expect(data.empty).toBeUndefined();
    expect(data.color_only).toBeUndefined();
    expect(data.quad_only).toBeUndefined();
  });

  it('accepts a bare texture_data map', () => {
    expect(parseTextureData({ stone: 'textures/blocks/stone' })).toEqual({
      stone: ['textures/blocks/stone'],
    });
  });

  it('returns an empty record for unusable input', () => {
    expect(parseTextureData(null)).toEqual({});
    expect(parseTextureData({ texture_data: 'nope' })).toEqual({});
  });
});

describe('buildVanillaIndex', () => {
  it('builds reverse maps, merged texture files and stats', () => {
    expect(baseIndex.formatVersion).toBe(1);
    expect(baseIndex.version).toBe('1.26.60.5');
    expect(baseIndex.source).toBe('github');
    expect(baseIndex.fetchedAt).toBe('2026-01-02T03:04:05.000Z');

    expect(baseIndex.terrainKeysByPath['textures/blocks/stone']).toEqual(['stone']);
    expect(baseIndex.terrainKeysByPath['textures/blocks/stone_granite']).toEqual(['granite']);
    expect(baseIndex.itemKeysByPath['textures/items/apple']).toEqual(['apple']);

    expect(baseIndex.textureFiles).toEqual([
      'textures/blocks/dirt',
      'textures/blocks/extra',
      'textures/blocks/fire_0',
      'textures/blocks/stone',
      'textures/blocks/stone_granite',
      'textures/items/apple',
    ]);
    expect(baseIndex.stats).toEqual({
      terrainKeys: 2,
      itemKeys: 1,
      textureFiles: 6,
      flipbooks: 1,
      blockIds: 1,
    });
    expect(baseIndex.flipbooks['textures/blocks/fire_0']).toEqual({ atlasTile: 'fire_0', replicate: 2 });
    expect(baseIndex.blockTextures['minecraft:stone']).toEqual(['stone']);
  });

  it('defaults fetchedAt to an ISO timestamp', () => {
    const index = buildVanillaIndex({ version: '1.0.0', source: 'test', terrain: {}, item: {} });
    expect(index.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe('parseFlipbookEntries', () => {
  it('merges duplicate paths and keeps the first atlas tile / replicate', () => {
    const entries = parseFlipbookEntries([
      { flipbook_texture: 'textures/blocks/fire_0', atlas_tile: 'fire_0', replicate: 2 },
      { flipbook_texture: 'textures/blocks/fire_0.png', atlas_tile: 'fire_1', replicate: 9, atlas_index: 1 },
      { flipbook_texture: 'textures/blocks/water_flow', replicate: 4 },
      { flipbook_texture: 'blocks/lava_flow', replicate: '4' },
      { flipbook_texture: 'textures/blocks/lava_flow', replicate: 5, atlas_tile: 3 },
      { flipbook_texture: 'not-a-texture' },
      { atlas_tile: 'missing_texture' },
      'nope',
    ]);

    expect(entries['textures/blocks/fire_0']).toEqual({ atlasTile: 'fire_0', replicate: 2 });
    expect(entries['textures/blocks/water_flow']).toEqual({ replicate: 4 });
    expect(entries['textures/blocks/lava_flow']).toEqual({ replicate: 5 });
    expect(entries['not-a-texture']).toBeUndefined();
    expect(Object.keys(entries)).toEqual([
      'textures/blocks/fire_0',
      'textures/blocks/water_flow',
      'textures/blocks/lava_flow',
    ]);
  });

  it('accepts the { flipbook_textures } wrapper', () => {
    expect(
      parseFlipbookEntries({
        flipbook_textures: [{ flipbook_texture: 'textures/blocks/fire_0', atlas_tile: 'fire_0' }],
      }),
    ).toEqual({ 'textures/blocks/fire_0': { atlasTile: 'fire_0' } });
  });
});

describe('parseTexturesList', () => {
  it('normalizes prefix-less entries and drops invalid values', () => {
    expect(
      parseTexturesList(['textures/blocks/stone', 'blocks/dirt', 'textures/items/apple.png', 42, null, 'stone']),
    ).toEqual(['textures/blocks/stone', 'textures/blocks/dirt', 'textures/items/apple']);
  });

  it('accepts the { textures } wrapper', () => {
    expect(parseTexturesList({ textures: ['blocks/stone'] })).toEqual(['textures/blocks/stone']);
    expect(parseTexturesList({})).toEqual([]);
  });
});

describe('parseBlockTextures', () => {
  it('collects texture keys recursively and skips format_version', () => {
    const blocks = parseBlockTextures({
      format_version: [1, 1, 0],
      'minecraft:stone': { textures: { up: 'stone', down: 'stone', side: 'stone' }, sound: 'stone' },
      'minecraft:grass_block': {
        textures: { up: 'grass_top', side: 'grass_side', bottom: 'dirt' },
        variations: [
          { textures: { up: 'grass_top', side: 'grass_side_overlay' } },
          { textures: { up: 'grass_top' } },
        ],
      },
      'minecraft:air': {},
      'minecraft:broken': 7,
    });

    expect(blocks).toEqual({
      'minecraft:stone': ['stone'],
      'minecraft:grass_block': ['grass_top', 'grass_side', 'dirt', 'grass_side_overlay'],
      'minecraft:air': [],
    });
    expect(blocks['format_version']).toBeUndefined();
  });
});

describe('resolveVanillaTexture', () => {
  it('matches a full path first', () => {
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['textures/blocks/stone'])).toEqual({
      path: 'textures/blocks/stone',
      keys: ['stone'],
      matchedBy: 'path',
    });
  });

  it('matches an atlas key when the file name differs', () => {
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['granite'])).toEqual({
      path: 'textures/blocks/stone_granite',
      keys: ['granite'],
      matchedBy: 'key',
    });
  });

  it('extracts the path and key from Java-style candidates', () => {
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['assets/minecraft/textures/block/stone.png'])).toEqual({
      path: 'textures/blocks/stone',
      keys: ['stone'],
      matchedBy: 'path',
    });
    expect(
      resolveVanillaTexture(baseIndex, 'blocks', ['assets/minecraft/textures/block/stone_granite']),
    ).toEqual({
      path: 'textures/blocks/stone_granite',
      keys: ['granite'],
      matchedBy: 'path',
    });
  });

  it('tries candidates in order and falls back to the key table', () => {
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['missing_texture', 'granite'])).toEqual({
      path: 'textures/blocks/stone_granite',
      keys: ['granite'],
      matchedBy: 'key',
    });
  });

  it('is case-insensitive', () => {
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['STONE_GRANITE'])).toEqual({
      path: 'textures/blocks/stone_granite',
      keys: ['granite'],
      matchedBy: 'path',
    });
  });

  it('returns an empty key list for unkeyed files and null for misses', () => {
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['textures/blocks/extra'])).toEqual({
      path: 'textures/blocks/extra',
      keys: [],
      matchedBy: 'path',
    });
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['definitely_missing'])).toBeNull();
  });

  it('resolves items and prefix-less candidates', () => {
    const itemIndex = buildVanillaIndex({
      version: '1.26.60.5',
      source: 'test',
      terrain: {},
      item: { texture_data: { diamond: 'textures/items/diamond' } },
    });
    expect(resolveVanillaTexture(itemIndex, 'items', ['diamond'])).toEqual({
      path: 'textures/items/diamond',
      keys: ['diamond'],
      matchedBy: 'path',
    });
    expect(resolveVanillaTexture(baseIndex, 'blocks', ['blocks/stone'])).toEqual({
      path: 'textures/blocks/stone',
      keys: ['stone'],
      matchedBy: 'path',
    });
  });
});

describe('isVanillaTexturePath', () => {
  it('checks normalized paths against textureFiles', () => {
    expect(isVanillaTexturePath(baseIndex, 'textures/blocks/stone.png')).toBe(true);
    expect(isVanillaTexturePath(baseIndex, 'blocks/stone')).toBe(true);
    expect(isVanillaTexturePath(baseIndex, 'textures/blocks/missing')).toBe(false);
    expect(isVanillaTexturePath(baseIndex, 'stone')).toBe(false);
  });
});

describe('diffVanillaIndex', () => {
  it('reports added/removed keys, files and flipbook changes', () => {
    const previous = buildVanillaIndex({
      version: '1.26.60.5',
      source: 'test',
      terrain: { texture_data: { stone: 'textures/blocks/stone', dirt: 'textures/blocks/dirt' } },
      item: { texture_data: { apple: 'textures/items/apple' } },
      texturesList: ['textures/blocks/old'],
      flipbook: [
        { flipbook_texture: 'textures/blocks/fire_0', atlas_tile: 'fire_0', replicate: 2 },
        { flipbook_texture: 'textures/blocks/water_flow' },
      ],
    });
    const next = buildVanillaIndex({
      version: '1.26.60.6',
      source: 'test',
      terrain: { texture_data: { stone: 'textures/blocks/stone', granite: 'textures/blocks/stone_granite' } },
      item: { texture_data: {} },
      texturesList: ['textures/blocks/new'],
      flipbook: [
        { flipbook_texture: 'textures/blocks/fire_0', atlas_tile: 'fire_0', replicate: 3 },
        { flipbook_texture: 'textures/blocks/lava_flow' },
      ],
    });

    expect(diffVanillaIndex(previous, next)).toEqual({
      addedTerrainKeys: ['granite'],
      removedTerrainKeys: ['dirt'],
      addedItemKeys: [],
      removedItemKeys: ['apple'],
      addedFiles: ['textures/blocks/lava_flow', 'textures/blocks/new', 'textures/blocks/stone_granite'],
      removedFiles: [
        'textures/blocks/dirt',
        'textures/blocks/old',
        'textures/blocks/water_flow',
        'textures/items/apple',
      ],
      addedFlipbooks: ['textures/blocks/lava_flow'],
      removedFlipbooks: ['textures/blocks/water_flow'],
      changedFlipbooks: ['textures/blocks/fire_0'],
    });
  });

  it('treats a missing previous index as all-new', () => {
    const diff = diffVanillaIndex(null, baseIndex);
    expect(diff.addedTerrainKeys).toEqual(['granite', 'stone']);
    expect(diff.addedItemKeys).toEqual(['apple']);
    expect(diff.addedFiles).toEqual(baseIndex.textureFiles);
    expect(diff.addedFlipbooks).toEqual(['textures/blocks/fire_0']);
    expect(diff.removedTerrainKeys).toEqual([]);
    expect(diff.removedFiles).toEqual([]);
    expect(diff.changedFlipbooks).toEqual([]);
  });
});

describe('fingerprintVanillaIndex', () => {
  const fingerprintIndex = (replicate: number, version: string) =>
    buildVanillaIndex({
      version,
      source: 'github',
      terrain: { texture_data: { stone: 'textures/blocks/stone' } },
      item: { texture_data: {} },
      flipbook: [{ flipbook_texture: 'textures/blocks/fire_0', atlas_tile: 'fire_0', replicate }],
    });

  it('is stable for identical content and independent of fetch metadata', () => {
    const first = fingerprintVanillaIndex(fingerprintIndex(2, '1.26.60.5'));
    const second = fingerprintVanillaIndex(fingerprintIndex(2, '1.26.60.5'));
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
  });

  it('changes when only flipbook data changes', () => {
    expect(fingerprintVanillaIndex(fingerprintIndex(3, '1.26.60.5'))).not.toBe(
      fingerprintVanillaIndex(fingerprintIndex(2, '1.26.60.5')),
    );
  });

  it('changes when the version changes', () => {
    expect(fingerprintVanillaIndex(fingerprintIndex(2, '1.26.60.6'))).not.toBe(
      fingerprintVanillaIndex(fingerprintIndex(2, '1.26.60.5')),
    );
  });
});

describe('summarizeVanillaIndex', () => {
  it('includes the version and every stat', () => {
    expect(summarizeVanillaIndex(baseIndex)).toBe(
      '基岩原版 1.26.60.5：2 个方块键 / 1 个物品键 / 6 个贴图 / 1 个翻页动画',
    );
  });
});
