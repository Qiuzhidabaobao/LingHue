import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HUD_PATH, isScreenPath } from '@shared/bedrock/uiPath';
import { api, errorMessage, toBytes } from '../../api';
import { encodePng } from '../../utils/image';
import { fingerprint } from '../texture/core/sources';
import { useProjectStore } from '../../store/projectStore';
import { notify, useUiStore } from '../../store/uiStore';
import { readTextFileContent, writeTextFileContent } from '../../utils/textFile';
import { Canvas } from './Canvas';
import { Originals, useCommon } from './Originals';
import { presets, samples, screenName, shortName } from './library';
import { designs, title, viewBoxes } from './overview';
import { useUiPaint } from './paintSession';
import { Simulation } from './Simulation';
import { Caption, Properties, texturePath } from './Properties';
import { add, change, newHud, patch, screens, transform, type ElementBox, type Fields, type Pair } from './layout';
import './designer.css';

import { devices, isolateTexture, screenFrame } from './uiChecks';
import { ScreenReview, TextureScope } from './UiReview';
const failed = new Map<string,string>();
let lastView: {project:string; path:string; group:number; selected:string; device:number}|undefined;

export default function BedrockDesigner({sidebar}:{sidebar:HTMLDivElement|null}) {
  const info = useProjectStore(s=>s.info)!;
  const project = info.filePath;
  const active = useProjectStore(s=>s.activePath);
  const setPath = useProjectStore(s=>s.setActivePath);
  const editor = useUiStore(s=>s.openEditor);
  const files = useMemo(()=>info.files.map(f=>f.path).filter(isScreenPath),[info.files]);
  const images = useMemo(()=>new Map(info.files.filter(f=>/^textures\/.+\.png$/i.test(f.path)).map(f=>[f.path,f.hash])),[info.files]);
  const remembered = lastView?.project===project && files.includes(lastView.path) ? lastView : null;
  const path = active && files.includes(active) ? active : remembered?.path ?? (files.includes(HUD_PATH)?HUD_PATH:files[0]);
  const [creating,setCreating] = useState(false);
  const [library,showLibrary]=useState(false);
  async function open(file:string,group:number,text?:string) {
    try {
      if(text!==undefined){
        await writeTextFileContent(file,text,{projectPath:project,original:null});
        if(useProjectStore.getState().info?.filePath!==project)return;
        await useProjectStore.getState().refresh();
      }
      if(useProjectStore.getState().info?.filePath!==project||useUiStore.getState().activeEditor!=='bedrock-ui')return;
      if(file!==path)lastView={project,path:file,group,selected:'',device:0};
      setPath(file);
      showLibrary(false);
    }catch(e){notify('error','添加失败，未覆盖已有文件',errorMessage(e));}
  }
  const chooser=<><button onClick={()=>showLibrary(true)}>选择原版界面</button>
    {library&&<Originals {...{files,images,open}} close={()=>showLibrary(false)}/>}</>;
  const create = async()=>{
    setCreating(true);
    try {
      await writeTextFileContent(HUD_PATH,newHud(),{projectPath:project,original:null});
      if(useProjectStore.getState().info?.filePath!==project)return;
      await useProjectStore.getState().refresh();
      if(useProjectStore.getState().info?.filePath===project && useUiStore.getState().activeEditor==='bedrock-ui')setPath(HUD_PATH);
    }catch(e){notify('error','新建 HUD 失败，未覆盖已有文件',errorMessage(e));}
    finally{setCreating(false);}
  };
  useEffect(()=>{
    if(path && active!==path)setPath(path);
  },[path,active,setPath]);
  const createButton = <button className="primary" disabled={creating} onClick={()=>void create()}>＋ 新建 HUD</button>;
  if(!path)return <div className="bu bu-start">
    <div className="bu-sample"><div>我的世界</div><span>＋</span><i/></div>
    <h2>基岩版界面</h2>
    <div className="bu-actions">{chooser}{createButton}</div>
    <small>新建 HUD 会保留原有界面。</small>
    {sidebar && createPortal(<div className="bu bu-intro"><h3>界面设计</h3>
      <p>从文件树打开已有的 ui/*.json。</p>
      <p>动态内容和内置控件仅供参考。</p></div>,sidebar)}
  </div>;
  return <div className="bu bu-page">
    <div className="bu-bar">
      <select aria-label="界面文件" value={path} onChange={e=>setPath(e.target.value)}>
        {files.map(file=><option key={file} value={file}>{screenName(file)} · {file}</option>)}
      </select>
      {chooser}
      {!files.some(f=>f.toLowerCase()===HUD_PATH) && createButton}
      <button onClick={()=>editor('text')}>查看文本</button>
    </div>
    <Document key={JSON.stringify([project,path])} {...{path,project,images,sidebar}}/>
  </div>;
}

interface Props {
  path:string; project:string; images:Map<string,string>; sidebar:HTMLDivElement|null;
}
function Document({path,project,images,sidebar}:Props) {
  const id=JSON.stringify([project,path]);
  const [code,setCode]=useState('');
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [reload,setReload]=useState(0);
  const [busy,setBusy]=useState(0);
  const initial=lastView?.project===project && lastView.path===path ? lastView:null;
  const [group,setGroup]=useState(initial?.group??0);
  const [selected,select]=useState(initial?.selected??'');
  const [device,setDevice]=useState(initial?.device??0);
  const [grid,setGrid]=useState(false);
  const [scene,setScene]=useState(true);
  const [preview,setPreview]=useState(false);
  const [values,setValues]=useState<Record<string,string>>({});
  const projectFiles=useProjectStore(s=>s.info?.files);
  const hudPatch=path===HUD_PATH&&code.includes('"modifications"');
  const shared=useCommon(hudPatch||/@(common|common_buttons)\.|"\$\w+_color"/.test(code),projectFiles?.map(f=>f.path),hudPatch);
  const [painting,setPainting]=useState(false);
  const [review,setReview]=useState(false);
  const [choice,setChoice]=useState<ElementBox>();
  const uiFiles=useMemo(()=>projectFiles?.map(f=>f.path)??[],[projectFiles]);
  const [zoom,setZoom]=useState(1);
  const [texture,setTexture]=useState('');
  const history=useRef<{past:string[];future:string[]}>({past:[],future:[]});
  const latest=useRef('');
  const generation=useRef(0);
  const ui=useUiStore(s=>s.openEditor);
  const parsed = useMemo(()=>{
    try{return {groups:designs(code,path,shared),problem:''};}
    catch(e){return {groups:[],problem:errorMessage(e)};}
  },[code,path,shared]);
  const sheet=parsed.groups[group]??parsed.groups[0];
  const viewport=useMemo(()=>screenFrame(sheet,device),[sheet,device]);
  const boxes=useMemo(()=>sheet ? viewBoxes(sheet,viewport) : [],[sheet,viewport]);
  const box=boxes.find(b=>b.key===selected);
  const paths=useMemo(()=>[...images.keys()].sort((a,b)=>Number(b.startsWith('textures/ui/'))-Number(a.startsWith('textures/ui/'))),[images]);
  const chosen=images.has(texture)?texture:paths[0];
  const special=boxes.filter(b=>b.inherited||b.locked||Array.isArray(b.fields.bindings)).length;
  const missing=boxes.filter(b=>b.kind==='image'&&!images.has(texturePath(b))&&!texturePath(b).startsWith('textures/ui/')).length;
  const container=box&&!box.virtual&&['panel','stack_panel','input_panel'].includes(box.kind)
    &&(!box.inherited||Array.isArray(box.raw.controls)) ? box:null;
  const canAdd=!!sheet && (sheet.path.length>0||!!container);
  const currentTitle=sheet?.scene?.title??(sheet?shortName(sheet.name):'');
  useEffect(()=>{
    lastView={project,path,group,selected,device};
  },[project,path,group,selected,device]);
  useEffect(()=>{
    let current=true;
    setLoading(true);
    void readTextFileContent(path).then(file=>{
      if(!current)return;
      if(file.binary)throw Error('该文件不是 UTF-8 文本。');
      const draft=failed.get(id);
      setError(draft?'保存失败，请先复制草稿再重读。':'');
      setCode(latest.current=draft??file.text);
      history.current={past:[],future:[]};
    }).catch(e=>{if(current)setError(errorMessage(e));}).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[id,path,reload]);

  // Every completed gesture is a single undo step and a guarded, queued write.
  function commit(next:string,mode:'new'|'undo'|'redo'='new') {
    const old=latest.current;
    if(error||next===old||painting&&choice)return;
    screens(next);
    const {past,future}=history.current;
    if(mode==='new'){past.push(old);future.length=0;}
    else if(mode==='undo'){past.pop();future.push(old);}
    else{future.pop();past.push(old);}
    if(past.length>60)past.shift();
    const serial=++generation.current;
    latest.current=next;
    setCode(next);setBusy(n=>n+1);
    return writeTextFileContent(path,next,{projectPath:project,original:old}).then(()=>{
      if(serial===generation.current && useProjectStore.getState().info?.filePath===project) {
        void useProjectStore.getState().refresh();
      }
      return true;
    }).catch(e=>{
      failed.set(id,latest.current);
      setError(errorMessage(e));
      notify('error','保存失败，草稿仅临时保留',errorMessage(e));
      return false;
    }).finally(()=>setBusy(n=>n-1));
  }
  function act(fn:()=>void){try{fn();}catch(e){notify('warning','修改未应用',errorMessage(e));}}
  function edit(item:ElementBox,values:Fields){
    act(()=>commit(patch(latest.current,item,values)));
  }
  function insert(kind:string,file?:string,at?:Pair){
    if(!sheet)return;
    act(()=>{
      const next=add(latest.current,sheet,at?null:container,kind,file,at);
      commit(next.text);
      const added=viewBoxes(designs(next.text,path,shared)[parsed.groups.indexOf(sheet)],viewport)
        .find(b=>JSON.stringify(b.path)===next.key);
      select(added?.key??next.key);
    });
  }
  function requestPaint(item:ElementBox) {
    if(painting||busy||error)return;
    const texture=texturePath(item);
    if (!images.has(texture)&&!/^textures\/ui\/(?:[\w-]+\/)*[\w.-]+\.png$/.test(texture)) {
      notify('warning','当前图片不可绘制','已保留动态绑定，请选择静态贴图。');
      return;
    }
    setChoice(item);
  }
  async function paint(item?:ElementBox,copy?:string){
    if(painting||!sheet||busy||error)return;
    let texture=item?texturePath(item):'';
    const current=()=>useProjectStore.getState().info?.filePath===project&&useProjectStore.getState().activePath===path
      &&useUiStore.getState().activeEditor==='bedrock-ui';
    setPainting(true);
    try{
      let newImage=false;
      if(!item){
        let i=1;
        while(images.has('textures/ui/linghue_'+i+'.png'))i++;
        texture='textures/ui/linghue_'+i+'.png';
        const blank=document.createElement('canvas');
        blank.width=blank.height=32;
        const data=await encodePng(blank);
        if(!current())return;
        await api.project.writeFile(texture,data,{projectPath:project,original:null});
        newImage=true;
      }else if(copy){
        if (latest.current!==code) throw Error('界面已更新，请重选控件。');
        const next=isolateTexture(code,item,copy);
        const bytes=images.has(texture) ? toBytes(await api.project.readFile(texture))
          : toBytes((await api.project.vanillaUi(texture)).data);
        if(!current()||latest.current!==code)return;
        const documentBytes=toBytes(await api.project.readFile(path));
        if(!current()||latest.current!==code)return;
        if(new TextDecoder().decode(documentBytes)!==code)throw Error('文件已在外部修改，请重新读取。');
        screens(next);
        const bom=documentBytes[0]===239&&documentBytes[1]===187&&documentBytes[2]===191?'\uFEFF':'';
        setBusy(n=>n+1);
        try {
          await api.project.applyResourceEdits(project,[
            {path:copy,data:bytes,expectedHash:null},
            {path,data:new TextEncoder().encode(bom+next),expectedHash:fingerprint(documentBytes)},
          ]);
          if(!current())return;
          history.current.past.push(code);history.current.future.length=0;
          if(history.current.past.length>60)history.current.past.shift();
          setCode(latest.current=next);
          texture=copy;
        }finally{setBusy(n=>n-1);}
      }else if(!images.has(texture)){
        if(!/^textures\/ui\/(?:[\w-]+\/)*[\w.-]+\.png$/.test(texture))throw Error('请先指定项目内的 PNG。');
        const asset=await api.project.vanillaUi(texture);
        if(!current())return;
        await api.project.writeFile(texture,toBytes(asset.data),{projectPath:project,original:null});
      }
      if(!images.has(texture))await useProjectStore.getState().refresh();
      if(!current())return;
      let target=boxes;
      if(newImage){
        const next=add(latest.current,sheet,container,'image',texture);
        if(!await commit(next.text)||!current())return;
        const updated=designs(next.text,path,shared)[parsed.groups.indexOf(sheet)];
        target=viewBoxes(updated,viewport);
        const added=target.find(b=>texturePath(b)===texture);
        lastView={project,path,group,device,selected:added?.key??next.key};
      }else {
        if(copy)target=viewBoxes(designs(latest.current,path,shared)[parsed.groups.indexOf(sheet)],viewport);
        lastView={project,path,group,device,selected:item!.key};
      }
      const map=new Map(images);
      if(!map.has(texture))map.set(texture,'new');
      useProjectStore.getState().setActivePath(texture);
      ui('texture');
      useUiPaint.setState({session:{project,file:path,texture,title:currentTitle,viewport,boxes:target,images:map,scene,whole:!!sheet.scene,values}});
    }catch(e){notify('error','无法绘制此图片',errorMessage(e));}
    finally{setPainting(false);}
  }
  function remove(){
    if(!box||box.virtual||!sheet?.path.length||!window.confirm('删除「'+box.name+'」及其子元素？'+(box.source?'引用 '+box.source+' 的界面会同步更改。':'')+'可在当前页面撤销。'))return;
    act(()=>{commit(change(latest.current,box.path.slice(0,-1),undefined));select('');});
  }
  function step(forward=false){
    const h=history.current;
    const next=(forward?h.future:h.past).at(-1);
    if(next)commit(next,forward?'redo':'undo');
  }
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if(painting||e.isComposing||e.defaultPrevented||document.querySelector('[aria-modal=true]')||Object.values(useUiStore.getState().dialogs).some(Boolean))return;
      const input=e.target as HTMLElement;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&!e.shiftKey){
        if(input instanceof HTMLInputElement)input.blur();
        return;
      }
      if(/INPUT|TEXTAREA|SELECT/.test(input.tagName)||preview||error||(!input.closest('.bu') && input!==document.body))return;
      if((e.ctrlKey||e.metaKey)&&/^(z|y)$/i.test(e.key)){
        e.preventDefault();step(e.shiftKey||e.key.toLowerCase()==='y');
      }else if(e.key==='Delete'&&box){
        e.preventDefault();remove();
      }else if(e.key==='Escape')select('');
      else if(box&&!box.locked&&e.key.startsWith('Arrow')){
        e.preventDefault();
        const n=e.shiftKey?10:1;
        const x=box.x+(e.key==='ArrowLeft'?-n:e.key==='ArrowRight'?n:0);
        const y=box.y+(e.key==='ArrowUp'?-n:e.key==='ArrowDown'?n:0);
        edit(box,transform(box,{...box,x,y}));
      }
    }
    window.addEventListener('keydown',keys,true);
    return ()=>window.removeEventListener('keydown',keys,true);
  });
  if(loading)return <div className="lh-doc-empty">正在读取界面…</div>;
  if(error||!sheet)return <div className="lh-doc-empty" data-ui-unsaved={!!error && !!code}>
    <p>{error||parsed.problem||'无可显示的控件组，请在文本页编辑。'}</p>
    {error && code && <textarea aria-label="未保存草稿" readOnly value={code} onFocus={e=>e.target.select()}/>}
    <button disabled={!!busy} onClick={()=>{
      if(failed.has(id)&&!window.confirm('丢弃草稿并重新读取？'))return;
      failed.delete(id);setReload(v=>v+1);
    }}>重新读取</button>
  </div>;
  const {past,future}=history.current;
  return <>
    <div className="bu-bar">
      <select aria-label="控件组" title={title(sheet)} value={parsed.groups.indexOf(sheet)}
        onChange={e=>{setGroup(Number(e.target.value));select('');}}>
        {parsed.groups.map((g,i)=><option key={i} value={i}>{title(g)}</option>)}
      </select>
      <select aria-label="屏幕比例" value={device} onChange={e=>setDevice(Number(e.target.value))}>
        {devices.map((v,i)=><option key={i} value={i}>{v.name}</option>)}
      </select>
      <button title="缩小" disabled={zoom<=.5} onClick={()=>setZoom(zoom-.25)}>−</button>
      <button title="适应画布" onClick={()=>setZoom(1)}>{zoom===1?'适应':zoom*100+'%'}</button>
      <button title="放大" disabled={zoom>=3} onClick={()=>setZoom(zoom+.25)}>＋</button>
      <span className="bu-spacer"/>
      <button className={grid?'on':''} disabled={preview} onClick={()=>setGrid(!grid)}>网格</button>
      <button className={scene?'on':''} onClick={()=>setScene(!scene)}>场景</button>
      <button onClick={()=>setReview(true)}>四屏检查</button>
      <button className="primary" onClick={()=>setPreview(!preview)}>{preview?'返回编辑':'预览'}</button>
    </div>
    {review&&<ScreenReview {...{sheet,images,values,scene}} close={()=>setReview(false)}
      locate={(index,key)=>{setDevice(index);select(key);setPreview(false);setReview(false);}}/>}
    {choice&&<TextureScope box={choice} files={uiFiles} {...{images,path,code}} close={()=>setChoice(undefined)}
      choose={copy=>{setChoice(undefined);void paint(choice,copy);}}/>}
    {painting&&createPortal(<div className="bu-action-cover" aria-busy="true" aria-modal="true" role="dialog">正在准备贴图…</div>,document.body)}
    <Canvas key={group} whole={!!sheet.scene} paint={requestPaint}
      pick={key=>{select(key);setPreview(false);}}
      {...{viewport,boxes,selected:box,select,edit,images,preview,grid,scene,zoom,values}}
      drop={(file,pos)=>insert('image',file,pos)}/>
    <div className="bu-bar bu-foot" data-ui-writing={!!busy}>
      <button title="Ctrl+Z" disabled={!past.length||preview} onClick={()=>step()}>撤销</button>
      <button title="Ctrl+Y" disabled={!future.length||preview} onClick={()=>step(true)}>重做</button>
      <small>{preview?'单击图文返回编辑':sheet.scene?'单击选中 · 双击图片绘制':'拖动定位 · 白点缩放 · 双击图片绘制'}</small>
      <span className="bu-spacer"/>
      <small>{busy?'正在保存…':'已自动保存'}</small>
    </div>
    {sidebar && createPortal(<div className="bu bu-inspector">
      <div className="bu-section"><strong>界面元素</strong><small>{boxes.length} 项</small>
        <span className="bu-spacer"/>
        <button disabled={!box||box.virtual||preview||!sheet.path.length} onClick={remove}>删除</button>
      </div>
      <div className="bu-list">
        <button className={!box?'current':''} title={sheet.name} onClick={()=>select('')}>▾　{currentTitle}</button>
        {boxes.map(b=><button className={box===b?'current':''} key={b.key} title={b.name}
          style={{paddingLeft:20+b.level*13}} onClick={()=>select(b.key)}>
          {b.hidden?'隐藏　':b.locked?'固定　':''}<Caption box={b}/>
        </button>)}
      </div>
      {!preview && <div className="bu-create">
        <small title={container?.name??sheet.name}>添加到 {container?.name??currentTitle}</small>
        <div>{['文字','面板','按钮'].map((label,i)=><button disabled={!canAdd} key={label}
          onClick={()=>insert(['label','panel','button'][i])}>＋ {label}</button>)}</div>
        <div><select aria-label="新图片来源" value={chosen??''} disabled={!chosen} onChange={e=>setTexture(e.target.value)}>
          {!chosen && <option value="">请添加 textures 下的 PNG</option>}
          {paths.map(p=><option key={p} value={p}>{p.slice(9)}</option>)}
        </select><button disabled={!chosen||!canAdd} onClick={()=>insert('image',chosen)}>＋ 图片</button></div>
        <div><select aria-label="添加高级控件" disabled={!canAdd} value="" onChange={e=>{
          const key=e.target.value;
          if(key.startsWith('#'))insert('dynamic',key);
          else if(key)insert(key,key==='grid'?chosen:undefined);
        }}>
          <option value="">＋ 更多控件{presets[path]?'与游戏数据':''}</option>
          <optgroup label="布局与交互">
            <option value="stack_panel">自动排列面板</option>
            <option value="grid" disabled={!chosen}>图片网格{chosen?' · 使用上方贴图':' · 请先添加贴图'}</option>
            <option value="toggle">复选开关</option><option value="slider">滑块</option><option value="edit_box">文本输入框</option>
          </optgroup>
          {presets[path]&&<optgroup label="游戏数据">{presets[path].map(k=><option key={k} value={k}>{samples[k][0]}</option>)}</optgroup>}
        </select><button disabled={!canAdd||painting||!!busy} title="新建 32 × 32 透明图片并开始绘制" onClick={()=>void paint()}>新建并绘制</button></div>
      </div>}
      <div className="bu-section"><strong>{preview?'模拟数据':'元素属性'}</strong></div>
      <div className="bu-scroll">
        {preview?<Simulation {...{boxes,values,setValues}}/>:box?<Properties key={box.key} box={box} images={paths} edit={values=>edit(box,values)}
          openTexture={()=>requestPaint(box)}/>:
          <p>选中面板可添加子元素。</p>}
        {!!special && <small>{special} 项引用、绑定或特殊布局仅供参考。</small>}
        {!!missing && <small>{missing} 张图片未找到，可能来自原版或动态引用。</small>}
        <small>{sheet.scene?'动态内容以游戏内为准。':'背景和物品栏仅供定位。'}</small>
      </div>
    </div>,sidebar)}
  </>;
}
