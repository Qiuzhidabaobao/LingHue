import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, readTextFile } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import { readProjectTextureImage, fileToRgbaImage } from '../../utils/textureAsset';
import { encodeMaterialPng } from '../materialMaps/pbr';
import { bresenham, cloneImage, createImage, nearestResample, writePixel } from '../texture/core/pixels';
import type { Point, RgbaImage } from '../texture/core/types';
import { parseMetadata } from '../texture/core/flipbook';
import { buildFont, codepoint, fontData, fontPaths, readGlyphs, record } from './bitmapFont';

function draw(canvas: HTMLCanvasElement, image: RgbaImage) {
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
}

const hex = (char: string) => 'U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
const clamp = (v: string) => Math.min(128, Math.max(1, Math.trunc(Number(v) || 1)));
const first = '\ue000';

export default function BitmapFontTool() {
  const info = useProjectStore(s => s.info);
  const [namespace, setNamespace] = useState('minecraft');
  const [font, setFont] = useState('default');
  const [sheet, setSheet] = useState('linghue');
  const [size, setSize] = useState(16);
  const [height, setHeight] = useState(8);
  const [ascent, setAscent] = useState(7);
  const [columns, setColumns] = useState(16);
  const [input, setInput] = useState('U+E001');
  const [char, setChar] = useState(first);
  const [glyphs, setGlyphs] = useState(() => new Map([[first, createImage(16,16)]]));
  const [color, setColor] = useState('#ffffff');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState(first);
  const [loaded, setLoaded] = useState<{path:string; hash:string}>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const last = useRef<Point | null>(null);
  const history = useRef<Array<Map<string,RgbaImage>>>([]);
  const active = glyphs.get(char)!;
  const set = (next: Map<string,RgbaImage>, remember = true) => {
    if (remember) history.current = [...history.current.slice(-39),glyphs];
    setGlyphs(next);
    setStatus('有未写入的字形');
  };
  const update = (image: RgbaImage, remember = true) => set(new Map(glyphs).set(char,image),remember);

  useEffect(() => {
    if (canvas.current) draw(canvas.current,active);
    const target = preview.current;
    if (!target) return;
    const text = [...sample].slice(0,36);
    target.width = Math.max(1,text.length)*(size+1);
    target.height = size;
    const ctx = target.getContext('2d')!;
    text.forEach((c,i) => {
      const image = glyphs.get(c);
      if (image) ctx.putImageData(new ImageData(new Uint8ClampedArray(image.data),size,size),i*(size+1),0);
    });
  }, [active,glyphs,size,sample]);

  if (!info || info.workMode === 'bedrock') return <p>位图字体仅支持 Java 版。</p>;
  const files = info.files.filter(f => /^assets\/[^/]+\/font\/.+\.json$/.test(f.path));
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatus('');
    try { await fn(); } catch (err) { setStatus(errorMessage(err)); } finally { setBusy(false); }
  };
  const paint = (event: React.PointerEvent<HTMLCanvasElement>, start: boolean) => {
    if (!start && !last.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = {
      x:Math.max(0,Math.min(size-1,Math.floor((event.clientX-bounds.left)*size/bounds.width))),
      y:Math.max(0,Math.min(size-1,Math.floor((event.clientY-bounds.top)*size/bounds.height))),
    };
    const origin = last.current ?? point;
    const image = cloneImage(active);
    const rgb = parseInt(color.slice(1),16);
    for (const {x,y} of bresenham(origin.x,origin.y,point.x,point.y)) {
      writePixel(image,x,y,event.buttons & 2 ? [0,0,0,0] : [rgb>>>16,(rgb>>>8)&255,rgb&255,255]);
    }
    update(image,start);
    last.current = point;
  };
  const load = () => run(async () => {
    const {json,png,file} = fontPaths(namespace,font,sheet);
    const data = fontData(parseMetadata(await readTextFile(json)));
    const provider = data.providers.find(p => record(p) && p.type === 'bitmap' && p.file === file);
    if (!record(provider)) {
      const choices = data.providers.flatMap(p => record(p) && p.type === 'bitmap' ? [String(p.file)] : []);
      throw Error('未找到图集。可选图集　' + (choices.join('、') || '无'));
    }
    const result = readGlyphs(await readProjectTextureImage(png), provider.chars);
    const hash = info.files.find(f => f.path === png)?.hash;
    if (!hash) throw Error('请刷新项目。');
    if (history.current.length && !window.confirm('载入会覆盖未保存的字形，继续？')) return;
    setLoaded({path:png,hash});
    setSize(result.size); setColumns(result.columns);
    setHeight(Number(provider.height ?? 8)); setAscent(Number(provider.ascent ?? 7));
    setGlyphs(result.glyphs);
    setChar(result.glyphs.keys().next().value!);
    setSample([...result.glyphs.keys()].slice(0,10).join(''));
    history.current = [];
    setStatus('已载入 ' + result.glyphs.size + ' 个字符');
  });
  const save = () => run(async () => {
    const {json,png,file} = fontPaths(namespace,font,sheet);
    ensureResourceEditsHaveNoDrafts([json,png]);
    const existing = info.files.find(f => f.path === json);
    const old = info.files.find(f => f.path === png);
    if (old && (loaded?.path !== png || loaded.hash !== old.hash)) throw Error('图集已存在或已更改，请载入或改名。');
    const data = existing ? fontData(parseMetadata(await readTextFile(json))) : {providers:[]};
    const out = buildFont(data,file,glyphs,columns,height,ascent);
    if (!out.sheet.data.some((v,i) => i%4 === 3 && v > 0)) throw Error('请先绘制至少一个像素。');
    if (!window.confirm('将写入 ' + glyphs.size + ' 个字形，保留其他字体条目。\n' + png + '\n' + json)) return;
    await api.project.applyResourceEdits(info.filePath, [
      {path:png,expectedHash:old?.hash ?? null,data:encodeMaterialPng(out.sheet.width,out.sheet.height,4,new Uint8Array(out.sheet.data))},
      {path:json,expectedHash:existing?.hash ?? null,data:new TextEncoder().encode(JSON.stringify(out.json,null,2)+'\n')},
    ]);
    await useProjectStore.getState().refresh();
    const hash = useProjectStore.getState().info?.files.find(f => f.path === png)?.hash;
    if (hash) setLoaded({path:png,hash});
    history.current = [];
    setStatus('已写入 ' + json + ' 和 ' + png);
  });
  return <fieldset disabled={busy} className="lh-resource-tool-body lh-recolor">
    <div className="lh-resource-actions">
      <label>命名空间<input value={namespace} onChange={e=>setNamespace(e.target.value)} /></label>
      <label>字体名<input list="lh-font-names" value={font} onChange={e=>setFont(e.target.value)} /></label>
      <datalist id="lh-font-names">{files.filter(f=>f.path.startsWith('assets/'+namespace+'/')).map(f=>
        <option key={f.path} value={f.path.slice(('assets/'+namespace+'/font/').length,-5)} />)}</datalist>
      <label>图集名（不含 .png）<input value={sheet} onChange={e=>setSheet(e.target.value)} /></label>
      <button className="lh-btn ghost" onClick={load}>载入现有图集</button>
      <button className="lh-btn primary" onClick={save}>写入字表和 PNG</button>
    </div>
    <p role="status">{status || '左键绘制，右键擦除。私用字符从 U+E000 开始。'}</p>
    <div className="lh-resource-columns">
      <section>
        <div className="lh-resource-actions">
          <strong>{hex(char)}</strong>
          <input aria-label="字形颜色" type="color" value={color} onChange={e=>setColor(e.target.value)} />
          <button className="lh-btn sm" disabled={!history.current.length} onClick={() => {
            const old = history.current.pop()!;
            setGlyphs(old);
            setSize(old.values().next().value!.width);
            if (!old.has(char)) setChar(old.keys().next().value!);
          }}>撤销</button>
          <button className="lh-btn sm" onClick={()=>update(createImage(size,size))}>清空</button>
          <button className="lh-btn sm" onClick={()=>void run(async()=>{await navigator.clipboard.writeText(char);setStatus('已复制字符 '+hex(char));})}>复制字符</button>
        </div>
        <canvas ref={canvas} aria-label="字形绘制网格" style={{width:'min(100%, 360px)',imageRendering:'pixelated',touchAction:'none',cursor:'crosshair',
          backgroundColor:'#202e39', backgroundSize:(100/size)+'% '+(100/size)+'%',
          backgroundImage:'linear-gradient(to right,#52616d 1px,transparent 1px),linear-gradient(to bottom,#52616d 1px,transparent 1px)'}}
          onPointerDown={e=>{if (!busy && [0,2].includes(e.button)) {e.currentTarget.setPointerCapture(e.pointerId);paint(e,true);}}}
          onPointerMove={e=>paint(e,false)} onLostPointerCapture={()=>{last.current=null;}} onContextMenu={e=>e.preventDefault()} />
        <label>导入 PNG（缩放至字格）<input type="file" accept=".png" onChange={e=>{
          const file=e.target.files?.[0];e.target.value='';
          if (file) void run(async()=>{ update(nearestResample(await fileToRgbaImage(file),size,size)); });
        }} /></label>
      </section>
      <section>
        <div className="lh-resource-actions">
          <label>字符或 Unicode 码位<input value={input} onChange={e=>setInput(e.target.value)} /></label>
          <button className="lh-btn" onClick={()=>void run(async()=>{
            const value=codepoint(input);
            if(!glyphs.has(value)) set(new Map(glyphs).set(value,createImage(size,size)));
            setChar(value);
            if(value.codePointAt(0)!<0x10ffff) setInput(hex(String.fromCodePoint(value.codePointAt(0)!+1)));
            setSample(s=>s.includes(value)?s:s+value);
          })}>添加或定位</button>
          <button className="lh-btn ghost" disabled={glyphs.size===1} onClick={()=>{
            const next=new Map(glyphs);next.delete(char);set(next);setChar(next.keys().next().value!);
          }}>移除当前字</button>
        </div>
        <div className="lh-resource-actions" style={{maxHeight:150,overflow:'auto'}}>
          {[...glyphs.keys()].map(key=><button className="lh-btn sm" key={key} aria-pressed={key===char}
            onClick={()=>setChar(key)}>{key} {hex(key)}</button>)}
        </div>
        <div className="lh-resource-actions">
          <label>像素边长<select value={size} onChange={e=>{
            const n=+e.target.value;
            set(new Map([...glyphs].map(([key,img])=>[key,nearestResample(img,n,n)])));setSize(n);
          }}>{[...new Set([size,8,12,16,24,32,48,64,128])].sort((a,b)=>a-b).map(n=><option key={n}>{n}</option>)}</select></label>
          <label>每行字数<input type="number" min={1} max={128} value={columns} onChange={e=>setColumns(clamp(e.target.value))}/></label>
          <label>显示高度<input type="number" min={1} max={128} value={height} onChange={e=>setHeight(clamp(e.target.value))}/></label>
          <label>基线 ascent<input type="number" max={height} value={ascent} onChange={e=>setAscent(+e.target.value)}/></label>
        </div>
        <label>当前字表预览<input value={sample} onChange={e=>setSample(e.target.value)} /></label>
        <canvas ref={preview} style={{maxWidth:'100%',width:(size+1)*Math.min([...sample].length,36)*3,imageRendering:'pixelated',background:'#202e39'}}/>
        <p>assets/{namespace}/font/{font}.json<br/>assets/{namespace}/textures/font/{sheet}.png</p>
      </section>
    </div>
  </fieldset>;
}
