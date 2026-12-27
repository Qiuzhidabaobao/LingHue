import { describe, expect, it } from 'vitest';
import type { AtlasEntry } from '@shared/atlas';
import {
  firstPngEntry,
  hasBlockAssets,
  hasEntityModelFile,
  isBlockAtlasGroup,
} from '../src/renderer/editors/atlas/creatorAtlasClassify';

function entry(filePath: string, group: string): AtlasEntry {
  return {
    path: filePath, size: 1, hash: 'h1', label: filePath, search: filePath, group, id: filePath,
    category: '建筑方块', project: true, reference: false,
  };
}

const texture = 'assets/demo/textures/block/ruby.png';
const model = 'assets/demo/models/block/ruby.json';
const state = 'assets/demo/blockstates/ruby.json';
const blockKey = 'demo:block:ruby';

describe('creator atlas block classification', () => {
  it('requires a blockstate or block model, not a bare texture', () => {
    expect(isBlockAtlasGroup(blockKey)).toBe(true);
    const bare = [entry(texture, blockKey)];
    expect(hasBlockAssets(bare)).toBe(false);
    expect(firstPngEntry(bare)?.path).toBe(texture);
    expect(hasBlockAssets([entry(texture, blockKey), entry(model, blockKey)])).toBe(true);
    expect(hasBlockAssets([entry(state, blockKey), entry(texture, blockKey)])).toBe(true);
  });

  it('keeps items and entity-model groups off the block classification', () => {
    expect(hasBlockAssets([entry('assets/demo/models/item/ruby.json', 'demo:item:ruby')])).toBe(false);
    const entityGroup = [entry('assets/demo/textures/entity/pig.png', 'demo:textures/entity:pig'), entry('assets/demo/optifine/cem/pig.jem', 'demo:optifine/cem:pig.jem')];
    expect(isBlockAtlasGroup(entityGroup[0]!.group)).toBe(false);
    expect(hasEntityModelFile(entityGroup)).toBe(true);
  });

});
