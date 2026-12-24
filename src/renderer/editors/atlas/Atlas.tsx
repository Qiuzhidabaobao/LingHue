import { useEffect, useMemo, useState } from 'react';
import { atlasCategories, linkedAssets, type AtlasEntry } from '@shared/atlas';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { flushDrawQueue, useQueueStore } from '../../store/queueStore';
import { Thumb } from './Thumb';
import { copyReferenceFiles } from '../../utils/referenceCopy';
import { openEditorForPath } from '../../utils/openFile';
import { useAtlas } from './useAtlas';
import './atlas.css';

const pageSize=60;
export default function Atlas(){
  const atlas=useAtlas(true);
  const [category,choose]=useState('全部');
  const [query,search]=useState('');
  const [source,setSource]=useState('全部');
  const [current,select]=useState('');
  const [page,setPage]=useState(0);
  const [links,link]=useState<string[]>([]);
  const [warning,warn]=useState('');
  const project=useProjectStore(s=>s.info?.filePath);
  const [busy,setBusy]=useState(false);
  const notify=useUiStore(s=>s.notify);
  const groups=useMemo(()=>{
    const all=new Map<string,AtlasEntry[]>();
    for(const file of atlas.values()){
      if(!/\.png$|\/(?:models|blockstates|items)\/.+\.json$/i.test(file.path))continue;
      const group=all.get(file.group)??[];
      group.push(file);all.set(file.group,group);
    }
    return [...all.values()].map(group=>group.sort((a,b)=>Number(b.path.endsWith('.png'))-Number(a.path.endsWith('.png'))||Number(b.project)-Number(a.project)));
  },[atlas]);
  const result=useMemo(()=>groups.filter(group=>group.some(f=>
    (category==='全部'||category===f.category) && (source==='全部'||(source==='项目'?f.project:f.reference)) &&
    query.trim().toLowerCase().split(/\s+/).every(q=>f.search.includes(q))
  )),[groups,category,query,source]);
  const count=Math.ceil(result.length/pageSize);
  const activePage=Math.max(0,Math.min(page,count-1));
  const visible=result.slice(activePage*pageSize,(activePage+1)*pageSize);
  const selected=visible.find(g=>g[0].group===current)??visible[0];
  const cover=selected?.[0];
  useEffect(()=>{
    let alive=true;
    link([]);warn('');
    if(!selected)return;
    const todo=new Set(selected.map(f=>f.path));
    void (async()=>{
      let failed=0;
      for(const path of todo){
        if(!alive)return;
        const file=atlas.get(path);
        if(!file||!path.endsWith('.json')||file.size>2_000_000)continue;
        try {
          const data=await (file.project?api.project:api.reference).readFile(path);
          for(const dep of linkedAssets(new TextDecoder().decode(data))){
            if(todo.size<128 && atlas.has(dep))todo.add(dep);
          }
        } catch {failed++;}
      }
      if(alive){link([...todo]);warn(failed?'部分模型解析失败，仍可查看同名文件。':todo.size>=128?'仅展开前 128 项。':'');}
    })();
    return ()=>{alive=false};
  },[selected,atlas]);
  const connected=[...new Set([...(selected??[]).map(f=>f.path),...links])].flatMap(p=>atlas.get(p)??[]);
  const textures=connected.filter(f=>f.path.endsWith('.png'));
  async function action(fn:()=>Promise<void>){
    setBusy(true);
    try{await fn()}catch(e){notify('error','操作未完成',errorMessage(e))}finally{setBusy(false)}
  }
  async function open(file:AtlasEntry,view=false) {
    if(!file.project){
      if (!window.confirm('复制原版文件到项目并打开？\n'+file.path))return;
      if(!await copyReferenceFiles([file.path]))return;
    }
    if(useProjectStore.getState().info?.filePath!==project)return;
    useUiStore.getState().setFileView('project');
    useProjectStore.getState().setActivePath(file.path,'project');
    if(view)useUiStore.getState().openEditor('preview');else openEditorForPath(file.path);
  }
  async function enqueue(){
    const q=useQueueStore.getState();
    const items=[...new Set([...q.queue,...textures.map(f=>f.path)])];
    if(items.length===q.queue.length)return notify('info','贴图已在队列中');
    useQueueStore.setState({queue:items,createdAt:new Date().toISOString(),source:{kind:textures.some(f=>!f.project)?'reference':'project',folder:'textures',scope:'custom'},scope:'custom',visibleInTree:true,customSelected:items});
    if(await flushDrawQueue())notify('success','已追加 '+(items.length-q.queue.length)+' 张贴图，队列共 '+items.length+' 项');
  }
  function reset(){setPage(0);select('')}
  return <section className="lh-atlas" aria-label="游戏资源图鉴">
    <header>
      <div><h2>游戏资源图鉴</h2><small>{result.length} 组资源</small></div>
      <input type="search" value={query} placeholder="搜索名称、拼音或资源 ID" aria-label="搜索图鉴" onChange={e=>{search(e.target.value);reset()}}/>
      <select value={source} aria-label="资源来源" onChange={e=>{setSource(e.target.value);reset()}}>
        <option value="全部">项目与原版</option><option>项目</option><option>原版</option>
      </select>
      <button onClick={()=>useUiStore.getState().openEditor('queue')}>绘制队列 ↗</button>
    </header>
    <nav>{['全部',...atlasCategories].map(c=><button key={c} aria-pressed={category===c} onClick={()=>{choose(c);reset()}}>{c}</button>)}</nav>
    {!cover?<div className="lh-doc-empty">无匹配资源。可在「绘制队列」导入参考包。</div>:
    <div className="lh-atlas-main">
      <section><div className="lh-atlas-grid lh-scroll" key={activePage+query+category+source}>
        {visible.map(([file,...others])=><button key={file.group} aria-pressed={file.group===cover.group} title={file.path} onClick={()=>select(file.group)}>
          {file.path.endsWith('.png')?<Thumb file={file}/>:<b>JSON</b>}
          <strong>{file.label}</strong><small>{file.id.split(':').at(-1)}</small>
          <em>{file.project?'项目':'原版'}{others.length?' · '+(others.length+1):''}</em>
        </button>)}
      </div>
      <footer><button disabled={!activePage} onClick={()=>setPage(activePage-1)}>上一页</button>
        <small>{activePage+1} / {count}</small><button disabled={activePage+1>=count} onClick={()=>setPage(activePage+1)}>下一页</button></footer></section>
      <aside className="lh-scroll">
        <h2>{cover.label}</h2><small>{cover.id}</small>
        {textures[0]&&<div className="lh-atlas-hero"><Thumb file={textures[0]}/></div>}
        <div className="lh-resource-actions">
          <button className="lh-btn primary sm" disabled={busy||!textures.length} onClick={()=>void action(()=>open(textures[0],true))}>3D 预览</button>
          <button disabled={busy||!textures.length} onClick={()=>void action(enqueue)}>＋ 整组加入队列</button>
        </div>
        <h3>关联文件 · {connected.length}</h3>
        {warning&&<p>{warning}</p>}
        {connected.map(f=><div className="lh-atlas-file" key={f.path}>
          {f.path.endsWith('.png')&&<Thumb file={f}/>}
          <button title={f.path} disabled={busy} onClick={()=>void action(()=>open(f))}>
            <strong>{f.path.split('/').at(-1)}</strong>
            <small>{f.project?'项目 · 编辑':'原版 · 复制并编辑'} · {f.path.includes('/blockstates/')?'方块状态':f.path.includes('/models/')?'模型':f.path.endsWith('.png')?'贴图':'配置'}</small>
          </button>
          {f.reference&&<button onClick={()=>{useProjectStore.getState().setActivePath(f.path,'reference');useUiStore.getState().openEditor('reference')}}>原版</button>}
        </div>)}
      </aside>
    </div>}
  </section>
}
