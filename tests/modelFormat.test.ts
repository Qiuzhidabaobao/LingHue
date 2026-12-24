import { describe, expect, it } from 'vitest';
import { FACE_NORMALS, buildFaceQuad, quadIndices } from '../src/renderer/editors/model/faceGeometry';
import {
  type BlockstateFile,
  type JavaModel,
  builtinPreviewModel,
  createModelFromTemplate,
  defaultFaceUv,
  flattenModelChain,
  isBlockstateAssetPath,
  isModelAssetPath,
  modelNameFromPath,
  modelPathFromName,
  parseBlockstateJson,
  parseModelJson,
  resolveFaceTexture,
  resolveParentChain,
  serializeBlockstate,
  serializeBlockstateWithRaw,
  serializeModel,
  serializeModelWithRaw,
  snapModelUnit,
  texturePathToRef,
  textureRefToPath,
  validateBlockstateDoc,
  validateModelDoc,
  validateModelReferences,
} from '../src/shared/model/modelFormat';

describe('M7-① JSON round-trip', () => {
  const rawModel = {
    parent: 'block/cube_all',
    textures: { all: 'block/stone', particle: '#all' },
    elements: [
      {
        from: [0, 0, 0],
        to: [16, 16, 16],
        shade: false,
        name: 'body',
        unknownElementField: 1,
        faces: {
          north: { texture: '#all', uv: [0, 0, 16, 16], tintindex: 0, customFaceField: 'keep' },
          up: { texture: '#all', cullface: 'up', rotation: 90 },
        },
      },
    ],
    display: {
      gui: { rotation: [0, 0, 0], translation: [0, 0, 0], scale: [1, 1, 1], customDisplayField: true },
    },
    ambientocclusion: true,
    gui_light: 'front',
    overrides: [{ predicate: { custom_model_data: 1 }, model: 'item/foo' }],
    render_type: 'cutout',
  };

  it('keeps element light_emission (0–15) through parse → serialize', () => {
    const source = {
      elements: [
        {
          from: [0, 0, 0],
          to: [16, 16, 16],
          light_emission: 12,
          faces: { north: { texture: '#all' } },
        },
      ],
    };
    const parsed = parseModelJson(source);
    expect(parsed.elements?.[0]?.light_emission).toBe(12);
    expect(JSON.parse(serializeModel(parsed)).elements[0].light_emission).toBe(12);

    expect(() =>
      parseModelJson({
        elements: [
          {
            from: [0, 0, 0],
            to: [16, 16, 16],
            light_emission: 16,
            faces: { north: { texture: '#all' } },
          },
        ],
      }),
    ).toThrow(/light_emission/);
  });

  it('keeps unknown fields through parse → serialize', () => {
    const parsed = parseModelJson(rawModel);
    expect(parsed.extra).toEqual({
      overrides: rawModel.overrides,
      render_type: 'cutout',
    });
    expect(parsed.elements?.[0].extra).toEqual({ unknownElementField: 1 });
    expect(parsed.elements?.[0].faces.north?.extra).toEqual({ customFaceField: 'keep' });
    expect(parsed.display?.gui?.extra).toEqual({ customDisplayField: true });

    const round = JSON.parse(serializeModel(parsed)) as unknown;
    expect(round).toEqual(rawModel);
  });

  it('merges editor fields over the original raw JSON on save', () => {
    const parsed = parseModelJson(rawModel);
    const edited: JavaModel = {
      ...parsed,
      parent: 'block/cube_column',
      textures: { ...parsed.textures, side: 'block/oak_log' },
    };
    const saved = JSON.parse(serializeModelWithRaw(edited, rawModel)) as Record<string, unknown>;
    expect(saved.parent).toBe('block/cube_column');
    expect(saved.textures).toEqual({ all: 'block/stone', particle: '#all', side: 'block/oak_log' });
    expect(saved.overrides).toEqual(rawModel.overrides);
    expect(saved.render_type).toBe('cutout');
  });

  it('rejects malformed JSON payloads with a readable error', () => {
    expect(() => parseModelJson([])).toThrow(/模型根节点/);
    expect(() => parseModelJson({ elements: [{ from: [0, 0], to: [16, 16, 16] }] })).toThrow(/from\/to/);
    expect(() =>
      parseModelJson({ elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { uv: [0, 0, 16, 16] } } }] }),
    ).toThrow(/texture/);
  });

  it('round-trips blockstates with one-to-many variants and multipart', () => {
    const raw: Record<string, unknown> = {
      variants: {
        'facing=north,half=bottom': [
          { model: 'block/stairs_a', x: 0, y: 90, uvlock: true, weight: 2 },
          { model: 'block/stairs_b', y: 180 },
        ],
        '': { model: 'block/default_model', customVariantField: 'keep' },
      },
      multipart: [
        {
          when: { facing: ['north', 'south'], half: 'bottom' },
          apply: [{ model: 'block/mp_a', x: 90 }],
          customMultipartField: 1,
        },
      ],
      customRootField: { nested: true },
    };
    const parsed = parseBlockstateJson(raw);
    expect(parsed.extra).toEqual({ customRootField: { nested: true } });
    const round = JSON.parse(serializeBlockstate(parsed)) as unknown;
    expect(round).toEqual(raw);
  });

  it('merges unknown blockstate fields when serialising with raw', () => {
    const parsed = parseBlockstateJson({ variants: {}, unknownRoot: 1 });
    const saved = JSON.parse(serializeBlockstateWithRaw(parsed, { variants: {}, unknownRoot: 1 })) as Record<string, unknown>;
    expect(saved.unknownRoot).toBe(1);
  });
});

