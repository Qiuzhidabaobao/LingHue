import type { ElementBox } from './layout';
import { bindings, previewValue, samples } from './library';

export function Simulation({boxes,values,setValues}:{
  boxes:ElementBox[];values:Record<string,string>;setValues(next:Record<string,string>):void;
}){
  const inputs=new Map<string,string>();
  for(const box of boxes){
    const targets=bindings(box.fields);
    for(const target of ['#visible','#text','#clip_ratio','#collection_length']){
      if(targets[target])inputs.set(targets[target],target);
    }
  }
  return <div className="bu-props">
    <small>模拟数据不会写入项目。</small>
    {!inputs.size&&<p>当前区域无可模拟的绑定。</p>}
    {[...inputs].map(([key,type])=>{
      const progress=type==='#clip_ratio';
      const toggle=type==='#visible';
      const value=previewValue(key,values,progress?'0.5':toggle?'true':'');
      const update=(v:string)=>setValues({...values,[key]:v});
      return <label key={key} title={key}>{samples[key]?.[0]??key}
        {toggle?<input type="checkbox" checked={value!=='false'} onChange={e=>update(String(e.target.checked))}/>:
          progress?<><input type="range" min={0} max={1} step=".01" value={value} onChange={e=>update(e.target.value)}/>{Math.round(Number(value)*100)}%</>:
          <input value={value} placeholder={key} onChange={e=>update(e.target.value)}/>}
      </label>;
    })}
    {!!inputs.size&&<button onClick={()=>setValues({})}>恢复示例值</button>}
  </div>;
}
