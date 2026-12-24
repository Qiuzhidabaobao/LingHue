import { useMemo, useState } from 'react';
import { requiredTiles, textureRules, type RuleMethod, type RuleTile } from '@shared/textureRules';
import { useProjectStore } from '../../store/projectStore';
import { api, errorMessage } from '../../api';
import { Thumb } from '../atlas/Thumb';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import { projectWorkMode } from '../../utils/workMode';
import type { ResourceEdit } from '@shared/resourceTools';
import { decodePng } from '../../utils/image';

export default function TextureRulesTool() {
  const info = useProjectStore(s=>s.info)!;
  const pngs = useMemo(()=>info.files.filter(f=>/^assets\/[^/]+\/textures\/.+\.png$/.test(f.path)),[info.files]);
  const [block,setBlock]=useState('minecraft:glass');
  const [filter,search]=useState('');
  const [method,choose]=useState<RuleMethod>('ctm_compact');
  const [tiles,update]=useState<RuleTile[]>([]);
  const [busy,setBusy]=useState(false);
  const [status,note]=useState('');
  const files=new Map(info.files.map(f=>[f.path,f]));
  const exact=requiredTiles[method];
  const weighted=!exact;
  const sum=tiles.reduce((n,t)=>n+t.weight,0);
  const options=pngs.filter(f=>f.path.includes(filter.trim().toLowerCase()));
  const plan=useMemo(()=>{
    try{return {outputs:textureRules(block,method,tiles),error:''}}
    catch(e){return {outputs:[],error:errorMessage(e)}}
  },[tiles,block,method]);
  const clashes=plan.outputs.filter(f=>files.has(f.path));
  if(projectWorkMode(info)!=='java')return <div className="lh-resource-tool-body"><p>纹理规则仅支持 Java 版。</p></div>;
  function add(path:string){if(tiles.length<(exact??128)){update([...tiles,{path,weight:1}]);note('')}}
  async function save(){
    setBusy(true);note('');
    const root=info.filePath;
    try{
      if(!plan.outputs.length)throw Error(plan.error);
      const paths=[...tiles.map(t=>t.path),...plan.outputs.map(f=>f.path)];
      ensureResourceEditsHaveNoDrafts(paths);
      const edits:ResourceEdit[]=[];
      let size=0;
      const cache=new Map<string,Uint8Array>();
      for(const tile of tiles){
        if(cache.has(tile.path))continue;
        if(useProjectStore.getState().info?.filePath!==root)throw Error('项目已切换');
        if(!files.has(tile.path))throw Error('贴图已被移除，请重新选择');
        const data=await api.project.readFile(tile.path);
        const image=await decodePng(data);
        const {width,height}=image;image.close();
        if(method!=='vanilla' && (width!==height || (size && size!==width) || files.has(tile.path+'.mcmeta')))throw Error('请选择同尺寸的正方形静态贴图。');
        size=width;cache.set(tile.path,data);
      }
      for(const output of plan.outputs){
        const data=output.source?cache.get(output.source)!:new TextEncoder().encode(output.text!);
        edits.push({path:output.path,expectedHash:files.get(output.path)?.hash??null,data});
      }
      if(clashes.length && !window.confirm('以下 '+clashes.length+' 个文件已有内容，将先创建快照再覆盖。\n'+clashes.map(f=>f.path).join('\n')+'\n确认继续？'))return;
      if(useProjectStore.getState().info?.filePath!==root)throw Error('项目已切换');
      if(clashes.length)await api.snapshot.createIfChanged('生成纹理规则前 · '+block);
      ensureResourceEditsHaveNoDrafts(paths);
      await api.project.applyResourceEdits(root,edits);
      await useProjectStore.getState().refresh();
      note('已写入 '+edits.length+' 个文件 · '+block);
    }catch(e){note(errorMessage(e))}finally{setBusy(false)}
  }
  return <fieldset disabled={busy} className="lh-resource-tool-body lh-recolor">
    <div className="lh-resource-actions">
      <label>匹配方块<input value={block} onChange={e=>{setBlock(e.target.value.trim());note('')}}/></label>
      <label>规则类型<select value={method} onChange={e=>{choose(e.target.value as RuleMethod);note('')}}>
        <option value="ctm_compact">紧凑 CTM · 5 张</option><option value="ctm">完整 CTM · 47 张</option>
        <option value="horizontal">横向连接 · 4 张</option><option value="vertical">纵向连接 · 4 张</option>
        <option value="random">随机纹理 · OptiFine</option><option value="vanilla">随机纹理 · Java 原版</option>
      </select></label>
      <button className="lh-btn ghost sm" onClick={()=>{update([]);note('')}}>清空选槽</button>
    </div>
    <p>{method==='vanilla'?'仅支持无额外状态、六面同图的完整方块。将写入模型和方块状态。':'客户端需支持 OptiFine CTM。按编号添加静态 PNG，可重复。'}</p>
    <div className="lh-resource-columns">
      <section><label>从项目添加贴图<input placeholder="筛选路径" value={filter} onChange={e=>search(e.target.value)}/></label>
        <button className="lh-btn ghost sm" disabled={!options.length||options.length+tiles.length>(exact??128)} onClick={()=>update([...tiles,...[...options].sort((a,b)=>a.path.localeCompare(b.path,'en',{numeric:true})).map(f=>({path:f.path,weight:1}))])}>按编号添加筛选结果 · {options.length}</button>
        <div className="lh-resource-list lh-tile-source">{options.slice(0,120).map(f=><button key={f.path} title={f.path} disabled={tiles.length>=(exact??128)} onClick={()=>add(f.path)}><Thumb file={{...f,project:true}}/>{f.path.split('/').at(-1)}</button>)}</div>
        {options.length>120&&<small>仅显示前 120 张。</small>}
      </section>
      <section><h3>纹理顺序 · {tiles.length}{exact?' / '+exact:''}</h3>
        <div className="lh-resource-list">{tiles.map((t,i)=><div className="lh-resource-actions lh-tile-row" key={i}>
          <b>{i}</b>{files.has(t.path)&&<Thumb file={{...files.get(t.path)!,project:true}}/>}
          <span title={t.path}>{t.path.split('/').at(-1)}</span>
          {weighted&&<><input aria-label={'权重 '+i} type="number" min={1} max={10000} value={t.weight} onChange={e=>update(tiles.map((a,j)=>i===j?{...a,weight:Number(e.target.value)}:a))}/><small>{sum?(100*t.weight/sum).toFixed(1):0}%</small></>}
          <button className="lh-btn ghost sm" disabled={!i} onClick={()=>{const next=[...tiles];[next[i-1],next[i]]=[next[i],next[i-1]];update(next)}}>上移</button>
          <button className="lh-btn ghost sm" onClick={()=>update(tiles.filter((_,j)=>j!==i))}>移除</button>
        </div>)}</div>
        {plan.error?<p>{plan.error}</p>:<><pre className="lh-rule-code">{plan.outputs.at(-1)?.text}</pre>
          <details><summary>写入清单 · {plan.outputs.length} 项，其中 {clashes.length} 项已存在</summary>{plan.outputs.map(o=><p key={o.path}>{o.path}</p>)}</details></>}
        <button className="lh-btn primary" disabled={!plan.outputs.length} onClick={()=>void save()}>写入项目</button><p role="status">{status}</p>
      </section>
    </div>
  </fieldset>;
}
