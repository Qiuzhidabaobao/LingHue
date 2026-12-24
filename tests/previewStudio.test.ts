import { describe,it,expect } from 'vitest';
import * as THREE from 'three';
import { type ModelElement,DISPLAY_SLOTS } from '../src/shared/model/modelFormat';
import { patchSelectedFaces,primaryMapping } from '../src/renderer/editors/model/faceSelection';
import { buildAtlasRig,boxAtlasRects,RIGS,recommendedRig,type Rig } from '../src/renderer/editors/preview/atlasRig';
import { oppositeHand,isItemTexture,patchItemModel,effectiveDisplay,defaultItemModel,modelForTexture,previewTransform } from '../src/renderer/editors/preview/itemDisplay';
import { SCENE_LIMIT,scenePreset,parseScene,isValidCell,cellKey,editCells,PRESETS,type Preset } from '../src/renderer/editors/preview/scenePlan';

describe('non-destructive face editing',()=>{
  const model:ModelElement={from:[0,1,0],to:[8,9,16],faces:{
    east:{texture:'#a',uv:[1,2,3,4],rotation:90,tintindex:1},
    west:{texture:'#b',uv:[5,6,7,8],cullface:'west',rotation:180},
  }};
  it('changes only texture or only UV and rotation, without recreating disabled faces',()=>{
    const texture=patchSelectedFaces(model,['west','down'],primaryMapping(model,'east','texture'));
    expect(texture!.west).toEqual({...model.faces.west,texture:'#a'});
    expect(texture!.down).toBeUndefined();
    const uv=patchSelectedFaces(model,['west'],primaryMapping(model,'east','uv'));
    expect(uv!.west).toEqual({...model.faces.west,uv:[1,2,3,4],rotation:90});
    expect(uv!.west?.uv).not.toBe(model.faces.east?.uv);
    expect(model.faces.west?.texture).toBe('#b');
  });
  it('empty edits do nothing and group edits preserve unrelated data',()=>{
    expect(patchSelectedFaces(model,['east','west'],{})).toBeNull();
    const faces=patchSelectedFaces(model,['east','west'],{rotation:270})!;
    expect(faces.west).toEqual({...model.faces.west,rotation:270});
    expect(faces.east).toEqual({...model.faces.east,rotation:270});
  });
});

describe('scene editing and local persistence',()=>{
  it.each(Object.keys(PRESETS) as Preset[])('preset %s round trips without duplicate or out-of-range cells',name=>{
    const plan=scenePreset(name);
    expect(parseScene(JSON.stringify(plan))).toEqual(plan);
    expect(plan.cells.length).toBeLessThanOrEqual(SCENE_LIMIT);
    expect(new Set(plan.cells.map(cellKey)).size).toBe(plan.cells.length);
    expect(plan.cells.every(isValidCell)).toBe(true);
    if (name!=='empty') expect(plan.cells.some(c=>!c.material)).toBe(true);
  });
  it('places, repaints, deletes and rejects an invalid operation',()=>{
    const pos={x:0,y:0,z:0};
    const first=editCells([],pos,'add','');
    const second=editCells(first,pos,'paint','textures/foo.png');
    expect(second[0].material).toBe('textures/foo.png');
    expect(first[0].material).toBe('');
    expect(editCells(second,pos,'add','wood')).toBe(second);
    expect(editCells(second,{...pos,y:-1},'add','')).toBe(second);
    expect(editCells(second,pos,'delete','')).toEqual([]);
    expect(parseScene('not-json')).toBeNull();
    expect(parseScene(JSON.stringify({preset:'wall',light:'day',cells:[...first,...first]}))).toBeNull();
  });
});

describe('display transforms and model writes',()=>{
  it('pairs either hand in both perspectives without adding slots for the preview',()=>{
    for (const slot of DISPLAY_SLOTS) {
      const other=oppositeHand(slot);
      if (!slot.endsWith('hand')) {expect(other).toBeUndefined();continue;}
      expect(other).not.toBe(slot);
      expect(oppositeHand(other!)).toBe(slot);
      expect(other!.split('_')[0]).toBe(slot.split('_')[0]);
    }
    expect(isItemTexture('textures/items/foo.png')).toBe(true);
    expect(isItemTexture('one/assets/art/textures/item/folder/a.png')).toBe(true);
    expect(isItemTexture('assets/art/textures/block/b.png')).toBe(false);
  });
  it('patches all slots without losing extensions, original whitespace elsewhere, or unknown slots',()=>{
    const source='{"custom": 45, "display":{"unknown":{"foo":1},"gui":{"x_custom":true}}}';
    const edit=effectiveDisplay({},'gui');
    const text=patchItemModel(source,Object.fromEntries(DISPLAY_SLOTS.map(s=>[s,edit])));
    const value=JSON.parse(text);
    expect(value.custom).toBe(45);
    expect(value.display.unknown).toEqual({foo:1});
    expect(value.display.gui.x_custom).toBe(true);
    for(const slot of DISPLAY_SLOTS) expect(value.display[slot]).toMatchObject(edit);
    expect(()=>patchItemModel('{}',{gui:{...edit,scale:[1,Infinity,1]}})).toThrow();
    expect(()=>patchItemModel('{"display":2}',{gui:edit})).toThrow();
  });
  it('handles namespace and overlay, and rejects traversal',()=>{
    const file='one/assets/art/textures/item/group/a.png';
    expect(defaultItemModel(file)).toBe('one/assets/art/models/item/group/a.json');
    expect(JSON.parse(modelForTexture(file)).textures.layer0).toBe('art:item/group/a');
    expect(defaultItemModel('assets/art/textures/item/../a.png')).toBeUndefined();
    expect(defaultItemModel('textures/items/a.png')).toBeUndefined();
  });
  it('falls back to the right-hand setting and mirrors left-hand preview without baking mirror into JSON',()=>{
    const v=effectiveDisplay({firstperson_righthand:{translation:[8,2,16],rotation:[5,20,30],scale:[1,1,1]}},'firstperson_lefthand');
    expect(previewTransform(v,'firstperson_lefthand')).toEqual({translation:[-.5,.125,1],rotation:[5,-20,-30],scale:[1,1,1]});
    expect(v.translation[0]).toBe(8);
  });
});

describe('mannequin atlas mapping',()=>{
  it.each(Object.keys(RIGS) as Rig[])('%s uses only valid UVs and the live document map',rig=>{
    const tex=new THREE.Texture();
    const group=buildAtlasRig(tex,rig,'all',true,true);
    expect(group.children.length).toBeGreaterThan(0);
    for(const child of group.children){
      const mesh=child as THREE.Mesh<THREE.BoxGeometry,THREE.MeshLambertMaterial>;
      expect(mesh.material.map).toBe(tex);
      expect(mesh.geometry.attributes.uv.array.every(n=>n>=0 && n<=1)).toBe(true);
    }
  });
  it('uses a front face rectangle at the correct offset and selects a suit for armor paths',()=>{
    expect(boxAtlasRects(0,0,8,8,8)[4]).toEqual([8,8,8,8]);
    expect(recommendedRig('assets/minecraft/textures/models/armor/foo_layer_2.png')).toBe('legs');
    expect(recommendedRig('textures/items/a.png')).toBe('item');
  });
});