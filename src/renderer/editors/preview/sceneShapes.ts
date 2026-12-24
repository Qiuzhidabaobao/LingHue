import { FACE_NAMES, builtinPreviewModel, normalizeModelRef, type JavaModel, type ModelElement, type Vec3 } from '@shared/model/modelFormat';

export function box(from: Vec3, to: Vec3, side = '#all', top = side, bottom = side): ModelElement {
  const faces: ModelElement['faces'] = {};
  for (const name of FACE_NAMES) faces[name] = { texture: name === 'down' ? bottom : name === 'up' ? top : side };
  return { from, to, faces };
}

/** Small shape vocabulary for incomplete packs. A resolved project/reference model always wins. */
export function approximateShape(id: string): ModelElement[] {
  const name = id.toLowerCase();
  if (/trap_?door/.test(name)) {
    if (name.endsWith('_open')) return [box([0,0,0],[16,16,3])];
    return name.endsWith('_top') ? [box([0,13,0],[16,16,16])] : [box([0,0,0],[16,3,16])];
  }
  if (/(^|_)door(_|$)/.test(name)) return [box([0,0,13],[16,16,16])];
  if (/stairs?(_|$)/.test(name)) {
    // Straight step rises to the east; rotated about the block centre by its state.
    return [box([0,0,0],[16,8,16]),box([8,8,0],[16,16,16])];
  }
  if (/slab/.test(name) && !/double/.test(name)) {
    return name.endsWith('_top') ? [box([0,8,0],[16,16,16])] : [box([0,0,0],[16,8,16])];
  }
  if (/fence_gate/.test(name)) return [
    box([0,5,7],[2,16,9]),box([14,5,7],[16,16,9]),box([2,6,7],[14,9,9]),box([2,12,7],[14,15,9]),
  ];
  if (/fence/.test(name)) return [
    box([6,0,6],[10,16,10]),box([0,6,7],[16,9,9]),box([0,12,7],[16,15,9]),
  ];
  if (/(_wall|_wall_post)$/.test(name)) return [box([4,0,4],[12,16,12])];
  if (/pane|_bars/.test(name)) return [box([0,0,7],[16,16,9])];
  if (/button/.test(name)) return [box([5,0,6],[11,2,10])];
  if (/pressure_plate/.test(name)) return [box([1,0,1],[15,1,15])];
  if (/ladder|vine$/.test(name)) return [box([0,0,0],[16,16,1])];
  if (/torch/.test(name)) return [box([7,0,7],[9,10,9])];
  if (/carpet|snow_layer|rail/.test(name)) return [box([0,0,0],[16,1,16])];
  if (/^(dirt|grass)_path|farmland/.test(name)) return [box([0,0,0],[16,15,16])];
  if (/sapling|flower|fern|tulip|orchid|poppy|dandelion|allium|short_grass|tall_grass|dead_bush/.test(name)) {
    return builtinPreviewModel('block/cross')!.elements!;
  }
  return [box([0,0,0],[16,16,16])];
}

/** Recover named texture slots when a model references a standard geometric parent absent from the pack. */
export function shapeParent(ref: string): JavaModel | null {
  const parent = normalizeModelRef(ref);
  if (parent==='builtin/generated' || parent==='item/generated' || parent==='item/handheld' || parent==='item/handheld_rod') {
    return { elements:[box([0,0,7.5],[16,16,8.5],'#layer0')] };
  }
  const name = parent.replace(/^([^:]+:)?block\//,'');
  if (/^(stairs|inner_stairs|outer_stairs|slab|slab_top)$/.test(name)) {
    const elements = approximateShape(name).map(({from,to}) => box(from,to,'#side','#top','#bottom'));
    if (name === 'inner_stairs') elements.push(box([0,8,8],[8,16,16],'#side','#top','#bottom'));
    if (name === 'outer_stairs') elements[1] = box([8,8,8],[16,16,16],'#side','#top','#bottom');
    return { elements };
  }
  if (/^template_(orientable_)?trapdoor_(bottom|top|open)$/.test(name)) {
    return { elements: approximateShape(name).map(({from,to})=>box(from,to,'#texture')) };
  }
  if (/^door_(bottom|top)(_(left|right))?(_open)?$/.test(name)) {
    const slot = name.startsWith('door_top') ? '#top' : '#bottom';
    return { elements: [box([0,0,0],[3,16,16],slot)] };
  }
  if (name === 'carpet') return {elements:[box([0,0,0],[16,1,16],'#wool')]};
  if (name === 'pressure_plate_up' || name==='pressure_plate_down') {
    return {elements:[box([1,0,1],[15,name==='pressure_plate_up'?1:.5,15],'#texture')]};
  }
  if (name === 'button' || name === 'button_pressed') {
    return {elements:[box([5,0,6],[11,name==='button'?2:1,10],'#texture')]};
  }
  if (name === 'template_pane_post') return {elements:[box([7,0,7],[9,16,9],'#pane','#edge','#edge')]};
  if (name === 'fence_post') return { elements:[box([6,0,6],[10,16,10],'#texture')] };
  if (name === 'fence_side') return { elements:[box([7,6,0],[9,9,6],'#texture'),box([7,12,0],[9,15,6],'#texture')] };
  return null;
}
