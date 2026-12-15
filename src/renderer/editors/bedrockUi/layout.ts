import { applyEdits, findNodeAtLocation, modify, parseTree, type JSONPath, type ParseError, type Node } from 'jsonc-parser';
import { definitions, dynamicControl, preferred, resolve, templates, type Library } from './library';
import type { Scene } from './overview';

export type Fields = Record<string, unknown>;
export interface Sheet { name: string; path: JSONPath; entries: unknown[]; defs?:Library; root?:Fields; scene?:Scene }
export interface Rect { x: number; y: number; w: number; h: number }
export type Pair = [number, number];
export interface ElementBox extends Rect {
  key: string; name: string; kind: string; fields: Fields; path: JSONPath;
  parent: Rect; level: number; locked: boolean; hidden: boolean; inherited: boolean;
  virtual:boolean; raw:Fields; source?:string;
}
export function record(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export const anchors = ['top_left', 'top_middle', 'top_right', 'left_middle', 'center', 'right_middle', 'bottom_left', 'bottom_middle', 'bottom_right'];
export const titles: Record<string,string> = { panel: '面板', image: '图片', label: '文字', button: '按钮',
  stack_panel:'自动排列',grid:'物品网格',slider:'滑块',toggle:'开关',edit_box:'输入框',input_panel:'交互面板',
  scroll_view:'滚动区域', custom:'游戏渲染',factory:'动态列表', dropdown:'下拉选择' };

export function newHud(): string {
  // Inline controls on an existing vanilla entry point need no new _ui_defs registration.
  return JSON.stringify({
    namespace: 'hud',
    root_panel: {
      modifications: [{
        array_name: 'controls', operation: 'insert_front', value: [
          { linghue_title: {
            type: 'label', text: '我的世界', localize: false, shadow: true,
            anchor_from: 'top_left', anchor_to: 'top_left', offset: [12, 12],
            size: [88, 16], color: [1, 1, 1], layer: 5,
          } },
        ],
      }],
    },
  }, null, 2) + '\n';
}

function tree(text: string): Node {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  if (!root || errors.length || root.type !== 'object') {
    const line = text.slice(0, errors[0]?.offset ?? 0).split('\n').length;
    throw Error('无法解析界面，请在文本页检查第 ' + line + ' 行附近的 JSON。');
  }
  return root;
}

// Keep paths unambiguous. JSON.parse would silently discard duplicated keys.
function read(node: Node): unknown {
  if (node.type === 'array') return node.children?.map(read) ?? [];
  if (node.type !== 'object') return node.value;
  const obj: Fields = Object.create(null);
  for (const prop of node.children ?? []) {
    const [key, value] = prop.children!;
    if (Object.hasOwn(obj, key.value)) throw Error('发现重复字段「' + key.value + '」，请先在文本页区分名称。');
    obj[key.value] = read(value);
  }
  return obj;
}

export function screens(text: string, file='', shared?:Library): Sheet[] {
  const doc = read(tree(text)) as Fields;
  const defs = definitions(doc,new Map(shared));
  const result: Sheet[] = [];
  for (const [name, def] of Object.entries(doc)) {
    if (!record(def)) continue;
    if (Array.isArray(def.controls)) {
      result.push({ name, path: [name, 'controls'], entries: def.controls });
    }
    if (Array.isArray(def.modifications)) def.modifications.forEach((op, index) => {
      if (record(op) && op.array_name === 'controls' && typeof op.operation === 'string'
        && op.operation.startsWith('insert_') && Array.isArray(op.value)) {
        result.push({ name: name + ' · 插入组 ' + (index + 1), path: [name, 'modifications', index, 'value'], entries: op.value });
      }
    });
    if (!Object.hasOwn(def, 'controls') && !def.modifications && def.type === 'panel') {
      result.push({ name, path: [name,'controls'], entries: [] });
    }
  }
  // Plain top-level controls can be styled even if there is no containing screen.
  for (const [name, def] of Object.entries(doc)) {
    if (record(def) && !Array.isArray(def.controls) && !def.modifications &&
      (typeof def.type === 'string' && def.type !== 'panel' && Object.hasOwn(titles,def.type) || name.includes('@'))) {
      result.push({ name, path: [], entries: [{ [name]: def }] });
    }
  }
  const first=preferred[file.slice(3,-5)];
  return result.map(s=>({...s,defs,root:doc[String(s.path[0])] as Fields|undefined}))
    .sort((a,b)=>Number(b.name.split('@')[0]===first)-Number(a.name.split('@')[0]===first));
}

export function change(text: string, path: JSONPath, value: unknown): string {
  const prior = findNodeAtLocation(tree(text), path);
  if (prior && value !== undefined) {
    // Preserve comments between properties and untouched whitespace verbatim.
    const raw = text.slice(prior.offset, prior.offset + prior.length);
    if (/\/[*/]/.test(raw) && prior.type !== 'string') throw Error('该属性含注释，请在文本页修改。');
    return text.slice(0, prior.offset) + JSON.stringify(value) + text.slice(prior.offset + prior.length);
  }
  return applyEdits(text, modify(text, path, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' },
  }));
}

