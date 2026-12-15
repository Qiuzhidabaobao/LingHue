import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HUD_PATH, isScreenPath } from '@shared/bedrock/uiPath';
import { api, errorMessage, toBytes } from '../../api';
import { encodePng } from '../../utils/image';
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

const devices = [
  {name:'电脑 · 16:9',w:384,h:216},
  {name:'手机 · 20:9',w:480,h:216},
  {name:'平板 · 4:3',w:320,h:240},
  {name:'宽屏 · 21:9',w:504,h:216},
];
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
    }catch(e){notify('error','无法加入界面，已有文件不会被覆盖',errorMessage(e));}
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
    }catch(e){notify('error','无法新建 HUD，已有文件不会被覆盖',errorMessage(e));}
    finally{setCreating(false);}
  };
  useEffect(()=>{
    if(path && active!==path)setPath(path);
  },[path,active,setPath]);
  const createButton = <button className="primary" disabled={creating} onClick={()=>void create()}>＋ 新建 HUD</button>;
  if(!path)return <div className="bu bu-start">
    <div className="bu-sample"><div>我的世界</div><span>＋</span><i/></div>
    <h2>设计游戏内界面</h2>
    <p>想改背包、箱子或熔炉？先选原版界面，再选择要修改的区域。</p>
    <div className="bu-actions">{chooser}{createButton}</div>
    <small>只想在游戏画面上添加文字或图片？新建 HUD 可以保留原有界面。</small>
    {sidebar && createPortal(<div className="bu bu-intro"><h3>界面设计</h3>
      <p>在基岩版资源包中制作 HUD，也可以从文件树打开已有的 ui/*.json。</p>
      <p>支持带注释的 JSON。动态内容与游戏内置控件仅作示意。</p></div>,sidebar)}
  </div>;
  return <div className="bu bu-page">
    <div className="bu-bar">
      <select aria-label="界面文件" value={path} onChange={e=>setPath(e.target.value)}>
        {files.map(file=><option key={file} value={file}>{screenName(file)} · {file}</option>)}
      </select>
      {chooser}
      {!files.some(f=>f.toLowerCase()===HUD_PATH) && createButton}
      <button onClick={()=>editor('text')}>查看文本</button>
      <span className="bu-spacer"/>
      <small>基岩版 · JSON UI</small>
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
  const viewport=useMemo(()=>{
    const d=devices[device];
    const scale=sheet?.scene?.container?Math.max(1,252/d.h):1;
    return {w:Math.round(d.w*scale),h:Math.round(d.h*scale),x:0,y:0};
  },[sheet,device]);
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
      setError(draft?'上次写入失败。请复制草稿后重新读取。':'');
      setCode(latest.current=draft??file.text);
      history.current={past:[],future:[]};
    }).catch(e=>{if(current)setError(errorMessage(e));}).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[id,path,reload]);

  // Every completed gesture is a single undo step and a guarded, queued write.
  function commit(next:string,mode:'new'|'undo'|'redo'='new') {
    const old=latest.current;
    if(error||next===old)return;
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
      notify('error','界面未保存，已保留内存草稿',errorMessage(e));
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
  async function paint(item?:ElementBox){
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
      }else if(!images.has(texture)){
        if(!/^textures\/ui\/(?:[\w-]+\/)*[\w.-]+\.png$/.test(texture))throw Error('该控件没有可直接绘制的 PNG，请先指定项目贴图。');
        if(!window.confirm('将 '+texture+' 复制到当前资源包？原版文件保持不变。所有引用该路径的界面都会使用你绘制的图片。'))return;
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
      }else lastView={project,path,group,device,selected:item!.key};
      const map=new Map(images);
      if(!map.has(texture))map.set(texture,'new');
      useProjectStore.getState().setActivePath(texture);
      ui('texture');
      useUiPaint.setState({session:{project,file:path,texture,title:currentTitle,viewport,boxes:target,images:map,scene,whole:!!sheet.scene,values}});
    }catch(e){notify('error','暂时无法绘制这张图片',errorMessage(e));}
    finally{setPainting(false);}
  }
  function remove(){
    if(!box||box.virtual||!sheet?.path.length||!window.confirm('删除「'+box.name+'」及其子元素？'+(box.source?'引用模板 '+box.source+' 的界面会同步改变。':'')+'可在当前页面撤销。'))return;
    act(()=>{commit(change(latest.current,box.path.slice(0,-1),undefined));select('');});
  }
  function step(forward=false){
    const h=history.current;
    const next=(forward?h.future:h.past).at(-1);
    if(next)commit(next,forward?'redo':'undo');
  }
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if(e.isComposing||e.defaultPrevented||document.querySelector('[aria-modal=true]')||Object.values(useUiStore.getState().dialogs).some(Boolean))return;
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
  if(error||!sheet)return <div className="lh-doc-empty">
    <p>{error||parsed.problem||'此文件没有可显示的控件组。可以在文本页继续编辑。'}</p>
    {error && code && <textarea aria-label="未保存草稿" readOnly value={code} onFocus={e=>e.target.select()}/>}
    <button disabled={!!busy} onClick={()=>{
      if(failed.has(id)&&!window.confirm('丢弃未保存的内存草稿并重新读取？'))return;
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
      <button className="primary" onClick={()=>setPreview(!preview)}>{preview?'返回编辑':'预览'}</button>
    </div>
    <Canvas key={group} whole={!!sheet.scene} paint={item=>void paint(item)}
      pick={key=>{select(key);setPreview(false);}}
      {...{viewport,boxes,selected:box,select,edit,images,preview,grid,scene,zoom,values}}
      drop={(file,pos)=>insert('image',file,pos)}/>
    <div className="bu-bar bu-foot">
      <button title="Ctrl+Z" disabled={!past.length||preview} onClick={()=>step()}>撤销</button>
      <button title="Ctrl+Y" disabled={!future.length||preview} onClick={()=>step(true)}>重做</button>
      <small>{preview?'单击图文返回编辑 · 可试用开关与滑块':sheet.scene?'整屏模拟 · 单击选中 · 双击图片绘制':'拖动定位 · 拖动白点缩放 · 双击图片绘制'}</small>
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
          openTexture={()=>void paint(box)}/>:
          <p>单击控件调整属性，双击图片进入绘制。选中面板可以向里面添加子元素。</p>}
        {!!special && <small>{special} 项引用、绑定或特殊布局仅作示意。</small>}
        {!!missing && <small>{missing} 张图片不在项目中，可能来自原版或动态引用。</small>}
        <small>{sheet.scene?'整屏预览为布局模拟，动态内容以游戏内为准。':'背景场景与底部物品栏仅作位置参考。'}</small>
      </div>
    </div>,sidebar)}
  </>;
}
