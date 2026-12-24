import {
  FACE_NAMES, flattenModelChain, resolveFaceTexture, textureRefToPath,
  type FlatModel, type ModelElement,
} from '@shared/model/modelFormat';
import { textureRefFromPath } from '@shared/model/textureBinding';
import type { PreviewAssetIndex } from './previewModelChoices';
import { findPreviewModels, type PreviewModelChoice } from './previewModelChoices';
import { cellKey, isValidCell, SWATCHES, type Cell, type Position } from './scenePlan';
import { isItemTexture } from './itemDisplay';
import { approximateShape, box } from './sceneShapes';

/** Multi-block state parts occupy grid cells, while one base cell owns selection and undo. */
function occupied(base: Position, model?: PreviewModelChoice): Position[] {
  const result = [base];
  for (const {offset} of model?.parts ?? []) {
    if (!offset) continue;
    result.push({x:base.x+offset[0],y:base.y+offset[1],z:base.z+offset[2]});
  }
  return result;
}

export function placementIssue(
  point: Position, choice: PreviewModelChoice, cells: Cell[], existing: (cell:Cell)=>PreviewModelChoice | undefined,
  replacing: boolean,
): 'bounds'|'occupied'|undefined {
  const positions = occupied(point,choice);
  if (!positions.every(isValidCell)) return 'bounds';
  const requested = new Set(positions.map(cellKey));
  const origin = cellKey(point);
  for (const cell of cells) {
    if (replacing && cellKey(cell)===origin) continue;
    if (occupied(cell,existing(cell)).some(p=>requested.has(cellKey(p)))) return 'occupied';
  }
}

type Block = keyof typeof SWATCHES;
/** Block id, alternate texture ids in older or Bedrock packs, optional placement state. */
const BLOCKS: Record<Block, { id: string; textures?: string[]; facing?: string }> = {
  stone:{id:'stone'}, earth:{id:'dirt'}, moss:{id:'grass_block',textures:['grass_block_top','grass_top','grass_block_side','grass_side','dirt']},
  wood:{id:'oak_log',textures:['oak_log','log_oak','oak_planks','planks_oak']},
  roof:{id:'bricks',textures:['bricks','brick','red_terracotta']},
  leaves:{id:'oak_leaves',textures:['oak_leaves','leaves_oak','leaves_oak_opaque']},
  plaster:{id:'white_terracotta',textures:['white_terracotta','hardened_clay_stained_white','smooth_sandstone','white_concrete','oak_planks']},
  glass:{id:'glass'}, path:{id:'dirt_path',textures:['dirt_path_top','grass_path_top','coarse_dirt','dirt','gravel']},
  planks:{id:'oak_planks',textures:['oak_planks','planks_oak']},
  door:{id:'oak_door',textures:['oak_door_bottom','door_wood_lower','oak_door_top','door_wood_upper','oak_planks','planks_oak'],facing:'north'},
  trapdoor:{id:'oak_trapdoor',textures:['oak_trapdoor','trapdoor','oak_planks','planks_oak']},
  fence:{id:'oak_fence',textures:['oak_planks','planks_oak']},
  stairsEast:{id:'oak_stairs',textures:['oak_planks','planks_oak'],facing:'east'},
  stairsWest:{id:'oak_stairs',textures:['oak_planks','planks_oak'],facing:'west'},
  slab:{id:'oak_slab',textures:['oak_planks','planks_oak']},
  stoneSlab:{id:'stone_slab',textures:['stone','smooth_stone','stone_slab_top']},
  bricks:{id:'stone_bricks',textures:['stone_bricks','stonebrick','stone']},
  cobble:{id:'cobblestone',textures:['cobblestone','stone']},
  andesite:{id:'andesite',textures:['andesite','stone_andesite','stone']},
  coal:{id:'coal_ore',textures:['coal_ore','stone']},
  iron:{id:'iron_ore',textures:['iron_ore','stone']},
  gravel:{id:'gravel',textures:['gravel','dirt','stone']},
};

