import { describe, expect, it } from 'vitest';
import {
  discoverEntityModel,
  inferEntityTextures,
  parseCemModel,
  parseGeckoLibModel,
} from '@renderer/components/atlas/entityModelParse';
import type { EntityBounds, EntityFace, EntityQuad, ParsedEntityModel } from '@renderer/components/atlas/entityModelParse';

function quadOf(model: ParsedEntityModel, face: EntityFace): EntityQuad {
  const quad = model.quads.find((candidate) => candidate.face === face);
  if (!quad) throw new Error('missing face ' + face);
  return quad;
}

function uvOf(quad: EntityQuad, index: number): [number, number] {
  return [quad.uvs[index * 2], quad.uvs[index * 2 + 1]];
}

function uvRange(quad: EntityQuad): { u1: number; u2: number; v1: number; v2: number } {
  const us = [quad.uvs[0], quad.uvs[2], quad.uvs[4], quad.uvs[6]];
  const vs = [quad.uvs[1], quad.uvs[3], quad.uvs[5], quad.uvs[7]];
  return { u1: Math.min(...us), u2: Math.max(...us), v1: Math.min(...vs), v2: Math.max(...vs) };
}

function expectClose(actual: number, expected: number): void {
  expect(actual).toBeCloseTo(expected, 6);
}

