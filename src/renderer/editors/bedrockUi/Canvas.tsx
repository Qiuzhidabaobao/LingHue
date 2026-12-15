import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { api, toBytes } from '../../api';
import { bytesToObjectUrl } from '../../utils/image';
import { ASSET_DRAG_MIME, readAssetDrag } from '../../utils/assetTransfer';
import { transform, type ElementBox, type Fields, type Rect, type Pair } from './layout';
import { texturePath } from './Properties';
import { bindings, gridSize, previewValue } from './library';
const LiveTexture=createContext<{path:string;url:string}|undefined>(undefined);

function ImageTile({path, slice, vanilla, repeat, progress}: {
  path: string; slice?: unknown;vanilla:boolean;repeat?:number[];progress?:boolean;
}) {
  const live=useContext(LiveTexture);
  const [saved, setUrl] = useState('');
  const url=live?.path===path&&live.url||saved;
  useEffect(()=>{
    let current = true;
    let image = '';
    const load=vanilla?api.project.vanillaUi(path).then(r=>r.data):api.project.readFile(path);
    void load.then(bytes=>{
      if (current) setUrl(image = bytesToObjectUrl(toBytes(bytes)));
    }).catch(()=>{ if (current) setUrl('error'); });
    return ()=>{ current = false; if (image) URL.revokeObjectURL(image); };
  },[path,vanilla]);
  if (repeat)return <div style={{width:'100%',height:'100%',backgroundImage:url&&url!=='error'?'url('+url+')':undefined,
    backgroundSize:(100/repeat[0])+'% '+(100/repeat[1])+'%'}}/>;
  if (progress&&(!url||url==='error'))return <div className="bu-progress"/>;
  if (!url || url === 'error') {
    if(path.includes('dialog_background'))return <div className="bu-window-bg"/>;
    if(path.endsWith('/cell_image.png'))return <div className="bu-window-cell"/>;
    return <span className="bu-placeholder" title={path}>{url ? '缺少图片' : '…'}</span>;
  }
  const edges = typeof slice === 'number' ? [slice] : Array.isArray(slice) && slice.length === 4 ? [slice[1],slice[2],slice[3],slice[0]] : [];
  if (edges.length && edges.every(n=>typeof n==='number' && n>=0) && edges.some(Boolean)) {
    return <div style={{width:'100%',height:'100%',borderStyle:'solid',borderWidth:edges.map(n=>n+'px').join(' '),
      borderImageSource:'url('+url+')',borderImageSlice:edges.join(' ')+' fill'}}/>;
  }
  return <img src={url} alt="" draggable={false}/>;
}

