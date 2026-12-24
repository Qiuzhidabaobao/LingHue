import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, readTextFile, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import { parseMetadata } from '../texture/core/flipbook';
import { changeSound, eventList, isVorbis, soundConfigPath, soundRef, soundTable, type Obj } from './soundLibrary';

const nameOf = (v:unknown) => typeof v === 'string' ? v : String((v as Obj)?.name ?? '');

function Player({data, label}:{data:Blob;label:string}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{
    const url=URL.createObjectURL(data);
    setUrl(url);
    return ()=>URL.revokeObjectURL(url);
  },[data]);
  return <label>{label}<audio controls preload="metadata" style={{width:'100%',maxWidth:390}} src={url || undefined}/></label>;
}

export default function SoundTool() {
  const info=useProjectStore(s=>s.info);
  const bedrock=info?.workMode==='bedrock';
  const [namespace,setNamespace]=useState('minecraft');
  const [query,setQuery]=useState('');
  const [path,setPath]=useState('');
  const [name,setName]=useState('');
  const [index,setIndex]=useState(-1);
  const [volume,setVolume]=useState(1);
  const [pitch,setPitch]=useState(1);
  const [category,setCategory]=useState('neutral');
  const [replacement,setReplacement]=useState<File>();
  const [target,setTarget]=useState('custom/click');
  const [blob,setBlob]=useState<Blob>();
  const [config,setConfig]=useState<{file:string;hash:string|null;raw:unknown}>();
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const files=useMemo(()=>info?.files.filter(f=>bedrock ? /^sounds\/.+\.ogg$/i.test(f.path) :
    /^assets\/[^/]+\/sounds\/.+\.ogg$/i.test(f.path)) ?? [],[info,bedrock]);
  const file=files.find(f=>f.path===path);
  const validNs=/^[a-z0-9_.-]+$/.test(namespace)&&!['.','..'].includes(namespace);
  const configPath=bedrock||validNs?soundConfigPath(bedrock,namespace):'';
  const hash=info?.files.find(f=>f.path===configPath)?.hash ?? null;
  const activeConfig=config?.file===configPath&&config.hash===hash?config:undefined;
  const entries=useMemo(()=>activeConfig ? eventList(soundTable(activeConfig.raw,bedrock).events) : [],[activeConfig,bedrock]);
  const current=entries.find(item=>item.event===name);
  const sounds=current?.sounds ?? [];
  const selected=sounds[index];

  useEffect(()=>{
    let live=true;
    setConfig(undefined);
    setError('');
    if(!configPath) return;
    void (async()=>{
      const raw=hash?parseMetadata(await readTextFile(configPath)):{};
      soundTable(raw,bedrock);
      if(live) setConfig({file:configPath,hash,raw});
    })().catch(err=>{if(live)setError(errorMessage(err));});
    return ()=>{live=false;};
  },[configPath,hash,bedrock,info?.filePath]);

  useEffect(()=>{
    let live=true;
    setBlob(undefined);
    if(file) void api.project.readFile(file.path).then(data=>{
      if(live)setBlob(new Blob([new Uint8Array(toBytes(data))],{type:'audio/ogg'}));
    }).catch(err=>{if(live)setStatus(errorMessage(err));});
    return ()=>{live=false;};
  },[file?.path,file?.hash,info?.filePath]);

  if(!info) return null;
  const run=async(fn:()=>Promise<void>)=>{
    setBusy(true);
    setStatus('');
    try{await fn();}catch(err){setStatus(errorMessage(err));}finally{setBusy(false);}
  };
  const importSound=(replace:boolean)=>run(async()=>{
    if(!replacement) return;
    const output=replace ? path : (bedrock?'':'assets/'+namespace+'/')+'sounds/'+target.trim().replace(/\.ogg$/i,'')+'.ogg';
    soundRef(output,bedrock);
    if(!replace&&info.files.some(f=>f.path.toLowerCase()===output.toLowerCase())) throw Error('文件已存在，请改名或选中后替换。');
    ensureResourceEditsHaveNoDrafts([output]);
    const data=new Uint8Array(await replacement.arrayBuffer());
    if(!isVorbis(data)) throw Error('请选择本地 OGG Vorbis 文件。');
    if(replace&&!window.confirm('替换 '+output+'？所有引用它的事件将改用新音效。')) return;
    await api.project.applyResourceEdits(info.filePath,[{path:output,expectedHash:replace?file!.hash:null,data}]);
    await useProjectStore.getState().refresh();
    setPath(output);
    setStatus('已写入 '+output);
  });
  const update=(action:'append'|'replace'|'remove')=>run(async()=>{
    if(!activeConfig)return;
    const raw=changeSound(activeConfig.raw,bedrock,{event:name,action,index,
      name:action==='remove'?'':soundRef(path,bedrock),pitch,volume,category});
    ensureResourceEditsHaveNoDrafts([configPath]);
    if(action==='remove'&&!window.confirm((sounds.length===1?'移除最后一条会删除事件配置，继续？':'移除此音效条目？')+' 音频文件将保留。'))return;
    const data=new TextEncoder().encode(JSON.stringify(raw,null,2)+'\n');
    await api.project.applyResourceEdits(info.filePath,[{path:configPath,data,expectedHash:activeConfig.hash}]);
    await useProjectStore.getState().refresh();
    setIndex(-1);
    setStatus('已更新 '+configPath+' · '+name);
  });
  const selectEvent=(event:string)=>{
    setName(event);
    setIndex(-1);
    setPitch(1);setVolume(1);
    setCategory(String(entries.find(e=>e.event===event)?.def.category ?? 'neutral'));
  };

  return <fieldset disabled={busy} className="lh-resource-tool-body lh-recolor">
    <div className="lh-resource-actions">
      {!bedrock&&<label>命名空间<input list="lh-sound-namespaces" value={namespace} onChange={e=>{
        setNamespace(e.target.value);selectEvent('');
      }}/><datalist id="lh-sound-namespaces">{[...new Set(info.files.flatMap(f=>f.path.match(/^assets\/([^/]+)\//)?.slice(1) ?? []))]
        .map(ns=><option key={ns}>{ns}</option>)}</datalist></label>}
      <span>{configPath||'请输入有效的命名空间'}</span>
    </div>
    <p role="status">{error||status||'仅支持导入 OGG Vorbis。替换会影响所有引用该文件的事件。'}</p>
    <div className="lh-resource-columns">
      <section>
        <h3>项目音效 · {files.length}</h3>
        <label>搜索文件<input value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <select aria-label="项目音效文件" size={7} value={path} onChange={e=>setPath(e.target.value)}>
          {files.filter(f=>f.path===path||f.path.toLowerCase().includes(query.trim().toLowerCase())).map(f=>
            <option key={f.path} value={f.path}>{f.path}</option>)}
        </select>
        {blob&&<Player data={blob} label="当前项目音效"/>}
        <label>本地 OGG 文件<input type="file" accept=".ogg" onChange={e=>setReplacement(e.target.files?.[0])}/></label>
        {replacement&&<Player data={replacement} label="写入前试听"/>}
        <label>新文件路径（相对 sounds 目录）<input value={target} onChange={e=>setTarget(e.target.value)}/></label>
        <div className="lh-resource-actions">
          <button className="lh-btn" disabled={!replacement||!target||!configPath} onClick={()=>void importSound(false)}>导入为新文件</button>
          <button className="lh-btn" disabled={!replacement||!file} onClick={()=>void importSound(true)}>替换选中文件</button>
        </div>
      </section>
      <section>
        <h3>音效事件 · {entries.length}</h3>
        <label>已有事件<select value={current?.event??''} onChange={e=>selectEvent(e.target.value)}>
          <option value="">新建事件</option>
          {entries.map(item=><option key={item.event} value={item.event}>{item.event} · {item.sounds.length}</option>)}
        </select></label>
        <label>事件名<input placeholder="custom.click" value={name} onChange={e=>selectEvent(e.target.value)}/></label>
        <ul className="lh-resource-list">{sounds.map((item,i)=><li key={i}>
          <button className="lh-btn ghost sm" aria-pressed={index===i} onClick={()=>{
            setIndex(i);
            setVolume(typeof (item as Obj)?.volume==='number'?Number((item as Obj).volume):1);
            setPitch(typeof (item as Obj)?.pitch==='number'?Number((item as Obj).pitch):1);
            const ref=nameOf(item);
            const resolved=bedrock||ref.includes(':')?ref:'minecraft:'+ref;
            const local=files.find(f=>{try{return soundRef(f.path,bedrock)===resolved;}catch{return false;}});
            setPath(local?.path??'');
            setStatus(local?'':'项目中未找到文件，请另选音效。');
          }}>{index===i?'✓ ':''}{nameOf(item)}</button>
        </li>)}</ul>
        <div className="lh-resource-actions">
          <label>音量<input type="number" step={0.1} min={0} value={volume} onChange={e=>setVolume(+e.target.value)}/></label>
          <label>音高<input type="number" step={0.1} min={0.01} value={pitch} onChange={e=>setPitch(+e.target.value)}/></label>
          {bedrock&&<label>分类<input value={category} onChange={e=>setCategory(e.target.value)}/></label>}
        </div>
        <p>待关联文件　{file?.path||'请选择项目音效'}</p>
        <div className="lh-resource-actions">
          <button className="lh-btn primary" disabled={!activeConfig||!name||!file} onClick={()=>void update('append')}>
            {current?'追加音效':'创建事件并写入'}</button>
          <button className="lh-btn" disabled={!activeConfig||!selected||!file} onClick={()=>void update('replace')}>更新选中条目</button>
          <button className="lh-btn ghost" disabled={!activeConfig||!selected} onClick={()=>void update('remove')}>移除条目</button>
        </div>
      </section>
    </div>
  </fieldset>;
}
