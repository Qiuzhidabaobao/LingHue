import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { textureRefFromPath } from '@shared/model/textureBinding';
import { api, errorMessage, toBytes } from '../../api';
import { decodePng } from '../../utils/image';
import type { PreviewAssetIndex } from './previewModels';
import { findPreviewModels, type PreviewModelChoice } from './previewModelChoices';
import { blockKey, canonicalTexture, placementIssue, resolveSceneModel, sceneSource, usedTextureRefs } from './sceneModels';
import { attachMouseLook } from './mouseLook';
import { adjacentCell, sceneMeshes } from './sceneMeshes';
import { useProjectStore } from '../../store/projectStore';
import { createThreeViewport, disposeObject, type ThreeViewport } from '../../three/viewport';
import { loadModelTexture } from '../model/sceneBuilder';
import { watchModelAnimations } from '../model/modelAnimation';
import { CURRENT, PRESETS, SCENE_LIMIT, SCENE_RADIUS, SWATCHES, appearanceKey, editCells, isValidCell, parseScene, scenePreset,
  type Cell, type CellAction, type LightMode, type Preset, type ScenePlan } from './scenePlan';

const LIGHTS = {
  day: ['白天','#90b8cf','#fff2d8',2.05,1.5,[8,13,6]],
  dusk: ['黄昏','#935f60','#ffb16b',2.4,0.92,[-10,4,5]],
  night: ['夜晚','#101934','#779fff',1.2,0.55,[4,8,-6]],
} as const;
const PIN = '@pin';
const ACTIONS = { add:'放置', paint:'换材质', delete:'移除', walk:'漫游' };
type Tool = keyof typeof ACTIONS;
const FIELDS = ['w','a','s','d','q','e'];

function pointCamera(view:ThreeViewport, plan: ScenePlan, walk: boolean) {
  const { camera, controls } = view;
  controls.enabled = !walk;
  controls.minDistance = walk ? .03 : 1.2;
  controls.maxDistance = 85;
  if (walk) {
    const height = plan.preset==='empty' ? 1.6 : 2.6;
    const focus = plan.cells.find(cell=>cell.material===CURRENT);
    camera.position.set(0,height,plan.preset==='village'||plan.preset==='cabin' ? 8 : plan.preset==='forest' ? 5 : 4);
    const look = focus ? new THREE.Vector3(focus.x,focus.y+.35,focus.z).sub(camera.position) : new THREE.Vector3(0,0,-1);
    if (look.lengthSq()<.01) look.set(0,0,-1);
    controls.target.copy(camera.position).add(look.normalize());
  } else {
    const b = new THREE.Box3();
    for (const cell of plan.cells) b.expandByPoint(new THREE.Vector3(cell.x,cell.y+.5,cell.z));
    const size = b.getSize(new THREE.Vector3());
    const distance = Math.max(5,size.x,size.y,size.z) * 1.15;
    controls.target.copy(b.getCenter(new THREE.Vector3()));
    camera.position.set(.52,.68,1.15).multiplyScalar(distance).add(controls.target);
  }
  controls.update();
  view.invalidate();
}

/** Raycasting covers whole quads. Let users click through alpha-cut holes in the current animation frame. */
function visibleHit(hit:THREE.Intersection):boolean {
  const material=(hit.object as THREE.Mesh<THREE.BufferGeometry,THREE.MeshLambertMaterial>).material;
  if (!hit.uv || !material?.map || !material.alphaTest) return true;
  const map=material.map;
  const image=map.image as HTMLCanvasElement;
  const ctx=image?.getContext?.('2d');
  if (!ctx?.getImageData || !image.width || !image.height) return true;
  const uv=map.transformUv(hit.uv.clone());
  const x=THREE.MathUtils.clamp(Math.floor(uv.x*image.width),0,image.width-1);
  const y=THREE.MathUtils.clamp(Math.floor(uv.y*image.height),0,image.height-1);
  try { return ctx.getImageData(x,y,1,1).data[3]/255*material.opacity>=material.alphaTest; }
  catch { return true; }
}

function readPlan(key:string): ScenePlan {
  try { return parseScene(localStorage.getItem(key)) ?? scenePreset('wall'); }
  catch { return scenePreset('wall'); }
}

type Request = { file: string; ref: string; key: string; reference: boolean };