function Visual({item, images, values, preview,whole}: {item: ElementBox; images: Map<string,string>;values:Record<string,string>;preview:boolean;whole:boolean}) {
  const f = item.fields;
  const bound=bindings(f);
  const id=item.name.split('@')[0];
  if(whole&&item.kind==='custom'&&['heart_rend','armor_rend','hunger_rend'].includes(id)){
    return <span style={{fontSize:8,color:id==='heart_rend'?'#ff6464':id==='armor_rend'?'#eee':'#f4b965'}}>{(id==='heart_rend'?'♥':id==='armor_rend'?'◆':'●').repeat(10)}</span>;
  }
  if(whole&&id==='close')return <span>×</span>;
  if(item.kind==='factory'&&bound['#collection_length']){
    const n=Math.max(0,Math.min(20,Number(previewValue(bound['#collection_length'],values,'3'))||0));
    return <div className="bu-choices">{Array.from({length:n},(_,i)=><div key={i}>选项 {i+1}</div>)}</div>;
  }
  if(item.kind==='button'&&bound['#text'])return <span>{previewValue(bound['#text'],values,bound['#text'])}</span>;
  const tile=(path:string,repeat?:number[],progress=false)=>{
    const vanilla=!images.has(path);
    return !vanilla||/^textures\/ui\/(?:[\w-]+\/)*[\w.-]+\.png$/.test(path)?
      <ImageTile path={path} key={path+images.get(path)} slice={f.nineslice_size} {...{vanilla,repeat,progress}}/>:
      <span className="bu-placeholder">{typeof f.texture === 'string' ? f.texture : '图片'}</span>;
  };
  if(item.kind==='grid'){
    const repeat=gridSize(f);
    return <div className="bu-slots" style={{backgroundSize:100/repeat[0]+'% '+100/repeat[1]+'%'}}>
      {typeof f.cellTexture==='string'&&tile(f.cellTexture.replace(/\.png$/i,'')+'.png',repeat)}
    </div>;
  }
  if(item.kind==='toggle')return <input aria-label={item.name} type="checkbox" tabIndex={preview?0:-1}
    key={String(f.$toggle_default_state)} defaultChecked={(f.$toggle_default_state??f.toggle_default_state)===true}/>;
  if(item.kind==='slider')return <input aria-label={item.name} type="range" tabIndex={preview?0:-1}
    min="0" max={typeof f.$slider_steps==='number'?f.$slider_steps:typeof f.slider_steps==='number'?f.slider_steps:10}/>;
  if(item.kind==='edit_box')return <input aria-label={item.name} tabIndex={preview?0:-1} placeholder="输入文字"/>;
  if (item.kind === 'image') {
    const path = texturePath(item);
    if(!bound['#clip_ratio'])return tile(path);
    const cut=(1-Number(previewValue(bound['#clip_ratio'],values,'0.5')))*100+'%';
    const clip=f.clip_direction==='down'?cut+' 0 0 0':f.clip_direction==='up'?'0 0 '+cut+' 0':
      f.clip_direction==='right'?'0 0 0 '+cut:'0 '+cut+' 0 0';
    return <div style={{width:'100%',height:'100%',clipPath:'inset('+clip+')'}}>{tile(path,undefined,true)}</div>;
  }
  if (item.kind === 'label') {
    const color = Array.isArray(f.color) && f.color.slice(0,3).every(n=>typeof n === 'number') ?
      'rgb('+f.color.slice(0,3).map(n=>Math.round(n*255)).join(',')+')' : 'white';
    return <span style={{color,fontSize:9*(typeof f.font_scale==='number'?f.font_scale:1),textShadow:f.shadow?'1px 1px #111':undefined}}>
      {previewValue(bound['#text'],values,f.text==='container.inventory'?'物品栏':f.text==='$container_title'?'箱子':typeof f.text === 'string'? f.text:item.name)}</span>;
  }
  if(Array.isArray(f.controls))return null;
  if(whole)return null;
  if(item.kind==='custom')return <span className="bu-placeholder">{String(f.renderer??item.name)}</span>;
  if (item.inherited) return <span className="bu-placeholder">{item.name}</span>;
  return null;
}