describe('path helpers', () => {
  it('converts model names and paths in both directions', () => {
    expect(modelPathFromName('block/stone')).toBe('assets/minecraft/models/block/stone.json');
    expect(modelPathFromName('block/stone', 'mymod')).toBe('assets/mymod/models/block/stone.json');
    expect(modelNameFromPath('assets/minecraft/models/block/stone.json')).toBe('block/stone');
    expect(modelNameFromPath('assets/minecraft/blockstates/stone.json')).toBeNull();
  });

  it('restricts writes to assets/<ns>/models|blockstates', () => {
    expect(isModelAssetPath('assets/minecraft/models/block/stone.json')).toBe(true);
    expect(isModelAssetPath('assets/mymod/models/block/x.json')).toBe(true);
    expect(isModelAssetPath('assets/minecraft/models/../evil.json')).toBe(false);
    expect(isModelAssetPath('assets/minecraft/textures/block/stone.png')).toBe(false);
    expect(isModelAssetPath('user/assets/minecraft/models/block/x.json')).toBe(false);
    expect(isBlockstateAssetPath('assets/minecraft/blockstates/stone.json')).toBe(true);
    expect(isBlockstateAssetPath('assets/minecraft/models/stone.json')).toBe(false);
  });

  it('round-trips texture references and pack paths', () => {
    expect(textureRefToPath('block/stone')).toBe('assets/minecraft/textures/block/stone.png');
    expect(texturePathToRef('assets/minecraft/textures/block/stone.png')).toBe('block/stone');
    expect(texturePathToRef(textureRefToPath('block/stone')!)).toBe('block/stone');
    expect(textureRefToPath('mymod:block/x')).toBe('assets/mymod/textures/block/x.png');
    expect(textureRefToPath('#all')).toBeNull();
  });
});

