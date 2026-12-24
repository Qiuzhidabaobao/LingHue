import { describe, expect, it } from 'vitest';
import type { JavaModel } from '../src/shared/model/modelFormat';
import {
  bindTextureToModel,
  findTextureSlot,
  nextFreeTextureSlot,
  textureRefFromPath,
} from '../src/shared/model/textureBinding';

/** 16×16 cube with north/south/east faces pointing at `faceTexture`. */
function cubeModel(textures: Record<string, string>, faceTexture = '#all'): JavaModel {
  return {
    textures,
    elements: [
      {
        from: [0, 0, 0],
        to: [16, 16, 16],
        faces: {
          north: { texture: faceTexture, uv: [0, 0, 16, 16] },
          south: { texture: faceTexture },
          east: { texture: faceTexture },
        },
      },
    ],
  };
}

function deepSnapshot(model: JavaModel): JavaModel {
  return JSON.parse(JSON.stringify(model)) as JavaModel;
}

describe('textureRefFromPath', () => {
  it('makes minecraft refs bare and prefixes other namespaces', () => {
    expect(textureRefFromPath('assets/minecraft/textures/block/stone.png')).toBe('block/stone');
    expect(textureRefFromPath('assets/mymod/textures/block/ruby_ore.png')).toBe(
      'mymod:block/ruby_ore',
    );
    expect(textureRefFromPath('assets/mymod/textures/item/ruby.png')).toBe('mymod:item/ruby');
  });

  it('accepts Windows separators, uppercase .PNG and version overlay folders', () => {
    expect(textureRefFromPath('assets\\minecraft\\textures\\block\\stone.PNG')).toBe('block/stone');
    expect(textureRefFromPath('1.21.2/assets/mymod/textures/block/x.png')).toBe('mymod:block/x');
  });

  it('rejects paths outside assets/<ns>/textures', () => {
    expect(textureRefFromPath('assets/minecraft/models/block/stone.json')).toBeNull();
    expect(textureRefFromPath('assets/minecraft/textures/block/stone.jpg')).toBeNull();
    expect(textureRefFromPath('textures/block/stone.png')).toBeNull();
    expect(textureRefFromPath('')).toBeNull();
  });
});

describe('nextFreeTextureSlot', () => {
  it('picks the smallest free numeric slot', () => {
    expect(nextFreeTextureSlot({})).toBe('0');
    expect(nextFreeTextureSlot({ '0': 'block/a' })).toBe('1');
    expect(nextFreeTextureSlot({ '0': 'block/a', '1': 'block/b' })).toBe('2');
    expect(nextFreeTextureSlot({ '0': 'block/a', '2': 'block/c' })).toBe('1');
    expect(nextFreeTextureSlot({ '1': 'block/a' })).toBe('0');
  });

  it('never uses particle as a normal slot', () => {
    expect(nextFreeTextureSlot({ particle: '#all', all: 'block/stone' })).toBe('0');
  });

  it('falls back to texture<N> once the numeric range is exhausted', () => {
    const textures: Record<string, string> = {};
    for (let index = 0; index < 100; index++) textures[String(index)] = `block/t${index}`;
    expect(nextFreeTextureSlot(textures)).toBe('texture1');
    expect(nextFreeTextureSlot({ ...textures, texture1: 'block/x' })).toBe('texture2');
  });
});

describe('findTextureSlot', () => {
  it('matches the same ref, including the implicit minecraft: prefix', () => {
    expect(findTextureSlot({ all: 'block/stone' }, 'block/stone')).toBe('all');
    expect(findTextureSlot({ all: 'minecraft:block/stone' }, 'block/stone')).toBe('all');
    expect(findTextureSlot({ all: 'block/stone' }, 'block/dirt')).toBeNull();
  });

  it('ignores the particle slot', () => {
    expect(findTextureSlot({ particle: 'block/stone' }, 'block/stone')).toBeNull();
  });
});

