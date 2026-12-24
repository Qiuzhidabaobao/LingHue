import * as THREE from 'three';
import { resolveFaceTexture, textureRefToPath, type DisplaySlot, type FlatModel } from '@shared/model/modelFormat';
import { buildModelGroup, collectTextureRefs } from '../model/sceneBuilder';
import { previewTransform, type Transform } from './itemDisplay';

export function itemGeometry(model: FlatModel | undefined, textures: Map<string,THREE.Texture|null>,
  assetPath:string|undefined, active:THREE.Texture) {
  const maps = new Map(textures);
  const group = new THREE.Group();
  if (model) {
    for (const ref of collectTextureRefs(model,model.textures)) {
      if (textureRefToPath(ref)===assetPath) maps.set(ref,active);
    }
    if (model.elements.length) {
      const built=buildModelGroup(model.elements,model.textures,maps).root;
      built.position.setScalar(-.5);
      group.add(built);
      return group;
    }
  }
  // Layered transparent icon, each layer rendered in its own plane. Never bake
  // transparency into a box, which would leave solid edges around the icon.
  const layers = model ? Object.keys(model.textures).filter(k=>/^layer\d+$/.test(k))
    .sort((a,b)=>Number(a.slice(5))-Number(b.slice(5))) : [];
  if (!layers.length) layers.push('');
  for (const [i,layer] of layers.entries()) {
    const ref = layer && model ? resolveFaceTexture('#'+layer,model.textures):null;
    const map = layer ? ref && maps.get(ref) : active;
    if (!map) continue;
    const item = new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({
      map,side:THREE.DoubleSide,alphaTest:.05,transparent:true,
    }));
    item.position.z=i*.002;
    group.add(item);
  }
  return group;
}

/** Simple studio props, independent of any game assets. The placement pivot
 * stays fixed when adjusting display values, even for asymmetric geometry. */
export function presentation(slot:DisplaySlot,item:THREE.Group, second?:THREE.Group) {
  const root=new THREE.Group();
  const mount=new THREE.Group();
  root.add(mount);
  mount.add(item);
  const side=slot.endsWith('_lefthand')?-1:1;
  const first=slot.startsWith('first');
  const box=(w:number,h:number,d:number,x:number,y:number,z:number,color:string)=>{
    const obj=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshLambertMaterial({color}));
    obj.position.set(x,y,z);
    root.add(obj);
    return obj;
  };
  const cloth='#4f7384', shadow='#263b4a', lining='#91aeb2';
  if (slot==='gui' || slot==='fixed') {
    const frame=slot==='fixed';
    const size=frame?1.56:1.35;
    box(size,size,.08,0,0,-.28,frame?'#916549':shadow);
    box(size-.14,size-.14,.06,0,0,-.21,frame?'#624438':'#0d1e29');
    if (!frame) {
      for (const sign of [-1,1]) {
        box(.25,size,.05,1*sign,0,-.28,shadow);
        box(.17,size-.14,.05,1.04*sign,0,-.22,'#0d1e29');
      }
    }
  } else if (slot==='ground') {
    const disc=new THREE.Mesh(new THREE.CylinderGeometry(.93,.99,.08,48),new THREE.MeshLambertMaterial({color:cloth}));
    disc.position.y=-.52;
    root.add(disc);
    mount.scale.setScalar(.74);
    mount.rotation.y=-.34;
  } else if (slot==='head') {
    box(.69,.69,.69,0,-.14,-.04,lining);
    box(.34,.22,.32,0,-.59,-.04,shadow);
    box(1.26,.3,.58,0,-.85,-.04,cloth);
    mount.position.y=.25;
  } else if (first) {
    box(.29,.27,.88,side*.45,-.61,.22,cloth).rotation.x=.7;
    box(.31,.28,.16,side*.36,-.4,0,shadow).rotation.x=.7;
    box(.32,.25,.31,side*.31,-.29,-.02,lining);
    mount.position.set(side*.24,.09,.10);
    mount.rotation.y=-side*.28;
  } else {
    box(.61,.72,.36,-side*.16,-.05,0,cloth);
    box(.37,.34,.33,-side*.16,.51,0,lining);
    for (const dir of [-1,1]) {
      box(.24,.56,.3,-side*.16+dir*.16,-.69,0,shadow);
      box(.21,.59,.26,-side*.16+dir*.44,-.005,.04,cloth).rotation.x=-.18;
      box(.22,.19,.23,-side*.16+dir*.44,-.34,.11,lining);
    }
    mount.position.set(side*.36,-.10,.32);
    mount.scale.setScalar(.8);
    mount.rotation.y=-side*.32;
  }
  if (second && slot.endsWith('hand')) {
    const other=new THREE.Group();
    other.add(second);
    root.add(other);
    if (first) {
      // The neutral pair of hands holds two independent article pivots.
      for (const child of root.children.slice(1,-1)) {
        child.position.x+=side*.30;
        const mirror=child.clone();
        mirror.position.x=-child.position.x;
        root.add(mirror);
      }
      mount.position.x=side*.61;
    } else {
      for (const child of root.children.slice(1,-1)) child.position.x+=side*.16;
      mount.position.x=side*.53;
      mount.scale.setScalar(.73);
    }
    other.position.copy(mount.position);
    other.position.x*=-1;
    other.rotation.y=-mount.rotation.y;
    other.scale.copy(mount.scale);
  }
  return root;
}

export function applyDisplay(object:THREE.Object3D, slot:DisplaySlot, params:Transform) {
  const {translation,rotation,scale}=previewTransform(params,slot);
  object.position.set(...translation);
  object.rotation.set(THREE.MathUtils.degToRad(rotation[0]),THREE.MathUtils.degToRad(rotation[1]),
    THREE.MathUtils.degToRad(rotation[2]),'XYZ');
  object.scale.set(...scale);
}