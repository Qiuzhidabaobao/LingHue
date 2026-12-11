import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unzlibSync } from 'fflate';
import { DEFAULT_PBR_MATERIAL, findResourceLogIssues, traceJavaAsset, withVibrantVisuals } from '../src/shared/resourceTools';
import type { PackMeta } from '../src/shared/packmeta';
import { ProjectStore } from '../src/main/services/projectStore';
import { findResourceReferences, planResourceRename, rewriteJavaReferences } from '../src/main/services/resourceRename';
import { makeMaterialFiles, prepareMaterialMetadata } from '../src/renderer/editors/materialMaps/pbr';

const source = {
  width: 2,
  height: 1,
  data: new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]),
};
const text = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);

function pngBytes(png: Uint8Array): { type: number; scanlines: number[] } {
  const data = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(decode(png.subarray(37, 41))).toBe('IDAT');
  return { type: png[25], scanlines: [...unzlibSync(png.subarray(41, 41 + data.getUint32(33)))] };
}

describe('PBR outputs', () => {
  it('packs grayscale and RGB channels accurately for Bedrock', () => {
    const recipe = { ...DEFAULT_PBR_MATERIAL, surface: 'heightmap' as const, metalness: 255, emission: 30, roughness: 160 };
    const prefix = 'textures/blocks/stone';
    const files = makeMaterialFiles(prefix + '.png', 'bedrock', recipe, { base: source });
    expect(pngBytes(files[prefix + '_pbr_height.png'])).toEqual({ type: 0, scanlines: [0, 0, 255] });
    expect(pngBytes(files[prefix + '_mer.png'])).toEqual({ type: 2, scanlines: [0, 255, 30, 160, 255, 30, 160] });
    expect(JSON.parse(decode(files[prefix + '.texture_set.json']))['minecraft:texture_set']).toEqual({
      color: 'stone', heightmap: 'stone_pbr_height', metalness_emissive_roughness: 'stone_mer',
    });
    expect(() => makeMaterialFiles(prefix + '.png', 'bedrock', recipe, { base: source, height: { ...source, width: 1 } })).toThrow('尺寸');
  });

  it('writes LabPBR channels without losing color values under alpha', () => {
    const prefix = 'assets/minecraft/textures/block/stone';
    const recipe = { ...DEFAULT_PBR_MATERIAL, roughness: 0, metalness: 255 };
    const files = makeMaterialFiles(prefix + '.png', 'java', recipe, { base: source });
    expect(pngBytes(files[prefix + '_n.png']).scanlines[4]).toBe(1);
    expect(pngBytes(files[prefix + '_s.png'])).toEqual({ type: 6, scanlines: [0, 255, 255, 0, 0, 255, 255, 0, 0] });
    expect(decode(prepareMaterialMetadata('java', '# comment\nformat=old-pbr\nother=value\n')))
      .toBe('# comment\nother=value\nformat=lab-pbr/1.3\n');
    expect(withVibrantVisuals({ header: { min_engine_version: [1, 20, 0] }, capabilities: ['raytraced'] })).toEqual({
      header: { min_engine_version: [1, 21, 120] }, capabilities: ['raytraced', 'pbr'],
    });
  });
});

describe('resource lookup', () => {
  it('picks the last matching overlay with a file, including minor-format boundaries', () => {
    const base = 'assets/minecraft/textures/block/stone.png';
    const meta = { pack: {}, overlays: { entries: [
      { directory: 'a', formats: [18, 80] },
      { directory: 'b', min_format: [70, 2], max_format: [71, 0] },
      { directory: 'missing', min_format: [70, 2], max_format: 71 },
    ] } } as unknown as PackMeta;
    const files = new Set([base, 'a/' + base, 'b/' + base]);
    expect(traceJavaAsset(meta, files, base, [17, 0]).effective).toBe(base);
    expect(traceJavaAsset(meta, files, base, [70, 1]).effective).toBe('a/' + base);
    expect(traceJavaAsset(meta, files, 'a/' + base, [70, 2]).effective).toBe('b/' + base);
  });

  it('matches Java namespaces and Bedrock asset paths while leaving unrelated errors unlinked', () => {
    const files = ['assets/other/models/block/stone.json', 'textures/blocks/dirt.png'];
    const issues = findResourceLogIssues([
      '[WARN] Unable to load other:block/stone',
      '[Texture][error] missing textures\\blocks\\dirt',
      '[ERROR] unknown resource example:missing',
      '[INFO] Loaded other:block/stone',
    ].join('\n'), files, []);
    expect(issues.map((entry) => entry.paths)).toEqual([[], [files[1]], [files[0]]]);
  });
});

