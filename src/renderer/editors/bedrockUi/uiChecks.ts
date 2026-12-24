import { parse, type ParseError } from 'jsonc-parser';
import { patch, record, type ElementBox, type Sheet, type Rect } from './layout';
import { bindings, previewValue } from './library';

export const devices = [
  {name:'电脑 · 16:9',w:384,h:216},
  {name:'手机 · 20:9',w:480,h:216},
  {name:'平板 · 4:3',w:320,h:240},
  {name:'宽屏 · 21:9',w:504,h:216},
];
export function screenFrame(sheet:Sheet|undefined,index:number):Rect {
  const d = devices[index]??devices[0];
  const scale=sheet?.scene?.container?Math.max(1,252/d.h):1;
  return {w:Math.round(d.w*scale),h:Math.round(d.h*scale),x:0,y:0};
}

export function checkLayout(boxes:ElementBox[], viewport:Rect, images:Map<string,string>, values:Record<string,string>) {
  const issues:{box:ElementBox;message:string}[]=[];
  let hiddenLevel=Infinity;
  for (const box of boxes) {
    if (box.level>hiddenLevel) continue;
    hiddenLevel=Infinity;
    const visibility=bindings(box.fields)['#visible'];
    if (box.hidden||previewValue(visibility,values)==='false') { hiddenLevel=box.level;continue; }
    if (box.virtual || box.fields.alpha===0) continue;
    if (!box.locked && !visibility && box.w>0 && box.h>0 && (
      box.x<-.01 || box.y<-.01 || box.x+box.w>viewport.w+.01 || box.y+box.h>viewport.h+.01
    )) issues.push({box,message:'超出屏幕'});
    const tex=box.raw.texture;
    if (box.kind==='image' && typeof tex==='string' && /^textures\/[\w./-]+$/.test(tex) &&
        !tex.startsWith('textures/ui/') && !images.has(tex.replace(/\.png$/i,'')+'.png')) {
      issues.push({box,message:'项目内未找到图片'});
    }
  }
  return issues;
}

export function copyTexturePath(source:string, paths:Iterable<string>) {
  const taken=new Set(Array.from(paths,p=>p.toLowerCase()));
  const name=(source.split('/').pop()??'').replace(/\.png$/i,'').replace(/[^\w-]/g,'_').slice(0,48)||'image';
  const prefix='textures/ui/'+name+'_lh_';
  let n=1;
  while(taken.has(prefix.toLowerCase()+n+'.png'))n++;
  return prefix+n+'.png';
}

export function isolationWarning(box:ElementBox):string {
  if (box.kind!=='image') return '网格共享模板图片，请在图片控件中编辑。';
  if (box.virtual || box.inherited || box.source || box.path.length<2) return '模板图片无法单独修改，请在当前实例添加独立图片。';
  if (typeof box.raw.texture!=='string' || box.raw.texture!==box.fields.texture ||
    !/^textures\/(?:[\w.-]+\/)*[\w.-]+$/.test(box.raw.texture) ||
    box.raw.texture.split('/').some(s=>s==='..'||s==='.') ||
    Array.isArray(box.raw.bindings)&&box.raw.bindings.length) {
    return '图片由变量或绑定控制，无法单独替换。';
  }
  return '';
}

export function isolateTexture(text:string,box:ElementBox,copy:string) {
  const warning=isolationWarning(box);
  if (warning) throw Error(warning);
  if (!/^textures\/ui\/[\w-]+\.png$/.test(copy)) throw Error('独立图片路径无效。');
  return patch(text,box,{texture:copy.slice(0,-4)});
}

/** Literal project references only. In-game and computed data are not counted. */
export function countUiReferences(text:string,texture:string,template:string,local:boolean) {
  const errors:ParseError[]=[];
  const data:unknown=parse(text,errors,{allowTrailingComma:true});
  if (errors.length || !record(data)) throw Error('无法读取界面引用');
  const queue:unknown[]=[data];
  const name=template.split('@')[0];
  let count=0;
  let shared=false;
  const seenTemplate=(s:string)=>!!name&&(s===name&&local||s.endsWith('.'+name));
  const path=texture.replace(/\.png$/i,'');
  while(queue.length){
    const value=queue.pop();
    if (!value || typeof value!=='object') continue;
    for (const [key,item] of Object.entries(value)) {
      if (key.includes('@') && seenTemplate(key.split('@')[1])) shared=true;
      if (typeof item==='string') {
        if (key==='texture'&&item.replace(/\.png$/i,'')===path) count++;
        if (seenTemplate(item)) shared=true;
      } else if (item&&typeof item==='object') queue.push(item);
    }
  }
  return {count,shared};
}