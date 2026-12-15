import { parse } from 'jsonc-parser';
import type { Fields } from './layout';

const names:Record<string,string> = {
  hud_screen:'游戏内 HUD', inventory_screen:'玩家背包与工作台', chest_screen:'箱子 · 小箱 / 大箱',
  furnace_screen:'熔炉', anvil_screen:'铁砧', enchanting_screen:'附魔台', brewing_stand_screen:'酿造台',
  chat_screen:'聊天', server_form:'服务器表单', pause_screen:'暂停菜单', death_screen:'死亡界面',
  progress_screen:'加载进度', blast_furnace_screen:'高炉', smoker_screen:'烟熏炉', beacon_screen:'信标',
  cartography_screen:'制图台', grindstone_screen:'砂轮', loom_screen:'织布机', stonecutter_screen:'切石机',
  smithing_table_screen:'锻造台', smithing_table_2_screen:'新版锻造台', horse_screen:'坐骑背包',
  book_screen:'书与笔', sign_screen:'告示牌', hud_crosshair_overlay:'准星', mob_effect_screen:'状态效果',
  trade_screen:'村民交易', trade2_screen:'新版交易', redstone_screen:'红石容器', npc_interact_screen:'NPC 对话',
  command_block_screen:'命令方块', settings_screen:'设置', play_screen:'游戏列表', start_screen:'开始菜单',
  world_select_screen:'选择世界', resource_packs_screen:'资源包', pack_settings_screen:'资源包设置',
  ui_common:'通用控件', ui_template_buttons:'通用按钮', ui_common_classic:'经典控件', pocket_containers:'携带版容器',
  inventory_screen_pocket:'玩家背包与工作台 · 携带版', scoreboards:'记分板', chat_settings_menu_screen:'聊天设置',
  achievement_screen:'成就', safe_zone_screen:'安全区域', popup_dialog:'弹出对话框', in_bed_screen:'睡眠',
  emote_wheel_screen:'表情轮盘', structure_editor_screen:'结构方块', crafting_screen:'合成台',
};
const groups:Record<string,string> = {
  small_chest_panel_top_half:'小箱子 · 上半区',large_chest_panel_top_half:'大箱子 · 上半区',
  small_chest_grid:'小箱子 · 物品格',large_chest_grid:'大箱子 · 物品格',chest_label:'箱子标题',
  small_chest_panel:'小箱子',large_chest_panel:'大箱子',root_panel:'游戏内主面板',hud_content:'游戏内界面',
  player_position:'玩家坐标',number_of_days_played:'游戏天数',progress_text_label:'经验等级',
  full_progress_bar:'经验条',hotbar_grid:'快捷栏格子',hotbar_panel:'快捷栏',hotbar_panel_pocket:'触屏快捷栏',
  exp_progress_bar_and_hotbar:'经验条与快捷栏',chat_panel:'聊天区域',subtitle_panel:'字幕区',
  hud_title_text:'大标题',hud_actionbar_text:'动作栏文字',boss_health_panel:'首领血条',
  player_inventory:'玩家背包',player_armor_panel:'盔甲栏',crafting_grid_3x3:'工作台 · 3×3',crafting_grid_2x2:'随身合成 · 2×2',
  recipe_book:'配方书',survival_panel_top_half:'生存背包上半区',crafting_panel_top_half:'工作台上半区',
  furnace_panel:'熔炉',furnace_panel_top_half:'熔炉上半区',flame_panel:'燃料火焰',furnace_fuel_panel:'燃料槽',
  furnace_output_panel:'输出槽',furnace_input_panel:'输入槽',main_screen_content:'主内容',long_form_panel:'长表单',
  long_form_scrolling_content:'表单正文与选项',dynamic_button:'表单动态按钮',custom_dropdown:'表单下拉菜单',
  label:'文字',button:'按钮',image:'图片',slider:'滑块',toggle:'开关',checkbox:'复选框',text_edit_box:'输入框',
};
export const popular = Object.keys(names).slice(0,12).map(n=>'ui/'+n+'.json');
export function screenName(file:string) {
  const key=file.replace(/^ui\//,'').replace(/\.json$/,'');
  const base=key.replace(/_pocket$/,'');
  return (Object.hasOwn(names,base)? names[base]+(base!==key?' · 携带版':'') : key);
}
export function groupName(raw:string) {
  const base=raw.split(/@| · /)[0];
  return Object.hasOwn(groups,base)?groups[base]+' · '+raw:raw;
}
export function shortName(raw:string) {
  const base=raw.split(/@| · /)[0];
  return Object.hasOwn(groups,base)?groups[base]:base;
}
export const preferred:Record<string,string> = {
  hud_screen:'player_position',inventory_screen:'player_inventory',chest_screen:'small_chest_panel_top_half',
  furnace_screen:'furnace_panel_top_half',server_form:'long_form_scrolling_content',progress_screen:'progress_content_panel',
};
export const samples:Record<string,[string,string]> = {
  '#level_number':['经验等级','26'], '#player_position_text':['玩家坐标','位置: 128, 64, -36'],
  '#number_of_days_played_text':['游戏天数','已游玩 42 天'], '#hud_title_text_string':['标题','欢迎回来'],
  '#exp_progress':['经验条','0.65'], '#furnace_arrow_ratio':['烧炼进度','0.55'], '#furnace_flame_ratio':['剩余燃料','0.8'],
  '#progress_text':['加载提示','正在生成世界…'], '#level_number_visible':['显示等级','true'],
  '#player_position_visible':['显示坐标','true'], '#number_of_days_played_visible':['显示天数','true'],
  '#hotbar_visible':['显示快捷栏','true'], '#is_armor_visible':['显示盔甲','true'],
  '#form_text':['表单正文','请选择一项'], '#form_button_text':['选项名称','确认'],
  '#crafting_label_text':['合成标题','合成'],
  '#form_button_contents':['选项数量','3'], '#title_text':['标题','服务器菜单'],
};
export const presets:Record<string,string[]> = {
  'ui/hud_screen.json':['#level_number','#player_position_text','#number_of_days_played_text','#exp_progress'],
  'ui/furnace_screen.json':['#furnace_arrow_ratio','#furnace_flame_ratio'],
  'ui/progress_screen.json':['#progress_text'],
};
export function dynamicControl(binding:string):Fields {
  const data:Record<string,string[]> = {
    '#exp_progress':['experiencebarfull','left'], '#furnace_arrow_ratio':['arrow_active','left'],
    '#furnace_flame_ratio':['flame_full_image','down'],
  };
  const bar=data[binding];
  const source:Fields={binding_name:binding,binding_type:'global'};
  if (bar) {
    source.binding_name_override='#clip_ratio';
    return {type:'image',size:binding==='#exp_progress'?[182,5]:[22,15],texture:'textures/ui/'+bar[0],
      clip_direction:bar[1],bindings:[source]};
  }
  return {type:'label',localize:false,shadow:true,text:binding,size:[binding==='#level_number'?32:135,14],bindings:[source]};
}
export function bindings(f:Fields):Record<string,string> {
  const map:Record<string,string>=Object.create(null);
  if(Array.isArray(f.bindings))for(const b of f.bindings){
    if(typeof b?.binding_name!=='string'||!/^#[\w.]+$/.test(b.binding_name))continue;
    map[typeof b.binding_name_override==='string'?b.binding_name_override:b.binding_name]=b.binding_name;
  }
  if(typeof f.text==='string'&&/^#[\w.]+$/.test(f.text))map['#text']=map[f.text]??f.text;
  return map;
}

export const templates:Record<string,string> = {toggle:'common.checkbox',slider:'common.slider',edit_box:'common.text_edit_box'};
export type Library = Map<string,Fields>;
export function definitions(doc:Fields, library:Library=new Map()):Library {
  const prefix=typeof doc.namespace==='string'?doc.namespace+'.':'';
  for(const [key,obj] of Object.entries(doc)){
    if(!obj||typeof obj!=='object'||Array.isArray(obj))continue;
    const [name,base]=key.split('@');
    library.set(prefix+name,{...obj,baseUiTemplate:base});
    library.set(name,{...obj,baseUiTemplate:base});
  }
  return library;
}
export function readLibrary(text:string) {
  return definitions(parse(text,[],{allowTrailingComma:true})??{});
}
export function resolve(name:string,raw:Fields,defs:Library,vars:Fields) {
  let ref=name.split('@')[1];
  if(ref?.startsWith('$')&&typeof vars[ref]==='string')ref=String(vars[ref]);
  let fields={...raw};
  const seen=new Set<string>();
  while(ref && defs.has(ref) && !seen.has(ref) && seen.size<16){
    seen.add(ref);
    const {baseUiTemplate,...base}=defs.get(ref)!;
    fields={...base,...fields};
    ref=typeof baseUiTemplate==='string'?baseUiTemplate:'';
  }
  const local:Fields={...vars};
  for(const [key,v] of Object.entries(fields))if(key.startsWith('$')){
    const k=key.replace(/\|default$/,'');
    if(k===key||!Object.hasOwn(local,k))local[k]=v;
  }
  const value=(input:unknown)=>{
    let v=input;
    for(let i=0;i<8 && typeof v==='string'&&v.startsWith('$')&&Object.hasOwn(local,v);i++)v=local[v];
    return v;
  };
  for(const k of ['size','offset','text','color','texture','anchor_from','anchor_to','visible','orientation','grid_dimensions','ignored','layer']){
    const v=value(fields[k]);
    if(v!==undefined)fields[k]=Array.isArray(v)?v.map(value):v;
  }
  if(typeof fields.ignored==='string'){
    const negated=/^\(not (\$\w+)\)$/.exec(fields.ignored);
    if(negated&&typeof value(negated[1])==='boolean')fields.ignored=!value(negated[1]);
  }
  if(Array.isArray(fields.bindings))fields.bindings=fields.bindings.map(b=>b&&typeof b==='object'?
    {...b,binding_name:value(b.binding_name),binding_name_override:value(b.binding_name_override)}:b);
  const key=name.split('@')[1];
  for(const [kind,template] of Object.entries(templates))if(template===key)fields.type=kind;
  if(key==='common.scrolling_panel')fields.type='scroll_view';
  if(typeof fields.$button_text==='string'&&fields.$button_text.startsWith('#')){
    fields.type='button';fields.text=fields.$button_text;
  }
  if(fields.factory&&fields.collection_name==='form_buttons')fields.type='factory';
  return {fields,vars:local};
}

export function previewValue(key:string|undefined,values:Record<string,string>,fallback=''){
  return key ? values[key]??samples[key]?.[1]??fallback : fallback;
}
export function gridSize(fields:Fields) {
  const [x,y]=Array.isArray(fields.grid_dimensions)?fields.grid_dimensions:[];
  const dimension=(n:unknown,defaultValue:number)=>typeof n==='number'&&Number.isFinite(n)?Math.max(1,Math.min(32,Math.floor(n))):defaultValue;
  return [dimension(x,9),dimension(y,1)];
}
