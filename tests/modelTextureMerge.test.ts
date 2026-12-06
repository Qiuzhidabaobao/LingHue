import { describe, expect, it } from 'vitest';
import type { ModelElement } from '@shared/model/modelFormat';
import {
  cloneElementsWithTextureSlots,
  mergeTextureSlots,
} from '@renderer/editors/model/textureSlotMerge';

/** Minimal element whose face textures are `#slot` (or a bare ref) strings. */
function elementWithFaces(faces: Record<string, string>, name = 'part'): ModelElement {
  const parsed = Object.fromEntries(
    Object.entries(faces).map(([face, texture]) => [face, { texture }]),
  );
  return {
    name,
    from: [0, 0, 0],
    to: [16, 8, 16],
    faces: parsed as ModelElement['faces'],
  };
}

describe('mergeTextureSlots — 槽位映射', () => {
  it('把缺失的源槽位按原槽位名复制到目标', () => {
    const result = mergeTextureSlots({ '0': 'block/stone' }, { all: 'block/dirt' });

    expect(result.textures).toEqual({ '0': 'block/stone', all: 'block/dirt' });
    expect(result.slotMap).toEqual({ all: 'all' });
    expect(result.added).toEqual(['all']);
  });

  it('目标没有贴图槽位时整体复制源槽位', () => {
    const result = mergeTextureSlots(undefined, {
      all: 'block/stone',
      top: 'block/grass_block_top',
      particle: 'block/stone',
    });

    expect(result.textures).toEqual({
      all: 'block/stone',
      top: 'block/grass_block_top',
      particle: 'block/stone',
    });
    expect(result.slotMap).toEqual({ all: 'all', top: 'top', particle: 'particle' });
    expect(result.added).toEqual(['all', 'top', 'particle']);
  });

  it('同名同引用只复用，不加槽位也不改名', () => {
    const result = mergeTextureSlots({ all: 'block/stone' }, { all: 'block/stone' });

    expect(result.textures).toEqual({ all: 'block/stone' });
    expect(result.slotMap).toEqual({ all: 'all' });
    expect(result.added).toEqual([]);
  });

  it('同名不同引用重命名为 all_2，并给出 源槽位 → 新槽位 映射', () => {
    const result = mergeTextureSlots({ all: 'block/stone' }, { all: 'block/dirt' });

    expect(result.textures).toEqual({ all: 'block/stone', all_2: 'block/dirt' });
    expect(result.slotMap).toEqual({ all: 'all_2' });
    expect(result.added).toEqual(['all_2']);
  });

  it('连续冲突按 _2 / _3 递增，且不覆盖目标已有槽位', () => {
    const result = mergeTextureSlots(
      { all: 'block/stone', all_2: 'block/sand' },
      { all: 'block/dirt', top: 'block/grass_block_top' },
    );

    expect(result.textures).toEqual({
      all: 'block/stone',
      all_2: 'block/sand',
      all_3: 'block/dirt',
      top: 'block/grass_block_top',
    });
    expect(result.slotMap).toEqual({ all: 'all_3', top: 'top' });
    expect(result.added).toEqual(['all_3', 'top']);
  });

  it('源槽位名本身带后缀时仍按完整槽位名加后缀', () => {
    const result = mergeTextureSlots({ all_2: 'block/sand' }, { all_2: 'block/dirt' });

    expect(result.textures).toEqual({ all_2: 'block/sand', all_2_2: 'block/dirt' });
    expect(result.slotMap).toEqual({ all_2: 'all_2_2' });
  });

  it('particle 槽位按普通槽位合并（冲突时同样改名）', () => {
    const result = mergeTextureSlots({ particle: '#all' }, { particle: 'block/dirt' });

    expect(result.textures).toEqual({ particle: '#all', particle_2: 'block/dirt' });
    expect(result.slotMap).toEqual({ particle: 'particle_2' });
    expect(result.added).toEqual(['particle_2']);
  });

  it('不修改传入的目标 / 源贴图对象', () => {
    const target = { all: 'block/stone' };
    const source = { all: 'block/dirt', top: 'block/grass_block_top' };
    const targetBefore = structuredClone(target);
    const sourceBefore = structuredClone(source);

    const result = mergeTextureSlots(target, source);
    result.textures.all_2 = 'changed';

    expect(target).toEqual(targetBefore);
    expect(source).toEqual(sourceBefore);
  });

  it('空源贴图不改变目标', () => {
    const result = mergeTextureSlots({ all: 'block/stone' }, undefined);
    expect(result.textures).toEqual({ all: 'block/stone' });
    expect(result.slotMap).toEqual({});
    expect(result.added).toEqual([]);

    const empty = mergeTextureSlots(undefined, undefined);
    expect(empty.textures).toEqual({});
    expect(empty.added).toEqual([]);
  });
});

