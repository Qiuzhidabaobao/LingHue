export interface PackStyle {
  palette: string[];
  brightness: number;
  contrast: number;
  saturation: number;
  tolerance: number;
  merge: boolean;
}
export const defaultStyle: PackStyle={palette:[],brightness:0,contrast:0,saturation:0,tolerance:16,merge:false};
export function parseStyle(raw:string): PackStyle {
  const obj=JSON.parse(raw);
  if(!obj || !Array.isArray(obj.palette)||obj.palette.length>128||!obj.palette.every((v:unknown)=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)))throw Error('无效的项目色板');
  for(const key of ['brightness','contrast','saturation','tolerance']){
    if(!Number.isInteger(obj[key])||obj[key]<(key==='tolerance'?0:-100)||obj[key]>100)throw Error('色彩参数超出范围');
  }
  return {palette:[...new Set<string>(obj.palette.map((p:string)=>p.toLowerCase()))],brightness:obj.brightness,contrast:obj.contrast,saturation:obj.saturation,tolerance:obj.tolerance,merge:obj.merge===true};
}
export function rgbHex(n:number){return '#'+n.toString(16).padStart(6,'0')}
const channels=(n:number)=>[n>>16,(n>>8)&255,n&255];
export function colorRamp(color:string) {
  const base=channels(parseInt(color.slice(1),16));
  return [-.6,-.4,-.2,0,.2,.4,.6].map(n=>rgbHex(base.reduce((rgb,c)=>256*rgb+Math.round(n<0?c*(1+n):c+(255-c)*n),0)));
}
export function countColors(data:Uint8ClampedArray,counts:Map<number,number>){
  for(let i=0;i<data.length;i+=4)if(data[i+3]){
    const rgb=(data[i]<<16)+(data[i+1]<<8)+data[i+2];
    if(counts.size<262144||counts.has(rgb))counts.set(rgb,(counts.get(rgb)??0)+1);
  }
}
export function adjustColors(data:Uint8ClampedArray,style:PackStyle){
  const palette=style.palette.map(hex=>channels(parseInt(hex.slice(1),16)));
  const out=data.slice();
  const scale=1+style.contrast/100, sat=1+style.saturation/100;
  const cache=new Map<number,number[]>();
  let distant=0,visible=0;
  for(let i=0;i<out.length;i+=4){
    if(!out[i+3])continue;
    visible++;
    const rgb=(out[i]<<16)+(out[i+1]<<8)+out[i+2];
    let value=cache.get(rgb);
    if(!value){
      const original=channels(rgb);
      const gray=.2126*original[0]+.7152*original[1]+.0722*original[2];
      let adjusted=original.map(c=>Math.max(0,Math.min(255,Math.round((gray+(c-gray)*sat-127.5)*scale+127.5+style.brightness*2.55))));
      let distance=Infinity,nearest=adjusted;
      for(const p of palette){
        const d=(adjusted[0]-p[0])**2+(adjusted[1]-p[1])**2+(adjusted[2]-p[2])**2;
        if(d<distance){nearest=p;distance=d}
      }
      const outside=distance>style.tolerance**2;
      if(style.merge&&!outside)adjusted=nearest;
      value=[...adjusted,Number(outside&&palette.length>0)];
      if(cache.size<65536)cache.set(rgb,value);
    }
    out[i]=value[0];out[i+1]=value[1];out[i+2]=value[2];distant+=value[3];
  }
  return {data:out,distant,visible};
}