describe('linked Java rename', () => {
  let root: string;
  let store: ProjectStore;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-resource-tools-'));
    store = await ProjectStore.create(path.join(root, 'pack'), 'resource tools');
  });
  afterEach(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('updates real references and companions while preserving JSONC and PBR associations', async () => {
    const from = 'assets/custom/textures/block/stone.png';
    const to = 'assets/custom/textures/block/granite.png';
    const model = 'assets/custom/models/block/stone.json';
    const sourceCode = '{\n  // keep this\n  "textures": {"top": "other:block/stone", "all": "custom:block/stone", "side": "#all"},\n  "name": "custom:block/stone"\n}\n';
    await store.writeFile(from, Uint8Array.of(1));
    await store.writeFile(from + '.mcmeta', text('{}'));
    await store.writeFile(from.replace('.png', '_n.png'), Uint8Array.of(2));
    await store.writeFile(model, text(sourceCode));
    await store.updateConfig({ materialGroups: { [from]: { ...DEFAULT_PBR_MATERIAL, normal: from.replace('.png', '_n.png') } } });
    const { edits, preview } = await planResourceRename(store, from, 'granite');
    expect(preview.warnings).toEqual([]);
    expect(preview.references).toEqual([{ path: model, count: 1 }]);
    expect(preview.moves.length).toBe(3);
    await store.applyResourceEdits(edits, preview.moves);
    expect(decode(await store.readFile(model))).toBe(sourceCode.replace('"all": "custom:block/stone"', '"all": "custom:block/granite"'));
    expect(store.config.materialGroups?.[to]?.normal).toBe(to.replace('.png', '_n.png'));
    await expect(store.readFile(from)).rejects.toThrow();
    expect(await store.readFile(to + '.mcmeta')).toHaveLength(2);
  });

  it('refuses to apply a stale plan or overwrite a colliding file', async () => {
    const from = 'assets/minecraft/models/block/a.json';
    const to = 'assets/minecraft/models/block/b.json';
    await store.writeFile(from, text('{}'));
    const { edits } = await planResourceRename(store, from, 'b');
    await store.writeFile(to, text('{"keep":1}'));
    await expect(store.applyResourceEdits(edits)).rejects.toThrow('文件已变化');
    expect(decode(await store.readFile(from))).toBe('{}');
    expect((await planResourceRename(store, from, 'b')).preview.warnings[0]).toContain('目标已存在');
  });

  it('finds references, moves across namespaces, and undoes the original byte-for-byte edit', async () => {
    const from = 'assets/minecraft/models/item/source.json';
    const to = 'assets/example/models/item/variants/destination.json';
    const definition = 'assets/minecraft/items/source.json';
    const original = '{"model":{"type":"minecraft:model","model":"item/source"}}';
    await store.writeFile(from, text('{}'));
    await store.writeFile(definition, text(original));
    expect((await findResourceReferences(store, from)).references).toEqual([{ path: definition, count: 1 }]);
    const { edits, preview } = await planResourceRename(store, from, 'example:item/variants/destination');
    expect(preview.to).toBe(to);
    await store.applyResourceRename(edits, preview.moves);
    expect(decode(await store.readFile(definition))).toContain('example:item/variants/destination');
    expect(await store.undoResourceRename()).toEqual([{ from: to, to: from }]);
    expect(decode(await store.readFile(definition))).toBe(original);
    expect(decode(await store.readFile(from))).toBe('{}');
    await expect(store.readFile(to)).rejects.toThrow();
  });

  it('rewrites variant arrays, multipart and model parent links without changing namespace defaults', () => {
    const blockstate = '{"variants":{"":[{"model":"block/a"},{"model":"custom:block/a"}]},"multipart":[{"apply":{"model":"minecraft:block/a"}}]}';
    expect(rewriteJavaReferences(blockstate, 'blockstate', 'model', 'minecraft:block/a', 'minecraft:block/b')).toEqual({
      text: '{"variants":{"":[{"model":"block/b"},{"model":"custom:block/a"}]},"multipart":[{"apply":{"model":"minecraft:block/b"}}]}',
      count: 2,
    });
    expect(rewriteJavaReferences('{"parent":"block/a"}', 'model', 'model', 'minecraft:block/a', 'minecraft:block/b').text)
      .toBe('{"parent":"block/b"}');
  });
});
