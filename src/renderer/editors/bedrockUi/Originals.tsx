import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { parse } from 'jsonc-parser';
import { isScreenPath } from '@shared/bedrock/uiPath';
import { api, errorMessage, readTextFile, toBytes } from '../../api';
import { Modal } from '../../components/ui/Modal';
import { Canvas } from './Canvas';
import { screens } from './layout';
import { designs, title, viewBoxes } from './overview';
import { popular, readLibrary, screenName, type Library } from './library';

async function original(file:string, refresh=false) {
  const result=await api.project.vanillaUi(file,refresh);
  return {file,source:result.source,text:new TextDecoder('utf-8',{fatal:true}).decode(toBytes(result.data))};
}

export function useCommon(enabled:boolean,files?:string[],hudPatch=false) {
  const [shared,set]=useState<Library>();
  const commonFiles=['ui/ui_common.json','ui/ui_template_buttons.json','ui/_global_variables.json'];
  const overrides=commonFiles.filter(f=>files?.includes(f)).join(',');
  useEffect(()=>{
    if(!enabled)return;
    let active=true;
    void Promise.all([...commonFiles,...(hudPatch?['ui/hud_screen.json']:[])].map(async file=>{
      try{
        const text=overrides.split(',').includes(file)?await readTextFile(file):(await original(file)).text;
        if(file.endsWith('_global_variables.json'))return new Map([['$globals',parse(text,[],{allowTrailingComma:true})]]);
        if(file==='ui/hud_screen.json')return new Map([['$hudText',text]]);
        return readLibrary(text);
      }catch{return new Map();}
    })).then(parts=>{
      if(!active)return;
      const result=new Map(parts.flatMap(m=>[...m]));
      const base=result.get('$hudText');
      result.delete('$hudText');
      if(base)try{result.set('$hudBase',screens(base,'ui/hud_screen.json',result).find(p=>p.name==='root_panel'));}catch{/* offline HUD */}
      set(result);
    });
    return ()=>{active=false;};
  },[enabled,overrides,hudPatch]);
  return shared;
}
const viewport={x:0,y:0,w:384,h:216};
const noop=()=>{};
export function Originals({files,images,close,open}:{
  files:string[];images:Map<string,string>;close():void;
  open(file:string,group:number,text?:string):Promise<void>;
}){
  const [query,search]=useState('');
  const [list,setList]=useState<string[]>(popular);
  const [status,setStatus]=useState('读取原版目录…');
  const [reload,retry]=useState(0);
  const [choice,choose]=useState('');
  const [group,select]=useState(0);
  const [doc,setDoc]=useState<Awaited<ReturnType<typeof original>>>();
  const [problem,setProblem]=useState('');
  const [busy,setBusy]=useState(false);
  const shared=useCommon(true);
  useEffect(()=>{
    let active=true;
    setStatus('读取原版目录…');
    void original('ui/_ui_defs.json',!!reload).then(({text,source})=>{
      if(!active)return;
      const paths:unknown=parse(text,[],{allowTrailingComma:true})?.ui_defs;
      const valid=Array.isArray(paths)?paths.filter(p=>typeof p==='string'&&isScreenPath(p)):[];
      if(!valid.length)throw Error();
      const all=[...new Set([...popular.filter(p=>valid.includes(p)),...valid])];
      setList(all);setStatus(source+' · '+all.length+' 个文件');
    }).catch(()=>{if(active){setList(popular);setStatus('目录不可用，仅列出常用界面');}});
    return ()=>{active=false;};
  },[reload]);
  const results=list.filter(f=>(screenName(f)+' '+f).toLowerCase().includes(query.trim().toLowerCase()));
  const file=results.includes(choice)?choice:results[0];
  const existing=files.find(f=>f.toLowerCase()===file?.toLowerCase());
  useEffect(()=>{
    let active=true;
    setDoc(undefined);select(0);setProblem('');
    if(file)void original(file,!!reload).then(data=>{if(active)setDoc(data);})
      .catch(e=>{if(active)setProblem(errorMessage(e));});
    return ()=>{active=false;};
  },[file,reload]);
  const current=doc?.file===file?doc:undefined;
  const parsed=useMemo(()=>{
    if(!current)return {groups:[],message:''};
    try {
      const groups=designs(current.text,current.file,shared);
      return {groups,message:groups.length?'':'这个文件没有可绘制的控件组。'};
    }catch(e){return {groups:[],message:errorMessage(e)};}
  },[current,shared]);
  const sheet=parsed.groups[group]??parsed.groups[0];
  const frame=useMemo(()=>({...viewport,w:sheet?.scene?.container?420:384,h:sheet?.scene?.container?252:216}),[sheet]);
  const boxes=useMemo(()=>sheet?viewBoxes(sheet,frame):[],[sheet,frame]);
  return createPortal(<Modal title="选择原版界面" width={960} onClose={()=>{if(!busy)close();}}
    footer={<div className="bu bu-actions">
      <small>{existing?'项目中已有同名文件，将直接打开，保留你的修改。':'加入后会复制整个界面文件。不同游戏版本可能有差异，请在游戏内验证。'}</small>
      <button disabled={busy} onClick={close}>取消</button>
      <button className="primary" disabled={busy||!(existing||current&&sheet)} onClick={()=>{
        setBusy(true);
        void open(existing??file,existing?0:group,existing?undefined:current?.text).finally(()=>setBusy(false));
      }}>{existing?'打开项目文件':'加入项目'}</button>
    </div>}>
    <div className="bu bu-originals">
      <div className="bu-files">
        <input autoFocus aria-label="搜索原版界面" placeholder="搜索箱子、背包、HUD 或文件名" value={query} onChange={e=>search(e.target.value)}/>
        <div className="bu-actions"><small>{status}</small><button onClick={()=>retry(n=>n+1)}>刷新</button></div>
        <div className="bu-list">{results.map(p=><button key={p} title={p} className={p===file?'current':''} onClick={()=>choose(p)}>
          {screenName(p)}{files.includes(p)&&'　✓'}<small>{p}</small></button>)}</div>
      </div>
      <div className="bu-page">
        <div className="bu-bar"><strong>{file?screenName(file):'无匹配界面'}</strong>
          <span className="bu-spacer"/><small>{current?.source}</small>
        </div>
        {sheet?<><div className="bu-bar">预览区域
          <select aria-label="原版预览区域" value={group} onChange={e=>select(Number(e.target.value))}>
            {parsed.groups.map((g,i)=><option key={i} value={i}>{title(g)}</option>)}
          </select></div>
          <Canvas key={file+group} viewport={frame} whole={!!sheet.scene} {...{boxes,images}} preview grid={false} scene={!!sheet.scene} zoom={1} edit={noop} drop={noop} select={noop}/>
        </>:<div className="bu-intro">{!file?'换个关键词试试，也可以搜索英文文件名。':problem||parsed.message||'正在读取界面…'}</div>}
        <small>选择完整界面或单独的控件组。游戏内置画面和动态数据为模拟效果。</small>
      </div>
    </div>
  </Modal>,document.querySelector('.lh-workspace')??document.body);
}
