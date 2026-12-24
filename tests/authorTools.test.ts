import {describe,it,expect} from 'vitest';
import {mkdtemp,writeFile,appendFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GameLogTail } from '@main/services/gameLogTail';
import { atlasIndex, linkedAssets,searchable } from '@shared/atlas';
import { adjustColors,colorRamp,defaultStyle,parseStyle,countColors } from '@shared/packStyle';
import { textureRules } from '@shared/textureRules';
import { importPack } from '@main/services/packImporter';
import { packZip } from '@main/utils/zip';

const entry=(path:string)=>({path,size:10,hash:'h'});
describe('resource atlas',()=>{
  it('groups block faces, models and states, retains namespace, indexes localized names',()=>{
    const paths=['textures/block/grass_block_side.png','textures/block/grass_block_top.png','textures/block/grass_block_side_overlay.png','models/block/grass_block.json','blockstates/grass_block.json'].map(p=>entry('assets/minecraft/'+p));
    const index=atlasIndex(paths.slice(0,1),[...paths,entry('assets/demo/textures/block/grass_block_side.png')],{});
    const first=index.get(paths[0].path)!;
    expect(first).toMatchObject({project:true,reference:true,category:'自然环境'});
    expect(first.search).toContain('草方块');
    expect(first.search).toContain('caofangkuai');
    expect(first.search).toContain('cfk');
    expect(first.search).toContain('minecraft:grass_block');
    expect([...index.values()].filter(f=>f.group===first.group)).toHaveLength(5);
    expect(searchable('钻石剑')).toContain('zuanshijian');
    const translated=atlasIndex([entry('textures/items/test.png')],[],{'textures/items/test.png':'熔炉'});
    expect(translated.get('textures/items/test.png')?.search).toContain('ronglu');
  });
  it('parses Java dependencies and ignores texture variables and invalid IDs',()=>{
    expect(linkedAssets('{"variants":{"":{"model":"demo:block/plain"}}}')).toEqual(['assets/demo/models/block/plain.json']);
    expect(linkedAssets('{"parent":"block/cube_all", "textures":{"all":"block/stone","ref":"#all","x":"../foo"}}')).toEqual(['assets/minecraft/models/block/cube_all.json','assets/minecraft/textures/block/stone.png']);
  });
});
describe('style',()=>{
  it('preserves transparent data and alpha, merges only colors within tolerance',()=>{
    const colors=new Uint8ClampedArray([111,222,123,0,121,120,120,99,255,0,0,255]);
    const result=adjustColors(colors,{...defaultStyle,palette:['#787878'],tolerance:2,merge:true});
    expect([...result.data]).toEqual([111,222,123,0,120,120,120,99,255,0,0,255]);
    expect(result.distant).toBe(1);expect(result.visible).toBe(2);
    const counts=new Map<number,number>();
    countColors(colors,counts); expect(counts.size).toBe(2);
    expect(colorRamp('#234567')[3]).toBe('#234567');
    expect(parseStyle(JSON.stringify(defaultStyle))).toEqual(defaultStyle);
    expect(()=>parseStyle(JSON.stringify({...defaultStyle,palette:['red']}))).toThrow();
  });
  it('adjusts saturation and brightness without changing opacity',()=>{
    const data=new Uint8ClampedArray([255,0,0,12]);
    expect([...adjustColors(data,{...defaultStyle,saturation:-100}).data]).toEqual([54,54,54,12]);
    expect([...adjustColors(data,{...defaultStyle,brightness:100}).data]).toEqual([255,255,255,12]);
  });
});
describe('texture rule generators',()=>{
  const tiles=Array.from({length:5},(_,i)=>({weight:i+1,path:'assets/demo/textures/block/g'+i+'.png'}));
  it('creates compact, random and Java model choices',()=>{
    const output=textureRules('minecraft:glass','ctm_compact',tiles);
    expect(output).toHaveLength(6);
    expect(output[0].source).toBe(tiles[0].path);
    expect(output.at(-1)?.text).toContain('tiles=0-4');
    expect(textureRules('demo:glass','random',tiles).at(-1)?.text).toContain('weights=1 2 3 4 5');
    const vanilla=textureRules('demo:stone','vanilla',tiles);
    expect(JSON.parse(vanilla.at(-1)!.text!).variants[''][2]).toEqual({weight:3,model:'demo:block/linghue/stone_2'});
    expect(JSON.parse(vanilla[0].text!).textures.all).toBe('demo:block/g0');
    expect(()=>textureRules('demo:../bad','ctm_compact',tiles)).toThrow();
    expect(()=>textureRules('demo:block','ctm',tiles)).toThrow();
  });
});
it('tails only new complete lines, preserves split unicode, and handles log truncation',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'lh-tail-'));
  try{
    const file=path.join(dir,'latest.log');
    await writeFile(file,'[warn] old lines\n');
    const tail=new GameLogTail(file);
    await tail.start();
    expect(await tail.poll()).toBe('');
    const line=Buffer.from('新错误\n');
    await appendFile(file,line.subarray(0,1));expect(await tail.poll()).toBe('');
    await appendFile(file,line.subarray(1));expect(await tail.poll()).toBe('新错误\n');
    await writeFile(file,'reset\n');expect(await tail.poll()).toBe('reset\n');
  }finally{await rm(dir,{recursive:true,force:true})}
});
it('reopens a Bedrock mcpack archive as an independent editable package',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'lh-native-'));
  try {
    const sourcePath=path.join(dir,'sample.MCPACK');
    await writeFile(sourcePath,packZip([{path:'manifest.json',data:Buffer.from('{"modules":[{"type":"resources"}]}')},{path:'textures/blocks/sample.png',data:new Uint8Array([1,2])}]));
    const store=await importPack({sourcePath,kind:'drop',destination:dir});
    try{
      expect(store.workMode).toBe('bedrock');
      expect(store.listFiles().some(f=>f.path==='textures/blocks/sample.png')).toBe(true);
    }finally{await store.close()}
  }finally{await rm(dir,{recursive:true,force:true})}
});
