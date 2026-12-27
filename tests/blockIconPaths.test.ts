import { describe, expect, it } from 'vitest';
import { blockGroupIconHints, resolveBlockIconPaths } from '../src/renderer/components/atlas/blockIconPaths';

const state = 'assets/demo/blockstates/ruby.json';
const model = 'assets/demo/models/block/ruby.json';

describe('block icon path hints', () => {
  it('derives blockstate and model paths from a safe block group key', () => {
    expect(blockGroupIconHints('demo:block:ruby')).toEqual({
      blockStatePath: state,
      modelPath: model,
    });
    expect(blockGroupIconHints('minecraft:block:oak_stairs')).toEqual({
      blockStatePath: 'assets/minecraft/blockstates/oak_stairs.json',
      modelPath: 'assets/minecraft/models/block/oak_stairs.json',
    });
  });

  it('rejects unsafe ids and non-block groups', () => {
    for (const key of ['demo:item:ruby', 'demo:block:', ':block:ruby', 'bad id:block:ruby', 'demo:block:../ruby', 'demo:block:ruby/..', '']) {
      expect(blockGroupIconHints(key), key).toBeNull();
    }
  });

  it('uses explicit files and only adds a derived state when no explicit model exists', () => {
    expect(resolveBlockIconPaths('demo:block:ruby', state, model)).toEqual({
      blockStatePath: state,
      modelPath: model,
    });
    expect(resolveBlockIconPaths('demo:block:ruby', null, null)).toEqual({
      blockStatePath: state,
      modelPath: model,
    });
    // A model-only override still uses the derived vanilla blockstate so the
    // in-game shape and its referenced model/textures win, matching creator mode.
    expect(resolveBlockIconPaths('demo:block:ruby', null, model)).toEqual({
      blockStatePath: state,
      modelPath: model,
    });
    expect(resolveBlockIconPaths('demo:block:ruby', state, null)).toEqual({
      blockStatePath: state,
      modelPath: model,
    });
  });

  it('keeps explicit files when the group key is not a block group', () => {
    expect(resolveBlockIconPaths('demo:item:ruby', state, model)).toEqual({
      blockStatePath: state,
      modelPath: model,
    });
    expect(resolveBlockIconPaths('demo:item:ruby', null, null)).toEqual({
      blockStatePath: null,
      modelPath: null,
    });
  });
});
