import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { parseBlockstateJson, parseModelJson } from '../src/shared/model/modelFormat';
import { scenePreset, parseScene, editCells, appearanceKey, type Cell } from '../src/renderer/editors/preview/scenePlan';
import { placementIssue, resolveSceneModel, sceneSource, usedTextureRefs } from '../src/renderer/editors/preview/sceneModels';
import { adjacentCell, sceneMeshes } from '../src/renderer/editors/preview/sceneMeshes';
import { flattenPreviewModels, findPreviewModels } from '../src/renderer/editors/preview/previewModelChoices';
import type { PreviewAssetIndex } from '../src/renderer/editors/preview/previewModelChoices';
// This test runs in Node's EventTarget shim. Keep DOM-only types out of the main-process build.
const { attachMouseLook } = await import('../src/renderer/editors/preview/mouseLook' as string);

const block = (name:string)=>'assets/minecraft/textures/block/'+name+'.png';
const cell = (material:string,x=0):Cell=>({x,y:0,z:0,material});
function index(paths:string[]=[],refs:string[]=[]):PreviewAssetIndex {
  return { models:new Map(), states:new Map(), paths:new Map(paths.map(path=>[path,path])),assets:new Set([...paths,...refs]) };
}
function meshes(material:string,assets?:PreviewAssetIndex) {
  return sceneMeshes(resolveSceneModel(material,assets),[cell(material)],()=>null);
}
function bounds(material:string) {
  const group=new THREE.Group();
  for (const mesh of meshes(material)) group.add(mesh);
  return new THREE.Box3().setFromObject(group);
}
describe('model-driven studio presets',()=>{
  it.each(['wall','forest','cave','cabin','village'] as const)('%s keeps the live model on one supported, visible tile',preset=>{
    const {cells}=scenePreset(preset);
    const focus=cells.filter(c=>c.material==='');
    expect(focus).toHaveLength(1);
    const {x,y,z}=focus[0];
    expect(cells.some(c=>c.x===x&&c.z===z&&c.y===y-1)).toBe(true);
    expect(cells.some(c=>c.x===x&&c.z===z&&c.y===y+1)).toBe(false);
  });
  it('upgrades untouched v1 walls but leaves custom layouts and lighting alone',()=>{
    const cells:Cell[]=[];
    for(let x=-3;x<=3;x++) for(let z=-2;z<=2;z++) cells.push({x,y:0,z,material:z===1&&Math.abs(x)<=2?'':'stone'});
    for(let x=-2;x<=2;x++) for(let y=1;y<=3;y++) cells.push({x,y,z:-1,material:''});
    const saved={preset:'wall',cells,light:'night'};
    expect(parseScene(JSON.stringify(saved))).toEqual({...scenePreset('wall'),light:'night'});
    cells[9].material=block('custom');
    expect(parseScene(JSON.stringify(saved))).toEqual(saved);
  });
  it('resolves preset block ids independently of shared plank textures and uses the specified slope',()=>{
    const assets=index([block('oak_planks')]);
    assets.models=flattenPreviewModels(new Map([
      ['assets/minecraft/models/block/plank.json',parseModelJson({parent:'block/cube_all',textures:{all:'block/oak_planks'}})],
      ['assets/minecraft/models/block/stair.json',parseModelJson({parent:'block/stairs',textures:{bottom:'block/oak_planks',side:'block/oak_planks',top:'block/oak_planks'}})],
    ]));
    assets.states.set('assets/minecraft/blockstates/oak_stairs.json',parseBlockstateJson({variants:{
      'facing=east,half=bottom,shape=straight':{model:'block/stair'},
      'facing=west,half=top,shape=straight':{model:'block/stair',x:180},
      'facing=west,half=bottom,shape=straight':{model:'block/stair',y:180,uvlock:true},
    }}));
    expect(resolveSceneModel('stairsEast',assets).parts[0].y).toBe(0);
    expect(resolveSceneModel('stairsWest',assets).parts[0]).toMatchObject({x:0,y:180,uvlock:true});
    expect(resolveSceneModel('slab',assets).parts[0].model.elements[0].to[1]).toBe(8);
    expect(usedTextureRefs(resolveSceneModel('slab',assets))).toEqual(['block/oak_planks']);
  });
  it('loads Java and Bedrock texture ids, including the different ends of logs and top of grass',()=>{
    const java=index([block('oak_log')],[block('oak_log_top')]);
    expect(new Set(usedTextureRefs(resolveSceneModel('wood',java)))).toEqual(new Set(['block/oak_log','block/oak_log_top']));
    const files=['grass_top','grass_side','dirt'].map(id=>'textures/blocks/'+id+'.png');
    const bedrock=index(files);
    const refs=usedTextureRefs(resolveSceneModel('moss',bedrock));
    expect(new Set(refs.map(ref=>sceneSource(ref,'moss')))).toEqual(new Set(files));
    expect(sceneSource('block/preview','textures/blocks/oak_trapdoor.png')).toBe('textures/blocks/oak_trapdoor.png');
  });
  it('resolves variant, inherited face, model orientation and authored UVs for manually placed textures',()=>{
    const path='assets/art/textures/block/tile.png';
    const assets=index([path]);
    assets.models=flattenPreviewModels(new Map([
      ['assets/art/models/block/frame.json',parseModelJson({elements:[{
        from:[0,0,0],to:[16,3,16],faces:{south:{texture:'#surface',uv:[2,3,6,9],rotation:90}},
      }]})],
      ['assets/art/models/block/gate.json',parseModelJson({parent:'art:block/frame',textures:{surface:'art:block/tile'}})],
    ]));
    assets.states.set('assets/art/blockstates/low.json',parseBlockstateJson({variants:{
      'open=true':{model:'art:block/gate',x:90},'open=false':{model:'art:block/gate',y:90},
    }}));
    const choice=resolveSceneModel('overlay/'+path,assets);
    expect(choice.id).toContain('open=false');
    const selected=findPreviewModels(assets,path)[1];
    expect(resolveSceneModel(path,assets,selected)).toBe(selected);
    const tex=new THREE.Texture();
    const [mesh]=sceneMeshes(choice,[cell(path),cell(path,3)],ref=>ref==='art:block/tile'?tex:null);
    expect(mesh.material.map).toBe(tex);
    expect(mesh.count).toBe(2);
    expect(Array.from(mesh.geometry.attributes.uv.array)).toEqual([2/16,7/16,2/16,13/16,6/16,13/16,6/16,7/16]);
    const ray=new THREE.Raycaster(new THREE.Vector3(1,.1,0),new THREE.Vector3(1,0,0));
    const hit=ray.intersectObject(mesh)[0];
    expect(hit.instanceId).toBe(1);
    expect(hit.point.x).toBeCloseTo(2.5);
    expect(adjacentCell(mesh.userData.cells[hit.instanceId!],hit.face!.normal)).toEqual(cell(path,2));
    ray.ray.origin.y=.5;
    expect(ray.intersectObject(mesh)).toHaveLength(0);
  });
  it('pins independent block ids for a shared texture through save, reload, repaint and switching documents',()=>{
    const path=block('oak_planks');
    const assets=index([path]);
    assets.models=flattenPreviewModels(new Map([
      ['assets/minecraft/models/block/oak_slab.json',parseModelJson({parent:'block/slab',textures:{bottom:'#side',side:'block/oak_planks',top:'#side'}})],
      ['assets/minecraft/models/block/oak_planks.json',parseModelJson({parent:'block/cube_all',textures:{all:'block/oak_planks'}})],
    ]));
    assets.states.set('assets/minecraft/blockstates/oak_slab.json',parseBlockstateJson({variants:{
      'type=bottom':{model:'block/oak_slab'},'type=top':{model:'block/oak_slab',x:180},
    }}));
    const [planks,bottom,top]=findPreviewModels(assets,path);
    expect(planks.id).toContain('oak_planks');
    expect(bottom.id).toContain('type=bottom');
    const first=editCells([],cell(path),'add',path,top.id);
    const cells=editCells(first,cell(path,1),'add',path,planks.id);
    const saved=parseScene(JSON.stringify({preset:'empty',cells,light:'day'}))!.cells;
    expect(appearanceKey(saved[0])).not.toBe(appearanceKey(saved[1]));
    expect(resolveSceneModel(path,assets,planks,saved[0].model).parts[0].x).toBe(180);
    expect(resolveSceneModel(path,assets,undefined,saved[1].model)).toEqual(planks);
    const painted=editCells(saved,cell(path),'paint',path,bottom.id);
    expect(painted[0].model).toBe(bottom.id);
    expect(saved[0].model).toBe(top.id);
  });
  it('uses texture aliases in a custom namespace and recovers thin shapes from a missing parent',()=>{
    const path='assets/art/textures/block/shared.png';
    const assets=index([path]);
    assets.models=flattenPreviewModels(new Map([
      ['assets/art/models/block/spruce_trapdoor.json',parseModelJson({parent:'art:block/absent',textures:{texture:'#a',a:'#b',b:'art:block/shared'}})],
      ['assets/other/models/block/full.json',parseModelJson({parent:'block/cube_all',textures:{all:'art:block/shared'}})],
      ['assets/art/models/item/full.json',parseModelJson({parent:'item/generated',textures:{layer0:'art:block/shared'}})],
      ['assets/art/models/block/unused.json',parseModelJson({parent:'block/cube_all',textures:{all:'#a',a:'#all',particle:'art:block/shared'}})],
    ]));
    const choices=findPreviewModels(assets,path);
    expect(choices).toHaveLength(3);
    expect(choices[0].parts[0].path).toContain('spruce_trapdoor');
    expect(choices[0].parts[0].model.elements[0].to[1]).toBe(3);
    expect(choices.at(-1)?.id).toContain('/item/');
    expect(usedTextureRefs(choices[0])).toEqual(['art:block/shared']);
    expect(bounds('textures/items/apple.png').getSize(new THREE.Vector3()).z).toBe(1/16);
  });
  it('honours UV lock on rotated top faces and snaps non-axis normals to a valid cell',()=>{
    const choice=resolveSceneModel('slab');
    const part=choice.parts[0];
    const top=part.model.elements[0].faces.up!;
    const one={...part,model:{...part.model,elements:[{...part.model.elements[0],faces:{up:top}}]}};
    const sample=(y:number,uvlock:boolean)=>{
      const [mesh]=sceneMeshes({...choice,parts:[{...one,y,uvlock}]},[cell('slab')],()=>null);
      const hit=new THREE.Raycaster(new THREE.Vector3(.12,1,.35),new THREE.Vector3(0,-1,0)).intersectObject(mesh)[0];
      return hit.uv!;
    };
    expect(sample(0,false).distanceTo(sample(90,true))).toBeLessThan(.00001);
    expect(sample(0,false).distanceTo(sample(90,false))).toBeGreaterThan(.1);
    expect(adjacentCell(cell('a'),new THREE.Vector3(.2,-.97,.06))).toEqual({...cell('a'),y:-1});
  });
  it('keeps fallback non-cubes aligned to each block base and raycasts only occupied geometry',()=>{
    expect(bounds(block('oak_trapdoor')).max.y).toBe(3/16);
    expect(bounds('textures/blocks/trapdoor.png').max.y).toBe(3/16);
    expect(bounds('textures/blocks/oak_slab.png').max.y).toBe(.5);
    expect(bounds('door').max.y).toBe(2);
    const door=meshes('door')[1];
    expect(adjacentCell(cell('door'),new THREE.Vector3(0,1,0),door.userData.offset).y).toBe(2);
    const stair=meshes('textures/blocks/oak_stairs.png')[0];
    const height=(x:number)=>new THREE.Raycaster(new THREE.Vector3(x,2,0),new THREE.Vector3(0,-1,0)).intersectObject(stair)[0].point.y;
    expect(height(-.25)).toBe(.5);
    expect(height(.25)).toBe(1);
    const fence=meshes('fence')[0];
    expect(new THREE.Raycaster(new THREE.Vector3(.34,1,.3),new THREE.Vector3(0,-1,0)).intersectObject(fence)).toHaveLength(0);
  });
  it('checks a whole door before placing or repainting and excludes its own occupied half',()=>{
    const door=resolveSceneModel('door'), stone=resolveSceneModel('stone');
    const origin=cell('door'), upper={...origin,y:1};
    expect(placementIssue({...origin,y:15},door,[],()=>undefined,false)).toBe('bounds');
    expect(placementIssue(origin,door,[upper],()=>stone,false)).toBe('occupied');
    expect(placementIssue(upper,stone,[origin],()=>door,false)).toBe('occupied');
    expect(placementIssue(origin,door,[origin],()=>door,true)).toBeUndefined();
  });
  it('instances every occurrence of one shape in one draw group per material',()=>{
    const choice=resolveSceneModel('stairsWest');
    const cells=Array.from({length:1600},(_,i)=>cell('stairsWest',i));
    const result=sceneMeshes(choice,cells,()=>null);
    expect(result).toHaveLength(1);
    expect(result[0].count).toBe(1600);
    expect(result[0].geometry.attributes.position.count).toBe(48);
  });
});