interface Drag { start: Pair; box: ElementBox; handle: string; next: Rect }
export function Canvas({viewport,boxes,selected,select,edit,images,drop,preview,grid,scene,zoom,values={},whole=false,live,paint,pick}: {
  pick?(key:string):void;
  whole?:boolean;live?:{path:string;url:string};paint?(item:ElementBox):void;
  values?:Record<string,string>;
  viewport: Rect; boxes: ElementBox[]; selected?: ElementBox; select(key:string):void;
  edit(box:ElementBox,values:Fields):void; images:Map<string,string>; drop(file:string,position:Pair):void;
  preview:boolean; grid:boolean; scene:boolean; zoom:number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [drag, setDrag] = useState<Drag|null>(null);
  const view = useRef<HTMLDivElement>(null);
  const {w,h}=viewport;
  useLayoutEffect(()=>{
    const element = host.current!;
    const fit = ()=>setScale(Math.max(.1,Math.min((element.clientWidth-54)/w,(element.clientHeight-54)/h))*zoom);
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();
    return ()=>observer.disconnect();
  },[w,h,zoom]);
  const move = (event:React.PointerEvent) => {
    if (!drag) return;
    const dx = Math.round((event.clientX-drag.start[0])/scale);
    const dy = Math.round((event.clientY-drag.start[1])/scale);
    const {handle,box} = drag;
    const {x,y,w,h}=box;
    const next = {x,y,w,h};
    if (!handle) {next.x+=dx;next.y+=dy;}
    if (handle.includes('e')) next.w=Math.max(1,w+dx);
    if (handle.includes('s')) next.h=Math.max(1,h+dy);
    if (handle.includes('w')) {next.w=Math.max(1,w-dx);next.x=x+w-next.w;}
    if (handle.includes('n')) {next.h=Math.max(1,h-dy);next.y=y+h-next.h;}
    setDrag({...drag,next});
  };
  const current = drag?.next ?? selected;
  let hiddenLevel=Infinity;
  return <LiveTexture.Provider value={live}><div className="bu-host" ref={host}>
    <div className="bu-fit" style={{width:w*scale,height:h*scale}}>
      <div ref={view} className={'bu-view'+(scene?' scene':'')+(preview?' preview':'')+(whole?' whole':'')} style={{
        width:w,height:h,transform:'scale('+scale+')','--px':(1/scale)+'px',
      } as CSSProperties}
        onPointerDown={e=>{if(e.target===view.current && !preview)select('');}}
        onPointerMove={move} onPointerCancel={()=>setDrag(null)}
        onPointerUp={()=>{
          if(!drag)return;
          setDrag(null);
          const {box,next}=drag;
          if (box.x!==next.x||box.y!==next.y||box.w!==next.w||box.h!==next.h) edit(box,transform(box,next));
        }}
        onDragOver={e=>{if(!preview && e.dataTransfer.types.includes(ASSET_DRAG_MIME))e.preventDefault();}}
        onDrop={e=>{
          const asset=readAssetDrag(e.dataTransfer);
          if(preview||asset?.kind!=='texture'||!images.has(asset.path))return;
          e.preventDefault();e.stopPropagation();
          const area=view.current!.getBoundingClientRect();
          drop(asset.path,[Math.round((e.clientX-area.left)/scale-w/2),Math.round((e.clientY-area.top)/scale-h/2)]);
        }}>
        {scene && <div className="bu-land"><i/><i/><i/>{!whole&&<div>{Array.from({length:9},(_,i)=><b key={i}/>)}</div>}</div>}
        {grid && !preview && <div className="bu-grid"/>}
        {boxes.map((box,i)=>{
          if(box.level>hiddenLevel)return null;
          hiddenLevel=Infinity;
          if(box.hidden||preview&&previewValue(bindings(box.fields)['#visible'],values)==='false'){
            hiddenLevel=box.level;return null;
          }
          const active = selected?.key === box.key && !preview;
          const p = drag?.box.key === box.key ? drag.next : box;
          const z = typeof box.fields.layer==='number'?box.fields.layer:0;
          const silent=whole&&['panel','input_panel','stack_panel','引用','custom','factory','scroll_view'].includes(box.kind);
          const background=whole&&String(box.fields.texture).includes('dialog_background');
          const draw=paint&&(box.kind==='image'||box.fields.cellTexture);
          const pickable=preview&&pick&&!['toggle','edit_box','slider'].includes(box.kind);
          return <div key={box.key} className={'bu-item '+(box.kind==='button'?'button':'')+(active?' selected':'')+(box.locked?' locked':'')}
            title={pickable?'单击编辑 '+box.name:preview?undefined:box.name+(draw?' · 双击绘制贴图':'')}
            onClick={pickable?()=>pick(box.key):undefined}
            onDoubleClick={draw?()=>paint?.(box):undefined}
            style={{left:p.x,top:p.y,width:p.w,height:p.h,zIndex:active&&!background&&!box.fields.controls ? 1000000 : background?1:2+i+Math.max(0,Math.min(500,z))*boxes.length,
              pointerEvents:silent&&!active?'none':undefined,
              justifyContent:whole&&box.kind==='label'&&box.fields.anchor_to==='top_left'?'flex-start':undefined,
              cursor:pickable?'pointer':undefined,
              opacity:typeof box.fields.alpha === 'number'?box.fields.alpha:1}}
            onPointerDown={e=>{
              if(preview||e.button!==0)return;
              if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
              e.preventDefault();
              select(box.key);
              if(box.locked)return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({start:[e.clientX,e.clientY],box,next:box,handle:(e.target as HTMLElement).dataset.handle??''});
            }}>
            <Visual item={box} images={images} values={values} preview={preview} whole={whole}/>
            {active && !box.locked && ['nw','n','ne','e','se','s','sw','w'].map((dir,i)=>
              <i key={dir} data-handle={dir} style={{cursor:dir+'-resize',left:[0,50,100,100,100,50,0,0][i]+'%',top:[0,0,0,50,100,100,100,50][i]+'%'}}/>)}
          </div>;
        })}
      </div>
    </div>
    <div className="bu-coords">{w} × {h}　{Math.round(scale*100)}% {current && !preview &&
      '　X '+Math.round(current.x)+'　Y '+Math.round(current.y)+'　'+Math.round(current.w)+' × '+Math.round(current.h)}</div>
  </div></LiveTexture.Provider>;
}
