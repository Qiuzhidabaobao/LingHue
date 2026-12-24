import { useEffect, useMemo, useState } from 'react';
import type { ResourceEdit } from '@shared/resourceTools';
import { api, errorMessage, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { notify } from '../../store/uiStore';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import { fingerprint } from '../texture/core/sources';
import {
  isLanguagePath, languageFolder, languageName, languagePath, missingTranslation, placeholderMismatch,
  readLanguage, writeLanguage, addBedrockLanguages, type LanguageDocument,
} from './languageDocument';
import './languageTool.css';

const PAGE_SIZE=36;
interface Draft {doc:LanguageDocument; changes:Map<string,string>}
const drafts=new Map<string,Draft>();
const idFor=(project:string,path:string)=>JSON.stringify([project,path]);
const decode=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
const encode=(text:string)=>new TextEncoder().encode(text);
const emptyText=(path:string)=>path.endsWith('.json')?'{}\n':'';
type Pair=[string,string];

async function load(project:string,path:string,exists:boolean):Promise<Draft> {
  const cached=drafts.get(idFor(project,path));
  if (cached) return cached;
  const bytes=exists?toBytes(await api.project.readFile(path)):null;
  const doc=readLanguage(path,bytes?decode(bytes):emptyText(path),bytes?fingerprint(bytes):null);
  return {doc,changes:new Map()};
}
const value=(draft:Draft,k:string)=>draft.changes.get(k)??draft.doc.entries.get(k)?.value??'';

function initialPair(files:string[],folder:string,ext:string):Pair {
  const first=files.find(p=>languageName(p).toLowerCase()==='en_us')??files[0]??languagePath(folder,ext==='json'?'en_us':'en_US',ext);
  const zh=ext==='json'?'zh_cn':'zh_CN';
  const second=files.find(p=>p!==first&&languageName(p).toLowerCase()==='zh_cn')??files.find(p=>p!==first)??
    languagePath(folder,languageName(first).toLowerCase()==='zh_cn'?(ext==='json'?'en_us':'en_US'):zh,ext);
  return [first,second];
}

export default function LanguageTool() {
  const info=useProjectStore(s=>s.info);
  if (!info) return null;
  return <Languages key={info.filePath} project={info.filePath} bedrock={info.workMode==='bedrock'}
    files={info.files.filter(f=>isLanguagePath(f.path)).map(f=>f.path)}/>;
}

function Languages({project,bedrock,files}:{project:string;bedrock:boolean;files:string[]}) {
  const [custom,setCustom]=useState<string[]>([]);
  const all=[...new Set([...files,...custom,...Array.from(drafts).filter(([id,d])=>id===idFor(project,d.doc.path)).map(([,d])=>d.doc.path)])]
    .filter(p=>bedrock ? p.startsWith('texts/') : !p.startsWith('texts/'));
  const folders=[...new Set(all.map(languageFolder))];
  if(!folders.length)folders.push(bedrock?'texts/':'assets/minecraft/lang/');
  const [folder,setFolder]=useState(folders[0]);
  const options=all.filter(p=>languageFolder(p)===folder);
  const ext=bedrock||options[0]?.endsWith('.lang')?'lang':'json';
  const [pair,setPair]=useState<Pair>(()=>initialPair(options,folder,ext));
  const paths=[...new Set([...options,...pair])];
  const [pairData,setPairData]=useState<[Draft,Draft]>();
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('all');
  const [locale,setLocale]=useState('');
  const [newKey,setNewKey]=useState('');
  const [page,setPage]=useState(0);
  const [reload,setReload]=useState(0);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const current=pairData&&pairData.every((d,i)=>d.doc.path===pair[i])?pairData:undefined;
  const changed=current?.reduce((sum,d)=>sum+d.changes.size,0)??0;
  const [left,right]=pair;
  useEffect(()=>{
    let live=true;
    setPairData(undefined);setError('');setPage(0);
    void Promise.all([load(project,left,files.includes(left)),load(project,right,files.includes(right))])
      .then(data=>{if(live)setPairData(data);}).catch(e=>{if(live)setError(errorMessage(e));});
    return ()=>{live=false;};
  },[left,right,project,reload]);

  const rows=useMemo(()=>{
    const keys=current?[...new Set(current.flatMap(d=>[...d.doc.entries.keys(),...d.changes.keys()]))]:[];
    const missing=[0,0];let mismatch=0;
    const q=query.trim().toLowerCase();
    const shown=keys.filter(k=>{
      const a=value(current![0],k),b=value(current![1],k);
      const ma=missingTranslation(a),mb=missingTranslation(b),different=placeholderMismatch(a,b);
      if(ma)missing[0]++;if(mb)missing[1]++;if(different)mismatch++;
      // Keep an edited row mounted while a user fixes it in a filtered view.
      const touched=current!.some(d=>d.changes.has(k));
      if(!touched && (filter==='missing'&&!ma&&!mb||filter==='left'&&!ma||filter==='right'&&!mb||filter==='tokens'&&!different)) return false;
      return !q||[k,a,b].some(s=>s.toLowerCase().includes(q))||
        current!.some(d=>d.doc.entries.get(k)?.value.toLowerCase().includes(q));
    });
    return {shown,total:keys.length,missing,mismatch};
  },[current,query,filter]);
  const maxPage=Math.max(0,Math.ceil(rows.shown.length/PAGE_SIZE)-1);
  const offset=Math.min(page,maxPage)*PAGE_SIZE;

  function update(index:number,key:string,next:string) {
    if (!current||busy) return;
    const draft=current[index];
    const id=idFor(project,draft.doc.path);
    const changes=new Map(draft.changes);
    if (next===draft.doc.entries.get(key)?.value)changes.delete(key);
    else changes.set(key,next);
    const updated={...draft,changes};
    if (changes.size)drafts.set(id,updated);
    else drafts.delete(id);
    const pair:[Draft,Draft]=[current[0],current[1]];
    pair[index]=updated;
    setPairData(pair);
  }
  function addLocale(){
    try {
      const target=languagePath(folder,locale.trim(),ext);
      const found=paths.find(p=>p.toLowerCase()===target.toLowerCase());
      if (left===found) throw Error('左栏已使用该文件。');
      if (!found)setCustom([...custom,target]);
      setPair([left,found??target]);setLocale('');setError('');
    }catch(e){setError(errorMessage(e));}
  }
  function addEntry(){
    if (!current) return;
    const key=newKey.trim();
    if (!key || /^[#]|^\/\/|[\r\n=]/.test(key)) {setError('请填写有效的语言键。');return;}
    if (!current.some(d=>d.doc.entries.has(key)||d.changes.has(key)))update(0,key,'');
    setQuery(key);setFilter('all');setPage(0);setNewKey('');setError('');
  }

  async function save() {
    if(!current||!changed||busy)return;
    setBusy(true);setError('');
    try {
      const edits:ResourceEdit[]=[];
      const newLocales:string[]=[];
      const saved:[Draft,Draft]=[current[0],current[1]];
      for (const [i,d] of current.entries()) {
        if(!d.changes.size)continue;
        const {path,hash}=d.doc;
        const text=writeLanguage(d.doc,d.changes);
        const data=encode(text);
        edits.push({path,expectedHash:hash,data});
        saved[i]={doc:readLanguage(path,text,fingerprint(data)),changes:new Map()};
        if (bedrock && hash===null) newLocales.push(languageName(path));
      }
      if(newLocales.length) {
        const path='texts/languages.json';
        const list=await api.project.listFiles();
        const bytes=list.some(f=>f.path===path)?toBytes(await api.project.readFile(path)):null;
        const original=bytes?decode(bytes):'[]\n';
        const next=addBedrockLanguages(original,newLocales);
        if(next!==original) edits.push({path,expectedHash:bytes?fingerprint(bytes):null,data:encode(next)});
      }
      ensureResourceEditsHaveNoDrafts(edits.map(e=>e.path));
      await api.project.applyResourceEdits(project,edits);
      for (const d of current)drafts.delete(idFor(project,d.doc.path));
      if (project!==useProjectStore.getState().info?.filePath)return;
      setPairData(saved);
      await useProjectStore.getState().refresh();
      notify('success','已保存 '+changed+' 处翻译修改',edits.map(e=>e.path).join('、'));
    }catch(e){setError(errorMessage(e));}
    finally{setBusy(false);}
  }
  function discard(){
    if(changed&&!window.confirm('放弃两栏未保存的修改并重新读取？'))return;
    pair.forEach(p=>drafts.delete(idFor(project,p)));
    setReload(v=>v+1);
  }
  return <fieldset className="lh-resource-tool-body lh-lang-tool" disabled={busy}>
    <div className="lh-resource-actions">
      <strong>语言对照</strong>
      <select aria-label="语言目录" value={folder} onChange={e=>{
        const next=e.target.value;
        const choices=all.filter(p=>languageFolder(p)===next);
        setFolder(next);setPair(initialPair(choices,next,choices[0]?.endsWith('.lang')?'lang':'json'));
      }}>{folders.map(dir=><option key={dir}>{dir}</option>)}</select>
      <input aria-label="新语言代码" placeholder={bedrock?'zh_TW':'zh_tw'} value={locale} maxLength={40}
        onChange={e=>setLocale(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')addLocale();}}/>
      <button type="button" className="lh-btn sm" onClick={addLocale} disabled={!locale.trim()}>添加语言</button>
    </div>
    <div className="lh-resource-actions">
      <input aria-label="查找语言键或翻译" placeholder="搜索键名或翻译" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
      <select aria-label="筛选翻译" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
        <option value="all">全部 {rows.total} 项</option><option value="missing">缺少翻译</option>
        <option value="left">左栏缺失 {rows.missing[0]}</option><option value="right">右栏缺失 {rows.missing[1]}</option>
        <option value="tokens">占位符不一致 {rows.mismatch}</option>
      </select>
      <input aria-label="新语言键" placeholder="输入新键名" value={newKey} onChange={e=>setNewKey(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter')addEntry();}}/>
      <button type="button" className="lh-btn sm" disabled={!current||!newKey.trim()} onClick={addEntry}>添加键</button>
    </div>
    <div className="lh-resource-actions">
      <button type="button" className="lh-btn sm primary" disabled={!changed} onClick={()=>void save()}>保存两栏修改（{changed}）</button>
      <button type="button" className="lh-btn sm" onClick={discard}>重新读取</button>
      <button type="button" className="lh-btn sm" onClick={()=>setPage(Math.max(0,page-1))} disabled={!page}>上一页</button>
      <span>{Math.min(page,maxPage)+1} / {maxPage+1}</span>
      <button type="button" className="lh-btn sm" onClick={()=>setPage(page+1)} disabled={page>=maxPage}>下一页</button>
    </div>
    <p>新语言填写后保存即创建。退出会丢失未保存的修改。</p>
    {error&&<p role="alert">{error}</p>}
    <div className="lh-lang-grid">
      <strong>语言键</strong>
      {pair.map((path,i)=><select key={i} value={path} aria-label={i?'右侧语言':'左侧语言'} title={path}
        onChange={e=>setPair(i?[left,e.target.value]:[e.target.value,right])}>
        {paths.map(p=><option key={p} value={p} disabled={p===pair[1-i]}>{p.slice(folder.length)}{files.includes(p)?'':' · 新建'}
          {drafts.has(idFor(project,p))?' •':''}</option>)}
      </select>)}
    </div>
    {!current&&!error&&<p>正在读取语言文件…</p>}
    {current&&!rows.shown.length&&<p>{rows.total?'无匹配词条。':'暂无词条，请添加键名。'}</p>}
    {current&&rows.shown.slice(offset,offset+PAGE_SIZE).map(k=><div className="lh-lang-grid" key={k}>
      <code>{k}{placeholderMismatch(value(current[0],k),value(current[1],k))&&<small>请核对占位符</small>}</code>
      {current.map((draft,i)=><textarea key={i} rows={2} aria-label={languageName(draft.doc.path)+' '+k}
        placeholder="缺少翻译" spellCheck={false} className={draft.changes.has(k)?'changed':''}
        value={value(draft,k)} onChange={e=>update(i,k,e.target.value)}/>)}
    </div>)}
  </fieldset>;
}