export function blockKey(material: string): Block | undefined {
  return Object.hasOwn(BLOCKS,material) ? material as Block : undefined;
}

export function canonicalTexture(path: string): string {
  const ref = textureRefFromPath(path);
  return ref ? textureRefToPath(ref)! : path;
}

export function usedTextureRefs(choice: PreviewModelChoice): string[] {
  const refs = new Set<string>();
  for (const { model } of choice.parts) for (const element of model.elements) for (const name of FACE_NAMES) {
    const face = element.faces[name];
    const ref = face && resolveFaceTexture(face.texture,model.textures);
    if (ref) refs.add(ref);
  }
  return [...refs];
}

function candidates(id: string): string[] {
  return ['assets/minecraft/textures/block/'+id+'.png','assets/minecraft/textures/blocks/'+id+'.png',
    'textures/blocks/'+id+'.png', 'textures/block/'+id+'.png'];
}
const catalogCache = new WeakMap<PreviewAssetIndex,Map<string,string>>();
function catalog(index: PreviewAssetIndex): Map<string,string> {
  let names = catalogCache.get(index);
  if (names) return names;
  names = new Map();
  for (const paths of [index.paths.keys(),index.assets ?? []]) for (const path of paths) {
    const name = /(?:^|\/)textures\/blocks?\/([^/]+)\.png$/i.exec(path)?.[1];
    if (name && !names.has(name)) names.set(name,path);
  }
  catalogCache.set(index,names);
  return names;
}
function lookup(index: PreviewAssetIndex | undefined, ids: string[]): string | undefined {
  if (!index) return;
  const names = catalog(index);
  for (const id of ids) {
    const paths = candidates(id);
    const project = paths.find(path=>index.paths.has(path));
    if (project) return project;
    const match = names.get(id);
    if (match) return match;
  }
}

/** Non-Java documents bind a single generated mesh to this ref in the shared preview. */
export const LIVE_REF = 'block/preview';
const SOURCE_PREFIX = 'scene-file:';
function sourceRef(path: string): string {
  return textureRefFromPath(path) ?? SOURCE_PREFIX+path;
}
/** Map model texture refs to canonical asset files before applying overlay precedence. */
export function sceneSource(ref: string, material: string): string | undefined {
  if (ref===LIVE_REF && !blockKey(material) && !textureRefFromPath(material)) return material;
  return ref.startsWith(SOURCE_PREFIX) ? ref.slice(SOURCE_PREFIX.length) : textureRefToPath(ref) ?? undefined;
}

const cache = new WeakMap<PreviewAssetIndex,Map<string,PreviewModelChoice>>();
/** Shared by single, tiled, context and editable world previews. No bounds recentering here. */
export function resolveSceneModel(material: string, index?: PreviewAssetIndex, selected?: PreviewModelChoice, modelId?: string): PreviewModelChoice {
  if (selected?.parts.length && (!modelId || selected.id===modelId)) return selected;
  const key = modelId ? JSON.stringify([material,modelId]) : material;
  const cached = index && cache.get(index)?.get(key);
  if (cached) return cached;
  const pinned = index && modelId && findPreviewModels(index,canonicalTexture(material)).find(choice=>choice.id===modelId);
  const result = pinned || resolve(material,index);
  if (index) {
    if (!cache.has(index)) cache.set(index,new Map());
    cache.get(index)!.set(key,result);
  }
  return result;
}