describe('viewport mouse look',()=>{
  function viewport() {
    const win=new EventTarget();
    const doc=Object.assign(new EventTarget(),{defaultView:win,pointerLockElement:null as unknown,exitPointerLock:vi.fn()});
    const el=Object.assign(new EventTarget(),{focus:vi.fn(),style:{cursor:'grab'},tabIndex:0,ownerDocument:doc,
      requestPointerLock:vi.fn(()=>Promise.resolve())});
    const move=vi.fn(),exit=vi.fn();
    const start=()=>attachMouseLook(el,move,exit);
    return {el,doc,win,move,exit,start};
  }
  it('responds to movement, restores cursor and cleans up on user unlock',()=>{
    const {el,doc,move,exit,start}=viewport();
    const dispose=start();
    doc.pointerLockElement=el;doc.dispatchEvent(new Event('pointerlockchange'));
    const mouse=Object.assign(new Event('mousemove'),{movementX:15,movementY:-6});
    el.dispatchEvent(mouse);
    expect(move).toHaveBeenCalledWith(15,-6);
    doc.pointerLockElement=null;doc.dispatchEvent(new Event('pointerlockchange'));
    el.dispatchEvent(mouse);
    dispose();
    expect(move).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(el.style.cursor).toBe('grab');
  });
  it('allows motion without holding a button if capture is denied and releases on Escape',async()=>{
    const {el,doc,move,exit,start}=viewport();
    el.requestPointerLock.mockRejectedValue(new Error('denied'));
    start();
    await Promise.resolve();
    el.dispatchEvent(Object.assign(new Event('mousemove'),{movementX:-2,movementY:8}));
    expect(move).toHaveBeenCalledWith(-2,8);
    doc.dispatchEvent(Object.assign(new Event('keydown'),{key:'Escape'}));
    expect(exit).toHaveBeenCalledOnce();
    expect(doc.exitPointerLock).not.toHaveBeenCalled();
  });
  it('exits on blur and supports silent disposal while locked',()=>{
    const a=viewport();a.start();a.win.dispatchEvent(new Event('blur'));
    expect(a.exit).toHaveBeenCalledOnce();
    const b=viewport();const dispose=b.start();b.doc.pointerLockElement=b.el;dispose();
    expect(b.doc.exitPointerLock).toHaveBeenCalledOnce();
    expect(b.exit).not.toHaveBeenCalled();
  });
});
