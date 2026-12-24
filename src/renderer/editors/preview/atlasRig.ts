import * as THREE from 'three';

/** Neutral UV mannequins. Their only visible pixels come from the open document. */
export const RIGS = {
  body: '人形 · 标准臂', slim: '人形 · 窄臂', animal: '四足 · 示例布局',
  armor: '装备 · 外甲', legs: '装备 · 护腿',
} as const;
export type Rig = keyof typeof RIGS;
export const PARTS = {all:'全身',head:'头部',body:'躯干',arms:'上肢',legs:'下肢'} as const;
export type Part = keyof typeof PARTS;
export const BIOMES = {
  plain: ['原色','#ffffff'], grass: ['草原','#90c966'], forest: ['森林','#67ac61'],
  swamp: ['沼泽','#73874f'], dry: ['干旱','#c8c17b'], snow: ['寒地','#88b8ad'],
} as const;
export type Biome = keyof typeof BIOMES;

/** Standard box unwrap, in local atlas pixels. +Z points towards the viewer. */
export function boxAtlasRects(u:number,v:number,w:number,h:number,d:number) {
  return [
    [u+d+w,v+d,d,h], [u,v+d,d,h],
    [u+d,v,w,d], [u+d+w,v+d,w,-d],
    [u+d,v+d,w,h], [u+2*d+w,v+d,w,h],
  ] as const;
}

export function buildAtlasRig(map:THREE.Texture, rig:Rig, part:Part, outer:boolean, square:boolean) {
  const group = new THREE.Group();
  const armor = rig==='armor'||rig==='legs';
  const modern = square && !armor && rig!=='animal';
  const height = modern ? 64:32;
  const material = new THREE.MeshLambertMaterial({map,alphaTest:.08});
  function add(id:Exclude<Part,'all'>, x:number,y:number,z:number, w:number,h:number,d:number, u:number,v:number,
    mirror=false, dilation=0) {
    if (part!=='all' && id!==part) return;
    const geometry = new THREE.BoxGeometry((w+dilation)/16,(h+dilation)/16,(d+dilation)/16);
    const uv = geometry.attributes.uv;
    boxAtlasRects(u,v,w,h,d).forEach(([left,top,width,h],i)=>{
      for (let n=0;n<4;n++) {
        const j=i*4+n;
        uv.setXY(j,(left+uv.getX(j)*width)/64,1-(top+(1-uv.getY(j))*h)/height);
      }
    });
    const mesh = new THREE.Mesh(geometry,material);
    mesh.position.set(x/16,y/16,z/16);
    mesh.name=id;
    if (mirror) mesh.scale.x=-1;
    group.add(mesh);
  }
  if (rig==='animal') {
    // Example 64×32 atlas. Head 6×6×6, body 8×9×12, shared legs 3×7×3.
    add('head',0,15,7,6,6,6,0,0);
    add('body',0,11,0,8,9,12,24,0);
    for (const side of [-1,1]) {
      add('arms',side*2.5,3.5,4,3,7,3,0,13,side>0);
      add('legs',side*2.5,3.5,-4,3,7,3,0,13,side>0);
    }
  } else {
    if (rig!=='legs') {
      add('head',0,28,0,8,8,8,0,0,false,armor?1:0);
      if (outer && !armor) add('head',0,28,0,8,8,8,32,0,false,1);
      const width=rig==='slim'?3:4;
      for (const left of [false,true]) {
        const x=(4+width/2)*(left?1:-1);
        add('arms',x,18,0,width,12,4,left&&modern?32:40,left&&modern?48:16,left&&!modern,armor ? 0.6:0);
        if (outer && modern) add('arms',x,18,0,width,12,4,left?48:40,left?48:32,false,.5);
      }
    }
    add('body',0,18,0,8,12,4,16,16,false,armor ? 0.7:0);
    if (outer && modern) add('body',0,18,0,8,12,4,16,32,false,.5);
    for (const left of [false,true]) {
      add('legs',left?2:-2,6,0,4,12,4,left&&modern?16:0,left&&modern?48:16,left&&!modern,armor ? 0.5:0);
      if (outer && modern) add('legs',left?2:-2,6,0,4,12,4,0,left?48:32,false,.5);
    }
  }
  if (!group.children.length) material.dispose();
  return group;
}

export function recommendedRig(path:string): Rig | 'block' | 'item' {
  if (/\/(?:models\/armor|entity\/equipment|armor)\//i.test(path))
    return /(?:layer_2|leggings)/i.test(path)?'legs':'armor';
  if (/\/textures\/items?\//i.test('/'+path)) return 'item';
  if (/\/entity\/.*(?:slim|narrow)/i.test(path)) return 'slim';
  if (/\/entity\/(?:player|humanoid)\//i.test(path)) return 'body';
  return 'block';
}