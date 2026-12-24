import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_VERSION_DATA as versions } from '@shared/data/versions';
import type { Edition, ExportTarget } from '@shared/types';
import { ProjectStore } from '@main/services/projectStore';
import { createSnapshot } from '@main/services/snapshotService';
import { textureSource } from '@main/services/textureSources';
import { ensureWorkModeStore } from '@main/services/workMode';
import { runBatchExport, runExport } from '@main/services/exportEngine';
import { jsonToBytes, readJsonFromZip, unpackZip } from '@main/utils/zip';
import { buildMcmeta, defaultEditorAnimation } from '@renderer/editors/texture/core/animation';
import { mergeFlipbook } from '@renderer/editors/texture/core/flipbook';
import { compositeLayers, createImage } from '@renderer/editors/texture/core/pixels';
import { encodeSource, decodeSource, fingerprint } from '@renderer/editors/texture/core/sources';
import type { DocSnapshot } from '@renderer/editors/texture/core/types';
import { encodeMaterialPng } from '@renderer/editors/materialMaps/pbr';
import { textureRules } from '@shared/textureRules';
import { buildFont, fontPaths } from '@renderer/editors/resourceTools/bitmapFont';
import { changeSound, soundConfigPath, soundRef } from '@renderer/editors/resourceTools/soundLibrary';

const java: ExportTarget = { edition: 'java', version: '1.21.4' };
const bedrock: ExportTarget = { edition: 'bedrock', version: '1.21.90' };
const javaPng = 'assets/minecraft/textures/block/lh_glow.png';
const bedrockPng = 'textures/blocks/lh_glow.png';
const flipbook = 'textures/flipbook_textures.json';
const secret = 'LH_PRIVATE_AUTHOR_METADATA_8124';
const stores: ProjectStore[] = [];
const temp: string[] = [];