function resolve(material: string, index?: PreviewAssetIndex): PreviewModelChoice {
  const key = blockKey(material);
  const def = key && BLOCKS[key];
  const path = def ? lookup(index,def.textures ?? [def.id]) ?? candidates(def.id)[0] : canonicalTexture(material);
  const name = path.split('/').pop()!.replace(/\.png$/i,'');
  const id = def?.id ?? name;
  const namespace = /^assets\/([^/]+)\//.exec(path)?.[1] ?? 'minecraft';
  const y = def?.facing === 'west' ? 180 : 0;
  if (index) {
    if (def) {
      for (const ns of new Set([namespace,'minecraft'])) {
        const state = 'assets/'+ns+'/blockstates/'+id+'.json';
        const choices = findPreviewModels(index,path,state);
        const preferred = def.facing && choices.find(choice=>choice.id.includes('facing='+def.facing));
        if (preferred) return preferred;
        if (choices.length) return choices[0];
        const file = 'assets/'+ns+'/models/block/'+id+'.json';
        const model = index.models.get(file);
        if (model) return {id:file,label:id,parts:[{path:file,model,x:0,y}]};
      }
    }
    // Texture-driven matching must not turn a stair or slab into its source plank.
    if (!def || id === name) {
      const choices = findPreviewModels(index,path);
      if (choices.length) {
        if (!def) return choices[0];
        const exact = choices.find(choice=>choice.id.includes('/blockstates/'+id+'.json:')
          || choice.id.endsWith('/block/'+id+'.json'));
        if (exact) return exact;
      }
    }
  }

  const all = def ? sourceRef(path) : textureRefFromPath(path) ?? LIVE_REF;
  const ref = (names: string[], fallback = all): string => {
    const siblings = names.map(id=>path.slice(0,path.lastIndexOf('/')+1)+id+'.png');
    const near = siblings.find(file=>index?.paths.has(file) || index?.assets?.has(file));
    const found = near ?? (def ? lookup(index,names) : undefined);
    return !found || found===path ? fallback : sourceRef(found);
  };
  const textures: Record<string,string> = { all,cross:all,bottom:all,top:all };
  const item = isItemTexture(path);
  let elements = item ? [box([0,0,7.5],[16,16,8.5])] : approximateShape(id);
  const column = /^(.*_log|log_[a-z]+|.*_stem|.*_pillar)(?:_top)?$/.exec(id);
  if (!item && !def && column) {
    const log = column[1];
    textures.top=ref([log+'_top']);
    textures.side=ref([log]);
    elements=[box([0,0,0],[16,16,16],'#side','#top','#top')];
  } else if (!item && !def && /^(grass_block|grass|dirt_path|grass_path)_(top|side)$/.test(id)) {
    const base=id.replace(/_(top|side)$/,'');
    textures.top=ref([base+'_top']);
    textures.side=ref([base+'_side']);
    textures.bottom=ref(['dirt']);
    elements=[box([0,0,0],[16,base.endsWith('_path')?15:16,16],'#side','#top','#bottom')];
  } else if (def && (id==='grass_block' || id==='dirt_path')) {
    const grass = id==='grass_block';
    textures.side = ref(grass?['grass_block_side','grass_side','dirt']:['dirt_path_side','grass_path_side','dirt']);
    textures.bottom = ref(['dirt']);
    elements = [box([0,0,0],[16,grass?16:15,16],'#side','#top','#bottom')];
    if (grass) elements[0].faces.up!.tintindex = 0;
  } else if (def && id==='oak_log') {
    textures.top=ref(['oak_log_top','log_oak_top']);
    elements=[box([0,0,0],[16,16,16],'#all','#top','#top')];
  } else if (def && id==='oak_leaves') {
    for (const face of Object.values(elements[0].faces)) face!.tintindex=0;
  }
  const flat = (elements: ModelElement[]): FlatModel => flattenModelChain([{elements,textures}]);
  const fallback = 'shape:'+id;
  if (!item && /(^|_)door(_|$)/.test(id) && !/trap_?door/.test(id)) {
    const lower = name.replace(/_top$/, '_bottom').replace(/_upper$/, '_lower');
    const upper = name.replace(/_bottom$/, '_top').replace(/_lower$/, '_upper');
    if (name!==lower) textures.bottom=ref([lower]);
    if (name!==upper) textures.top=ref([upper]);
    const half = (slot: string) => flat([box([0,0,13],[16,16,16],slot)]);
    return {id:fallback,label:id,parts:[
      {path:fallback,model:half('#bottom'),x:0,y},
      {path:fallback,model:half('#top'),x:0,y,offset:[0,1,0]},
    ]};
  }
  return {id:fallback,label:id,parts:[{path:fallback,model:flat(elements),x:0,y}]};
}
