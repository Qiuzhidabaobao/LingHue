import { useState } from 'react';
import { gridSize, shortName } from './library';
import { anchors, titles, transform, type ElementBox, type Fields } from './layout';

export function Caption({box}: {box: ElementBox}) {
  const kind = Object.hasOwn(titles,box.kind) ? titles[box.kind] : box.kind;
  return <>{kind} · {shortName(box.name)}</>;
}

function Input({value, submit, numeric = false, percent = false}: {
  value: string; submit(v: string | number): void; numeric?: boolean; percent?: boolean;
}) {
  const [draft,set] = useState(value);
  const valid = !numeric || /^-?\d+(\.\d+)?$/.test(draft) || (percent && /^-?\d+(\.\d+)?%$/.test(draft));
  return <input value={draft} aria-invalid={!valid} title={percent ? '输入数字或百分比，按回车确认' : '按回车确认'}
    onChange={e=>set(e.target.value)}
    onBlur={()=>{
      if (!valid) set(value);
      else if (draft !== value) submit(numeric && !draft.endsWith('%') ? Number(draft) : draft);
    }}
    onKeyDown={e=>{
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') set(value);
    }}/>;
}

export function texturePath(box: ElementBox): string {
  const path=box.kind==='grid'?box.fields.cellTexture:box.fields.texture;
  return typeof path==='string'?path.replace(/\.png$/i,'')+'.png':'';
}