export function patch(text: string, box: ElementBox, updates: Fields): string {
  if(box.virtual)throw Error('请打开模板本身进行修改。');
  for (const [field, next] of Object.entries(updates)) {
    text = change(text, [...box.path, field], next);
  }
  return text;
}

export function add(text: string, sheet: Sheet, parent: ElementBox | null, kind: string, texture?: string, position?: Pair) {
  if(parent&&(parent.virtual||parent.inherited&&!Array.isArray(parent.raw.controls)))throw Error('请打开模板本身添加元素。');
  const path = parent ? [...parent.path,'controls'] : sheet.path;
  if (!path.length) throw Error('请先选择一个容器。');
  const node = findNodeAtLocation(tree(text), path);
  if (node && node.type !== 'array') throw Error('这个控件的子元素由游戏动态生成。');
  const entries = node ? read(node) as unknown[] : [];
  const used = new Set(entries.flatMap(entry => record(entry) ? Object.keys(entry).map(k => k.split('@')[0]) : []));
  let index = 1;
  while (used.has('lh_' + kind + index)) index++;
  let name = 'lh_' + kind + index;
  const fields: Fields = {
    type: kind, size: kind === 'panel' ? [124, 68] : kind === 'image' ? [32,32] : [80,20],
    anchor_from: 'center', anchor_to: 'center', offset: position ?? [0,0], layer: 1,
  };
  if (kind === 'image') {
    if (!texture) throw Error('请先选择项目贴图。');
    fields.texture = texture.replace(/\.png$/i, '');
  }
  if (kind === 'label') Object.assign(fields, { text: '新文字', localize: false, shadow: true });
  if (kind === 'button') fields.controls = [{ caption: { type: 'label', text: '按钮', localize: false, shadow: true } }];
  if (kind === 'panel') fields.controls = [];
  if (kind==='stack_panel') Object.assign(fields,{size:[144,100],orientation:'vertical',controls:[]});
  if (Object.hasOwn(templates,kind)) {
    delete fields.type;
    if(kind==='toggle') Object.assign(fields,{size:[16,16],$toggle_name:name,$toggle_default_state:false,$toggle_binding_type:'none'});
    if(kind==='slider') Object.assign(fields,{size:[110,16],$slider_name:name,$slider_steps:10,$slider_binding_type:'none',$slider_steps_binding_type:'none'});
    if(kind==='edit_box') Object.assign(fields,{size:[120,20],$text_box_name:name,$text_edit_box_enabled_binding_type:'none'});
    name+='@'+templates[kind];
  }
  if(kind==='dynamic'&&texture)Object.assign(fields,dynamicControl(texture));
  if(kind==='grid'){
    const ns=(read(tree(text)) as Fields).namespace;
    if(typeof ns !== 'string'||!/^\w+$/.test(ns))throw Error('创建网格需要界面文件包含有效的 namespace。');
    if(!texture)throw Error('请先选择网格贴图。');
    let n=1;
    while(findNodeAtLocation(tree(text),['lh_cell'+n]))n++;
    text=change(text,['lh_cell'+n],{type:'image',size:[18,18],texture:texture.replace(/\.png$/i,'')});
    Object.assign(fields,{size:[90,36],grid_dimensions:[5,2],grid_item_template:ns+'.lh_cell'+n});
  }
  const next = { [name]: fields };
  return {
    text: node ? change(text, [...path,-1], next) : change(text, path, [next]),
    key: JSON.stringify([...path,entries.length,name]),
  };
}

