import { layout, record, screens, type ElementBox, type Fields, type Rect, type Sheet } from './layout';
import { groupName, resolve, screenName, type Library } from './library';

// Keep the source array by identity. A named template can occur more than once on screen.
export interface Scene {
  title:string;
  owners:Map<unknown[],string>;
  vars:Fields;
  hud:boolean;
  container:boolean;
  base?:Sheet;
}
export function title(sheet:Sheet){
  return sheet.scene?'完整界面 · '+sheet.scene.title:groupName(sheet.name);
}
export function designs(text:string,file:string,shared?:Library):Sheet[]{
  const parts=screens(text,file,shared);
  const defs=parts[0]?.defs;
  if(!defs)return parts;
  const owners=new Map<unknown[],string>();
  const groups=new Map<string,Sheet>();
  for(const p of parts){
    if(!p.path.length)continue;
    groups.set(p.name.split(/@| · /)[0],p);
    if(p.path.length===2)owners.set(p.entries,p.name);
  }
  const full:Sheet[]=[];
  const hud=file==='ui/hud_screen.json';
  const add=(key:string,label:string,vars:Fields={},container=false)=>{
    const p=groups.get(key);
    if(!p||full.some(s=>s.scene?.title===label))return;
    const root=resolve(p.name,p.root??{},defs,vars).fields;
    const base=hud&&p.path.length>2?shared?.get('$hudBase') as unknown as Sheet|undefined:undefined;
    full.push({...p,root,scene:{title:label,vars,container,hud,owners,base}});
  };
  const name=screenName(file);
  if(hud)add('root_panel',name);
  if(file==='ui/chest_screen.json'){
    add('small_chest_panel','小箱子',{$container_title:'小箱子'},true);
    add('large_chest_panel','大箱子',{$container_title:'大箱子'},true);
  }
  if(file==='ui/inventory_screen.json'){
    add('player_inventory','玩家背包',{$top_half_variant:'crafting.survival_panel_top_half'},true);
    add('player_inventory','工作台',{$top_half_variant:'crafting.crafting_panel_top_half'},true);
  }
  if(/^ui\/(furnace|blast_furnace|smoker)_screen\.json$/.test(file))add('right_panel',name,{$container_title:name},true);
  if(file==='ui/server_form.json')add('long_form_scrolling_content','服务器表单');
  if(!full.length){
    for(const [key,value] of defs){
      if(key.includes('.')||!/_screen$/.test(key))continue;
      const options=[value,...(Array.isArray(value.variables)?value.variables.filter(record):[])];
      for(const entry of options){
        const ref=entry.$screen_content??entry['$screen_content|default'];
        if(typeof ref!=='string'||ref.startsWith('$'))continue;
        const local=ref.split('.').at(-1)!;
        if(!groups.has(local)||ref.includes('.')&&defs.get(ref)?.controls!==groups.get(local)?.entries)continue;
        add(local,full.length?groupName(local):name,{...value,...entry},String(value.baseUiTemplate).includes('inventory_screen'));
      }
    }
  }
  if(!full.length)for(const key of ['root_panel','main_screen_content','screen_content','root','main']){
    add(key,name);
    if(full.length)break;
  }
  if(!full.length)for(const [key,p] of groups)if(p.root?.type==='screen'||p.name.endsWith('@common.base_screen'))add(key,groupName(key));
  return [...full,...parts];
}

export function viewBoxes(sheet:Sheet,frame:Rect):ElementBox[]{
  const scene=sheet.scene;
  const boxes=layout(sheet,frame);
  if(!scene)return boxes;
  const seen=new Set<string>();
  const result:ElementBox[]=[];
  if(scene.base){
    const backdrop=layout({...scene.base,scene:{...scene,base:undefined,owners:new Map()}},frame);
    for(const b of backdrop)result.push({...b,key:'base'+b.key,virtual:true,locked:true});
  }
  result.push(...boxes);
  if(!scene.hud)return result;
  // HUD bars are sized by the game's renderer. Show one desktop set at the simulated viewport size.
  const cx=frame.w/2;
  return result.filter(b=>{
    const id=b.name.split('@')[0];
    if(b.level===0&&!b.virtual&&sheet.path.length>2)return true;
    if(['heart_rend','armor_rend','hunger_rend','hotbar_grid','empty_progress_bar','full_progress_bar','progress_text_label'].includes(id)){
      if(seen.has(id))return false;
      seen.add(id);
      if(id==='hotbar_grid')Object.assign(b,{x:cx-90,y:frame.h-23,w:180,h:20});
      else if(id==='progress_text_label')Object.assign(b,{x:cx-18,y:frame.h-41,w:36,h:12});
      else if(id.endsWith('_rend'))Object.assign(b,{x:cx+(id==='hunger_rend'?10:-92),y:frame.h-(id==='armor_rend'?52:42),w:82,h:10});
      else Object.assign(b,{x:cx-91,y:frame.h-30,w:182,h:5});
      b.locked=true;
    }
    return !['slot','start_cap_image','end_cap_image','hotbar_slots','progress_bar_nub'].includes(id);
  });
}
