import * as THREE from 'three';
import { vanillaEntityModelCandidates } from '@shared/vanillaEntityModels';
import { specialPreviewKind } from './specialEntityPreview';
import type { EntityBounds } from './entityModelParse';

const aliases: Record<string,string> = {
  horse_v3:'horse', zombie_pigman:'zombified_piglin', wither_boss:'wither',
  pufferfish:'pufferfish_big', horse_skeleton:'skeleton_horse', horse_zombie:'zombie_horse',
  guardian_elder:'elder_guardian', sheep_fur:'sheep#wool', tropical_a:'tropical_fish_small',
  tropical_b:'tropical_fish_large', bogged_outer_layer:'bogged#outer', drowned_outer_layer:'drowned#outer',
  stray_overlay:'stray#outer', wolf_collar:'wolf', cat_collar:'cat#collar',
};
const dedicated = new Set(['donkey','mule','skeleton_horse','zombie_horse','zoglin','piglin_brute',
  'cave_spider','wandering_trader','illusioner','elder_guardian','trader_llama','minecart','trident','shield']);

/** Resolve Java layer IDs using the actual sheet, not just its Bedrock alias. */
export function javaLayerIds(path: string, group = ''): string[] {
  const file = path.replace(/\\/g,'/').toLowerCase();
  const match = /(?:^|\/)assets\/minecraft\/textures\/entity\/(.+)\.png$/.exec(file);
  if (!match) return [];
  const relative = match[1];
  const stem = relative.split('/').at(-1)!;
  if (relative.startsWith('equipment/') || relative.startsWith('banner/') || relative.startsWith('shield/')) return [];
  const special = specialPreviewKind(file);
  if (special === 'bed') return ['bed_head','bed_foot'];
  if (special === 'chest') return ['chest'];
  if (special === 'chest_left' || special === 'chest_right') return ['double_' + special];
  if (special === 'chest_double') return [];
  if (special) return [special.replace('raft','boat') + '/' + stem];
  if (relative.startsWith('shulker/shulker') && stem !== 'shulker_bullet') {
    return [group.includes(':block:') ? 'shulker_box' : 'shulker'];
  }
  if (relative === 'enderman/enderman_eyes') return ['enderman'];
  if (relative === 'spider_eyes') return ['spider'];
  if (relative === 'phantom_eyes') return ['phantom'];
  if (relative === 'enderdragon/dragon_eyes') return ['ender_dragon'];
  if (relative === 'creaking/creaking_eyes') return ['creaking'];
  if (relative === 'armorstand/wood') return ['armor_stand'];
  if (relative === 'bell/bell_body') return ['bell'];
  if (relative === 'enchanting_table_book') return ['book'];
  if (relative === 'end_crystal/end_crystal') return ['end_crystal'];
  if (relative === 'projectiles/arrow' || relative === 'projectiles/tipped_arrow') return ['arrow'];
  if (relative === 'shield_base' || relative === 'shield_base_nopattern') return ['shield'];
  if (/^fish\/tropical_[ab]_pattern_\d+$/.test(relative)) return [(stem.startsWith('tropical_b') ? 'tropical_fish_large' : 'tropical_fish_small') + '#pattern'];
  if (/^signs\/[a-z_]+$/.test(relative)) return ['sign/' + (group.endsWith('_wall_sign') ? 'wall/' : 'standing/') + stem];
  if (relative === 'pig/pig_saddle') return ['pig#saddle'];
  if (relative === 'strider/strider_saddle') return ['strider#saddle'];
  if (relative === 'slime/slime') return ['slime','slime#outer'];
  if (relative === 'skeleton/bogged_overlay') return ['bogged#outer'];
  if (/^signs\/hanging\/[a-z_]+$/.test(relative)) return ['hanging_sign/' + stem + (group.endsWith('_wall_hanging_sign') ? '/wall' : '/ceiling')];
  if (relative.includes('/profession/') || relative.includes('/type/')) return [];
  if (dedicated.has(stem)) return [stem];
  if (Object.hasOwn(aliases, stem)) return [aliases[stem]];
  const candidate = vanillaEntityModelCandidates([file])[0];
  return candidate ? [aliases[candidate] ?? candidate] : [];
}

/** Only pair sheets which share a known Java renderer. */
export function companionSheet(path: string): string | undefined {
  const root = 'assets/minecraft/textures/entity/';
  const relative = path.split(root)[1];
  if (!relative) return;
  const pair = /^(chest\/(?:normal|christmas|trapped))_(left|right)\.png$/.exec(relative);
  if (pair) return root + pair[1] + (pair[2]==='left' ? '_right.png' : '_left.png');
  const pattern = /^fish\/tropical_([ab])_pattern_\d+\.png$/.exec(relative);
  if (pattern) return root + 'fish/tropical_' + pattern[1] + '.png';
  const pairs: Record<string,string> = {
    'enderman/enderman.png':'enderman/enderman_eyes.png', 'enderman/enderman_eyes.png':'enderman/enderman.png',
    'enderdragon/dragon.png':'enderdragon/dragon_eyes.png','phantom.png':'phantom_eyes.png',
    'spider/spider.png':'spider_eyes.png','spider/cave_spider.png':'spider_eyes.png',
    'creaking/creaking.png':'creaking/creaking_eyes.png',
    'wolf/wolf_collar.png':'wolf/wolf_tame.png', 'cat/cat_collar.png':'cat/tabby.png',
    'zombie/drowned_outer_layer.png':'zombie/drowned.png', 'skeleton/stray_overlay.png':'skeleton/stray.png',
    'skeleton/bogged_overlay.png':'skeleton/bogged.png','pig/pig_saddle.png':'pig/pig.png',
    'strider/strider_saddle.png':'strider/strider.png','sheep/sheep_fur.png':'sheep/sheep.png',
    'zombie/drowned.png':'zombie/drowned_outer_layer.png', 'skeleton/stray.png':'skeleton/stray_overlay.png',
    'skeleton/bogged.png':'skeleton/bogged_overlay.png','sheep/sheep.png':'sheep/sheep_fur.png',
  };
  return Object.hasOwn(pairs,relative) ? root + pairs[relative] : undefined;
}