describe('模型合并 — 槽位映射与元素引用', () => {
  it('冲突槽位改名后，克隆元素的 #slot 指向新槽位且目标引用不被覆盖', () => {
    const target = { all: 'block/stone', top: 'block/oak_planks' };
    const sourceTextures = { all: 'block/dirt', side: 'block/cobblestone' };
    const sourceElements = [
      elementWithFaces({ north: '#all', up: '#top', east: '#side' }),
    ];

    const { textures, slotMap, added } = mergeTextureSlots(target, sourceTextures);
    const clone = cloneElementsWithTextureSlots(sourceElements, slotMap);

    expect(textures).toEqual({
      all: 'block/stone',
      top: 'block/oak_planks',
      all_2: 'block/dirt',
      side: 'block/cobblestone',
    });
    expect(added).toEqual(['all_2', 'side']);
    expect(clone[0].faces.north?.texture).toBe('#all_2');
    expect(clone[0].faces.up?.texture).toBe('#top');
    expect(clone[0].faces.east?.texture).toBe('#side');
    // 当前模型原有的槽位保持原值，源模型的同名不同引用没有覆盖它。
    expect(textures.all).toBe('block/stone');
  });
});

describe('cloneElementsWithTextureSlots — #slot 引用重写', () => {
  it('按映射重写全部 #slot 引用', () => {
    const source = [
      elementWithFaces({ north: '#all', south: '#top', east: '#side' }),
      elementWithFaces({ up: '#all' }, 'cap'),
    ];

    const clone = cloneElementsWithTextureSlots(source, {
      all: 'all_2',
      top: 'top',
      side: 'side_3',
    });

    expect(clone[0].faces.north?.texture).toBe('#all_2');
    expect(clone[0].faces.south?.texture).toBe('#top');
    expect(clone[0].faces.east?.texture).toBe('#side_3');
    expect(clone[1].faces.up?.texture).toBe('#all_2');
  });

  it('保留裸贴图引用和未映射的 # 引用', () => {
    const source = [
      elementWithFaces({ north: 'block/stone', south: '#particle', east: '#all' }),
    ];

    const clone = cloneElementsWithTextureSlots(source, { top: 'top' });

    expect(clone[0].faces.north?.texture).toBe('block/stone');
    expect(clone[0].faces.south?.texture).toBe('#particle');
    expect(clone[0].faces.east?.texture).toBe('#all');
  });

  it('深拷贝：修改克隆不改变源元素，嵌套对象不共享', () => {
    const source = [
      {
        ...elementWithFaces({ north: '#all' }),
        rotation: { origin: [8, 8, 8] as [number, number, number], axis: 'y' as const, angle: 22.5 },
        extra: { flag: true },
      },
    ];
    const sourceSnapshot = structuredClone(source);

    const clone = cloneElementsWithTextureSlots(source, { all: 'all' });
    clone[0].faces.north!.uv = [0, 0, 4, 4];
    clone[0].from[0] = 9;
    clone[0].rotation!.angle = 45;
    clone[0].extra = { flag: false };

    expect(source).toEqual(sourceSnapshot);
    expect(clone[0].faces.north).not.toBe(source[0].faces.north);
    expect(clone[0].from).not.toBe(source[0].from);
    expect(clone[0].rotation).not.toBe(source[0].rotation);
  });

  it('空元素列表返回空数组', () => {
    expect(cloneElementsWithTextureSlots([], {})).toEqual([]);
  });
});
