import { describe, expect, it } from 'vitest';
import type { JavaModel } from '../src/shared/model/modelFormat';
import {
  bindTextureToModel,
  pruneUnusedTextureSlots,
} from '../src/shared/model/textureBinding';

/** One 16³ element with the given faces (`north`/`south` by default). */
function modelWith(
  textures: Record<string, string>,
  faces: Record<string, { texture: string }>,
): JavaModel {
  return {
    textures,
    elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces }],
  };
}

function clone(model: JavaModel): JavaModel {
  return JSON.parse(JSON.stringify(model)) as JavaModel;
}

describe('pruneUnusedTextureSlots — 清理不再被面引用的槽位', () => {
  it('保留面引用 / particle / 别名链，移除孤立槽位', () => {
    const model: JavaModel = {
      textures: {
        '0': 'block/base',
        all: '#0',
        particle: '#all',
        unused: 'block/unused',
      },
      elements: [],
    };
    const before = clone(model);

    expect(pruneUnusedTextureSlots(model)).toEqual({
      '0': 'block/base',
      all: '#0',
      particle: '#all',
    });
    // 纯函数：输入不被修改。
    expect(model).toEqual(before);
  });

  it('particle 始终保留（即使只有直接贴图路径）', () => {
    const model = modelWith(
      { '0': 'block/used', '1': 'block/orphan', particle: 'block/particle' },
      { north: { texture: '#0' } },
    );

    expect(pruneUnusedTextureSlots(model)).toEqual({
      '0': 'block/used',
      particle: 'block/particle',
    });
  });
});

describe('bindTextureToModel — 替换面贴图后清理旧槽位', () => {
  it('旧槽位没有任何面引用时被清理，新贴图占用新槽位', () => {
    const model = modelWith(
      { '0': 'block/old', '1': 'block/keep', particle: 'block/particle' },
      { north: { texture: '#0' }, south: { texture: '#1' } },
    );

    const result = bindTextureToModel(model, 'block/new', {
      elementIndex: 0,
      faces: ['north'],
    });

    expect(result.slot).toBe('2');
    expect(result.boundFaces).toEqual(['north']);
    expect(result.elements?.[0].faces.north?.texture).toBe('#2');
    expect(result.textures).toEqual({
      '1': 'block/keep',
      '2': 'block/new',
      particle: 'block/particle',
    });
    // 其它面仍引用旧槽位时不会被清掉。
    expect(result.elements?.[0].faces.south?.texture).toBe('#1');
  });

  it('其它面仍引用旧槽位时保留旧槽位', () => {
    const model = modelWith({ '0': 'block/old' }, {
      north: { texture: '#0' },
      south: { texture: '#0' },
    });

    const result = bindTextureToModel(model, 'block/new', {
      elementIndex: 0,
      faces: ['north'],
    });

    expect(result.slot).toBe('1');
    expect(result.elements?.[0].faces.north?.texture).toBe('#1');
    expect(result.elements?.[0].faces.south?.texture).toBe('#0');
    expect(result.textures).toEqual({ '0': 'block/old', '1': 'block/new' });
  });

  it('particle 引用旧槽位时旧槽位必须保留', () => {
    const model = modelWith({ '0': 'block/old', particle: '#0' }, {
      north: { texture: '#0' },
    });

    const result = bindTextureToModel(model, 'block/new', {
      elementIndex: 0,
      faces: ['north'],
    });

    expect(result.slot).toBe('1');
    expect(result.textures).toEqual({
      '0': 'block/old',
      '1': 'block/new',
      particle: '#0',
    });
  });

  it('prune: false 时保留旧槽位（兼容只想要替换、不清理的调用方）', () => {
    const model = modelWith({ '0': 'block/old' }, { north: { texture: '#0' } });

    const result = bindTextureToModel(
      model,
      'block/new',
      { elementIndex: 0, faces: ['north'] },
      { prune: false },
    );

    expect(result.textures).toEqual({ '0': 'block/old', '1': 'block/new' });
  });

  it('没有选中面时只加入贴图库，不触发清理', () => {
    const model = modelWith({ '0': 'block/old' }, { north: { texture: '#0' } });

    const result = bindTextureToModel(model, 'block/new', {
      elementIndex: null,
      faces: [],
    });

    expect(result.slot).toBe('1');
    expect(result.elements).toBeNull();
    expect(result.textures).toEqual({ '0': 'block/old', '1': 'block/new' });
  });
});
