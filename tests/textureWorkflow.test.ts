import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectStore } from '@main/services/projectStore';
import { planResourceRename } from '@main/services/resourceRename';
import { textureSource } from '@main/services/textureSources';
import { createImage, paintLine, paintPoint, readPixel } from '@renderer/editors/texture/core/pixels';
import { encodeSource, decodeSource, fingerprint } from '@renderer/editors/texture/core/sources';
import { atlasTile, flipbookEntry, mergeFlipbook, removeFlipbook, parseMetadata, readFlipbook } from '@renderer/editors/texture/core/flipbook';
import { copyFrames, generateFrames, importFrames, moveFrame, pasteFrames, setOrder } from '@renderer/editors/texture/core/frameTools';
import { buildMcmeta, defaultEditorAnimation } from '@renderer/editors/texture/core/animation';
import { encodeGif } from '@renderer/editors/texture/core/gif';
import type { PaintOptions } from '@renderer/editors/texture/core/types';

const source = () => importFrames([1,2,3].map(v => createImage(2,2,[v,0,0,255])), [2,3,4], 'first');
const base = { png: 'abc', meta: null };
const png = 'assets/minecraft/textures/block/source.png';

describe('private layered texture documents', () => {
  it('moves both sidecars, preserves edits on undo, and rejects stale destination layers', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'lh-move-source-'));
    const store = await ProjectStore.create(root, 'source', 46);
    const moved = png.replace('source.png','moved.png');
    try {
      const initial = encodeSource(source(), base);
      await store.writeFile(png, new Uint8Array([1,2,3]));
      await textureSource(store,root,png,'saved',initial);
      await textureSource(store,root,png,'draft',initial);
      await textureSource(store,root,moved,'draft',initial);
      await expect(store.renameFile(png,moved)).rejects.toThrow('目标路径已有');
      expect(await textureSource(store,root,moved,'draft')).toBeTruthy();
      expect(await store.readFile(png)).toHaveLength(3);
      await textureSource(store,root,moved,'draft',null);
      await store.renameFile(png,moved);
      expect(await textureSource(store,root,moved,'saved')).toBeTruthy();
      expect(await textureSource(store,root,png,'draft')).toBeNull();
      const plan = await planResourceRename(store,moved,'source');
      await store.applyResourceRename(plan.edits,plan.preview.moves);
      expect(await textureSource(store,root,moved,'saved')).toBeNull();
      expect(await textureSource(store,root,png,'draft')).toBeTruthy();
      const updated = source();
      updated.layers[0].name = 'moved layer';
      await textureSource(store,root,png,'saved',encodeSource(updated,base));
      await textureSource(store,root,moved,'saved',initial);
      await expect(store.undoResourceRename()).rejects.toThrow('目标路径已有');
      expect(await store.readFile(png)).toHaveLength(3);
      expect(decodeSource((await textureSource(store,root,moved,'saved'))!).snapshot.layers[0].name).toBe('导入动画');
      await textureSource(store,root,moved,'saved',null);
      await store.undoResourceRename();
      expect(decodeSource((await textureSource(store,root,moved,'saved'))!).snapshot.layers[0].name).toBe('moved layer');
      expect(await textureSource(store,root,moved,'draft')).toBeTruthy();
      expect(await textureSource(store,root,png,'saved')).toBeNull();
    } finally {
      await store.close();
      await fs.rm(root, {recursive:true, force:true});
    }
  });
  it('persists hidden layers and timing; excludes source and recovery from pack files', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'lh-source-'));
    const store = await ProjectStore.create(root, 'source', 46);
    try {
      const doc = source();
      doc.layers.push({ ...doc.layers[0], id:'second', opacity:0.4, visible:false, blend:'multiply' });
      const data = encodeSource(doc, base);
      await textureSource(store, root, png,'saved',data);
      await textureSource(store, root, png,'draft',data);
      await store.resyncIndex();
      expect(store.listFiles().some(f => f.path.includes('texture-sources'))).toBe(false);
      expect(decodeSource((await textureSource(store, root, png, 'saved'))!)).toEqual({ base, snapshot: doc });
      await textureSource(store, root, png, 'draft', null);
      expect(await textureSource(store, root, png, 'draft')).toBeNull();
      await expect(textureSource(store, 'other', png,'saved', data)).rejects.toThrow();
      await expect(textureSource(store, root, '../x.png','saved', data)).rejects.toThrow();
      expect(() => decodeSource(data.subarray(0, 20))).toThrow();
      const first = new Uint8Array([1,2,3]);
      await store.writeFile(png, first);
      await fs.writeFile(path.join(root, png), new Uint8Array([5,4,3]));
      await expect(store.applyResourceEdits([{path:png,expectedHash:fingerprint(first),data:first}])).rejects.toThrow();
      expect(Array.from(await store.readFile(png))).toEqual([5,4,3]);
    } finally {
      await store.close();
      await fs.rm(root, {recursive:true, force:true});
    }
  });
});

