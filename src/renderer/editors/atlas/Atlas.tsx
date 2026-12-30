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
import { AtlasGroupThumb } from './AtlasBlockThumb';
import { useLazyAtlas } from '../../components/atlas/useLazyAtlas';
import { EMPTY_GRID_SELECTION, applyGridClickSelection, selectAllGridSelection } from '../../utils/gridSelection';
import { pruneRangeSelection } from '../../utils/rangeSelection';
import { useGridMarquee } from '../../components/selection/useGridMarquee';
import { GridMarqueeOverlay } from '../../components/selection/GridMarqueeOverlay';
import { buildCreatorAtlasGroups, effectiveCreatorAtlas } from './creatorAtlasGroups';
import { useCreatorBlockAnalysis } from './useCreatorBlockGroups';
import './atlas.css';

export default function Atlas(){
  const allFiles=useAtlas(true);
  const meta=useProjectStore(s=>s.info?.packMeta);
  const format=useProjectStore(s=>s.info?.packFormat);
  const atlas=useMemo(()=>meta ? effectiveCreatorAtlas(allFiles,meta,format??0) : allFiles,[allFiles,meta,format]);
  const [category,choose]=useState('全部');
  const [query,search]=useState('');
  const [source,setSource]=useState('全部');
  const [current,select]=useState('');
  const [links,link]=useState<string[]>([]);
  const [warning,warn]=useState('');
  const [gridSelection,setGridSelection]=useState(EMPTY_GRID_SELECTION);
  const project=useProjectStore(s=>s.info?.filePath);
  const assets=useMemo(()=>[...atlas].map(([path,file])=>({path,hash:file.hash,size:file.size})),[atlas]);
  const referenceId=useProjectStore(s=>{const ref=s.info?.reference;return ref?`${ref.sourcePath??''}@${ref.importedAt??''}`:'';});
  const [busy,setBusy]=useState(false);
  const notify=useUiStore(s=>s.notify);
  const projectAnalysis=useCreatorBlockAnalysis(project,assets,atlas);
  const groups=useMemo(()=>buildCreatorAtlasGroups(atlas,projectAnalysis,true),[atlas,projectAnalysis]);
  const result=useMemo(()=>groups.filter(group=>group.some(f=>
    (category==='全部'||category===f.category) && (source==='全部'||(source==='项目'?f.project:f.reference)) &&
    query.trim().toLowerCase().split(/\s+/).every(q=>f.search.includes(q))
  )),[groups,category,query,source]);
  const resultIds=useMemo(()=>result.map(group=>group[0].group),[result]);
  const itemsKey=useMemo(()=>resultIds.join('\n'),[resultIds]);
  const {gridRef,nearIds}=useLazyAtlas(itemsKey);
  const gridSelected=useMemo(()=>new Set(gridSelection.selected),[gridSelection.selected]);
  // Filters / source / search can hide groups: never keep hidden ones selected.
  useEffect(()=>{setGridSelection(previous=>pruneRangeSelection(resultIds,previous))},[resultIds]);
  const {rect:marqueeRect}=useGridMarquee({
    surfaceSelector:'.lh-atlas-grid',
    itemSelector:'[data-select-id]',
    orderIds:resultIds,
    getSelectedIds:()=>gridSelection.selected,
    onChange:(nextSelected,info)=>{
      setGridSelection(previous=>{
        const first=nextSelected[0]??null;
        const keepAnchor=info.additive&&previous.anchor!==null&&nextSelected.includes(previous.anchor);
        const anchor=keepAnchor?previous.anchor:first;
        if(previous.anchor===anchor&&previous.selected.length===nextSelected.length&&previous.selected.every((id,index)=>id===nextSelected[index]))return previous;
        return {selected:nextSelected,anchor};
      });
    },
    onBlankClick:()=>setGridSelection(EMPTY_GRID_SELECTION),
    onSelectAll:()=>setGridSelection(selectAllGridSelection(resultIds)),
    disabled:resultIds.length===0,
  });
  const selected=result.find(g=>g[0].group===current)??result[0];
  const cover=selected?.[0];
  useEffect(()=>{
    let alive=true;
    link([]);warn('');
    if(!selected)return;
    // The analyzer already followed all variants and applied child texture overrides.
    if(projectAnalysis.some(draft=>draft.group===selected[0].group && draft.kind!=='entity'))return;
    const todo=new Set(selected.map(f=>f.path));
    void (async()=>{
      let failed=0;
      for(const path of todo){
        if(!alive)return;
        const file=allFiles.get(path);
        if(!file||!path.endsWith('.json')||file.size>2_000_000)continue;
        try {
          const data=await (file.project?api.project:api.reference).readFile(path);
          for(const dep of linkedAssets(new TextDecoder().decode(data))){
            const target=atlas.get(dep);
            if(todo.size<128 && target)todo.add(target.path);
          }
        } catch {failed++;}
      }
      if(alive){link([...todo]);warn(failed?'部分模型解析失败，仍可查看同名文件。':todo.size>=128?'仅展开前 128 项。':'');}
    })();
    return ()=>{alive=false};
  },[selected,atlas,allFiles,projectAnalysis]);
  const connected=[...new Set([...(selected??[]).map(f=>f.path),...links])].flatMap(p=>allFiles.get(p)??[]);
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
    if (view && project && cover) {
      useUiStore.getState().setPreviewModelPreference({
        projectPath: project, texturePath: file.path, id: '', atlasGroup: cover.group,
      });
      useUiStore.getState().openEditor('preview');
    } else openEditorForPath(file.path);
  }
  async function enqueue(){
    const q=useQueueStore.getState();
    const items=[...new Set([...q.queue,...textures.map(f=>f.path)])];
    if(items.length===q.queue.length)return notify('info','贴图已在队列中');
    useQueueStore.setState({queue:items,createdAt:new Date().toISOString(),source:{kind:textures.some(f=>!f.project)?'reference':'project',folder:'textures',scope:'custom'},scope:'custom',visibleInTree:true,customSelected:items});
    if(await flushDrawQueue())notify('success','已追加 '+(items.length-q.queue.length)+' 张贴图，队列共 '+items.length+' 项');
  }
  function reset(){select('')}
  return <section className="lh-atlas" aria-label="游戏资源图鉴">
    <header>
      <div><h2>游戏资源图鉴</h2><small>{result.length} 组资源 · 已选 {gridSelection.selected.length}</small></div>
      <input type="search" value={query} placeholder="搜索名称、拼音或资源 ID" aria-label="搜索图鉴" onChange={e=>{search(e.target.value);reset()}}/>
      <select value={source} aria-label="资源来源" onChange={e=>{setSource(e.target.value);reset()}}>
        <option value="全部">项目与原版</option><option>项目</option><option>原版</option>
      </select>
      <button onClick={()=>setGridSelection(selectAllGridSelection(resultIds))} disabled={resultIds.length===0} title="全选当前筛选结果（Ctrl+A）">全选</button>
      <button onClick={()=>useUiStore.getState().openEditor('queue')}>绘制队列 ↗</button>
    </header>
    <nav>{['全部',...atlasCategories].map(c=><button key={c} aria-pressed={category===c} onClick={()=>{choose(c);reset()}}>{c}</button>)}</nav>
    {!cover?<div className="lh-doc-empty">无匹配资源。可在「绘制队列」导入参考包。</div>:
    <div className="lh-atlas-main">
      <section><div className="lh-atlas-grid lh-scroll" ref={gridRef} key={query+category+source}>
        {result.map(group=>{const [file,...others]=group;const near=nearIds.has(file.group);
          return <button key={file.group} data-select-id={file.group} className={file.group===cover.group?'is-current':undefined} aria-pressed={gridSelected.has(file.group)} aria-label={near?undefined:file.label} title={file.path} onClick={event=>{
            const keys={shiftKey:event.shiftKey,ctrlKey:event.ctrlKey,metaKey:event.metaKey};
            select(file.group);
            setGridSelection(previous=>applyGridClickSelection(resultIds,previous,file.group,keys));
          }}>
            {near&&<><AtlasGroupThumb group={group} atlas={atlas} root={project} reference={referenceId}/>
              <strong>{file.label}</strong><small>{file.id.split(':').at(-1)}</small>
              <em>{file.project?'项目':'原版'}{others.length?' · '+(others.length+1):''}</em></>}
          </button>;})}
      </div></section>
      <aside className="lh-scroll">
        <h2>{cover.label}</h2><small>{cover.id}</small>
        {selected&&<div className="lh-atlas-hero"><AtlasGroupThumb group={selected} atlas={atlas} root={project} reference={referenceId}/></div>}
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
    <GridMarqueeOverlay rect={marqueeRect}/>
  </section>
}