function ratio(anchor: unknown): Pair {
  const i = typeof anchor === 'string' ? anchors.indexOf(anchor) : -1;
  return i < 0 ? [0.5,0.5] : [(i%3)/2, Math.floor(i/3)/2];
}
export function point(value: unknown, fallback: Pair, parent: Rect): Pair | null {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== 2) return null;
  const pair = value.map((item,i) => {
    if (typeof item === 'number') return item;
    if (typeof item === 'string') {
      const m=/^(-?\d+(?:\.\d+)?)%(?:\s*([+-])\s*(\d+(?:\.\d+)?)px)?$/.exec(item);
      if(m)return Number(m[1])*(i ? parent.h : parent.w)/100+(m[2]==='-'?-1:1)*Number(m[3]??0);
      if(/^-?\d+(?:\.\d+)?px$/.test(item))return parseFloat(item);
    }
    return NaN;
  });
  return pair.every(Number.isFinite) ? pair as Pair : null;
}

// Vanilla runtime renderers (controller hints, animations and transient overlays) have no static surface.
function skipHelper(name:string,f:Fields,scene:Scene,level:number){
  const id=name.split('@')[0];
  if(f.ignored===true||/^(inventory_(take_progress_icon|selected_icon)_button|gamepad_cursor|container_gamepad_helpers|flying_item_renderer|compact_close|item_lock_notification_factory|selected_item_details_factory)$/.test(id))return true;
  if(!scene.hud)return false;
  if(level===0&&/^(layout_customization_|.*helpers|.*_touch|.*_splitscreen|exp_rend|hud_(actionbar|title|tip)|boss_health_|save_icon|.*_rend$|game_tip|sidebar|mob_effects_renderer)/.test(id))return true;
  return /^(horse_|bubbles_|dash_rend|progress_bar_nub|locator_bar)/.test(id)&&f.type==='custom';
}

