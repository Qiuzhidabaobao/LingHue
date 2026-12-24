import * as THREE from 'three';
import { describe,expect,it,vi } from 'vitest';
import { arrangeScene, type SceneBlock } from '../src/renderer/editors/preview/sceneLayouts';
import { resolveSceneModel } from '../src/renderer/editors/preview/sceneModels';
import { flattenPreviewModels } from '../src/renderer/editors/preview/previewModelChoices';
import { parseModelJson } from '../src/shared/model/modelFormat';

const modelPath = 'assets/test/models/block/handmade.json';
const active = 'assets/test/textures/block/green.png';
const context = 'assets/test/textures/block/pine_slab.png';
const top = new THREE.Texture(), bottom = new THREE.Texture(), pine = new THREE.Texture();
const models = flattenPreviewModels(new Map([[modelPath,parseModelJson({
  textures:{top:'test:block/green',side:'test:block/blue'},
  elements:[{from:[0,0,0],to:[16,3,16],faces:{up:{texture:'#top'},down:{texture:'#side'},east:{texture:'#side'}}}],
})]]));
const index = {models,states:new Map(),paths:new Map([[active,active],[context,context]])};
const main:SceneBlock={choice:resolveSceneModel(active,index),material:active,
  map:ref=>ref==='test:block/green'?top:bottom};
const companion:SceneBlock={choice:resolveSceneModel(context,index),material:context,map:()=>pine};

describe('all preview layouts resolve a model before placement',()=>{
  it.each([['seams',9],['doorway',1],['corner',9],['stairs',9]] as const)('%s respects authored bounds and material slots',(layout,count)=>{
    const {root}=arrangeScene(layout,main,companion);
    const counts=new Map<THREE.Texture,number>();
    root.traverse(obj=>{
      if (!(obj instanceof THREE.InstancedMesh)) return;
      const map=obj.material.map;
      obj.geometry.computeBoundingBox();
      const size=obj.geometry.boundingBox.getSize(new THREE.Vector3());
      if (map===pine) expect(size.y).toBe(.5);
      if (map===bottom) expect(size.y).toBe(3/16);
      if (map!==pine) expect(obj.name).toBe(modelPath);
      counts.set(map,(counts.get(map)??0)+obj.count);
    });
    expect(counts.get(top)).toBe(count);
    expect(counts.get(bottom)).toBe(count);
    expect(counts.has(pine)).toBe(layout!=='seams');
  });
  it('does not lift a flat bottom trapdoor or resize a two-part door to a cube',()=>{
    for (const [id,height] of [['acacia_trapdoor',3/16],['oak_door_bottom',2]] as const) {
      const material='assets/minecraft/textures/block/'+id+'.png';
      const block = {choice:resolveSceneModel(material),material,map:()=>top};
      expect(arrangeScene('seams',block).size.y).toBe(height);
      const {root}=arrangeScene('doorway',block,companion);
      const box=new THREE.Box3().setFromObject(root.children[0]);
      expect(box.getSize(new THREE.Vector3()).y).toBe(height);
    }
  });
  it('keeps a raycast UV pointing at the active texture on a thin custom model',()=>{
    const {root}=arrangeScene(undefined,main);
    root.updateMatrixWorld();
    const hit = new THREE.Raycaster(new THREE.Vector3(0,2,0),new THREE.Vector3(0,-1,0)).intersectObject(root,true)[0];
    expect(hit.uv).toBeDefined();
    expect((hit.object as THREE.InstancedMesh<THREE.BufferGeometry,THREE.MeshLambertMaterial>).material.map).toBe(top);
  });
});

it('double click turns the camera on free mouse movement, then Esc restores the orbit',async()=>{
  const {enableSceneWalk} = await import('../src/renderer/editors/preview/sceneWalk' as string);
  const win=new EventTarget();
  const doc=Object.assign(new EventTarget(),{defaultView:win,pointerLockElement:null});
  const host=Object.assign(new EventTarget(),{ownerDocument:doc, style:{cursor:'grab'},tabIndex:0, focus:vi.fn()});
  const camera=new THREE.PerspectiveCamera(45,1,.1,100);
  camera.position.set(0,0,5);
  const controls={target:new THREE.Vector3(),enabled:true,minDistance:2,update:()=>camera.lookAt(controls.target)};
  const changed=vi.fn();
  vi.stubGlobal('cancelAnimationFrame',vi.fn());
  try {
    const off=enableSceneWalk({host,camera,controls,invalidate:vi.fn()},changed);
    host.dispatchEvent(Object.assign(new Event('dblclick'),{button:0}));
    expect(controls.enabled).toBe(false);
    host.dispatchEvent(Object.assign(new Event('mousemove'),{movementX:300,movementY:30}));
    expect(controls.target.x).toBeGreaterThan(.1);
    expect(controls.target.y).toBeLessThan(0);
    doc.dispatchEvent(Object.assign(new Event('keydown'),{key:'Escape'}));
    expect(controls.enabled).toBe(true);
    expect(controls.target.toArray()).toEqual([0,0,0]);
    expect(controls.minDistance).toBe(2);
    expect(changed.mock.calls).toEqual([[true],[false]]);
    off();
  } finally { vi.unstubAllGlobals(); }
});
