import { readings } from './pinyin';
import { entityTextureLabel } from './atlasNames';
import type { FileEntry } from './types';
import { parseJsonText } from './jsonText';

const py = new Map<string,string>();
for (const [syllable, characters] of Object.entries(readings)) {
  for (const c of characters) py.set(c,syllable);
}
export function searchable(label: string) {
  const parts = [...label].map(c=>py.get(c) || c);
  return [label,parts.join(''),parts.map(p=>p[0]).join('')].join(' ').toLowerCase();
}
const common: Record<string,string> = {
  grass_block:'草方块', grass:'草方块', dirt:'泥土', coarse_dirt:'砂土', stone:'石头', cobblestone:'圆石', gravel:'沙砾',
  sand:'沙子', sandstone:'砂岩', obsidian:'黑曜石', bedrock:'基岩', lava_still:'岩浆', lava_flow:'流动岩浆',
  water_still:'水', water_flow:'流动的水', oak_log:'橡木原木', oak_planks:'橡木木板', oak_leaves:'橡树树叶',
  planks_oak:'橡木木板', log_oak:'橡木原木', glass:'玻璃', glass_pane:'玻璃板', diamond_sword:'钻石剑',
  diamond_pickaxe:'钻石镐', iron_sword:'铁剑', wooden_sword:'木剑', bow:'弓', shield:'盾牌', apple:'苹果',
  bricks:'红砖块', furnace:'熔炉', chest:'箱子', crafting_table:'工作台', redstone:'红石', piston:'活塞',
  redstone_lamp:'红石灯', redstone_block:'红石块', lever:'拉杆', torch:'火把', diamond:'钻石', diamond_ore:'钻石矿石',
  zombie:'僵尸', creeper:'苦力怕', skeleton:'骷髅', cow:'牛', pig:'猪', sheep:'羊', enderman:'末影人',
  inventory:'背包', hotbar:'快捷栏', icons:'图标', sun:'太阳', moon_phases:'月相', clouds:'云', rain:'雨', snow:'雪',
};
const tokens:Record<string,string> = {spruce:'云杉',birch:'白桦',oak:'橡木',dark:'深色',jungle:'丛林',acacia:'金合欢',cherry:'樱花',mangrove:'红树',wood:'木头',log:'原木',planks:'木板',leaves:'树叶',stairs:'楼梯',slab:'台阶',door:'门',fence:'栅栏',sapling:'树苗',stone:'石',diamond:'钻石',wooden:'木',golden:'金',iron:'铁',gold:'金',emerald:'绿宝石',netherite:'下界合金',copper:'铜',coal:'煤炭',ore:'矿石',block:'块',sword:'剑',pickaxe:'镐',shovel:'锹',hoe:'锄',axe:'斧',helmet:'头盔',chestplate:'胸甲',leggings:'护腿',boots:'靴子',ingot:'锭',white:'白色',black:'黑色',pink:'粉色',purple:'紫色',blue:'蓝色',red:'红色',green:'绿色',yellow:'黄色',orange:'橙色',gray:'灰色',light:'淡',stained:'染色',glass:'玻璃',wool:'羊毛',concrete:'混凝土',terracotta:'陶瓦',carpet:'地毯',bed:'床',sand:'沙子',snow:'雪',deepslate:'深板岩',polished:'磨制',brick:'砖',bricks:'砖',wall:'墙'};
function fallback(id:string) {
  if (Object.hasOwn(common,id)) return common[id];
  const words=id.split('_');
  return words.every(w=>typeof tokens[w]==='string') ? words.map(w=>tokens[w]).join('') : id.replaceAll('_',' ');
}
const categories:[RegExp,string][]=[
  [/\/(gui|ui)\/|^ui\//,'游戏界面'],[/\/(environment|particle|particles|effect|sky|colormap)\//,'环境特效'],
  [/redstone|piston|repeater|comparator|observer|lever|hopper|dispenser|dropper|tripwire|daylight_detector|rail/,'红石机械'],
  [/sword|helmet|chestplate|leggings|boots|shield|bow|trident|mace|\/(armor|equipment)\//,'武器装备'],
  [/\/(entity|models\/mob|mob|mobs)\//,'生物'],[/\/items?\/|\/items\/|sword|pickaxe|shovel|_axe|_hoe/,'工具物品'],
  [/grass|leaves|flower|water|lava|sapling|dirt|sand|bush|vine|mushroom|fern|lily|ice|snow|orchid|poppy|dandelion|tulip|bamboo|coral|stem|kelp|roots|cactus/,'自然环境'],
  [/\/(blocks?|blockstates)\//,'建筑方块'],
];
export const atlasCategories = [...categories.map(c=>c[1]),'其他'];
export type AtlasEntry = FileEntry & {label:string; search:string; group:string; id:string; category:string; project:boolean; reference:boolean};
export const atlasName = (file:string)=>file.split('/').at(-1)!.replace(/(\.png)?\.(png|json|mcmeta)$/i,'');
/** Fallback/common name used by the atlas when no game translation exists. */
export function atlasFallbackLabel(id:string){ return fallback(id); }
/** Category of an asset path, using the same ordered rules as atlasIndex. */
export function atlasCategoryForPath(path:string){ return categories.find(([test])=>test.test(path))?.[1] ?? '其他'; }
export function atlasIndex(project: FileEntry[],reference: FileEntry[], names:Record<string,string>) {
  const ref = new Set(reference.map(f=>f.path));
  const map = new Map<string,AtlasEntry>();
  for (const [entries,owned] of [[project,true],[reference,false]] as const) {
    for (const file of entries) {
      const path=file.path;
      if (map.has(path)) continue;
      const namespace=path.match(/(?:^|\/)assets\/([^/]+)\//)?.[1] ?? 'minecraft';
      const base = atlasName(path);
      const id = base.replace(/_(?:top|bottom|side|front|back|end|inner|outer|inventory|open|closed|left|right|upper|lower|on|off|lit|powered|stage_?\d+|overlay|snow|[0-9]+)(?:_(?:overlay|snow|top|bottom))?$/,'');
      const category=atlasCategoryForPath(path);
      const title=names[path];
      const label=title && !title.includes('未找到') && (/[\u3400-\u9fff]/.test(title) || title === 'TNT') ? title : entityTextureLabel(path) ?? fallback(id);
      const search=searchable(label)+' '+(title??'').toLowerCase()+' '+namespace+':'+id+' '+path.toLowerCase()+' '+namespace+':'+path.replace(/^.*?assets\/[^/]+\/(?:textures|models)\//,'').replace(/\.(?:json|png)$/, '');
      const kind=path.includes('/item/') || path.includes('/items/')?'item':path.match(/\/(?:blocks?|blockstates)\//)?'block':path.slice(0,path.lastIndexOf('/'));
      // A subfolder is part of a Java resource ID. Unreferenced files must not
      // join an unrelated block just because their last path segment matches.
      const directory=kind==='block' ? path.match(/(?:^|\/)assets\/[^/]+\/(?:(?:textures|models)\/blocks?|blockstates)\/(.+\/)[^/]+$/)?.[1] ?? '' : '';
      const group=namespace+':'+kind+':'+directory+id;
      map.set(path,{...file,label,search,group,id:namespace+':'+id,category,project:owned,reference:ref.has(path)});
    }
  }
  return map;
}

export function linkedAssets(text:string): string[] {
  const paths = new Set<string>();
  const add=(id:unknown,kind:'textures'|'models')=>{
    if(typeof id!=='string' || !/^(?:[\w.-]+:)?[\w./-]+$/.test(id) || id.includes('..'))return;
    const [ns,key] = id.includes(':')?id.split(':'):['minecraft',id];
    paths.add('assets/'+ns+'/'+kind+'/'+key+(kind==='models'?'.json':'.png'));
  };
  function scan(value:unknown,depth:number){
    if (!value || typeof value!=='object'||depth>24)return;
    for (const [k,v] of Object.entries(value)){
      if (k==='textures' && v && typeof v==='object') for (const id of Object.values(v)) add(id,'textures');
      if (k==='parent' || k==='model') add(v,'models');
      if (k==='texture') add(v,'textures');
      scan(v,depth+1);
    }
  }
  scan(parseJsonText(text),0); return [...paths];
}