export async function loadSceneTexture({ file,ref,reference }: Omit<Request,'key'>) {
  const javaRef = textureRefFromPath(file);
  if (!reference || javaRef) return loadModelTexture(javaRef ?? ref,file,false);
  // Bedrock reference files live under textures/blocks; Java ref conversion cannot address them.
  try {
    const image=await decodePng(toBytes(await api.reference.readFile(file)));
    const canvas=document.createElement('canvas');
    canvas.width=image.width; canvas.height=image.height;
    const ctx=canvas.getContext('2d');
    ctx?.drawImage(image,0,0);
    image.close();
    if (!ctx) return null;
    const texture=new THREE.CanvasTexture(canvas);
    texture.colorSpace=THREE.SRGBColorSpace;
    texture.magFilter=texture.minFilter=THREE.NearestFilter;
    texture.generateMipmaps=false;
    return texture;
  } catch { return null; }
}

export function SceneStudio({ project, path, canvas, tick, revision, index, assetPath, selectedModel }:{
  project:string; path:string; canvas:HTMLCanvasElement; tick:number; revision:number;
  index?:PreviewAssetIndex; assetPath?:string; selectedModel?:PreviewModelChoice;
}) {
  const storageKey = 'LingHue.scene.v1.' + project;
  const files = useProjectStore(s=>s.info?.files);
  const referenceFiles = useProjectStore(s=>s.referenceFiles);
  const referenceVersion = useProjectStore(s=>s.info?.reference?.importedAt);
  const [plan, setPlan] = useState(()=>readPlan(storageKey));
  const undo = useRef<ScenePlan[]>([]);
  const redo = useRef<ScenePlan[]>([]);
  const [tool, setTool] = useState<Tool>('add');
  const [material, setMaterial] = useState(PIN);
  const [pickedId, setPickedId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ThreeViewport | null>(null);
  const live = useRef<THREE.CanvasTexture | null>(null);
  const assembly = useRef<THREE.Group | null>(null);
  const start = useRef<{x:number;y:number;id:number;button:number;speed:number}|null>(null);
  const walk = tool==='walk';
  const mouseCleanup = useRef<(()=>void) | null>(null);
  const restore = useRef<{position:THREE.Vector3;target:THREE.Vector3;tool:Tool;preset:Preset}|null>(null);
  const pendingPick = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPick = useRef<{plan:ScenePlan;undo:ScenePlan[];redo:ScenePlan[];time:number}|null>(null);
  function cancelPick() {
    if (pendingPick.current!==null) clearTimeout(pendingPick.current);
    pendingPick.current=null;
  }
  function beginWalk() {
    const scene=view.current, el=host.current;
    if (!scene || !el || walk) return;
    cancelPick();
    setNotice('');
    restore.current={position:scene.camera.position.clone(),target:scene.controls.target.clone(),tool,preset:plan.preset};
    scene.controls.enabled=false;
    setTool('walk');
    mouseCleanup.current=attachMouseLook(el,(dx,dy)=>{
      const angle=new THREE.Euler().setFromQuaternion(scene.camera.quaternion,'YXZ');
      angle.y-=dx*.0035;
      angle.x=THREE.MathUtils.clamp(angle.x-dy*.0035,-1.51,1.51);
      scene.controls.target.set(0,0,-1).applyEuler(angle).add(scene.camera.position);
      scene.controls.update();
      scene.invalidate();
    },()=>setTool(restore.current?.tool ?? 'add'));
  }
  useEffect(()=>()=>{ cancelPick(); mouseCleanup.current?.(); },[]);
  useEffect(()=>()=>cancelPick(),[tool,plan,material,path]);
  const projectTextures = useMemo(()=>new Map(files?.filter(f=>/\.png$/i.test(f.path)).map(f=>[f.path, f.hash])),[files]);
  const sceneIndex = useMemo<PreviewAssetIndex>(()=>index ?? {
    models:new Map(),states:new Map(),
    paths:new Map([...projectTextures.keys()].map(file=>[canonicalTexture(file),file])),
    assets:new Set(referenceFiles.filter(f=>/\.png$/i.test(f.path)).map(f=>f.path)),
  },[index,projectTextures,referenceFiles]);
  const fixedChoices = useMemo(()=>material===PIN || !material || blockKey(material)
    ? [] : findPreviewModels(sceneIndex,canonicalTexture(material)),[material,sceneIndex]);
  const fixedChoice = fixedChoices.find(choice=>choice.id===pickedId) ?? fixedChoices[0];
  const materialOptions = useMemo(()=>{
    const reference = [...(sceneIndex.assets ?? [])].filter(file=>
      /(?:^|\/)textures\/blocks?\/.+\.png$/i.test(file) && !sceneIndex.paths.has(file));
    return <>
      <option value={PIN}>固定当前模型</option>
      <option value="">跟随当前贴图</option>
      <optgroup label="场景方块">{Object.entries(SWATCHES).map(([id,[label]])=><option key={id} value={id}>{label}</option>)}</optgroup>
      <optgroup label="固定项目贴图">{[...projectTextures.keys()].map(file=><option key={file} value={file}>{file}</option>)}</optgroup>
      {!!reference.length && <optgroup label="参考包方块">{reference.map(file=><option key={file} value={file}>{file}</option>)}</optgroup>}
    </>;
  },[sceneIndex,projectTextures]);
  const namesKey = useMemo(()=>JSON.stringify([...new Set(plan.cells.map(appearanceKey))].sort()),[plan.cells]);
  const { placements, requests, absent } = useMemo(()=>{
    const names:string[] = JSON.parse(namesKey);
    const active = assetPath ?? canonicalTexture(path);
    const placements = new Map<string,{choice:PreviewModelChoice; sources:Map<string,string>}>();
    const requests = new Map<string,Request>();
    const absent = new Set<string>();
    const hashes = new Map(files?.map(f=>[f.path,f.hash]));
    const references = new Map(referenceFiles.map(f=>[f.path,f.hash]));
    for (const batch of names) {
      const [name,modelId]:[string,string?]=JSON.parse(batch);
      const material = name || path;
      const choice = resolveSceneModel(material,sceneIndex,name===CURRENT ? selectedModel : undefined,modelId);
      const sources = new Map<string,string>();
      placements.set(batch,{choice,sources});
      for (const ref of usedTextureRefs(choice)) {
        const source = sceneSource(ref,material);
        if (!source) continue;
        // An explicit fixed texture can come from another overlay of the same base asset.
        const explicit = !!name && source===canonicalTexture(name) && projectTextures.has(name);
        if (source===active && (!explicit || name===path)) { sources.set(ref,CURRENT); continue; }
        const file = explicit ? name : sceneIndex.paths.get(source) ?? source;
        const reference = !projectTextures.has(file);
        if (reference && !sceneIndex.assets?.has(source) && !references.has(file)) {
          if (!blockKey(name) || !choice.id.startsWith('shape:')) absent.add(file);
          continue;
        }
        const key = JSON.stringify([file,reference ? [referenceVersion,references.get(file)] : hashes.get(file),hashes.get(file+'.mcmeta')]);
        sources.set(ref,key);
        requests.set(key,{file,key,reference,ref});
      }
    }
    return {placements,requests,absent};
  },[namesKey,path,assetPath,sceneIndex,selectedModel,files,referenceFiles,referenceVersion,projectTextures]);
  const cache = useRef(new Map<string,THREE.Texture>());
  const [loadedMaps, setLoadedMaps] = useState(new Map<string, THREE.Texture>());
  useEffect(()=>{
    try { localStorage.setItem(storageKey,JSON.stringify(plan)); setUnsaved(false); }
    catch { setUnsaved(true); }
  },[plan,storageKey]);
  function replace(next: ScenePlan) {
    undo.current = [...undo.current.slice(-39),plan];
    redo.current.length=0;
    setPlan(next);
    setNotice('');
  }
  function step(forward:boolean) {
    const previous = (forward?redo:undo).current.pop();
    if (!previous) return;
    (forward?undo:redo).current.push(plan);
    setPlan(previous);
    setNotice('');
  }
  function apply(point: Cell, action: CellAction) {
    if (!isValidCell(point)) { setNotice('超出 31 × 31 × 16 范围'); return; }
    if (action==='add' && plan.cells.length>=SCENE_LIMIT) { setNotice('场景已满，请先移除方块'); return; }
    // Pin the chosen state for manual placements. Only designated live slots change with the open PNG.
    const selected = material===PIN ? selectedModel : fixedChoice;
    if (action!=='delete') {
      const choice = resolveSceneModel(material===PIN || !material ? path : material,sceneIndex,
        material===CURRENT ? selectedModel : selected);
      const issue = placementIssue(point,choice,plan.cells,cell=>placements.get(appearanceKey(cell))?.choice,action==='paint');
      if (issue) {
        setNotice(issue==='bounds' ? '模型超出场景边界' : '目标格已被占用，请先移除原方块');
        return;
      }
    }
    const cells = editCells(plan.cells, point, action, material===PIN ? path : material, selected?.id);
    if (cells!==plan.cells) replace({...plan,cells});
  }

  useEffect(()=>{
    if (!host.current) return;
    let scene: ThreeViewport;
    try { scene = createThreeViewport(host.current); }
    catch (e) { setError(errorMessage(e)); return; }
    scene.controls.enableDamping=false;
    scene.renderer.domElement.style.removeProperty('width');
    scene.renderer.domElement.style.removeProperty('height');
    scene.camera.near=.025;
    scene.camera.updateProjectionMatrix();
    view.current = scene;
    const size = SCENE_RADIUS*2+1;
    scene.scene.add(new THREE.GridHelper(size,size,0x324961,0x40546a));
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace=THREE.SRGBColorSpace;
    map.magFilter=map.minFilter=THREE.NearestFilter;
    map.generateMipmaps=false;
    live.current=map;
    scene.resize();
    setReady(true);
    return ()=>{
      scene.dispose();
      map.dispose();
      assembly.current=null;
      live.current=null;
      view.current=null;
    };
  },[canvas]);
  useEffect(()=>{
    if (live.current) live.current.needsUpdate=true;
    view.current?.invalidate();
  },[tick,revision]);
  useEffect(()=>{
    const maps=cache.current;
    let current=true;
    for (const [key,map] of maps) if (!requests.has(key)) { map.dispose(); maps.delete(key); }
    const missing=new Set(absent);
    const pending=[...requests.values()].filter(request=>!maps.has(request.key));
    let next=0;
    async function worker() {
      while (current && next<pending.length) {
        const request=pending[next++];
        const texture=await loadSceneTexture(request);
        if (!current) { texture?.dispose(); return; }
        if (texture) maps.set(request.key,texture);
        else missing.add(request.file);
      }
    }
    void Promise.all(Array.from({length:Math.min(4,pending.length)},worker)).then(()=>{
      if (!current) return;
      setLoadedMaps(new Map(maps));
      setMissing([...missing]);
    });
    return ()=>{current=false;};
  },[requests,absent,project]);
  useEffect(()=>()=>{
    cache.current.forEach(map=>map.dispose());
    cache.current.clear();
  },[project]);
  useEffect(()=>{
    const v = view.current;
    if (!v) return;
    const [,sky,sun,strength,ambient,pos] = LIGHTS[plan.light];
    v.scene.background = new THREE.Color(sky);
    const [key,fill] = v.scene.children.filter(c=> c instanceof THREE.DirectionalLight);
    key.color.set(sun);
    key.intensity=strength;
    key.position.set(pos[0],pos[1],pos[2]);
    fill.intensity=ambient*.27;
    const hemi = v.scene.children.find(c=>c instanceof THREE.HemisphereLight)!;
    hemi.color.set(plan.light==='day'?'#ffffff':plan.light==='dusk'?'#f4d4c3':'#acbff0');
    hemi.intensity=ambient;
    v.invalidate();
  },[plan.light,ready,canvas]);
  useEffect(()=>{
    const v = view.current;
    if (!v || !live.current) return;
    const batch = new THREE.Group();
    const perMaterial = new Map<string,Cell[]>();
    for (const cell of plan.cells) {
      const key=appearanceKey(cell);
      if (!perMaterial.has(key)) perMaterial.set(key,[]);
      perMaterial.get(key)!.push(cell);
    }
    for (const [name,cells] of perMaterial) {
      const placement=placements.get(name);
      if (!placement) continue;
      for (const mesh of sceneMeshes(placement.choice,cells,ref=>{
        const source=placement.sources.get(ref);
        return source===CURRENT ? live.current : source ? loadedMaps.get(source) ?? null : null;
      })) batch.add(mesh);
    }
    assembly.current=batch;
    v.scene.add(batch);
    v.invalidate();
    const stop = watchModelAnimations(loadedMaps.values(),v.invalidate);
    return ()=>{
      stop();
      batch.children.forEach(mesh=>(mesh as THREE.InstancedMesh).dispose());
      disposeObject(batch);
    };
  },[ready,canvas,placements,plan.cells,loadedMaps]);
  useEffect(()=>{
    const scene=view.current;
    if (!scene) return;
    if (!walk && restore.current?.preset===plan.preset) {
      scene.controls.enabled=true;
      scene.controls.minDistance=1.2;
      scene.camera.position.copy(restore.current.position);
      scene.controls.target.copy(restore.current.target);
      scene.controls.update();
      scene.invalidate();
    } else pointCamera(scene,plan,walk);
    if (!walk) {
      mouseCleanup.current?.();
      mouseCleanup.current=null;
      restore.current=null;
    }
    start.current=null;
  },[ready,walk,plan.preset,canvas]);

  useEffect(()=>{
    const v=view.current, el=host.current;
    if (!v || !el || !walk) return;
    const held = new Set<string>();
    let frame=0;
    let last=performance.now();
    const advance = (now:number)=>{
      frame=0;
      if (!held.size || !el.offsetWidth || el!==document.activeElement) { held.clear();return; }
      const dt=Math.min((now-last)/1000,.075);
      last=now;
      const forward = v.camera.getWorldDirection(new THREE.Vector3());
      forward.y=0;
      forward.normalize();
      const down = (k:string)=>Number(held.has(k));
      const delta = new THREE.Vector3(-forward.z,0,forward.x).multiplyScalar(down('d')-down('a'));
      delta.addScaledVector(forward,down('w')-down('s'));
      delta.y=down('e')-down('q');
      delta.normalize().multiplyScalar(4*dt);
      v.camera.position.add(delta);
      v.controls.target.add(delta);
      v.invalidate();
      frame=requestAnimationFrame(advance);
    };
    const press=(e:KeyboardEvent)=>{
      if (e.altKey||e.ctrlKey||e.metaKey) return;
      const key = e.key.toLowerCase();
      if (!FIELDS.includes(key)) return;
      e.stopPropagation();
      e.preventDefault();
      held.add(key);
      if (!frame) {last=performance.now();frame=requestAnimationFrame(advance);}
    };
    const release=(e:KeyboardEvent)=>held.delete(e.key.toLowerCase());
    const clear=()=>held.clear();
    el.addEventListener('keydown',press);
    el.addEventListener('keyup',release);
    el.addEventListener('blur',clear);
    window.addEventListener('blur',clear);
    return ()=>{
      cancelAnimationFrame(frame);
      el.removeEventListener('keydown',press);
      el.removeEventListener('keyup',release);
      el.removeEventListener('blur',clear);
      window.removeEventListener('blur',clear);
    };
  },[walk,ready,canvas]);

  function pick(event: React.PointerEvent<HTMLDivElement>) {
    const v=view.current;
    const down=start.current;
    start.current=null;
    if (!v || !assembly.current || !down || walk || down.id!==event.pointerId || down.speed>4) return;
    const {width,height,left,top} = event.currentTarget.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((event.clientX-left)*2/width-1,1-(event.clientY-top)*2/height),v.camera);
    const hit = ray.intersectObjects(assembly.current.children,false).find(visibleHit);
    const action = down.button===2 ? 'delete' : tool;
    const commit=(point:Cell,op:CellAction)=>{
      cancelPick();
      if (down.button===2) { lastPick.current=null; apply(point,op); return; }
      // A dblclick follows both pointerup events. Hold the edit until that gesture is distinguishable.
      const time=performance.now();
      pendingPick.current=setTimeout(()=>{
        pendingPick.current=null;
        lastPick.current={plan,undo:undo.current.slice(),redo:redo.current.slice(),time};
        apply(point,op);
      },300);
    };
    if (hit?.face && hit.instanceId!==undefined) {
      const cell: Cell = hit.object.userData.cells[hit.instanceId];
      if (event.altKey) {setMaterial(cell.material);setPickedId(cell.model ?? '');setTool('paint');return;}
      if (action!=='add') { commit(cell,action);return; }
      commit(adjacentCell(cell,hit.face.normal,hit.object.userData.offset),'add');
    } else if (action==='add') {
      const point = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0)),new THREE.Vector3());
      if (point) commit({x:Math.round(point.x),y:0,z:Math.round(point.z),material},'add');
    }
  }
  return <div className="lh-studio">
    <div className="lh-studio-tools">
      <select aria-label="载入场景预设" className="lh-ws-select" value="" onChange={e=>{
        const preset=e.target.value as Preset;
        if (!Object.hasOwn(PRESETS,preset)) return;
        replace(scenePreset(preset));
        setTool('add');
        if (view.current) pointCamera(view.current,scenePreset(preset),false);
      }}>
        <option disabled value="">预设 · {PRESETS[plan.preset]}</option>
        {Object.entries(PRESETS).map(([key,name])=><option key={key} value={key}>{name}</option>)}
      </select>
      <select className="lh-ws-select" aria-label="场景光照" value={plan.light} onChange={e=>replace({...plan,light:e.target.value as LightMode})}>
        {Object.entries(LIGHTS).map(([id,[label]])=><option key={id} value={id}>{label}</option>)}
      </select>
      <div className="lh-seg">{Object.entries(ACTIONS).map(([id,label])=>
        <button key={id} type="button" aria-pressed={tool===id} className={tool===id?'active':''}
          onClick={()=>id==='walk' ? beginWalk() : setTool(id as Tool)}>{label}</button>)}</div>
      <select className="lh-ws-select" aria-label="放置材质" title={material===PIN?'固定当前贴图和模型':material||'跟随当前贴图和模型'} value={material}
        disabled={walk} onChange={e=>{setMaterial(e.target.value); setPickedId('');}}>
        {materialOptions}
      </select>
      {fixedChoices.length>1 && <select className="lh-ws-select" aria-label="固定方块状态" disabled={walk}
        value={fixedChoice?.id} title={fixedChoice?.label} onChange={e=>setPickedId(e.target.value)}>
        {fixedChoices.map(choice=><option key={choice.id} value={choice.id}>{choice.label}</option>)}
      </select>}
      <button className="lh-btn sm" disabled={!undo.current.length} onClick={()=>step(false)}>撤销</button>
      <button className="lh-btn sm" disabled={!redo.current.length} onClick={()=>step(true)}>重做</button>
      <button className="lh-btn sm" onClick={()=>{if (view.current) pointCamera(view.current,plan,walk);host.current?.focus();}}>复位</button>
    </div>
    <div tabIndex={0} className="lh-preview-three-grid lh-studio-view" ref={host} aria-label="自建场景视口"
      onContextMenu={e=>e.preventDefault()}
      onClick={event=>{ if (event.detail===1) lastPick.current=null; }}
      onDoubleClick={event=>{
        if (walk || event.button!==0) return;
        event.preventDefault();
        // Respect slow system double-click intervals even if the first delayed edit already ran.
        const recent=lastPick.current;
        if (recent && performance.now()-recent.time<800 && undo.current.at(-1)===recent.plan) {
          setPlan(recent.plan);
          undo.current=recent.undo;
          redo.current=recent.redo;
        }
        lastPick.current=null;
        beginWalk();
      }}
      onPointerDown={e=>{
        if (!e.isPrimary || (e.button!==0 && e.button!==2)) return;
        if (walk) return;
        e.currentTarget.focus({preventScroll:true});
        start.current={x:e.clientX,y:e.clientY,id:e.pointerId,button:e.button,speed:0};
      }}
      onPointerMove={e=>{
        const drag=start.current, v=view.current;
        if (!drag || drag.id!==e.pointerId || !v) return;
        const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
        drag.speed=Math.max(drag.speed,Math.hypot(dx,dy));
      }}
      onPointerUp={pick} onPointerCancel={()=>{start.current=null;}}
      onKeyDown={e=>{
        if ((e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase())) {
          e.preventDefault(); e.stopPropagation();step(e.shiftKey||e.key.toLowerCase()==='y');
        }
      }}
    />
    <div className="lh-studio-foot">
      {error || (unsaved?'本机存储不可用，场景未保存':notice) ||
        (walk?'鼠标转向 · WASD 移动 · Q/E 升降 · Esc 退出':'双击漫游 · 拖动旋转 · 右键移除 · Alt 取材质')}
      {!!missing.length && <strong title={missing.join('\n')}>缺失 {missing.length} 张贴图</strong>}
      <span>{plan.cells.length} 块{unsaved?'':' · 本机保存'}</span>
    </div>
  </div>;
}