describe('parent chain', () => {
  const models = new Map<string, JavaModel>([
    ['child', { parent: 'middle', textures: { all: 'block/stone' } }],
    ['middle', { parent: 'root', textures: { side: 'block/dirt', particle: '#all' } }],
    ['root', { textures: { all: 'block/base', particle: '#all' } }],
  ]);

  it('resolves the full chain root-first ordering (child first)', () => {
    const result = resolveParentChain('child', (name) => models.get(name) ?? null);
    expect(result.cycle).toBe(false);
    expect(result.missing).toEqual([]);
    expect(result.chain.map((model) => model.parent)).toEqual(['middle', 'root', undefined]);
  });

  it('reports missing parents and cycles', () => {
    const missing = resolveParentChain('child', (name) => (name === 'middle' ? null : models.get(name) ?? null));
    expect(missing.missing).toEqual(['middle']);

    const cyclic = new Map<string, JavaModel>([
      ['a', { parent: 'b' }],
      ['b', { parent: 'a' }],
    ]);
    const cycle = resolveParentChain('a', (name) => cyclic.get(name) ?? null);
    expect(cycle.cycle).toBe(true);
  });

  it('flattens child overrides on top of parent textures/elements', () => {
    const chain = resolveParentChain('child', (name) => models.get(name) ?? null).chain;
    const flat = flattenModelChain(chain);
    expect(flat.textures).toMatchObject({
      all: 'block/stone',
      side: 'block/dirt',
      particle: '#all',
    });
    expect(flat.ambientocclusion).toBe(true);

    const withGeometry = flattenModelChain([
      { textures: { all: 'block/child' } },
      {
        elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: {} }],
        textures: { all: 'block/parent', side: 'block/parent_side' },
        ambientocclusion: false,
      },
    ]);
    expect(withGeometry.elements).toHaveLength(1);
    expect(withGeometry.textures.all).toBe('block/child');
    expect(withGeometry.textures.side).toBe('block/parent_side');
    expect(withGeometry.ambientocclusion).toBe(false);
  });

  it('resolves texture references through the slot map', () => {
    const textures = { all: '#base', base: 'block/stone' };
    expect(resolveFaceTexture('#all', textures)).toBe('block/stone');
    expect(resolveFaceTexture('#missing', textures)).toBeNull();
    const loop = { all: '#base', base: '#all' };
    expect(resolveFaceTexture('#all', loop)).toBeNull();
  });
});

