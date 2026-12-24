import {useState} from 'react';
import {colorRamp, countColors, defaultStyle, parseStyle, rgbHex, type PackStyle} from '@shared/packStyle';
import {readProjectTextureImage} from '../../utils/textureAsset';
import {useProjectStore} from '../../store/projectStore';
import {errorMessage} from '../../api';

type Rule={from:string;to:string};
interface Props{
  root:string; paths:string[]; style:PackStyle; rules:Rule[]; useRules:boolean;
  update:(style:PackStyle,rules?:Rule[],useRules?:boolean)=>void;
}
const key=(root:string)=>'linghue.style.v1:'+root;
export function readStyle(root:string) {
  try{
    const raw=JSON.parse(localStorage.getItem(key(root))??'null');
    return unpack(raw);
  }catch{return {style:defaultStyle,rules:[],useRules:false}}
}
export function saveStandardPalette(root: string, palette: string[]) {
  const current = readStyle(root);
  const style = parseStyle(JSON.stringify({ ...current.style, palette }));
  localStorage.setItem(key(root), JSON.stringify({ ...current, style }));
  return style.palette;
}

function unpack(raw:{style:PackStyle;rules:Rule[];useRules:boolean}){
  const valid=(c:unknown)=>typeof c==='string' && /^#[a-f0-9]{6}$/i.test(c);
  if(!Array.isArray(raw.rules)||raw.rules.length>128||!raw.rules.every(r=>valid(r.from)&&valid(r.to)))throw Error('换色规则无效');
  return {style:parseStyle(JSON.stringify(raw.style)),rules:raw.rules,useRules:raw.useRules===true&&!!raw.rules.length};
}
export default function StylePanel({root,paths,style,rules,useRules,update}:Props){
  const [status,note]=useState('');
  const [color,pick]=useState('#78ad77');
  const [top,setTop]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const [preview,show]=useState(true);
  function patch(next:Partial<PackStyle>){update({...style,...next})}
  function add(...colors:string[]){patch({palette:[...new Set([...style.palette,...colors])].slice(0,128)})}
  async function analyze(){
    setBusy(true);
    try{
      const counts=new Map<number,number>();
      let skipped=0;
      for(const [i,path] of paths.entries()){
        if(useProjectStore.getState().info?.filePath!==root)return;
        if(i%10===0)note('统计中 '+i+' / '+paths.length);
        try{countColors((await readProjectTextureImage(path)).data,counts)}catch{skipped++}
      }
      const colors=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,32).map(entry=>rgbHex(entry[0]));
      setTop(colors);
      note('统计 '+(paths.length-skipped)+' 张 PNG · 跳过 '+skipped+' 张 · 常用色 '+colors.length+' 种'+(counts.size===262144?'（已达统计上限）':''));
    }finally{setBusy(false)}
  }
  function save(share:boolean){
    try{
      const raw=JSON.stringify({style,rules,useRules},null,2);
      if(!share){localStorage.setItem(key(root),raw);note('已保存本机项目预设');return}
      const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='LingHue-colors.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
      note('已请求导出预设');
    }catch(e){note(errorMessage(e))}
  }
  function swatches(colors:string[],remove=false){
    return <div className="lh-resource-actions">{colors.map(c=><button key={c} type="button" aria-label={c}
      title={c+(remove?' · 点击移除':' · 点击加入标准色')} className="lh-swatch" style={{background:c}}
      onClick={()=>{if(remove)patch({palette:colors.filter(v=>v!==c)});else add(c);pick(c)}}/>)}</div>
  }
  return <div className="lh-style-panel">
    <div className="lh-resource-actions">
      <button className="lh-btn ghost sm" aria-expanded={preview} onClick={()=>show(!preview)}>项目风格 {preview?'−':'＋'}</button>
      <button className="lh-btn ghost sm" onClick={()=>save(false)}>保存项目预设</button>
      <button className="lh-btn ghost sm" onClick={()=>save(true)}>导出预设</button>
      <label className="lh-btn ghost sm">导入预设<input type="file" hidden accept=".json" onChange={async e=>{
        const f=e.target.files?.[0];e.target.value='';if(!f)return;
        try{if(f.size>100000)throw Error('预设过大');const p=unpack(JSON.parse(await f.text()));update(p.style,p.rules,p.useRules);note('预设已导入')}catch(err){note(errorMessage(err))}
      }}/></label>
      <button className="lh-btn ghost sm" onClick={()=>{update(defaultStyle,undefined,false);note('已重置本次参数')}}>重置</button>
    </div>
    {preview&&<>
      <div className="lh-resource-actions">
        <button className="lh-btn ghost sm" disabled={!paths.length||busy} onClick={()=>void analyze()}>提取全包常用色</button>
        {!!top.length&&<button className="lh-btn ghost sm" onClick={()=>add(...top)}>加入全部常用色</button>}
        <input type="color" aria-label="标准色" value={color} onChange={e=>pick(e.target.value)}/>
        <button className="lh-btn ghost sm" onClick={()=>add(color)}>＋ 标准色</button>
        <button className="lh-btn ghost sm" onClick={()=>add(...colorRamp(color))}>＋ 七阶明暗</button>
      </div>
      {swatches(top)}
      <div className="lh-resource-actions"><strong>标准色 · {style.palette.length}/128</strong>{swatches(style.palette,true)}</div>
      <div className="lh-resource-actions">{([['brightness','亮度'],['saturation','饱和度'],['contrast','对比度'],['tolerance','色差容差']] as const).map(([k,name])=>
        <label key={k}>{name} {style[k]}<input type="range" value={style[k]} min={k==='tolerance'?0:-100} max={100} onChange={e=>patch({[k]:Number(e.target.value)})}/></label>)}
        <label><input type="checkbox" disabled={!style.palette.length} checked={style.merge} onChange={e=>patch({merge:e.target.checked})}/>合并相近色</label>
      </div>
      <p>预览标出超差像素。仅合并容差内的颜色，保留透明度。</p>
    </>}
    {status&&<p role="status">{status}</p>}
  </div>
}