export function Properties({box, images, edit, openTexture}: {
  box: ElementBox; images: string[]; edit(values: Fields): void; openTexture(): void;
}) {
  const f = box.fields;
  const image = texturePath(box);
  const draw=image&&(images.includes(image)||image.startsWith('textures/ui/'))&&<>
    <button className="primary" onClick={openTexture}>{images.includes(image)?'编辑这张贴图 ↗':'复制原版贴图并绘制 ↗'}</button>
    <small>{image} · 使用同一图片的控件会一起更新。</small>
  </>;
  if(box.virtual)return <div className="bu-props"><strong><Caption box={box}/></strong>
    {draw}
    <small>此元素来自父级引用的模板。请在控件组中打开对应模板，或选择上一级调整整个组件。</small></div>;
  const pair = (name: 'size' | 'offset', labels: string[]) => {
    const data = f[name];
    const values = Array.isArray(data) ? data : name === 'offset' ? [0,0] : [box.w,box.h];
    return <div className="bu-pair">{labels.map((label,index)=><label key={label}>{label}
      <Input key={String(values[index])} numeric percent value={String(values[index])} submit={v=>{
        const items = [...values]; items[index] = v;
        edit({[name]:items});
      }}/>
    </label>)}</div>;
  };
  const color = (Array.isArray(f.color) ? f.color : [1,1,1]).slice(0,3);
  const state = f.anchor_from ?? 'center';
  const anchor = typeof state === 'string' && state === (f.anchor_to ?? 'center') ? anchors.indexOf(state) : -1;
  return <div className="bu-props">
    <strong><Caption box={box}/></strong>
    {draw}
    {box.source&&<small>来自 {box.source}，修改会作用于引用它的所有实例。</small>}
    {box.inherited && <small>此控件引用模板。修改仅覆盖当前实例，实际外观由游戏决定。</small>}
    {box.kind==='stack_panel'&&<label>排列方向<select value={String(f.orientation??'vertical')} onChange={e=>edit({orientation:e.target.value})}>
      <option value="horizontal">从左到右</option><option value="vertical">从上到下</option>
    </select></label>}
    {box.kind==='grid'&&<>
      <div className="bu-pair">{['列数','行数'].map((s,i)=><label key={s}>{s}
        <Input numeric key={gridSize(f)[i]} value={String(gridSize(f)[i])} submit={v=>{
          const dims=gridSize(f);dims[i]=Math.min(32,Math.max(1,Math.round(Number(v))));
          edit({grid_dimensions:dims});
        }}/></label>)}</div>
      <small>格子模板　{String(f.grid_item_template??'未指定')}<br/>物品来源　{String(f.collection_name??'无，仅重复图片')}<br/>更改格数不会改变游戏中的容器容量。</small>
    </>}
    {box.kind==='toggle'&&<label><input type="checkbox" checked={(f.$toggle_default_state??f.toggle_default_state)===true}
      onChange={e=>edit({[box.inherited?'$toggle_default_state':'toggle_default_state']:e.target.checked})}/>默认勾选</label>}
    {box.kind==='slider'&&<label>档数<Input numeric key={String(f.$slider_steps??f.slider_steps)}
      value={String(f.$slider_steps??f.slider_steps??10)} submit={v=>edit({[box.inherited?'$slider_steps':'slider_steps']:Math.max(1,Math.round(Number(v)))})}/></label>}
    {box.kind==='edit_box'&&<label>输入框名称<Input key={String(f.$text_box_name??f.text_box_name)}
      value={String(f.$text_box_name??f.text_box_name??'')} submit={v=>edit({[box.inherited?'$text_box_name':'text_box_name']:v})}/></label>}
    {['slider','toggle','edit_box'].includes(box.kind)&&<small>点「预览」试用。要改变游戏行为，还需对应界面的事件或数据绑定。</small>}
    {box.locked ? <><small>位置或尺寸由游戏计算，保留动态值。</small>
      {box.source&&Array.isArray(f.offset)&&f.offset.every(v=>typeof v==='number')&&pair('offset',['横移','纵移'])}
    </> : <>
      <div className="bu-anchor">
        <div className="bu-nine">{anchors.map((a,i)=><button key={a} className={anchor === i?'on':''}
          title={['左上','上方','右上','左侧','居中','右侧','左下','下方','右下'][i]}
          onClick={()=>edit(transform(box,box,a))}>{['↖','↑','↗','←','·','→','↙','↓','↘'][i]}</button>)}</div>
        <div>对齐到父元素<small>{anchor < 0 ? '当前使用两个不同的锚点' : '切换锚点时保持当前位置'}</small></div>
      </div>
      {pair('offset',['横移','纵移'])}
      {pair('size',['宽度','高度'])}
    </>}
    {(typeof f.layer === 'number'||f.layer === undefined) &&
      <label>层级<Input numeric key={String(f.layer)} value={String(f.layer ?? 0)} submit={v=>edit({layer:Math.trunc(Number(v))})}/></label>}
    {(typeof f.visible === 'boolean'||f.visible === undefined) &&
      <label><input type="checkbox" checked={f.visible !== false} onChange={e=>edit({visible:e.target.checked})}/>显示元素</label>}
    {box.kind === 'label' && <>
      {typeof f.text === 'string' && !/^[$#(]/.test(f.text) ?
        <label>内容<Input key={f.text} value={f.text} submit={v=>edit({text:v})}/></label> :
        <small>文字由游戏或变量提供，保留原始绑定。</small>}
      {color.length === 3 && color.every(n=>typeof n === 'number' && n>=0 && n<=1) &&
        <label>字色<input type="color" value={'#'+color.map(n=>Math.round(n*255).toString(16).padStart(2,'0')).join('')}
          onChange={e=>edit({color:[1,3,5].map(i=>Number((parseInt(e.target.value.slice(i,i+2),16)/255).toFixed(4)))})}/></label>}
      {(f.font_scale === undefined || typeof f.font_scale === 'number') &&
        <label>字号倍率<Input numeric key={String(f.font_scale)} value={String(f.font_scale ?? 1)}
          submit={v=>edit({font_scale:Math.max(0.1,Number(v))})}/></label>}
      {(typeof f.shadow === 'boolean'||f.shadow === undefined) &&
        <label><input type="checkbox" checked={f.shadow === true} onChange={e=>edit({shadow:e.target.checked})}/>文字阴影</label>}
    </>}
    {box.kind === 'image' && <>
      <small>贴图来源</small>
      {/^[$#(]/.test(image) ? <small>动态贴图，保留原始绑定。</small> :
        <select value={image} onChange={e=>edit({texture:e.target.value.slice(0,-4)})}>
          {!images.includes(image) && <option value={image}>{image || '选择图片'}（项目中未找到）</option>}
          {images.map(path=><option key={path}>{path}</option>)}
        </select>}
      {(f.nineslice_size === undefined || typeof f.nineslice_size === 'number') &&
        <label>九宫格边宽<Input numeric key={String(f.nineslice_size)} value={String(f.nineslice_size ?? 0)}
          submit={v=>edit({nineslice_size:Number(v)>0?Math.round(Number(v)):undefined})}/></label>}
      <small>九宫格保留四角，只拉伸中间区域。填 0 关闭。</small>
    </>}
    {box.kind === 'button' && <small>选择子文字来修改标题。新按钮仅有外观，游戏操作需要另行绑定。</small>}
    {Array.isArray(f.bindings) && <small>已保留 {f.bindings.length} 项游戏数据绑定。</small>}
  </div>;
}