describe('validation', () => {
  it('finds missing parents, missing textures and out-of-range UVs', () => {
    const model: JavaModel = {
      parent: 'block/cube_all',
      textures: { all: 'block/missing' },
      elements: [
        {
          from: [0, 0, 0],
          to: [16, 16, 16],
          faces: { north: { texture: '#all', uv: [0, 0, 20, 16] } },
        },
      ],
    };
    const issues = validateModelReferences({
      models: new Map([['block/test', model]]),
      blockstates: new Map(),
      textureExists: () => false,
      modelExists: () => false,
    });
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('model.parent-missing');
    expect(codes).toContain('model.chain-missing');
    expect(codes).toContain('model.texture-missing');
    expect(codes).toContain('model.uv-out-of-bounds');
  });

  it('validates blockstate model references', () => {
    const blockstate: BlockstateFile = {
      variants: { 'facing=north': { model: 'block/missing_model' } },
    };
    const issues = validateModelReferences({
      models: new Map(),
      blockstates: new Map([['oak_stairs', blockstate]]),
      textureExists: () => true,
      modelExists: () => false,
    });
    expect(issues.some((issue) => issue.code === 'blockstate.model-missing')).toBe(true);
  });

  it('accepts mirrored UVs but still flags mirrored ranges outside the sprite', () => {
    const issues = validateModelDoc({
      model: { textures: { all: 'block/stone', particle: '#all' }, elements: [{
        from: [0, 0, 0], to: [16, 16, 16],
        faces: {
          north: { texture: '#all', uv: [12, 4, 3, 12] },
          south: { texture: '#all', uv: [0, 16, 16, 0] },
          east: { texture: '#all', uv: [17, 16, 0, 0] },
        },
      }] },
      modelExists: () => true, textureExists: () => true,
    });
    expect(issues.map(issue => [issue.code, issue.face])).toEqual([['model.uv-out-of-bounds', 'east']]);
  });

  it('keeps element/face locators for the editor sidebar', () => {
    const model: JavaModel = {
      parent: 'block/cube_all',
      textures: { all: 'block/missing' },
      elements: [
        {
          from: [0, 0, 0],
          to: [40, 16, 16],
          faces: { north: { texture: '#all', uv: [0, 0, 16, 20] } },
        },
      ],
    };
    const issues = validateModelDoc({
      model,
      modelExists: () => false,
      textureExists: () => false,
    });
    const parentIssue = issues.find((issue) => issue.code === 'model.parent-missing');
    expect(parentIssue?.severity).toBe('warning');
    const textureIssue = issues.find(
      (issue) => issue.code === 'model.texture-missing' && issue.elementIndex === 0,
    );
    expect(textureIssue?.elementIndex).toBe(0);
    expect(textureIssue?.face).toBe('north');
    const uvIssue = issues.find((issue) => issue.code === 'model.uv-out-of-bounds');
    expect(uvIssue?.elementIndex).toBe(0);
    const boundsIssue = issues.find((issue) => issue.code === 'model.element-out-of-bounds');
    expect(boundsIssue?.elementIndex).toBe(0);

    const customNamespace = validateModelDoc({
      model: { parent: 'mymod:block/base' },
      modelExists: () => false,
      textureExists: () => true,
    });
    expect(customNamespace.find((issue) => issue.code === 'model.parent-missing')?.severity).toBe('error');

    const chainIncomplete = validateModelDoc({
      model: { textures: { particle: '#missing_inherited_slot' } },
      modelExists: () => true,
      textureExists: () => true,
      chainIncomplete: true,
    });
    expect(chainIncomplete.find((issue) => issue.code === 'model.slot-missing')?.severity).toBe('warning');
  });

  it('允许 3×3 方块范围（-16–32），中心 0–16 为方块本体', () => {
    const model: JavaModel = {
      textures: { all: 'block/stone', particle: '#all' },
      elements: [
        {
          from: [-16, 0, -16],
          to: [32, 16, 32],
          faces: { north: { texture: '#all' } },
        },
      ],
    };
    const issues = validateModelDoc({
      model,
      modelExists: () => true,
      textureExists: () => true,
    });
    expect(issues.some((issue) => issue.code === 'model.element-out-of-bounds')).toBe(false);
  });

  it('超出 3×3 范围时给出 element-out-of-bounds 警告', () => {
    for (const from of [
      [-17, 0, 0],
      [0, 0, 0],
    ] as const) {
      const to = from[0] === -17 ? ([16, 16, 16] as const) : ([33, 16, 16] as const);
      const model: JavaModel = {
        textures: { all: 'block/stone', particle: '#all' },
        elements: [
          {
            from: [...from],
            to: [...to],
            faces: { north: { texture: '#all' } },
          },
        ],
      };
      const issues = validateModelDoc({
        model,
        modelExists: () => true,
        textureExists: () => true,
      });
      expect(
        issues.some((issue) => issue.code === 'model.element-out-of-bounds'),
        `from=${from.join(',')} 应越界`,
      ).toBe(true);
    }
  });

  it('rotation.origin 允许 -16–32（3×3 模型可绕外部原点旋转）', () => {
    const model: JavaModel = {
      textures: { all: 'block/stone', particle: '#all' },
      elements: [
        {
          from: [0, 0, 0],
          to: [16, 16, 16],
          rotation: { origin: [-16, 0, 32], axis: 'y', angle: 22.5 },
          faces: { north: { texture: '#all' } },
        },
      ],
    };
    const issues = validateModelDoc({
      model,
      modelExists: () => true,
      textureExists: () => true,
    });
    expect(issues.some((issue) => issue.code === 'model.rotation-origin')).toBe(false);
  });

  it('未指定破坏粒子时给出绿色提示', () => {
    const issues = validateModelDoc({
      model: { textures: { all: 'block/stone' } },
      modelExists: () => true,
      textureExists: () => true,
    });
    const issue = issues.find((entry) => entry.code === 'model.particle-default');
    expect(issue?.severity).toBe('info');
    expect(issue?.message).toContain('当前模型未指定破坏粒子');
  });

  it('validates blockstate variants, rotations, weights and conditions', () => {
    const blockstate: BlockstateFile = {
      variants: {
        'facing=north': { model: 'block/known', x: 45 },
        'not-a-condition': [{ model: '', weight: 0 }, { model: 'block/unknown' }],
      },
      multipart: [
        {
          when: { facing: [] },
          apply: { model: 'block/unknown_mp' },
        },
      ],
    };
    const issues = validateBlockstateDoc(blockstate, (ref) => ref === 'block/known');
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('blockstate.variant-key');
    expect(codes).toContain('blockstate.rotation-invalid');
    expect(codes).toContain('blockstate.model-empty');
    expect(codes).toContain('blockstate.weight-invalid');
    expect(codes).toContain('blockstate.model-missing');
    expect(codes).toContain('blockstate.when-empty');
    const missing = issues.filter((issue) => issue.code === 'blockstate.model-missing');
    expect(missing.some((issue) => issue.variantKey === 'not-a-condition')).toBe(true);
    expect(missing.some((issue) => issue.multipartIndex === 0)).toBe(true);
  });
});