function expectBounds(actual: EntityBounds, expected: EntityBounds): void {
  for (const key of ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'] as const) expectClose(actual[key], expected[key]);
}

function modernGeo(geometries: unknown[], version = '1.12.0'): string {
  return JSON.stringify({ format_version: version, 'minecraft:geometry': geometries });
}

function geometry(identifier: string, bones: unknown[], width = 64, height = 32): unknown {
  return { description: { identifier, texture_width: width, texture_height: height }, bones };
}

describe('entity model discovery', () => {
  const files = [
    'assets/minecraft/optifine/cem/chest.jem',
    'assets/minecraft/optifine/cem/chest_base.jpm',
    'assets/minecraft/optifine/cem/chest_lid.jpm',
    'assets/minecraft/textures/entity/chest/chest.png',
    'assets/minecraft/textures/entity/pig/pig.png',
    'assets/minecraft/geo/diamond_golem.geo.json',
    'assets/minecraft/textures/entity/diamond_golem.png',
    'assets/minecraft/textures/block/stone.png',
  ];

  it('finds a CEM model, its sibling part files and prefers the chest texture', () => {
    const discovered = discoverEntityModel(files, 'minecraft:block:chest');
    expect(discovered).not.toBeNull();
    expect(discovered?.kind).toBe('cem');
    expect(discovered?.path).toBe('assets/minecraft/optifine/cem/chest.jem');
    expect(discovered?.parts).toEqual([
      'assets/minecraft/optifine/cem/chest_base.jpm',
      'assets/minecraft/optifine/cem/chest_lid.jpm',
    ]);
    expect(discovered?.textures[0]).toBe('assets/minecraft/textures/entity/chest/chest.png');
  });

  it('finds GeckoLib models and names them after the group id', () => {
    const discovered = discoverEntityModel(files, 'minecraft:entity:diamond_golem');
    expect(discovered?.kind).toBe('geckolib');
    expect(discovered?.path).toBe('assets/minecraft/geo/diamond_golem.geo.json');
    expect(discovered?.parts).toEqual([]);
    expect(discovered?.textures[0]).toBe('assets/minecraft/textures/entity/diamond_golem.png');
  });

  it('honours an explicit model path/kind and can be restricted by kind', () => {
    const explicit = discoverEntityModel(files, { modelPath: 'assets\\minecraft\\geo\\diamond_golem.geo.json' });
    expect(explicit?.kind).toBe('geckolib');
    const cemOnly = discoverEntityModel(files, { kind: 'cem' });
    expect(cemOnly?.kind).toBe('cem');
    expect(cemOnly?.path.endsWith('.jem')).toBe(true);
  });

  it('returns null when no model files exist', () => {
    expect(discoverEntityModel(['assets/minecraft/textures/entity/pig/pig.png'])).toBeNull();
    expect(discoverEntityModel([])).toBeNull();
    expect(discoverEntityModel(['README.md'])).toBeNull();
  });

  it('infers entity textures by name and namespace', () => {
    const textures = inferEntityTextures(files, { kind: 'cem', modelPath: 'assets/minecraft/optifine/cem/pig.jem' });
    expect(textures[0]).toBe('assets/minecraft/textures/entity/pig/pig.png');
    const chest = inferEntityTextures(files, { kind: 'cem', modelPath: 'assets/minecraft/optifine/cem/chest.jem' });
    expect(chest[0]).toBe('assets/minecraft/textures/entity/chest/chest.png');
  });
});

describe('GeckoLib geometry parsing', () => {
  it('parses box UV cubes in the standard layout with 64x32 defaults', () => {
    const model = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_pig', [
          { name: 'body', pivot: [0, 0, 0], cubes: [{ origin: [0, 0, 0], size: [2, 3, 4], uv: [0, 0] }] },
        ]),
      ]),
    );
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.kind).toBe('geckolib');
    expect(model.identifier).toBe('geometry.test_pig');
    expect(model.partCount).toBe(1);
    expect(model.cubeCount).toBe(1);
    expect(model.quadCount).toBe(6);
    expect(model.textureSize).toEqual({ width: 64, height: 32 });
    // Box UV is laid out in pixels: w=2, h=3, d=4 at uv [0,0].
    expect(uvRange(quadOf(model, 'north'))).toEqual({ u1: 4 / 64, u2: 6 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'south'))).toEqual({ u1: 10 / 64, u2: 12 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'east'))).toEqual({ u1: 6 / 64, u2: 10 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'west'))).toEqual({ u1: 0 / 64, u2: 4 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'up'))).toEqual({ u1: 4 / 64, u2: 6 / 64, v1: 0, v2: 4 / 32 });
    expect(uvRange(quadOf(model, 'down'))).toEqual({ u1: 6 / 64, u2: 8 / 64, v1: 0, v2: 4 / 32 });
    // Raw Bedrock space is X-mirrored against the rendered world; 16 px = 1 block.
    expectBounds(model.bounds, { minX: -2 / 16, maxX: 0, minY: 0, maxY: 3 / 16, minZ: 0, maxZ: 4 / 16 });
  });

  it('uses an explicit Java base texture size instead of the legacy Bedrock declaration', () => {
    const json = modernGeo([
      geometry(
        'geometry.test_sized',
        [{ name: 'body', cubes: [{ origin: [0, 0, 0], size: [2, 3, 4], uv: [0, 0] }] }],
        64,
        64,
      ),
    ]);
    const declared = parseGeckoLibModel(json);
    expect(declared?.textureSize).toEqual({ width: 64, height: 64 });
    const overridden = parseGeckoLibModel(json, { textureSize: { width: 64, height: 32 } });
    expect(overridden?.textureSize).toEqual({ width: 64, height: 32 });
    if (!overridden) return;
    expect(uvRange(quadOf(overridden, 'north'))).toEqual({ u1: 4 / 64, u2: 6 / 64, v1: 4 / 32, v2: 7 / 32 });
    // Invalid overrides fall back to the geometry metadata.
    expect(
      parseGeckoLibModel(json, { textureSize: { width: 0, height: -1 } })?.textureSize,
    ).toEqual({ width: 64, height: 64 });
  });

  it('applies parent pivots and bone rotation (ZYX with negated X/Z)', () => {
    const hierarchy = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_hierarchy', [
          {
            name: 'body',
            pivot: [0, 0, 0],
            cubes: [{ origin: [-2, 0, -2], size: [4, 16, 4], uv: [0, 0] }],
          },
          {
            name: 'head',
            parent: 'body',
            pivot: [0, 16, 0],
            cubes: [{ origin: [-4, 16, -4], size: [8, 8, 8], uv: [0, 0] }],
          },
        ]),
      ]),
    );
    expect(hierarchy?.partCount).toBe(2);
    expect(hierarchy?.cubeCount).toBe(2);
    expect(hierarchy?.quadCount).toBe(12);
    if (hierarchy) {
      expectBounds(hierarchy.bounds, { minX: -4 / 16, maxX: 4 / 16, minY: 0, maxY: 24 / 16, minZ: -4 / 16, maxZ: 4 / 16 });
    }

    const rotated = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_rotation', [
          {
            name: 'arm',
            pivot: [0, 0, 0],
            rotation: [0, 90, 0],
            cubes: [{ origin: [0, 0, 0], size: [2, 2, 2], uv: [0, 0] }],
          },
        ]),
      ]),
    );
    expect(rotated).not.toBeNull();
    // Ry(90) sends raw x to -z; the world X mirror then maps x to the negative side.
    if (rotated) expectBounds(rotated.bounds, { minX: -2 / 16, maxX: 0, minY: 0, maxY: 2 / 16, minZ: -2 / 16, maxZ: 0 });
  });

  it('applies bind_pose_rotation to a bone\'s own cubes only, around its pivot', () => {
    // body's bind rotation is a pure Ry(90) about its pivot [4,0,0]. Its own cube (raw x 6..8, z 0..2)
    // moves to raw x 4..6, z -4..-2; the child leg inherits none of it and stays at raw x 6..8, z 0..2.
    // After the world X mirror those become x -6..-4 / -8..-6 and z -4..-2 / 0..2.
    const model = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_bind_pose', [
          {
            name: 'body',
            pivot: [4, 0, 0],
            bind_pose_rotation: [0, 90, 0],
            cubes: [{ origin: [6, 0, 0], size: [2, 2, 2], uv: [0, 0] }],
          },
          {
            name: 'leg',
            parent: 'body',
            pivot: [4, 0, 0],
            cubes: [{ origin: [6, 0, 0], size: [2, 2, 2], uv: [0, 0] }],
          },
        ]),
      ]),
    );
    expect(model).not.toBeNull();
    if (model) {
      expect(model.cubeCount).toBe(2);
      expectBounds(model.bounds, { minX: -8 / 16, maxX: -4 / 16, minY: 0, maxY: 2 / 16, minZ: -4 / 16, maxZ: 2 / 16 });
    }

    // A lone child cube under a bind-rotated parent (no own explicit rotation anywhere) is untouched.
    const inherited = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_bind_pose_child', [
          { name: 'body', pivot: [4, 0, 0], bind_pose_rotation: [0, 90, 0] },
          {
            name: 'leg',
            parent: 'body',
            pivot: [4, 0, 0],
            cubes: [{ origin: [6, 0, 0], size: [2, 2, 2], uv: [0, 0] }],
          },
        ]),
      ]),
    );
    expect(inherited).not.toBeNull();
    if (inherited) {
      expectBounds(inherited.bounds, { minX: -8 / 16, maxX: -6 / 16, minY: 0, maxY: 2 / 16, minZ: 0, maxZ: 2 / 16 });
    }
  });

  it('keeps explicit bone rotation inherited by children', () => {
    // Same hierarchy and pivot, but with the normal inherited `rotation`: now both the own cube and the
    // child leg rotate about the bone pivot, so both land at world x -6..-4, z -4..-2.
    const model = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_inherited_rotation', [
          {
            name: 'body',
            pivot: [4, 0, 0],
            rotation: [0, 90, 0],
            cubes: [{ origin: [6, 0, 0], size: [2, 2, 2], uv: [0, 0] }],
          },
          {
            name: 'leg',
            parent: 'body',
            pivot: [4, 0, 0],
            cubes: [{ origin: [6, 0, 0], size: [2, 2, 2], uv: [0, 0] }],
          },
        ]),
      ]),
    );
    expect(model).not.toBeNull();
    if (model) {
      expect(model.cubeCount).toBe(2);
      expectBounds(model.bounds, { minX: -6 / 16, maxX: -4 / 16, minY: 0, maxY: 2 / 16, minZ: -4 / 16, maxZ: -2 / 16 });
    }
  });

  it('composes bind_pose_rotation with an explicit cube rotation', () => {
    // The cube rotates about its own pivot [2,0,0] by Rx(-90) first: raw x 2..4, y 0..2, z 0..4
    // becomes raw x 2..4, y 0..4, z -2..0. The body bind Ry(90) then turns that into raw x -2..0,
    // y 0..4, z -4..-2, which the world X mirror renders as x 0..2.
    const model = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.test_bind_pose_cube', [
          {
            name: 'body',
            pivot: [0, 0, 0],
            bind_pose_rotation: [0, 90, 0],
            cubes: [{ origin: [2, 0, 0], size: [2, 2, 4], pivot: [2, 0, 0], rotation: [90, 0, 0], uv: [0, 0] }],
          },
        ]),
      ]),
    );
    expect(model).not.toBeNull();
    if (model) {
      expectBounds(model.bounds, { minX: 0, maxX: 2 / 16, minY: 0, maxY: 4 / 16, minZ: -4 / 16, maxZ: -2 / 16 });
    }
  });

  it('supports per-face UV maps and skips faces without UV', () => {
    const model = parseGeckoLibModel(
      modernGeo([
        geometry(
          'geometry.test_faces',
          [
            {
              name: 'cube',
              cubes: [
                {
                  origin: [0, 0, 0],
                  size: [2, 2, 2],
                  uv: {
                    north: { uv: [0, 0], uv_size: [4, 2] },
                    east: { uv: [8, 4], uv_size: [2, 4] },
                  },
                },
              ],
            },
          ],
          32,
          16,
        ),
      ]),
    );
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.quadCount).toBe(2);
    expect(model.quads.map((quad) => quad.face).sort()).toEqual(['east', 'north']);
    expect(uvRange(quadOf(model, 'north'))).toEqual({ u1: 0, u2: 4 / 32, v1: 0, v2: 2 / 16 });
    expect(uvRange(quadOf(model, 'east'))).toEqual({ u1: 8 / 32, u2: 10 / 32, v1: 4 / 16, v2: 8 / 16 });
    // North, non-mirrored: texture (u1,v1) sits on the raw min-X corner, which the world X mirror puts at x=0.
    const north = quadOf(model, 'north');
    const u1v1 = [0, 1, 2, 3].find((index) => uvOf(north, index)[0] === 0 && uvOf(north, index)[1] === 0);
    expect(u1v1).toBeDefined();
    expectClose(north.positions[(u1v1 as number) * 3], 0);

    const mirrored = parseGeckoLibModel(
      modernGeo([
        geometry(
          'geometry.test_mirror',
          [
            {
              name: 'cube',
              mirror: true,
              cubes: [{ origin: [0, 0, 0], size: [2, 2, 2], uv: { north: { uv: [0, 0], uv_size: [4, 2] } } }],
            },
          ],
          32,
          16,
        ),
      ]),
    );
    expect(mirrored).not.toBeNull();
    if (!mirrored) return;
    const mirroredNorth = quadOf(mirrored, 'north');
    const flipped = [0, 1, 2, 3].find((index) => uvOf(mirroredNorth, index)[0] === 0 && uvOf(mirroredNorth, index)[1] === 0);
    expect(flipped).toBeDefined();
    // Mirroring flips U: texture (u1,v1) now sits on the raw max-X corner (x=-2 after the world mirror).
    expectClose(mirroredNorth.positions[(flipped as number) * 3], -2 / 16);
  });

  it('parses legacy 1.8 geometry entries and picks the matching identifier', () => {
    const legacy = parseGeckoLibModel(
      JSON.stringify({
        format_version: '1.8.0',
        'geometry.old_pig': {
          texturewidth: 32,
          textureheight: 16,
          bones: [{ name: 'body', pivot: [0, 0, 0], cubes: [{ origin: [0, 0, 0], size: [2, 2, 2], uv: [0, 0] }] }],
        },
      }),
    );
    expect(legacy?.identifier).toBe('geometry.old_pig');
    expect(legacy?.textureSize).toEqual({ width: 32, height: 16 });
    expect(legacy?.quadCount).toBe(6);

    const multiple = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.small', [{ name: 'a', cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] }] }]),
        geometry('geometry.large', [
          {
            name: 'a',
            cubes: [
              { origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] },
              { origin: [2, 0, 0], size: [1, 1, 1], uv: [0, 0] },
              { origin: [4, 0, 0], size: [1, 1, 1], uv: [0, 0] },
            ],
          },
        ]),
      ]),
      { preferredName: 'small' },
    );
    expect(multiple?.identifier).toBe('geometry.small');
    expect(multiple?.cubeCount).toBe(1);
    const byDefault = parseGeckoLibModel(
      modernGeo([
        geometry('geometry.small', [{ name: 'a', cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] }] }]),
        geometry('geometry.large', [
          {
            name: 'a',
            cubes: [
              { origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] },
              { origin: [2, 0, 0], size: [1, 1, 1], uv: [0, 0] },
              { origin: [4, 0, 0], size: [1, 1, 1], uv: [0, 0] },
            ],
          },
        ]),
      ]),
    );
    // Without a hint the geometry with the most cubes wins.
    expect(byDefault?.identifier).toBe('geometry.large');
    expect(byDefault?.cubeCount).toBe(3);
  });

  it('rejects malformed JSON, missing geometry and missing bones', () => {
    expect(parseGeckoLibModel('not json')).toBeNull();
    expect(parseGeckoLibModel('{}')).toBeNull();
    expect(parseGeckoLibModel('[]')).toBeNull();
    expect(parseGeckoLibModel(modernGeo([]))).toBeNull();
    expect(parseGeckoLibModel(modernGeo([{ description: { identifier: 'geometry.no_bones' } }]))).toBeNull();
    expect(parseGeckoLibModel(modernGeo([{ description: { identifier: 'geometry.empty' }, bones: [] }]))).toBeNull();
    expect(parseGeckoLibModel(modernGeo([{ description: { identifier: 'geometry.only_bad' }, bones: [{ cubes: [] }] }]))).toBeNull();
  });
});