describe('seamless pixel tools', () => {
  const options: PaintOptions = {area:{x:0,y:4,w:4,h:4},size:1,color:[9,8,7,255],mode:'paint',
    symmetry:'off',wrap:{x:true,y:true}};
  it('wraps one continuous stroke across a frame edge without drawing through the centre', () => {
    const img = createImage(4,12);
    paintLine(img,{x:3,y:5},{x:4,y:5},options);
    expect([0,1,2,3].map(x => readPixel(img,x,5)![3])).toEqual([255,0,0,255]);
    paintPoint(img,-1,9,{...options,mode:'erase'});
    expect(readPixel(img,3,5)![3]).toBe(0);
  });
  it('wraps brush footprints across four corners, respects clips and independent axes', () => {
    const img = createImage(4,12);
    paintPoint(img,3,7,{...options,size:2});
    expect([[0,4],[3,4],[0,7],[3,7],[3,8]].map(([x,y]) => readPixel(img,x,y)![3])).toEqual([255,255,255,255,0]);
    paintPoint(img,3,7,{...options,size:2,mode:'erase',wrap:{x:true,y:false}});
    expect([[0,4],[3,4],[0,7],[3,7]].map(([x,y]) => readPixel(img,x,y)![3])).toEqual([255,255,0,0]);
    paintPoint(img,-1,8,{...options,mode:'erase',clip:{width:4,height:12,data:new Uint8Array(48)}});
    expect(readPixel(img,3,4)![3]).toBe(255);
  });
});

describe('native flipbook', () => {
  const name = 'textures/blocks/lava.png';
  it('preserves unrelated entries and atlas metadata; represents exact variable ticks', () => {
    const other = { flipbook_texture:'textures/blocks/grass',foo:1 };
    const raw = [other,{flipbook_texture:'blocks/lava', atlas_tile:'magma', replicate:3}];
    const merged = mergeFlipbook(raw, name, { ...defaultEditorAnimation(2), times:[2,3] }) as unknown[];
    expect(merged[0]).toEqual(other);
    expect(removeFlipbook(merged, name)).toEqual([other]);
    expect(flipbookEntry(merged, name)).toMatchObject({replicate:3,atlas_tile:'magma',ticks_per_frame:1,frames:[0,0,1,1,1]});
    expect(readFlipbook(merged, name,16,32)?.order).toEqual([0,0,1,1,1]);
  });
  it('recognises terrain aliases, wrapper format, broken JSON and duplicate entries', () => {
    const tile = atlasTile({texture_data:{hot:{textures:[{path:'textures/blocks/lava'}]}}},name);
    const merged = mergeFlipbook({flipbook_textures:[],extra:9},name,defaultEditorAnimation(2),tile);
    expect(merged).toMatchObject({extra:9,flipbook_textures:[{atlas_tile:'hot'}]});
    expect(() => parseMetadata('[{broken')).toThrow();
    expect(() => mergeFlipbook([{flipbook_texture:name},{flipbook_texture:name}],name,defaultEditorAnimation(2))).toThrow();
    expect(() => mergeFlipbook([], 'textures/items/clock.png', defaultEditorAnimation(2))).toThrow();
  });
});

describe('animation tools', () => {
  it('moves every frame and its duration, copies ranges, creates reversible playback', () => {
    const doc = source();
    const moved = moveFrame(doc,0,2);
    expect(moved.layers[0].image.data[0]).toBe(2);
    expect(moved.animation?.times).toEqual([3,4,2]);
    const pasted = pasteFrames(doc,copyFrames(moved,[0,2]));
    expect(pasted.animation?.times).toEqual([2,3,2,3,4]);
    expect(setOrder(doc.animation!,3,'bounce').order).toEqual([0,1,2,1]);
    expect(setOrder(doc.animation!,3,'reverse').times).toEqual([4,3,2]);
    expect(buildMcmeta({...doc.animation!,times:[5,5,5]},2,2)).toMatchObject({animation:{frametime:5}});
  });
  it('scrolls and tints frames with alpha preserved, writes an animated GIF', () => {
    const doc = source();
    doc.layers[0].image.data[0] = 90;
    const moved = generateFrames(doc,2,{type:'scroll',x:1,y:0});
    expect(moved.layers[0].image.data[20]).toBe(90);
    const tint = generateFrames(doc,2,{type:'gradient',color:'#ffaa55'});
    expect(readPixel(tint.layers[0].image,0,2)).toEqual([255,170,85,255]);
    const bytes = encodeGif(tint.layers[0].image,2,tint.animation!);
    expect(new TextDecoder().decode(bytes.slice(0,6))).toBe('GIF89a');
    expect(new TextDecoder().decode(bytes)).toContain('NETSCAPE2.0');
    expect(bytes.at(-1)).toBe(0x3b);
  });
});
