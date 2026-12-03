import { describe, expect, it } from 'vitest';
import { computeReferenceUpdates } from '@renderer/utils/referenceUpdates';

const modelFile = (path: string, value: unknown): { path: string; text: string } => ({
  path,
  text: JSON.stringify(value),
});

describe('rename reference updates (§4.7-3)', () => {
  it('updates model texture slot references when a texture is renamed', () => {
    const files = [
      modelFile('assets/minecraft/models/block/a.json', {
        parent: 'block/cube_all',
        textures: { all: 'block/old', other: 'block/keep' },
      }),
      modelFile('assets/minecraft/models/block/b.json', { textures: { all: 'block/unrelated' } }),
    ];
    const updates = computeReferenceUpdates(
      files,
      'assets/minecraft/textures/block/old.png',
      'assets/minecraft/textures/block/new.png',
    );
    expect(updates).toHaveLength(1);
    const parsed = JSON.parse(updates[0]!.text);
    expect(parsed.textures.all).toBe('block/new');
    expect(parsed.textures.other).toBe('block/keep');
  });

  it('updates parent links when a model is renamed', () => {
    const files = [
      modelFile('assets/minecraft/models/block/child.json', { parent: 'block/old' }),
      modelFile('assets/minecraft/models/block/grandchild.json', { parent: 'block/child' }),
    ];
    const updates = computeReferenceUpdates(
      files,
      'assets/minecraft/models/block/old.json',
      'assets/minecraft/models/block/new.json',
    );
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0]!.text).parent).toBe('block/new');
  });

  it('updates blockstate variants and multipart entries', () => {
    const files = [
      modelFile('assets/minecraft/blockstates/x.json', {
        variants: {
          '': { model: 'block/old' },
          facing: [{ model: 'block/old' }, { model: 'block/keep' }],
        },
        multipart: [{ when: { north: 'true' }, apply: { model: 'block/old' } }],
      }),
    ];
    const updates = computeReferenceUpdates(
      files,
      'assets/minecraft/models/block/old.json',
      'assets/minecraft/models/block/new.json',
    );
    expect(updates).toHaveLength(1);
    const parsed = JSON.parse(updates[0]!.text);
    expect(parsed.variants[''].model).toBe('block/new');
    expect(parsed.variants.facing[0].model).toBe('block/new');
    expect(parsed.variants.facing[1].model).toBe('block/keep');
    expect(parsed.multipart[0].apply.model).toBe('block/new');
  });

  it('leaves unrelated files untouched', () => {
    const files = [
      modelFile('assets/minecraft/models/block/a.json', { parent: 'block/cube_all' }),
      { path: 'assets/minecraft/lang/zh_cn.json', text: '{"block.old":"名字"}' },
    ];
    const updates = computeReferenceUpdates(
      files,
      'assets/minecraft/textures/block/old.png',
      'assets/minecraft/textures/block/new.png',
    );
    expect(updates).toHaveLength(0);
  });
});