describe('CEM parsing', () => {
  it('normalizes per-face UVs and flips the Java model into render space', () => {
    const model = parseCemModel(
      {
        textureSize: [32, 32],
        models: [
          {
            part: 'head',
            invertAxis: '',
            boxes: [{ coordinates: [0, 0, 0, 1, 1, 1], uvNorth: [0, 0, 16, 16] }],
          },
        ],
      },
      { entity: 'not_a_vanilla_entity' },
    );
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.partCount).toBe(1);
    expect(model.cubeCount).toBe(1);
    expect(model.quadCount).toBe(1);
    const north = model.quads[0];
    expect(north.face).toBe('north');
    // Java north corners (maxX,minY,minZ).. after the entity frame flip (x,y)->(-x,-y) and /16.
    expect(north.positions).toEqual([-1 / 16, 0, 0, 0, 0, 0, 0, -1 / 16, 0, -1 / 16, -1 / 16, 0]);
    expect(north.uvs).toEqual([0.5, 0, 0, 0, 0, 0.5, 0.5, 0.5]);
    expectBounds(model.bounds, { minX: -1 / 16, maxX: 0, minY: -1 / 16, maxY: 0, minZ: 0, maxZ: 0 });
  });

  it('maps box UV textureOffset regions per face using textureSize', () => {
    const model = parseCemModel(
      {
        textureSize: [64, 32],
        models: [
          {
            part: 'head',
            invertAxis: '',
            boxes: [{ coordinates: [0, 0, 0, 2, 3, 4], textureOffset: [0, 0] }],
          },
        ],
      },
      { entity: 'not_a_vanilla_entity' },
    );
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.quadCount).toBe(6);
    // Java down (minY) becomes the visual top face and uses the (u+d, v, w, d) region.
    expect(uvRange(quadOf(model, 'up'))).toEqual({ u1: 4 / 64, u2: 6 / 64, v1: 0, v2: 4 / 32 });
    // Java up (maxY) becomes the visual bottom with the (u+d+w, v, w, d) region.
    expect(uvRange(quadOf(model, 'down'))).toEqual({ u1: 6 / 64, u2: 8 / 64, v1: 0, v2: 4 / 32 });
    // Java west (minX) is the visual +X (east) face: region (u, v+d, d, h).
    expect(uvRange(quadOf(model, 'east'))).toEqual({ u1: 0, u2: 4 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'west'))).toEqual({ u1: 6 / 64, u2: 10 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'north'))).toEqual({ u1: 4 / 64, u2: 6 / 64, v1: 4 / 32, v2: 7 / 32 });
    expect(uvRange(quadOf(model, 'south'))).toEqual({ u1: 10 / 64, u2: 12 / 64, v1: 4 / 32, v2: 7 / 32 });
  });

  it('inverts axes, keeps textureSize normalization and applies sizeAdd', () => {
    const model = parseCemModel(
      {
        textureSize: [16, 16],
        models: [
          {
            part: 'head',
            invertAxis: 'xyz',
            boxes: [{ coordinates: [1, 2, 3, 2, 4, 6], textureOffset: [0, 0], sizeAdd: 1 }],
          },
        ],
      },
      { entity: 'not_a_vanilla_entity' },
    );
    expect(model).not.toBeNull();
    if (!model) return;
    // x: -1-2=-3..-1, y: -2-4=-6..-2, z: -3-6=-9..-3, expanded by 1 on every side; then x,y are flipped.
    expectBounds(model.bounds, { minX: 0, maxX: 4 / 16, minY: 1 / 16, maxY: 7 / 16, minZ: -10 / 16, maxZ: -2 / 16 });
    // Inflating does not change UVs: the visual top face still uses (u+d, v, w, d) = (6, 0, 8, 6) of 16.
    expect(uvRange(quadOf(model, 'up'))).toEqual({ u1: 6 / 16, u2: 8 / 16, v1: 0, v2: 6 / 16 });
  });

  it('resolves .jpm parts, baseId inheritance and inline overrides', () => {
    const jem = {
      textureSize: [64, 32],
      models: [
        {
          id: 'base_body',
          part: 'body',
          invertAxis: 'xy',
          translate: [0, -12, 0],
          boxes: [{ coordinates: [-4, 12, -2, 8, 12, 4], textureOffset: [16, 16] }],
        },
        { part: 'head', invertAxis: 'xy', translate: [0, -24, 0], model: 'head.jpm' },
        { part: 'extra', invertAxis: 'xy', baseId: 'base_body' },
      ],
    };
    const jpm = {
      textureSize: [32, 16],
      invertAxis: 'xy',
      boxes: [{ coordinates: [-4, 0, -4, 8, 8, 8], textureOffset: [0, 0] }],
    };
    const model = parseCemModel(jem, { entity: 'not_a_vanilla_entity', readJpm: () => jpm });
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.partCount).toBe(3);
    expect(model.cubeCount).toBe(3);
    expect(model.quadCount).toBe(18);
    // Two body copies render at y 0..12 px (frame flipped); the unknown 'head' part has no vanilla pivot
    // and the .jpm box adds y -24..-16 px, so the combined height is 36 px.
    expectClose(model.bounds.maxY - model.bounds.minY, 36 / 16);
    expectClose(model.bounds.minY, -24 / 16);
    expectClose(model.bounds.maxY, 12 / 16);

    const withoutJpm = parseCemModel(jem, { entity: 'not_a_vanilla_entity', readJpm: () => null });
    expect(withoutJpm?.partCount).toBe(3);
    expect(withoutJpm?.cubeCount).toBe(2);
    expect(withoutJpm?.quadCount).toBe(12);

    const inlineWins = parseCemModel(
      {
        textureSize: [64, 32],
        models: [
          {
            part: 'head',
            invertAxis: 'xy',
            model: 'head.jpm',
            boxes: [{ coordinates: [-2, 0, -2, 4, 4, 4], textureOffset: [0, 0] }],
          },
        ],
      },
      { entity: 'not_a_vanilla_entity', readJpm: () => jpm },
    );
    // Inline boxes win over the .jpm ones; the box is 4 px wide, not 8.
    expect(inlineWins?.cubeCount).toBe(1);
    expectClose((inlineWins?.bounds.maxX ?? 0) - (inlineWins?.bounds.minX ?? 0), 4 / 16);
  });

  it('composes submodel translations with their parent part', () => {
    const model = parseCemModel(
      {
        textureSize: [16, 16],
        models: [
          {
            part: 'head',
            invertAxis: 'xy',
            translate: [0, 0, 0],
            submodels: [
              {
                id: 'child',
                invertAxis: 'xy',
                translate: [0, -8, 0],
                boxes: [{ coordinates: [0, 0, 0, 4, 4, 4], textureOffset: [0, 0] }],
              },
            ],
          },
        ],
      },
      { entity: 'not_a_vanilla_entity' },
    );
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.partCount).toBe(2);
    expect(model.cubeCount).toBe(1);
    expect(model.quadCount).toBe(6);
    // Child shifts +8 px down in Java space -> -8 px in render space.
    expectBounds(model.bounds, { minX: 0, maxX: 4 / 16, minY: -8 / 16, maxY: -4 / 16, minZ: 0, maxZ: 4 / 16 });
  });

  it('builds a recognizable chest with base/lid/knob and vanilla chest pivots', () => {
    const model = parseCemModel(
      {
        textureSize: [64, 64],
        models: [
          {
            part: 'base',
            invertAxis: 'xy',
            translate: [0, -24, 0],
            boxes: [{ coordinates: [-15, 14, 1, 14, 10, 14], textureOffset: [0, 19] }],
          },
          {
            part: 'lid',
            invertAxis: 'xy',
            translate: [0, -15, -1],
            boxes: [{ coordinates: [-15, 10, 1, 14, 5, 14], textureOffset: [0, 0] }],
          },
          {
            part: 'knob',
            invertAxis: 'xy',
            translate: [0, -15, -1],
            boxes: [{ coordinates: [-9, 13, 15, 2, 4, 1], textureOffset: [0, 0] }],
          },
        ],
      },
      { entity: 'chest' },
    );
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.partCount).toBe(3);
    expect(model.cubeCount).toBe(3);
    expect(model.quadCount).toBe(18);
    // Block-space chest: 14x14 footprint, base 0..10, lid 9..14, knob 15..16 on the front.
    expectBounds(model.bounds, { minX: 1 / 16, maxX: 15 / 16, minY: 0, maxY: 14 / 16, minZ: 1 / 16, maxZ: 16 / 16 });
    // The base top (Java down face) uses the (u+d, v, w, d) region of its textureOffset [0, 19].
    const baseUp = model.quads.find((quad) => quad.face === 'up' && Math.abs(quad.uvs[1] - 19 / 64) < 1e-9);
    expect(baseUp).toBeDefined();
    if (baseUp) {
      expectClose(uvRange(baseUp).u1, 14 / 64);
      expectClose(uvRange(baseUp).u2, 28 / 64);
      expectClose(uvRange(baseUp).v1, 19 / 64);
      expectClose(uvRange(baseUp).v2, 33 / 64);
    }
  });

  it('returns null for files without models array', () => {
    expect(parseCemModel(null)).toBeNull();
    expect(parseCemModel({})).toBeNull();
    expect(parseCemModel({ models: [] })).toBeNull();
    expect(parseCemModel({ models: [{ id: 'no_part', boxes: [] }] })).toBeNull();
  });
});