describe('M7-③ face geometry (UV math)', () => {
  const cube = {
    from: [0, 0, 0] as [number, number, number],
    to: [16, 16, 16] as [number, number, number],
    faces: {},
  };

  it('maps default north UVs with the three.js V flip', () => {
    const quad = buildFaceQuad('north', cube, { texture: '#all' });
    expect(quad.corners).toEqual([
      [16, 16, 0],
      [0, 16, 0],
      [0, 0, 0],
      [16, 0, 0],
    ]);
    expect(quad.uvs[0]).toEqual([0, 1]);
    expect(quad.uvs[2]).toEqual([1, 0]);
  });

  it('stretches an explicit uv rectangle across the element face', () => {
    const quad = buildFaceQuad(
      'south',
      { from: [0, 0, 0], to: [16, 16, 16], faces: {} },
      { texture: '#all', uv: [4, 4, 12, 12] },
    );
    expect(quad.uvs[0]).toEqual([0.25, 0.75]);
    expect(quad.uvs[2]).toEqual([0.75, 0.25]);
    expect(quad.corners[0]).toEqual([0, 16, 16]);
  });

  it('rotates face UVs clockwise', () => {
    const quad = buildFaceQuad(
      'north',
      { from: [0, 0, 0], to: [16, 16, 16], faces: {} },
      { texture: '#all', uv: [0, 0, 16, 16], rotation: 90 },
    );
    expect(quad.uvs).toEqual([
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ]);
  });

  it('derives default UVs from a partial element', () => {
    const quad = buildFaceQuad(
      'north',
      { from: [4, 0, 4], to: [12, 16, 12], faces: {} },
      { texture: '#all' },
    );
    expect(quad.uvRect).toEqual([4, 0, 12, 16]);
    expect(quad.uvs[0]).toEqual([0.25, 1]);
    expect(quad.uvs[2]).toEqual([0.75, 0]);
  });

  it('winds every face outwards', () => {
    for (const face of ['north', 'south', 'east', 'west', 'up', 'down'] as const) {
      const quad = buildFaceQuad(face, cube, { texture: '#all' });
      const indices = quadIndices(face, quad.corners);
      const [a, b, c] = [quad.corners[indices[0]], quad.corners[indices[1]], quad.corners[indices[2]]];
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const normal = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ];
      const expected = FACE_NORMALS[face];
      const dot = normal[0] * expected[0] + normal[1] * expected[1] + normal[2] * expected[2];
      expect(dot).toBeGreaterThan(0);
    }
  });
});

describe('defaults and helpers', () => {
  it('derives Minecraft default UVs for a face', () => {
    expect(defaultFaceUv('north', [4, 0, 4], [12, 16, 12])).toEqual([4, 0, 12, 16]);
    expect(defaultFaceUv('up', [4, 0, 4], [12, 16, 12])).toEqual([4, 4, 12, 12]);
    expect(defaultFaceUv('down', [4, 0, 4], [12, 16, 12])).toEqual([4, 4, 12, 12]);
  });

  it('snaps 0–16 coordinates to the 1/16 block grid', () => {
    expect(snapModelUnit(3.2)).toBe(3);
    expect(snapModelUnit(3.6)).toBe(4);
    expect(snapModelUnit(15.9)).toBe(16);
  });

  it('builds starter models for each template', () => {
    const cubeAll = createModelFromTemplate('cube_all', 'block/stone');
    expect(cubeAll.parent).toBe('block/cube_all');
    expect(cubeAll.textures).toEqual({ all: 'block/stone', particle: '#all' });

    const column = createModelFromTemplate('cube_column', 'block/oak_log_top', 'block/oak_log');
    expect(column.parent).toBe('block/cube_column');
    expect(column.textures).toEqual({
      end: 'block/oak_log_top',
      side: 'block/oak_log',
      particle: '#side',
    });

    const empty = createModelFromTemplate('empty', 'block/stone');
    expect(empty.elements).toEqual([]);
    expect(empty.parent).toBeUndefined();
  });

  it('provides built-in preview geometry for common vanilla parents', () => {
    const cubeAll = builtinPreviewModel('block/cube_all');
    expect(cubeAll?.elements?.[0].faces.north?.texture).toBe('#all');
    const column = builtinPreviewModel('block/cube_column');
    expect(column?.elements?.[0].faces.up?.texture).toBe('#end');
    expect(column?.elements?.[0].faces.north?.texture).toBe('#side');
    expect(builtinPreviewModel('block/unknown_parent')).toBeNull();
  });
});