describe('bindTextureToModel', () => {
  it('adds a new slot and binds the selected faces', () => {
    const model = cubeModel({ particle: '#all', all: 'block/stone' });
    const before = deepSnapshot(model);

    const result = bindTextureToModel(model, 'block/new_texture', {
      elementIndex: 0,
      faces: ['north', 'south'],
    });

    expect(result.createdSlot).toBe(true);
    expect(result.slot).toBe('0');
    expect(result.boundFaces).toEqual(['north', 'south']);
    expect(result.textures).toEqual({
      particle: '#all',
      all: 'block/stone',
      '0': 'block/new_texture',
    });
    expect(result.elements?.[0].faces.north?.texture).toBe('#0');
    expect(result.elements?.[0].faces.south?.texture).toBe('#0');
    expect(result.elements?.[0].faces.south?.uv).toEqual([0, 0, 16, 16]);
    // Unselected face keeps its old reference.
    expect(result.elements?.[0].faces.east?.texture).toBe('#all');
    // The input model is never mutated.
    expect(model).toEqual(before);
  });

  it('reuses an existing slot whose value already equals the ref', () => {
    const model = cubeModel({ '0': 'block/a', '1': 'block/ruby' }, '#0');

    const result = bindTextureToModel(model, 'block/ruby', {
      elementIndex: 0,
      faces: ['north'],
    });

    expect(result.createdSlot).toBe(false);
    expect(result.slot).toBe('1');
    expect(result.boundFaces).toEqual(['north']);
    expect(result.textures).toEqual({ '0': 'block/a', '1': 'block/ruby' });
    expect(result.elements?.[0].faces.north?.texture).toBe('#1');
  });

  it('does not add a duplicate slot for an existing identical ref', () => {
    const model = cubeModel({ all: 'block/ruby' });

    const result = bindTextureToModel(model, 'block/ruby', {
      elementIndex: null,
      faces: [],
    });

    expect(result.slot).toBe('all');
    expect(result.createdSlot).toBe(false);
    expect(result.textures).toEqual({ all: 'block/ruby' });
    expect(result.elements).toBeNull();
  });

  it('allocates numeric slots in order around occupied ones', () => {
    const model = cubeModel({ '0': 'block/a', '2': 'block/c' });

    const result = bindTextureToModel(model, 'block/new', { elementIndex: null, faces: [] });

    expect(result.slot).toBe('1');
    expect(result.textures).toEqual({ '0': 'block/a', '2': 'block/c', '1': 'block/new' });
  });

  it('keeps a non-minecraft texture reference namespaced', () => {
    const ref = textureRefFromPath('assets/mymod/textures/block/ruby.png');
    expect(ref).toBe('mymod:block/ruby');
    const model = cubeModel({ particle: 'block/stone' });

    const result = bindTextureToModel(model, ref!, { elementIndex: 0, faces: ['east'] });

    expect(result.slot).toBe('0');
    expect(result.textures['0']).toBe('mymod:block/ruby');
    expect(result.elements?.[0].faces.east?.texture).toBe('#0');
  });

  it('only adds a slot when no element/face is selected', () => {
    const noElement = cubeModel({ particle: 'block/stone' });
    const withoutSelection = bindTextureToModel(noElement, 'block/new', {
      elementIndex: null,
      faces: ['north'],
    });
    expect(withoutSelection.slot).toBe('0');
    expect(withoutSelection.boundFaces).toEqual([]);
    expect(withoutSelection.elements).toBeNull();
    expect(withoutSelection.textures['0']).toBe('block/new');

    const missingFace = bindTextureToModel(
      { ...noElement, textures: withoutSelection.textures },
      'block/other',
      { elementIndex: 0, faces: ['up', 'down'] },
    );
    expect(missingFace.slot).toBe('1');
    expect(missingFace.boundFaces).toEqual([]);
    expect(missingFace.elements).toBeNull();
  });

  it('only adds a slot when the model has no elements', () => {
    const model: JavaModel = { textures: { particle: 'block/stone' }, elements: [] };

    const result = bindTextureToModel(model, 'block/new', { elementIndex: 0, faces: ['north'] });

    expect(result.slot).toBe('0');
    expect(result.boundFaces).toEqual([]);
    expect(result.elements).toBeNull();
    expect(result.textures['0']).toBe('block/new');
  });

  it('creates the texture map when the model has none and skips duplicate faces', () => {
    const model: JavaModel = {
      elements: [
        {
          from: [0, 0, 0],
          to: [16, 16, 16],
          faces: { north: { texture: '#all' } },
        },
      ],
    };

    const result = bindTextureToModel(model, 'block/new', {
      elementIndex: 0,
      faces: ['north', 'north', 'south'],
    });

    expect(result.slot).toBe('0');
    expect(result.boundFaces).toEqual(['north']);
    expect(result.textures).toEqual({ '0': 'block/new' });
    expect(result.elements?.[0].faces.north?.texture).toBe('#0');
  });

  it('does not treat particle as a reusable normal slot', () => {
    const model = cubeModel({ particle: 'block/ruby' });

    const result = bindTextureToModel(model, 'block/ruby', {
      elementIndex: 0,
      faces: ['north'],
    });

    expect(result.createdSlot).toBe(true);
    expect(result.slot).toBe('0');
    expect(result.textures).toEqual({ particle: 'block/ruby', '0': 'block/ruby' });
    expect(result.elements?.[0].faces.north?.texture).toBe('#0');
  });

  it('returns no-op for a slot alias instead of binding a texture to itself', () => {
    const model = cubeModel({ all: 'block/stone' });
    const result = bindTextureToModel(model, '#all', { elementIndex: 0, faces: ['north'] });

    expect(result.slot).toBe('');
    expect(result.createdSlot).toBe(false);
    expect(result.elements).toBeNull();
    expect(result.textures).toEqual({ all: 'block/stone' });
  });
});