afterEach(async () => {
  while (stores.length) await stores.pop()!.close();
  while (temp.length) {
    const root = temp.pop()!;
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('linghue-author-export-')) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

async function fixture(workMode: Edition) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-author-export-'));
  temp.push(root);
  const store = await ProjectStore.create(path.join(root, 'source'), 'Light', 46, { workMode });
  stores.push(store);
  return { root, store };
}

const bytes = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

async function author(store: ProjectStore) {
  const native = store.workMode === 'bedrock';
  const texture = native ? bedrockPng : javaPng;
  const metadata = native ? flipbook : texture + '.mcmeta';
  const animation = { ...defaultEditorAnimation(2), times: [2, 3], interpolate: true };
  const base = createImage(4, 8, native ? [45, 71, 101, 255] : [176, 98, 58, 255]);
  const light = createImage(4, 8);
  light.data.set([225, 166, 81, 255], 4 * 4 * 4);
  const doc: DocSnapshot = {
    width: 4, height: 8, frameHeight: 4, frameIndex: 0, activeLayerId: 'light', animation,
    layers: [
      { id: 'base', name: secret + '_BASE', image: base, visible: true, opacity: 1, blend: 'normal' },
      { id: 'light', name: secret + '_LIGHT', image: light, visible: true, opacity: 0.8, blend: 'screen' },
    ],
  };
  const frameSheet = compositeLayers(doc.width, doc.height, doc.layers);
  const png = encodeMaterialPng(4, 8, 4, new Uint8Array(frameSheet.data));
  const config = jsonToBytes(native ? mergeFlipbook([], texture, animation, 'lh_glow') : buildMcmeta(animation, 4, 4));
  await store.writeFile(texture, png);
  await store.writeFile(metadata, config);
  const origin = { png: fingerprint(png), meta: fingerprint(config) };
  await textureSource(store, store.root, texture, 'saved', encodeSource(doc, origin));
  doc.layers[1].name = secret + '_DRAFT';
  doc.layers[1].image.data.set([16, 32, 48, 255], 0);
  await textureSource(store, store.root, texture, 'draft', encodeSource(doc, origin));

  if (native) {
    await store.writeFile('textures/terrain_texture.json', jsonToBytes({
      texture_name: 'atlas.terrain', resource_pack_name: 'Light',
      texture_data: { lh_glow: { textures: 'textures/blocks/lh_glow' } },
    }));
    await store.writeFile('texts/languages.json', jsonToBytes(['zh_CN']));
    await store.writeFile('texts/zh_CN.lang', bytes('tile.lh_glow.name=流光砖\n'));
    await store.writeFile('textures/ui/light.png', encodeMaterialPng(1,1,4,new Uint8Array([255,181,80,255])));
    await store.writeFile('ui/light.json', jsonToBytes({ namespace: 'light',
      icon: { type: 'image', texture: 'textures/ui/light' } }));
    await store.writeFile('ui/_ui_defs.json', jsonToBytes({ ui_defs: ['ui/light.json'] }));
  } else {
    await store.writeFile('pack.png', encodeMaterialPng(1,1,4,new Uint8Array([55,101,120,255])));
    await store.writeFile('assets/minecraft/lang/zh_cn.json', jsonToBytes({ 'block.minecraft.lh_glow': '流光砖' }));
    await store.writeFile('assets/minecraft/blockstates/lh_glow.json', jsonToBytes({ variants: { '': { model: 'block/lh_glow' } } }));
    await store.writeFile('assets/minecraft/models/block/lh_glow.json', jsonToBytes({
      textures: { all: 'block/lh_glow' }, elements: [{ from: [0,0,0], to: [16,16,16], faces: { up: { texture: '#all' } } }],
    }));
  }
  await createSnapshot(store, secret + '_SNAPSHOT');
  // Force a disk scan so the test checks private-file filtering on re-index, not only the in-memory file list.
  await store.scanSnapshotFiles();
  return { texture, png, metadata, config };
}

async function verifySource(store: ProjectStore, name: string) {
  for (const kind of ['saved', 'draft'] as const) {
    const source = await textureSource(store, store.root, name, kind);
    expect(source).toBeTruthy();
    const { snapshot } = decodeSource(source!);
    expect(snapshot.layers).toHaveLength(2);
    expect(snapshot.layers[1].name).toBe(secret + (kind === 'saved' ? '_LIGHT' : '_DRAFT'));
    expect(snapshot.animation?.times).toEqual([2,3]);
  }
}

async function openResult(filename: string) {
  const files = unpackZip(await fs.readFile(filename));
  for (const [name, data] of files) {
    expect(name).not.toMatch(/(^|\/)\.linghue(?:\/|$)|(?:^|\/)(?:snapshots|texture-sources|work-modes|maintenance|reference)\/|\.(saved|draft)$|(?:^|\/)(?:conversion|project|maintenance-sync)\.json$/i);
    expect(Buffer.from(data).includes(Buffer.from(secret)), name).toBe(false);
    expect(decode(data.subarray(0,4)), name).not.toBe('LHS1');
  }
  return files;
}

describe('authoring data stays private in published packs', () => {
  it('retains generated CTM tiles, properties and the bitmap provider in Java output', async () => {
    const { root, store } = await fixture('java');
    const paths = fontPaths('demo', 'default', 'icons');
    const glyph = createImage(8, 8, [60, 121, 170, 255]);
    const font = buildFont({providers: []}, paths.file, new Map([['\ue000', glyph]]), 1, 8, 7);
    await store.writeFile(paths.json, jsonToBytes(font.json));
    const png = encodeMaterialPng(8, 8, 4, new Uint8Array(font.sheet.data));
    await store.writeFile(paths.png, png);
    const rules = textureRules('minecraft:glass', 'ctm_compact',
      Array.from({length: 5}, () => ({path: paths.png, weight: 1})));
    for (const entry of rules) {
      await store.writeFile(entry.path, entry.source ? await store.readFile(entry.source) : bytes(entry.text!));
    }
    const outputPath = path.join(root, 'tools.zip');
    await runExport(store, {target: java, mode: 'full', outputPath}, versions);
    const files = await openResult(outputPath);
    expect(readJsonFromZip(files, paths.json)).toEqual(font.json);
    expect(files.get(paths.png)).toEqual(png);
    for (const item of rules) expect(files.get(item.path)).toEqual(item.source ? png : bytes(item.text!));
  });

  it.each([java, bedrock])('includes native sound event metadata for $edition', async target => {
    const { root, store } = await fixture(target.edition);
    const native = target.edition === 'bedrock';
    const file = native ? 'sounds/custom/test.ogg' : 'assets/demo/sounds/custom/test.ogg';
    const name = soundRef(file, native);
    const metadata = soundConfigPath(native, 'demo');
    const settings = changeSound({}, native, {action:'append', index:-1, event:'example.click', name,
      volume:0.8, pitch:1, category:'block'});
    await store.writeFile(metadata, jsonToBytes(settings));
    // Byte sentinel for verifying path transport, no recorded or generated audio.
    const sentinel = new Uint8Array([0x4c, 0x48]);
    await store.writeFile(file, sentinel);
    const outputPath = path.join(root, native ? 'native.mcpack' : 'native.zip');
    await runExport(store, { target, mode:'full', outputPath }, versions);
    const files = await openResult(outputPath);
    expect(files.get(file)).toEqual(sentinel);
    expect(readJsonFromZip(files, metadata)).toEqual(settings);
  });

  it('Java ZIP contains only the flattened sprite sheet, animation, localization, models, block state and metadata', async () => {
    const { root, store } = await fixture('java');
    const { png, metadata, config } = await author(store);
    const outputPath = path.join(root, 'light.zip');
    const result = await runExport(store, { target: java, mode: 'full', outputPath }, versions);
    const files = await openResult(outputPath);
    expect(result.fileCount).toBe(files.size);
    expect([...files.keys()].sort()).toEqual([javaPng, metadata, 'pack.mcmeta', 'pack.png',
      'assets/minecraft/models/block/lh_glow.json', 'assets/minecraft/blockstates/lh_glow.json',
      'assets/minecraft/lang/zh_cn.json'].sort());
    expect(files.get(javaPng)).toEqual(png);
    expect(files.get(metadata)).toEqual(config);
    expect(readJsonFromZip(files, metadata)).toMatchObject({ animation: { frames: [0,{ index:1, time:3 }], interpolate:true } });
    expect(readJsonFromZip(files, 'assets/minecraft/lang/zh_cn.json')).toEqual({ 'block.minecraft.lh_glow':'流光砖' });
    expect(readJsonFromZip(files, 'assets/minecraft/models/block/lh_glow.json')).toMatchObject({ textures:{ all:'block/lh_glow' } });
    expect(readJsonFromZip(files, 'assets/minecraft/blockstates/lh_glow.json')).toMatchObject({ variants:{ '':{ model:'block/lh_glow' } } });
    await verifySource(store, javaPng);
  });

  it('native Bedrock MCPACK preserves the atlas, flipbook, localization and UI without exporting internal drafts', async () => {
    const { root, store } = await fixture('bedrock');
    const { png, config } = await author(store);
    const outputPath = path.join(root, 'light.mcpack');
    const result = await runExport(store, { target: bedrock, mode:'full', outputPath }, versions);
    const files = await openResult(outputPath);
    expect(result.fileCount).toBe(files.size);
    expect([...files.keys()].sort()).toEqual([bedrockPng, flipbook, 'textures/terrain_texture.json', 'manifest.json',
      'pack_icon.png','texts/languages.json','texts/zh_CN.lang','ui/light.json','ui/_ui_defs.json','textures/ui/light.png'].sort());
    expect(files.get(bedrockPng)).toEqual(png);
    expect(files.get(flipbook)).toEqual(config);
    expect(readJsonFromZip(files, flipbook)).toMatchObject([{ atlas_tile:'lh_glow', frames:[0,0,1,1,1], ticks_per_frame:1 }]);
    expect(readJsonFromZip(files, 'textures/terrain_texture.json')).toMatchObject({ texture_data: { lh_glow: { textures:'textures/blocks/lh_glow' } } });
    expect(readJsonFromZip(files, 'ui/light.json')).toMatchObject({ icon:{ texture:'textures/ui/light' } });
    expect(readJsonFromZip(files, 'texts/languages.json')).toEqual(['zh_CN']);
    expect(decode(files.get('texts/zh_CN.lang')!)).toBe('tile.lh_glow.name=流光砖\n');
    await verifySource(store,bedrockPng);
  });

  it('batch export resolves independent edited workspaces and never bundles the nested mirror in the Java archive', async () => {
    const { root, store } = await fixture('java');
    const left = await author(store);
    const mirror = (await ensureWorkModeStore(store,'bedrock',versions)).store;
    stores.push(mirror);
    expect(mirror.getFileEntry(bedrockPng)).toBeDefined();
    expect(mirror.getFileEntry(flipbook)).toBeDefined();
    expect(mirror.getFileEntry('texts/zh_CN.lang')).toBeDefined();
    const right = await author(mirror);
    await store.scanSnapshotFiles();
    const outputDir = path.join(root,'outputs');
    const batch = await runBatchExport(store,{ targets: [java,bedrock], mode:'full', outputDir, namePrefix:'Light' },
      versions, undefined, undefined, target => target.edition === 'bedrock' ? mirror : store);
    expect(batch.failures).toEqual([]);
    expect(batch.results).toHaveLength(2);
    const javaFiles = await openResult(batch.results.find(result => result.target.edition === 'java')!.outputPath);
    const bedrockFiles = await openResult(batch.results.find(result => result.target.edition === 'bedrock')!.outputPath);
    expect(javaFiles.get(javaPng)).toEqual(left.png);
    expect(bedrockFiles.get(bedrockPng)).toEqual(right.png);
    expect(left.png).not.toEqual(right.png);
    expect(javaFiles.get(left.metadata)).toEqual(left.config);
    expect(bedrockFiles.get(right.metadata)).toEqual(right.config);
    expect(javaFiles.has('texts/zh_CN.lang')).toBe(false);
    expect(bedrockFiles.has('assets/minecraft/lang/zh_cn.json')).toBe(false);
    expect(bedrockFiles.has('ui/light.json')).toBe(true);
    await verifySource(store,javaPng);
    await verifySource(mirror,bedrockPng);
  });
});
