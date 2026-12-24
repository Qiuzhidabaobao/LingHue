import { afterEach,describe,expect,it,vi } from 'vitest';

const path='assets/test/textures/block/oak_trapdoor.png';
const folder='E:\\Projects\\Example';
const session=(root=folder)=>({
  filePath:root,workMode:'java',files:[{path,hash:'123'}],reference:{importedAt:'stamp'},
  indexPending:true,config:{
    settings:{exportTargets:[]},
    uiState:{activePath:path,activeSource:'project',activeEditor:'preview',fileView:'project',
      expandedProject:['assets'],expandedReference:[],expandedInitialized:true,treeView:'list',collapsedGalleryDirs:[]},
  },
});
async function setup() {
  vi.useFakeTimers();
  const storage=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(k:string,v:string)=>storage.set(k,v),
    removeItem:(key:string)=>storage.delete(key)});
  const pending = () => new Promise<unknown[]>(()=>undefined);
  const api={project:{open:vi.fn(async(root:string)=>session(root)),info:vi.fn(async()=>session()),updateConfig:vi.fn()},
    snapshot:{list:vi.fn(pending)},reference:{listFiles:vi.fn(pending)}};
  vi.stubGlobal('window',{api});
  const {useProjectStore:store,rememberPendingUi}=await import('../src/renderer/store/projectStore' as string);
  const {useUiStore:ui}=await import('../src/renderer/store/uiStore' as string);
  return {store,api,ui,rememberPendingUi};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.resetModules();});

describe('instant workspace reopening',()=>{
  it('opens preview without blocking on reference/snapshots and avoids same-folder resets',async()=>{
    const {store,api,ui}=await setup();
    const ok=await store.getState().openProject(folder);
    expect(ok).toBe(true);
    expect(ui.getState().activeEditor).toBe('preview');
    expect(store.getState()).toMatchObject({activePath:path,indexStatus:'checking',loading:false,scanning:false});
    expect(api.reference.listFiles).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(api.snapshot.list).toHaveBeenCalledOnce();
    expect(api.reference.listFiles).toHaveBeenCalledOnce();
    expect(await store.getState().openProject('e:/PROJECTS/Example/')).toBe(true);
    expect(api.project.open).toHaveBeenCalledOnce();
    store.getState().handleEvent({type:'project:index',root:'not-this-project',state:'error',changed:false});
    expect(store.getState().indexStatus).toBe('checking');
    store.getState().handleEvent({type:'project:index',root:folder,state:'ready',changed:false});
    expect(store.getState().indexStatus).toBe('idle');
    expect(store.getState().info.indexPending).toBe(false);
    expect(api.project.info).not.toHaveBeenCalled();
  });
  it('keeps the last file and editor when closed inside the debounce interval',async()=>{
    const {store,ui,rememberPendingUi}=await setup();
    await store.getState().openProject(folder);
    store.getState().updateUiState({activeEditor:'animation',treeView:'gallery'});
    rememberPendingUi();
    store.setState({info:null});
    await store.getState().openProject(folder);
    expect(ui.getState().activeEditor).toBe('animation');
    expect(store.getState().info.config.uiState.treeView).toBe('gallery');
  });
  it('restores the original side when the reference file list has not arrived yet',async()=>{
    const {store,api,ui}=await setup();
    const info=session();
    Object.assign(info.config.uiState,{activePath:'assets/test/textures/block/reference.png',activeSource:'reference',fileView:'reference'});
    api.project.open.mockResolvedValue(info);
    await store.getState().openProject(folder);
    expect(ui.getState().activeEditor).toBe('reference');
    expect(ui.getState().fileView).toBe('reference');
    expect(store.getState().activePath).toBe(info.config.uiState.activePath);
  });
  it('does not replace a user selection or pending UI settings after merging a background result',async()=>{
    const {store,api,ui}=await setup();
    await store.getState().openProject(folder);
    const info=session();
    info.indexPending=false;
    info.files.push({path:'new.png',hash:'2'});
    api.project.info.mockResolvedValue(info);
    store.getState().updateUiState({treeView:'gallery'});
    await store.getState().refresh(true);
    expect(store.getState().activePath).toBe(path);
    expect(ui.getState().activeEditor).toBe('preview');
    expect(store.getState().info.files).toHaveLength(2);
    expect(store.getState().info.config.uiState.treeView).toBe('gallery');
  });
});