export function layout(sheet: Sheet, viewport: Rect): ElementBox[] {
  const boxes: ElementBox[] = [];
  const scene=sheet.scene;
  const defs=sheet.defs??new Map();
  function visit(items: unknown[], path: JSONPath, parent: Rect, level: number, blocked: boolean, hidden: boolean,
    virtual:boolean, vars:Fields, stack?:unknown, prefix='',source?:string) {
    if(level>24)return;
    let cursor=0;
    for (const [i, item] of items.entries()) {
      if (!record(item)) continue;
      for (const [name, raw] of Object.entries(item)) {
        if(boxes.length>=600)return;
        if (!record(raw)) continue;
        const {fields,vars:childVars}=resolve(name,raw,defs,vars);
        if(scene&&skipHelper(name,fields,scene,level))continue;
        const at = path.length ? [...path, i, name] : [name];
        if(scene&&name.endsWith('@common.container_item')){
          Object.assign(fields,{type:'image',texture:'textures/ui/cell_image',size:fields.size??[18,18]});
          delete fields.controls;
        }
        const kind = typeof fields.type === 'string' ? fields.type : '引用';
        const offset = point(fields.offset,[0,0],parent);
        const fill=['panel','stack_panel','input_panel'].includes(kind)||!!scene&&kind==='image'&&/dialog_background/.test(String(fields.texture));
        const fallback:Pair=scene&&kind==='label'?[Math.min(64,parent.w),9]:fill?[parent.w,parent.h]:
          scene&&kind==='image'&&String(fields.texture).includes('flame_')?[14,14]:[64,14];
        const size = point(fields.size,fallback,parent);
        if(kind==='grid'&&typeof fields.grid_item_template==='string'){
          const template=defs.get(fields.grid_item_template);
          if(typeof template?.texture==='string')fields.cellTexture=template.texture;
          else if(scene&&typeof fields.collection_name==='string')fields.cellTexture='textures/ui/cell_image';
        }
        const [dx,dy] = offset ?? [0,0];
        const [w,h] = size ?? (scene&&kind==='label'?[Math.min(parent.w,Math.max(20,String(fields.text??'').length*5)),10]:[64,16]);
        const [ax,ay] = ratio(fields.anchor_from);
        const [bx,by] = ratio(fields.anchor_to);
        const locked = blocked || virtual || !size || !offset || w <= 0 || h <= 0 ||
          [raw.offset,raw.size].some(v=>v!==undefined&&(!Array.isArray(v)||v.some(n=>typeof n==='string'&&!/^-?\d+(\.\d+)?%$/.test(n)))) ||
          [fields.anchor_from,fields.anchor_to].some(v => v !== undefined && (typeof v !== 'string' || !anchors.includes(v)));
        const box = {
          path: at, key: prefix+JSON.stringify(at), name, kind, fields, level, parent, locked, virtual, raw,source,
          inherited: name.includes('@') || !Object.hasOwn(titles, kind),
          hidden: hidden || fields.visible === false,
          x: parent.x + parent.w*ax - w*bx + dx, y: parent.y + parent.h*ay - h*by + dy, w, h,
        };
        if(stack==='horizontal'){box.x=parent.x+cursor+dx;cursor+=w;}
        if(stack==='vertical'){box.y=parent.y+cursor+dy;cursor+=h;}
        boxes.push(box);
        if (Array.isArray(fields.controls) && (!scene||kind!=='grid') &&
          (Array.isArray(raw.controls)||['panel','stack_panel','input_panel'].includes(kind)||scene&&kind==='image')) {
          const owner=scene?.owners.get(fields.controls);
          const external=!owner&&(virtual||!Array.isArray(raw.controls));
          visit(fields.controls, owner?[owner,'controls']:[...at,'controls'], box, level+1,
            (!owner&&locked)||kind==='stack_panel'||kind==='grid',box.hidden,external,childVars,
            kind==='stack_panel'?fields.orientation??'vertical':undefined,owner?box.key+'/':prefix,owner??source);
        }
      }
    }
  }
  const size=point(sheet.root?.size,[viewport.w,viewport.h],viewport);
  const frame=size && size.every(n=>n>0)?{x:(viewport.w-size[0])/2,y:(viewport.h-size[1])/2,w:size[0],h:size[1]}:viewport;
  const globals={...defs.get('$globals'),...sheet.root,...scene?.vars};
  if(sheet.name==='player_inventory@common.root_panel')globals.$top_half_variant??='crafting.survival_panel_top_half';
  visit(sheet.entries,sheet.path,frame,0,sheet.root?.type==='stack_panel',false,false,globals,
    sheet.root?.type==='stack_panel'?sheet.root.orientation??'vertical':undefined);
  return boxes;
}

// Convert the finished drag back to the original units, including percentage offsets.
function units(old: unknown, value: Pair, parent: Rect) {
  return value.map((n,i) => Array.isArray(old) && typeof old[i] === 'string'
    ? Number((100*n/(i ? parent.h : parent.w)).toFixed(4)) + '%' : Number(n.toFixed(3)));
}
export function transform(box: ElementBox, target: Rect, anchor?: string): Fields {
  const { fields, parent } = box;
  const [ax,ay] = ratio(anchor ?? fields.anchor_from);
  const [bx,by] = ratio(anchor ?? fields.anchor_to);
  const result: Fields = {
    offset: units(fields.offset, [
      target.x-parent.x-parent.w*ax+target.w*bx,
      target.y-parent.y-parent.h*ay+target.h*by,
    ],parent),
  };
  if (target.w !== box.w || target.h !== box.h) result.size = units(fields.size,[target.w,target.h],parent);
  if (anchor) Object.assign(result, {anchor_from: anchor, anchor_to: anchor});
  return result;
}
