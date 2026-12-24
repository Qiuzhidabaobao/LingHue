/** Coordinates describe integer cells. Empty material follows the texture being edited. */
export const SCENE_RADIUS = 15;
export const SCENE_HEIGHT = 16;
export const SCENE_LIMIT = 1600;
export const CURRENT = '';
export const SWATCHES = {
  stone: ['石头', '#777d82'], earth: ['泥土', '#76523f'], moss: ['草方块', '#77934e'],
  wood: ['橡木原木', '#906942'], roof: ['红砖', '#b1604d'], leaves: ['橡树叶', '#497646'],
  plaster: ['白色陶瓦', '#ede3ce'], glass: ['玻璃', '#abd4dc'],
  path: ['土径', '#a28b55'], planks: ['橡木木板', '#be9465'], door: ['橡木门', '#a97b47'],
  trapdoor: ['橡木活板门', '#966b43'], fence: ['橡木栅栏', '#ad8152'],
  stairsEast: ['橡木楼梯 · 东', '#9d764e'], stairsWest: ['橡木楼梯 · 西', '#9d764e'],
  slab: ['橡木台阶', '#af865a'], stoneSlab: ['石台阶', '#989da0'], bricks: ['石砖', '#868e93'],
  cobble: ['圆石', '#757676'], andesite: ['安山岩', '#8d9397'], coal: ['煤矿石', '#53565a'],
  iron: ['铁矿石', '#a18979'], gravel: ['砂砾', '#8a7d7a'],
} as const;
export const PRESETS = {
  wall: '展示墙', cabin: '木屋', village: '村庄', forest: '森林', cave: '矿洞', empty: '空白',
} as const;

export type Preset = keyof typeof PRESETS;
export type LightMode = 'day' | 'dusk' | 'night';
export type Cell = { x: number; y: number; z: number; material: string; model?: string };
export function appearanceKey(cell: Cell): string { return JSON.stringify([cell.material, cell.model]); }
export type Position = Pick<Cell, 'x'|'y'|'z'>;
export type ScenePlan = { cells: Cell[]; light: LightMode; preset: Preset };
export type CellAction = 'add' | 'paint' | 'delete';
export function cellKey({ x, y, z }: Position): string { return [x, y, z].join('/'); }

export function isValidCell(cell: Position): boolean {
  return !!cell && [cell.x,cell.y,cell.z].every(Number.isInteger)
    && Math.abs(cell.x) <= SCENE_RADIUS && Math.abs(cell.z) <= SCENE_RADIUS
    && cell.y >= 0 && cell.y < SCENE_HEIGHT;
}

export function editCells(cells: Cell[], point: Position, action: CellAction, material: string, model?: string): Cell[] {
  if (!isValidCell(point)) return cells;
  const found = cells.findIndex(c=>c.x===point.x && c.y===point.y && c.z===point.z);
  if (action === 'delete') return found < 0 ? cells : cells.filter((_cell,i)=>i!==found);
  const cell = { x:point.x, y:point.y, z:point.z, material, ...(model ? {model} : {}) };
  if (action === 'add') return found >= 0 || cells.length >= SCENE_LIMIT ? cells : [...cells,cell];
  if (found < 0 || (cells[found].material === material && cells[found].model === model)) return cells;
  const next = cells.slice();
  next[found] = cell;
  return next;
}

export function scenePreset(preset: Preset): ScenePlan {
  return buildPreset(preset, false);
}

