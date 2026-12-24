import { describe, expect, it, vi } from 'vitest';
import type { PreviewAssetIndex } from '../src/renderer/editors/preview/previewModelChoices';
import { resolveSceneModel, usedTextureRefs } from '../src/renderer/editors/preview/sceneModels';

const bridge=vi.hoisted(()=>({
  project:{readFile:vi.fn()}, reference:{listFiles:vi.fn(),readFile:vi.fn()},
}));
vi.mock('../src/renderer/api',()=>({api:bridge,toBytes:(bytes:Uint8Array)=>bytes}));
const { loadPreviewAssetIndex,previewAssetKey }=await import('../src/renderer/editors/preview/previewModels' as string);
const files=(table:Map<string,string>)=>[...table].map(([path,data])=>({path,size:data.length,hash:data}));
const source=(assets:Map<string,string>)=>({files:files(assets),filePath:'test-project',packMeta:{overlays:{entries:[
  {directory:'summer',formats:65},{directory:'winter',formats:64},
]}},packFormat:65,reference:{readable:true,sourcePath:'base-pack',importedAt:'now'}});
const root='assets/minecraft/';
const texture=root+'textures/block/oak_trapdoor.png';
const detail=root+'textures/block/hinge.png';
const frame=root+'models/block/frame.json';
const parent=root+'models/block/parent.json';
const state=root+'blockstates/oak_trapdoor.json';
const model=(height:number)=>JSON.stringify({elements:[{from:[0,0,0],to:[16,height,16],faces:{
  up:{texture:'#live'},west:{texture:'#fixed',uv:[0,2,16,7]},
}}]});
const reference=new Map([
  [texture,'original'],[detail,'base detail'],[parent,model(3)],
  [frame,JSON.stringify({parent:'block/parent',textures:{live:'block/oak_trapdoor',fixed:'block/hinge'}})],
  [state,JSON.stringify({variants:{'open=false,half=bottom':{model:'block/frame',y:270,uvlock:true}}})],
]);
const read=(files:Map<string,string>)=>async(path:string)=>{
  const data=files.get(path);
  if (!data) throw new Error('absent');
  return new TextEncoder().encode(data);
};
describe('preview asset index',()=>{
  it('respects effective and selected overlays, reference parent geometry, and cache invalidation by model hash',async()=>{
    const project=new Map([
      [texture,'project default'],['summer/'+texture,'summer'],['winter/'+texture,'winter'],['winter/'+parent,model(5)],
      [root+'textures/models/armor/test.png','must never be parsed as JSON'],
    ]);
    bridge.project.readFile.mockImplementation(read(project));
    bridge.reference.readFile.mockImplementation(read(reference));
    bridge.reference.listFiles.mockResolvedValue(files(reference));
    const load=async(path:string):Promise<PreviewAssetIndex>=>{
      const info=source(project);
      return loadPreviewAssetIndex(info,previewAssetKey(info),path);
    };
    const first=await load(texture);
    expect(first.paths.get(texture)).toBe('summer/'+texture);
    expect(first.assets?.has(detail)).toBe(true);
    expect(first.paths.has(detail)).toBe(false);
    const live=resolveSceneModel(texture,first);
    expect(live.parts[0]).toMatchObject({path:frame,y:270,uvlock:true});
    expect(live.parts[0].model.elements[0].to[1]).toBe(3);
    expect(new Set(usedTextureRefs(live))).toEqual(new Set(['block/oak_trapdoor','block/hinge']));
    expect(resolveSceneModel('trapdoor',first).parts[0].path).toBe(frame);
    expect(bridge.project.readFile).not.toHaveBeenCalled();
    expect(bridge.reference.readFile).toHaveBeenCalledTimes(3);
    const second=await load('winter/'+texture);
    expect(second.paths.get(texture)).toBe('winter/'+texture);
    expect(resolveSceneModel(texture,second).parts[0].model.elements[0].to[1]).toBe(5);
    project.set('winter/'+parent,model(2));
    const third=await load('winter/'+texture);
    expect(resolveSceneModel(texture,third).parts[0].model.elements[0].to[1]).toBe(2);
    expect(bridge.project.readFile).toHaveBeenCalledTimes(2);
    expect(bridge.reference.readFile).toHaveBeenCalledTimes(3);
    expect(await load('winter/'+texture)).toBe(third);
  });
  it('bounds concurrent JSON reads and skips malformed unrelated models',async()=>{
    const project=new Map<string,string>();
    for(let n=0;n<60;n++) {
      project.set(root+'models/block/test'+n+'.json',n===2?'invalid':model(4));
      project.set(root+'blockstates/test'+n+'.json',JSON.stringify({variants:{'':{model:'block/test'+n}}}));
    }
    let pending=0,peak=0;
    bridge.project.readFile.mockImplementation(async(path:string)=>{
      peak=Math.max(peak,++pending);
      await new Promise(resolve=>setTimeout(resolve,1));
      pending--;
      return read(project)(path);
    });
    const info={...source(project),filePath:'another-project',reference:undefined};
    const result:PreviewAssetIndex=await loadPreviewAssetIndex(info,previewAssetKey(info),texture);
    expect(peak).toBeLessThanOrEqual(6);
    expect(result.models.size).toBe(59);
    expect(result.states.size).toBe(60);
  });
});