function visible(layer: string, path: string): boolean {
  if (/^(?:horse|skeleton_horse|zombie_horse|donkey|mule|camel|llama|trader_llama)$/.test(layer)
    && /saddle|bridle|reins|_chest$/.test(path)) return false;
  if (layer === 'armor_stand' && /_arm$/.test(path)) return false;
  if (layer === 'turtle' && path === '/egg_belly') return false;
  if (layer === 'frog' && /\/(?:tongue|croaking_body)$/.test(path)) return false;
  if (layer === 'armadillo' && path === '/cube') return false;
  if (layer === 'breeze' && path.startsWith('/wind_body')) return false;
  if (/^(?:pillager|evoker|vindicator|illusioner)$/.test(layer) && /^\/(?:left|right)_arm/.test(path)) return false;
  return true;
}

function rootMatrix(layer: string) {
  // Living entities use a downward Y axis. Block renderers instead orient the
  // positive-Z latch toward north or rotate the mattress onto the XZ plane.
  if (layer === 'end_crystal') return new THREE.Matrix4().makeRotationY(Math.PI);
  if (layer === 'double_chest_left') return new THREE.Matrix4().makeRotationY(Math.PI);
  if (layer === 'double_chest_right') return new THREE.Matrix4().makeTranslation(16,0,0).multiply(new THREE.Matrix4().makeRotationY(Math.PI));
  if (layer === 'chest') return new THREE.Matrix4().makeRotationY(Math.PI);
  if (layer === 'bed_foot' || layer === 'bed_head') {
    return new THREE.Matrix4().makeTranslation(0, 0, layer === 'bed_head' ? -16 : 0)
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  }
  return new THREE.Matrix4().makeScale(-1,-1,1);
}

interface Part { pose: number[]; faces: number[][] }
const numbers = (value: unknown, count: number): value is number[] =>
  Array.isArray(value) && value.length === count && value.every(x => Number.isFinite(x) && Math.abs(x) < 65536);

export type LayerMesh = {translucent?: boolean; quads: { positions: number[]; uvs: number[] }[]; bounds: EntityBounds};

/** Reproduce ModelPart's local translation, ZYX rotation and scale, including
 * empty pivots. Java's baked polygons already contain winding, UV and mirror. */
export function bakeJavaLayers(layers: [string,string][]): LayerMesh | null {
  const quads: LayerMesh['quads'] = [];
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (const [layer,json] of layers) {
    const data = JSON.parse(json) as Record<string,Part>;
    const world = new Map<string,THREE.Matrix4>();
    const root = rootMatrix(layer);
    for (const path of Object.keys(data).sort()) {
      const {pose, faces} = data[path];
      if (!numbers(pose,9) || !Array.isArray(faces)) return null;
      const parent = path === '' ? root : world.get(path.slice(0,path.lastIndexOf('/')));
      if (!parent) return null;
      let [x,y,z,rx,ry,rz,sx,sy,sz] = pose;
      // The client sets both paddles after baking, even at zero rowing time.
      if (/^(?:chest_)?boat\//.test(layer) && /^\/(left|right)_paddle$/.test(path)) {
        rx = -5 * Math.PI / 24;
        const yaw = Math.PI / 4 * Math.sin(1);
        ry = path === '/right_paddle' ? Math.PI - yaw : yaw;
      }
      if (layer === 'end_crystal' && path && path !== '/base') {
        rx = Math.PI / 4;
        rz = Math.PI / 4;
        if (path !== '/outer_glass') sx = sy = sz = .875;
      }
      if (layer === 'book' && path.includes('left_pages')) ry = Math.PI;
      if ((layer==='cat' || layer==='ocelot' || layer==='cat#collar') && path === '/tail2') rx = 1.72;
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x,y,z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx,ry,rz,'ZYX')),new THREE.Vector3(sx,sy,sz));
      matrix.premultiply(parent);
      world.set(path,matrix);
      if (!visible(layer,path)) continue;
      for (const face of faces) {
        if (!numbers(face,20) || quads.length >= 10000) return null;
        const positions: number[] = [], uvs: number[] = [];
        for(let i=0;i<20;i+=5){
          point.set(face[i],face[i+1],face[i+2]).applyMatrix4(matrix).multiplyScalar(1/16);
          if (!Number.isFinite(point.lengthSq()) || point.lengthSq() > 65536) return null;
          box.expandByPoint(point);
          positions.push(point.x,point.y,point.z);
          uvs.push(face[i+3],face[i+4]);
        }
        quads.push({positions,uvs});
      }
    }
  }
  if (!quads.length) return null;
  const {min,max} = box;
  return {quads, translucent: layers.some(([id]) => id === 'slime#outer'), bounds:{ minX:min.x,minY:min.y,minZ:min.z,maxX:max.x,maxY:max.y,maxZ:max.z }};
}