// Retain the exact v1 layout only for recognising unedited saved presets on first load.
function buildPreset(preset: Preset, legacy: boolean): ScenePlan {
  const blocks = new Map<string,Cell>();
  function put(x:number,y:number,z:number,material = CURRENT) {
    const cell = { x,y,z,material };
    blocks.set(cellKey(cell), cell);
  }
  function base(rx:number,rz:number,material:string) {
    for (let x=-rx; x<=rx; x++) for (let z=-rz; z<=rz; z++) put(x,0,z,material);
  }
  function tree(x:number,z:number,h:number) {
    for (let y=1; y<h; y++) put(x,y,z,'wood');
    for (let dx=-2; dx<=2; dx++) for (let dz=-2; dz<=2; dz++) {
      const d=Math.abs(dx)+Math.abs(dz);
      if (d<=3) put(x+dx,h,z+dz,'leaves');
      if (d<=2) put(x+dx,h+1,z+dz,'leaves');
      if (d===1) put(x+dx,h-1,z+dz,'leaves');
    }
    put(x,h+2,z,'leaves');
  }
  function house(cx:number,cz:number,cabin:boolean) {
    for (let x=-2; x<=2; x++) for (let z=-2; z<=2; z++) {
      put(cx+x,0,cz+z,legacy?'wood':'planks');
      if (Math.abs(x)!==2 && Math.abs(z)!==2) continue;
      for (let y=1; y<=3; y++) {
        const door = z===2 && x===0 && y<3;
        if (door) {
          if (!legacy && y===1) put(cx+x,y,cz+z,'door');
          continue;
        }
        const corner = Math.abs(x)===2 && Math.abs(z)===2;
        const pane = !corner && y===2 && (z===2 || x===0 || z===0);
        put(cx+x,y,cz+z,corner?'wood':pane?'glass':cabin?(legacy?CURRENT:'planks'):y===1&&!legacy?'cobble':'plaster');
      }
      if (Math.abs(z)===2 && Math.abs(x)<2) {
        put(cx+x,4,cz+z,legacy?'wood':'planks');
        if (x===0) put(cx+x,5,cz+z,legacy?'wood':'planks');
      }
    }
    for (let x=-3; x<=3; x++) for (let z=-3; z<=3; z++) {
      const slope = x===0 ? 'slab' : x<0 ? 'stairsEast' : 'stairsWest';
      put(cx+x,6-Math.abs(x),cz+z,legacy ? (cabin?'roof':CURRENT) : slope);
    }
  }
  switch (preset) {
    case 'wall':
      base(3,2,'stone');
      for (let x=-2; x<=2; x++) for (let y=1; y<=3; y++) put(x,y,-1,legacy ? CURRENT : Math.abs(x)===2?'bricks':'plaster');
      if (legacy) for (let x=-2; x<=2; x++) put(x,0,1);
      else {
        for (let x=-2; x<=2; x++) put(x,4,-1,'stoneSlab');
        put(0,1,0,'bricks');
        put(0,2,0);
      }
      break;
    case 'cabin':
      base(5,5,'moss'); house(0,0,true);
      for (let z=3; z<=5; z++) put(0,0,z,legacy?'earth':'path');
      if (!legacy) {
        put(-1,1,3,'slab'); put(1,1,3,'slab');
        put(2,1,4);
      }
      break;
    case 'village':
      base(9,8,'moss');
      house(-5,-3,false); house(4,-4,false); house(-5,5,false);
      tree(6,4,3);
      for (let i=-8; i<=8; i++) {
        put(0,0,i,legacy?'earth':'path'); put(i,0,1,legacy?'earth':'path');
      }
      if (!legacy) {
        for (let z=-1; z<1; z++) put(4,0,z,'path');
        put(0,0,2,'cobble'); put(0,1,2);
      }
      break;
    case 'forest':
      base(8,8,'moss');
      for (const [x,z,h] of [[-6,-6,4],[-1,-5,3],[5,-5,5],[5,2,4],[-5,2,3],[-4,6,4]]) tree(x,z,h);
      for (let z=-8; z<=8; z++) for (let dx=0; dx<2; dx++) put(Math.round(1.8*Math.sin(z/3))+dx,0,z,legacy?CURRENT:'path');
      if (!legacy) { put(1,0,2,'moss'); put(1,1,2); }
      break;
    case 'cave':
      base(5,5,'stone');
      for (let z=-5; z<=5; z++) for (let x=-5; x<=5; x++) {
        const edge = Math.min(5-Math.abs(x),z+5);
        if (edge>1) { if ((x+z*2)%5===0) put(x,0,z,legacy?CURRENT:'gravel'); continue; }
        const height = edge===0 ? 4+Math.abs(x*7+z)%3 : 1+Math.abs(x*5+z)%2;
        for (let y=1; y<=height; y++) {
          const grain = Math.abs(x*17+y*13+z*31+x*y*z)%29;
          const rock = grain<2?'coal':grain===2?'iron':grain<7?'andesite':grain<10?'cobble':'stone';
          put(x,y,z,legacy ? ((x+y+z)%3===0 ? CURRENT:'stone') : rock);
        }
        if (edge===0 && z<3) put(Math.sign(x)*Math.max(0,Math.abs(x)-1),height,z,'stone');
      }
      if (!legacy) {
        for (const x of [-2,2]) for (let y=1; y<4; y++) put(x,y,-2,'wood');
        for (let x=-2; x<=2; x++) put(x,4,-2,'planks');
        put(0,1,1,'cobble'); put(0,2,1);
      }
      break;
  }
  return { preset, light: preset==='cave' ? 'dusk' : 'day', cells: [...blocks.values()] };
}

export function parseScene(raw: string | null): ScenePlan | null {
  if (!raw) return null;
  try {
    const plan: ScenePlan = JSON.parse(raw);
    if (!plan || typeof plan.preset!=='string' || !Object.hasOwn(PRESETS,plan.preset)
        || !['day','dusk','night'].includes(plan.light) || !Array.isArray(plan.cells)
        || plan.cells.length>SCENE_LIMIT) return null;
    const seen = new Set<string>();
    for (const cell of plan.cells) {
      if (!isValidCell(cell) || typeof cell.material!=='string' || cell.material.length>1024
          || (cell.model!==undefined && (typeof cell.model!=='string' || cell.model.length>4096))
          || seen.has(cellKey(cell))) return null;
      seen.add(cellKey(cell));
    }
    if (plan.preset!=='empty' && plan.cells.filter(cell=>cell.material===CURRENT).length>1) {
      const original = buildPreset(plan.preset, true);
      if (original.cells.length===plan.cells.length && plan.cells.every((cell,i)=>
        !cell.model && cellKey(cell)===cellKey(original.cells[i]) && cell.material===original.cells[i].material)) {
        return {...scenePreset(plan.preset), light:plan.light};
      }
    }
    return plan;
  } catch { return null; }
}