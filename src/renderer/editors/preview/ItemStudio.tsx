import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  builtinPreviewModel, flattenModelChain, isModelAssetPath, modelPathFromRef, parseModelText, textureRefToPath,
  type DisplaySlot, type FlatModel, type Vec3,
} from '@shared/model/modelFormat';
import { api, errorMessage, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { notify } from '../../store/uiStore';
import { createThreeViewport, disposeObject, type ThreeViewport } from '../../three/viewport';
import { readTextFileContent, writeTextFileContent } from '../../utils/textFile';
import { useModelSession } from '../model/session';
import { collectTextureRefs, loadModelTexture } from '../model/sceneBuilder';
import { watchModelAnimations } from '../model/modelAnimation';
import { SLOT_NAMES, oppositeHand, isItemTexture, defaultItemModel, effectiveDisplay, modelForTexture, patchItemModel,
  type DisplayEdits, type Transform } from './itemDisplay';
import { applyDisplay, itemGeometry, presentation } from './itemStage';

interface Props {
  project:string; path:string; java:boolean; canvas:HTMLCanvasElement; tick:number; revision:number;
  assetPath?:string; matched?:string; paths?:Map<string,string>;
}
type Source = { path:string; original:string|null; model:FlatModel; incomplete:boolean };
const fields = {rotation:'旋转 °',translation:'位移',scale:'缩放'};
const axes = ['X','Y','Z'];

function validatedModelPath(path:string):boolean {
  if (path.split('/').some(s=>!s || s==='.' || s==='..')) return false;
  const start = path.indexOf('/assets/');
  return isModelAssetPath(start<0?path:path.slice(start+1));
}

async function readSource(file:string,texture:string,exists:boolean,paths?:Map<string,string>):Promise<Source> {
  const original = exists ? (await readTextFileContent(file)).text : null;
  const chain=[parseModelText(original ?? modelForTexture(texture))];
  const seen=new Set([file]);
  let incomplete=false;
  while (chain.at(-1)?.parent) {
    const ref=chain.at(-1)!.parent!;
    if (/^(minecraft:)?builtin\//.test(ref)) break;
    const key=modelPathFromRef(ref);
    const parent=paths?.get(key)??key;
    if (seen.has(parent)||chain.length>=32||!validatedModelPath(parent)) {incomplete=true;break;}
    seen.add(parent);
    try {
      const data=await api.project.readFile(parent).catch(()=>api.reference.readFile(key));
      chain.push(parseModelText(new TextDecoder().decode(toBytes(data))));
    } catch {
      const fallback=builtinPreviewModel(ref);
      if (fallback) chain.push(fallback);
      else incomplete=true;
      break;
    }
  }
  return {path:file,original,model:flattenModelChain(chain),incomplete};
}

function Coordinate({value,title,update}:{value:number;title:string;update:(v:number)=>void}) {
  const [draft,setDraft]=useState(String(value));
  useEffect(()=>setDraft(String(value)),[value]);
  return <input type="number" aria-label={title} title={title} step={title.startsWith('缩放') ? .05 : 1}
    value={draft} onChange={e=>{
      setDraft(e.target.value);
      if (Number.isFinite(e.target.valueAsNumber)) update(e.target.valueAsNumber);
    }}
    onBlur={()=>setDraft(String(value))}/>;
}

export function ItemStudio({project,path,java,canvas,tick,revision,assetPath,matched,paths}:Props) {
  const files=useProjectStore(s=>s.info?.files);
  const choices=useMemo(()=>java ? (files??[]).map(f=>f.path).filter(validatedModelPath)
    .sort((a,b)=>Number(b.includes('/models/item/'))-Number(a.includes('/models/item/'))||a.localeCompare(b)) : [],[files,java]);
  const guess=java ? defaultItemModel(path):undefined;
  const [selected,setSelected]=useState<string>();
  const [edits,setEdits]=useState<DisplayEdits>({});
  const [slot,setSlot]=useState<DisplaySlot>('gui');
  const [controls,setControls]=useState(false);
  const [dual,setDual]=useState(false);
  const [otherPath,setOtherPath]=useState('');
  const [extra,setExtra]=useState<{key:string;map:THREE.Texture|null}>();
  const otherHand=dual?oppositeHand(slot):undefined;
  const otherObject=useRef<THREE.Group|null>(null);
  const items=useMemo(()=>(files??[]).filter(f=>f.path!==path&&isItemTexture(f.path)),[files,path]);
  const other=otherHand&&items.find(f=>f.path===otherPath);
  const extraKey=other?JSON.stringify([project,other.path,other.hash]):'';
  const secondMap=extraKey&&extra?.key===extraKey?extra.map:undefined;
  useEffect(()=>{
    if(!other)return;
    let active=true;
    let map:THREE.Texture|null=null;
    void loadModelTexture('item/preview',other.path,false).then(next=>{
      if(!active){next?.dispose();return;}
      map=next;setExtra({key:extraKey,map});
    });
    return ()=>{active=false;map?.dispose();setExtra(undefined);};
  },[extraKey]);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [saving,setSaving]=useState(false);
  const [source,setSource]=useState<Source>();
  const [reload,setReload]=useState(0);
  const [loaded,setLoaded]=useState(new Map<string,THREE.Texture|null>());
  const [failed,setFailed]=useState('');
  const view=useRef<ThreeViewport|null>(null);
  const object=useRef<THREE.Group|null>(null);
  const host=useRef<HTMLDivElement>(null);
  const activeMap=useRef<THREE.CanvasTexture|null>(null);
  const dirty=Object.keys(edits).length>0;
  const file=selected ?? (guess&&choices.includes(guess) ? guess :
    matched&&choices.includes(matched) ? matched : guess??'');
  const exists = !!file && choices.includes(file);
  const current = source?.path===file ? source:undefined;
  const model=current?.model;
  const display=edits[slot]??effectiveDisplay({...model?.display,...edits},slot);
  const refs=useMemo(()=>model ? collectTextureRefs(model,model.textures)
    .filter(ref=>textureRefToPath(ref)!==assetPath):[],[model,assetPath]);
  const key=useMemo(()=>{
    const hashes=new Map(files?.map(f=>[f.path,f.hash]));
    return JSON.stringify(refs.map(ref=>{
      const p=textureRefToPath(ref)??'';
      const resolved=paths?.get(p)??p;
      return [ref,resolved,hashes.get(resolved),hashes.get(resolved+'.mcmeta')];
    }));
  },[refs,files,paths]);
  useEffect(()=>{
    let live=true;
    setError('');
    setLoading(!!file);
    setSource(undefined);
    if (file) {
      void readSource(file,path,exists,paths).then(result=>{if (live) setSource(result);})
        .catch(e=>{if (live) setError(errorMessage(e));})
        .finally(()=>{if (live) setLoading(false);});
    }
    return ()=>{live=false;};
  },[file,path,project,reload]);
  useEffect(()=>{
    let live=true;
    const maps=new Map<string,THREE.Texture|null>();
    void Promise.all(refs.map(async ref=>{
      const target=textureRefToPath(ref);
      if (!target) return;
      const tex=await loadModelTexture(ref,paths?.get(target),false);
      if (live) maps.set(ref,tex);
      else tex?.dispose();
    })).then(()=>{if (live) setLoaded(maps);});
    return ()=>{live=false;maps.forEach(tex=>tex?.dispose());};
  },[key,project]);

  useEffect(()=>{
    if (!host.current) return;
    let scene:ThreeViewport;
    try {scene=createThreeViewport(host.current,{background:'#112331'});}
    catch (e){setFailed(errorMessage(e));return;}
    view.current=scene;
    scene.renderer.domElement.style.removeProperty('width');
    scene.renderer.domElement.style.removeProperty('height');
    scene.controls.enableDamping=false;
    scene.controls.minDistance=.25;
    scene.controls.maxDistance=20;
    const map=new THREE.CanvasTexture(canvas);
    map.magFilter=map.minFilter=THREE.NearestFilter;
    map.colorSpace=THREE.SRGBColorSpace;
    map.generateMipmaps=false;
    activeMap.current=map;
    scene.resize();
    return ()=>{scene.dispose();map.dispose();view.current=null;activeMap.current=null;};
  },[canvas]);
  useEffect(()=>{
    const v=view.current;
    if (!v||!activeMap.current) return;
    const item=itemGeometry(model,loaded,assetPath,activeMap.current);
    object.current=item;
    const second=otherHand ? otherPath ?
      (secondMap ? itemGeometry(undefined,new Map(),undefined,secondMap) : undefined)
      : itemGeometry(model,loaded,assetPath,activeMap.current) : undefined;
    otherObject.current=second??null;
    const root=presentation(slot,item,second);
    v.scene.add(root);
    const stop=watchModelAnimations([...loaded.values(),secondMap??null],v.invalidate);
    v.invalidate();
    return ()=>{stop();disposeObject(root);object.current=null;otherObject.current=null;};
  },[slot,model,loaded,assetPath,canvas,otherHand,otherPath,secondMap]);
  useEffect(()=>{
    const v=view.current;
    if (!v) return;
    v.camera.position.set(slot==='ground'?1:0,slot==='ground'?1:0,otherHand?3.4:slot.startsWith('third')?2.94:2.36);
    v.controls.target.set(0,0,0);
    v.controls.update();v.invalidate();
  },[slot,canvas,otherHand]);
  useEffect(()=>{
    if (object.current) applyDisplay(object.current,slot,display);
    if (otherObject.current && otherHand) applyDisplay(otherObject.current,otherHand,
      effectiveDisplay(otherPath?{}:{...model?.display,...edits},otherHand));
    view.current?.invalidate();
  },[slot,model,edits,loaded,assetPath,canvas,otherHand,otherPath,secondMap]);
  useEffect(()=>{
    if (activeMap.current) activeMap.current.needsUpdate=true;
    view.current?.invalidate();
  },[canvas,tick,revision]);

  function changeModel(value:string){
    if (dirty&&!window.confirm('放弃未保存的展示参数并切换模型？')) return;
    setSelected(value);
    setEdits({});
  }
  function edit(field:keyof Transform,axis:number,value:number){
    if (!Number.isFinite(value)) return;
    const values:Vec3=[...display[field]];
    values[axis]=value;
    setSelected(file);
    setEdits({...edits,[slot]:{...display,[field]:values}});
  }
  async function save(){
    if (!current||!java||!file||!validatedModelPath(file)||saving) return;
    const state=useModelSession.getState();
    if (state.path===file && (state.dirty||state.loading||state.saving)) {
      notify('warning','请先在模型编辑器中保存当前模型。');
      return;
    }
    setSaving(true);
    try {
      const original=current.original;
      const text=patchItemModel(original??modelForTexture(path),edits);
      await writeTextFileContent(file,text,{projectPath:project,original});
      if (useProjectStore.getState().info?.filePath!==project) return;
      const session=useModelSession.getState();
      if (session.path===file&&!session.dirty&&!session.saving) session.reset();
      setSelected(file);
      setSource({...current,original:text,model:{...current.model,display:{...current.model.display,...edits}}});
      setEdits({});
      await useProjectStore.getState().refresh();
      if (useProjectStore.getState().info?.filePath===project) {
        await useProjectStore.getState().setProgress(file,'modified');
        notify('success',original===null?'已创建物品模型':'已写入展示参数',file);
      }
    } catch(e) {notify('error','模型保存失败，请检查并重读文件',errorMessage(e));}
    finally {setSaving(false);}
  }
  return <div className="lh-studio">
    <div className="lh-studio-tools">
      <select className="lh-ws-select" aria-label="物品视角" value={slot} onChange={e=>setSlot(e.target.value as DisplaySlot)}>
        {Object.entries(SLOT_NAMES).map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select>
      {oppositeHand(slot)&&<button type="button" className={'lh-btn sm'+(dual?' primary':'')}
        aria-pressed={dual} onClick={()=>setDual(!dual)}>双持</button>}
      {otherHand&&<select className="lh-ws-select" aria-label="副手贴图" title="仅供预览，不写入模型"
        value={otherPath} onChange={e=>setOtherPath(e.target.value)}>
        <option value="">副手 · 同一物品</option>
        {items.map(f=><option key={f.path} value={f.path}>{f.path}</option>)}
      </select>}
      {java && <select className="lh-ws-select" aria-label="展示参数目标模型" title={file||'仅贴图'} value={file}
        disabled={saving} onChange={e=>changeModel(e.target.value)}>
        <option value="">仅贴图</option>
        {guess&&!choices.includes(guess)&&<option value={guess}>新建 · {guess}</option>}
        {choices.map(p=><option key={p} value={p}>{p}</option>)}
      </select>}
      <button className="lh-btn sm" aria-expanded={controls} onClick={()=>setControls(!controls)}>
        {controls?'收起':'参数'}{dirty?' •':''}</button>
    </div>
    <div className="lh-item-main">
      <div className="lh-preview-three-grid" ref={host}/>
      {controls && <fieldset className="lh-item-controls" disabled={saving||loading}>
        <div>display <span>X　　Y　　Z</span></div>
        {(Object.keys(fields) as (keyof Transform)[]).map(k=>
          <label key={k}>{fields[k]}{axes.map((axis,i)=><Coordinate key={axis} title={fields[k]+' '+axis}
            value={display[k][i]} update={v=>edit(k,i,v)}/>)}</label>)}
        <div>
          <button className="lh-btn sm" onClick={()=>{const next={...edits};delete next[slot];setEdits(next);}}>还原本视角</button>
          {java && <button className="lh-btn sm" title="重新读取磁盘上的模型"
            onClick={()=>{if (!dirty||window.confirm('放弃未保存的展示参数并重读模型？')){setReload(n=>n+1);setEdits({});}}}>重读</button>}
        </div>
        {java && file && <button className="lh-btn sm primary" disabled={!current||!dirty}
          title={file} onClick={()=>void save()}>{saving?'正在保存…':current?.original===null?'创建模型并写入':'写入模型'}
          {dirty?' · '+Object.keys(edits).length+' 个视角':''}</button>}
        <small title={file}>{file||'选择 Java 模型后可保存参数。'}</small>
      </fieldset>}
    </div>
    <div className="lh-studio-foot">{failed || error || (loading ? '读取模型中…' :
      otherHand && otherPath && (!other||secondMap===null) ? '无法读取副手贴图，请重新选择' :
      otherHand ? '副手仅供预览' :
      current?.incomplete ? '父模型不完整，仅供预览' :
      [...loaded.values()].some(v=>!v) ? '部分引用贴图无法读取' :
      '拖动旋转 · 滚轮缩放')}
      <span>{dirty ? (file?'参数尚未写入':'临时参数') : model?.elements.length?'模型':'平面图层'}</span>
    </div>
  </div>;
}