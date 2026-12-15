import { test, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { add, change, layout, newHud, patch, screens, transform } from '../src/renderer/editors/bedrockUi/layout';
import { HUD_PATH, isScreenPath } from '../src/shared/bedrock/uiPath';
import { ProjectStore } from '../src/main/services/projectStore';
import { runExport } from '../src/main/services/exportEngine';
import { BUILTIN_VERSION_DATA } from '../src/shared/data/versions';
import { unpackZip } from '../src/main/utils/zip';
import { bindings, previewValue, readLibrary } from '../src/renderer/editors/bedrockUi/library';
import { readVanillaUi } from '../src/main/services/vanillaUi';
import { designs, viewBoxes } from '../src/renderer/editors/bedrockUi/overview';

const view = {x:0,y:0,w:400,h:200};
const boxes = (text:string)=>layout(screens(text)[0],view);

test('complete view selects real template paths, keeps shared controls read-only and gives instances unique keys',()=>{
  const shared=readLibrary('{"namespace":"common","footer":{"type":"panel","controls":[{"bar":{"type":"grid"}}]}}');
  const text=JSON.stringify({namespace:'pack',card:{type:'panel',controls:[{pic:{type:'image',texture:'textures/ui/test'}}]},
    root_panel:{type:'panel',controls:[{'a@pack.card':{}},{'b@pack.card':{}},{'ref@common.footer':{}}]}});
  const scene=designs(text,'ui/demo.json',shared)[0];
  const all=viewBoxes(scene,view);
  expect(scene.scene).toBeDefined();
  expect(new Set(all.map(b=>b.key)).size).toBe(all.length);
  const item=all.find(b=>b.name==='pic')!;
  expect(item.path).toEqual(['card','controls',0,'pic']);
  expect(item.virtual).toBe(false);
  const after=JSON.parse(patch(text,item,{offset:[2,6]}));
  expect(after.card.controls[0].pic.offset).toEqual([2,6]);
  expect(after.root_panel).toEqual(JSON.parse(text).root_panel);
  expect(all.find(b=>b.name==='bar')?.virtual).toBe(true);
});
test('chest variants and HUD patch keep separate editable paths',()=>{
  const code=JSON.stringify({small_chest_panel:{controls:[{slot:{type:'grid'}}]},large_chest_panel:{controls:[{slot:{type:'grid'}}]}});
  const [small,large]=designs(code,'ui/chest_screen.json');
  expect([small.scene?.title,large.scene?.title]).toEqual(['小箱子','大箱子']);
  expect(viewBoxes(large,view)[0].path[0]).toBe('large_chest_panel');
  const hud=newHud();
  const sheet=designs(hud,HUD_PATH)[0];
  expect(viewBoxes(sheet,view)[0].path).toEqual(['root_panel','modifications',0,'value',0,'linghue_title']);
});

test('original panels resolve references, lock template children and retain the source',()=>{
  const shared=readLibrary('{"namespace":"common","slot":{"type":"panel","controls":[{"icon":{"type":"image","texture":"$src"}}]}}');
  const code='{"namespace":"chest","other":{"type":"panel"},"small_chest_panel_top_half":{"controls":[{"item@common.slot":{"$src":"textures/ui/test","size":["50% - 2px",20]}}]}}';
  const sheet=screens(code,'ui/chest_screen.json',shared)[0];
  expect(sheet.name).toBe('small_chest_panel_top_half');
  const [item,icon]=layout(sheet,view);
  expect(item.w).toBe(198);
  expect(icon.fields.texture).toBe('textures/ui/test');
  expect(icon.virtual).toBe(true);
  expect(()=>patch(code,icon,{layer:2})).toThrow();
  expect(()=>add(code,sheet,item,'label')).toThrow();
});
test('automatic layout, common controls and grid survive re-opening',()=>{
  const code=newHud();
  const sheet=screens(code)[0];
  let doc=add(code,sheet,null,'stack_panel').text;
  for(const kind of ['toggle','slider','edit_box','grid']){
    doc=add(doc,sheet,boxes(doc)[1],kind,'textures/ui/t.png').text;
  }
  const rows=boxes(doc).slice(2);
  expect(rows.map(b=>b.kind)).toEqual(['toggle','slider','edit_box','grid']);
  expect(rows[1].y).toBe(rows[0].y+16);
  expect(rows[3].fields.cellTexture).toBe('textures/ui/t');
  expect(rows[3].fields.grid_item_template).toBe('hud.lh_cell1');
});
test('game bindings remain in file without simulation values',()=>{
  const code=newHud();
  for(const [key,target] of [['#level_number','#text'],['#exp_progress','#clip_ratio']]){
    const result=add(code,screens(code)[0],null,'dynamic',key);
    const source=bindings(boxes(result.text)[1].fields)[target];
    expect(source).toBe(key);
    expect(previewValue(source,{[key]:'987654'})).toBe('987654');
    expect(result.text).not.toContain('987654');
    expect(result.text).toContain(key);
  }
});
test('vanilla data prefers local packs, validates paths and reuses cached samples offline',async()=>{
  const root=await fs.mkdtemp(path.join(tmpdir(),'linghue-ui-'));
  const local=path.join(root,'原版');
  const opt={cache:path.join(root,'cache'),roots:[local],source:'auto' as const};
  try{
    await fs.mkdir(path.join(local,'ui'),{recursive:true});
    await fs.writeFile(path.join(local,HUD_PATH),'// game\n{}');
    expect((await readVanillaUi(HUD_PATH,opt)).source).toBe('本机原版');
    for(const p of ['ui/../a.json','ui/abc.exe','textures/gui/a.png','ui/a.json?x','ui/..\\secret.json']){
      await expect(readVanillaUi(p,opt)).rejects.toThrow();
    }
    const file='ui/chest_screen.json';
    await expect(readVanillaUi(file,{...opt,source:'local'})).rejects.toThrow();
    const sample=await readVanillaUi(file,{...opt,fetch:async()=>new Response('{"namespace":"chest"}')});
    expect(sample.source).toBe('Mojang 样例');
    expect((await readVanillaUi(file,{...opt,refresh:true})).source).toBe('样例缓存');
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('only screen files use the Bedrock designer',()=>{
  expect(isScreenPath('ui/sub/layout.json')).toBe(true);
  for(const name of ['ui/_ui_defs.json','ui/_global_variables.json','textures/ui/bg.json','pack.mcmeta']) {
    expect(isScreenPath(name)).toBe(false);
  }
});
test('creates an inline HUD patch, edits nested children and deletes only the chosen item',()=>{
  const src=newHud();
  const sheet=screens(src)[0];
  const panel=add(src,sheet,null,'panel');
  const parent=boxes(panel.text)[1];
  expect(parent.key).toEqual(panel.key);
  const child=add(panel.text,sheet,parent,'image','textures/ui/box.png');
  const image=boxes(child.text)[2];
  expect(image.fields.texture).toBe('textures/ui/box');
  expect(image.key).toEqual(child.key);
  expect(image.x).toBe(184);
  const after=change(child.text,image.path.slice(0,-1),undefined);
  expect(JSON.parse(after)).toEqual(JSON.parse(panel.text));
  expect(JSON.parse(after).root_panel.modifications[0].operation).toBe('insert_front');
});
test('preserves JSONC comments, bindings and unrelated definitions',()=>{
  const src='{"namespace":"a", // keep\n "main":{"controls":[{"name@base.text":{"offset":[1,2],"bindings":[{"binding_name":"#name"}]}}]}, "extra":{"$x":"value"},}';
  const after=patch(src,boxes(src)[0],{offset:[10,20]});
  expect(after).toBe(src.replace('[1,2]','[10,20]'));
  expect(boxes(after)[0].inherited).toBe(true);
});
test('anchor changes keep the box in place, retain % sizes and respond to device changes',()=>{
  const src='{"panel":{"controls":[{"child":{"type":"panel","size":["25%",40],"offset":["10%",0]}}]}}';
  const box=boxes(src)[0];
  const moved=patch(src,box,transform(box,box,'bottom_right'));
  expect(boxes(moved)[0]).toMatchObject({x:190,y:80,w:100,h:40});
  const shifted=layout(screens(moved)[0],{...view,w:800,h:300})[0];
  expect(shifted).toMatchObject({x:380,y:180,w:200,h:40});
  const resized=patch(src,box,transform(box,{...box,w:120}));
  expect(boxes(resized)[0].fields.size).toEqual(['30%',40]);
});
test('dynamic layout locks children, malformed or duplicate fields block edits',()=>{
  const src='{"main":{"controls":[{"dynamic":{"type":"panel","size":["$x",24],"controls":[{"a":{"type":"label"}}]}}]}}';
  expect(boxes(src).every(b=>b.locked)).toBe(true);
  expect(()=>screens('{"a":1,"a":2}')).toThrow();
  expect(()=>screens('{"a":')).toThrow();
});
test('project guard and native export protect HUD source across sessions',async()=>{
  const dir=await fs.mkdtemp(path.join(tmpdir(),'linghue-hud-'));
  const root=path.join(dir,'基岩包');
  const store=await ProjectStore.create(root,'HUD',46,{workMode:'bedrock'});
  try{
    const text=newHud();
    const data=Buffer.from(text);
    const guard={projectPath:store.filePath,original:null};
    await store.writeFile(HUD_PATH,data,guard);
    await expect(store.writeFile(HUD_PATH,data,guard)).rejects.toThrow();
    await expect(store.writeFile(HUD_PATH,data,{...guard,original:'{}'})).rejects.toThrow();
    await expect(store.writeFile(HUD_PATH,data,{projectPath:'another',original:text})).rejects.toThrow();
    const after=patch(text,boxes(text)[0],{text:'中文 HUD'});
    await store.writeFile(HUD_PATH,Buffer.from(after),{...guard,original:text});
    const outputPath=path.join(dir,'hud.mcpack');
    await runExport(store,{outputPath,target:{edition:'bedrock',version:'1.21.0'},mode:'full'},BUILTIN_VERSION_DATA);
    const zip=unpackZip(await fs.readFile(outputPath));
    expect(Buffer.from(zip.get(HUD_PATH)!).toString()).toEqual(after);
    expect(zip.has('manifest.json')).toBe(true);
  }finally{
    await store.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
});
