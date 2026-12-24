import * as THREE from 'three';
import type { PreviewModelChoice } from './previewModelChoices';
import { sceneMeshes } from './sceneMeshes';
import type { Cell } from './scenePlan';

export type SceneLayout = 'seams' | 'corner' | 'doorway' | 'stairs';
export interface SceneBlock {
  material: string;
  choice: PreviewModelChoice;
  map: (ref: string) => THREE.Texture | null;
}

function cellGroup(block: SceneBlock, cells: Cell[]): THREE.Group {
  const group = new THREE.Group();
  for (const mesh of sceneMeshes(block.choice, cells, block.map)) group.add(mesh);
  return group;
}

/** Every location gets a model instance. Keep cell origins for slabs, trapdoors and multipart blocks. */
export function arrangeScene(layout: SceneLayout | undefined, main: SceneBlock, companion?: SceneBlock) {
  const root = new THREE.Group();
  const tiles: THREE.Group[] = [];
  const context = companion ?? main;
  const active: Cell[] = [], support: Cell[] = [];
  const place = (x:number,y:number,z:number) => active.push({x,y,z,material:main.material});
  const base = (x:number,y:number,z:number) => support.push({x,y,z,material:context.material});
  const offsets = main.choice.parts.map(p => p.offset ?? [0,0,0]);
  const span = (axis:number) => {
    const values = [0, ...offsets.map(o=>o[axis])];
    return 1 + Math.ceil(Math.max(...values) - Math.min(...values));
  };
  const width = span(0), depth = span(2), height = span(1);
  if (layout === 'corner') {
    for (let x=-1; x<=1; x++) {
      for (let z=-1; z<=1; z++) place(x*width, 0, z*depth);
    }
    for (let y=0; y<Math.max(height, 2); y++) {
      for (let x=-width; x<=width; x++) base(x, y, -depth-1);
      for (let z=-depth-1; z<=depth; z++) base(-width-1, y, z);
    }
  } else if (layout === 'doorway') {
    const left = Math.floor(Math.min(0, ...offsets.map(o=>o[0]))) - 1;
    const right = left + width + 1;
    const top = Math.max(2,height);
    place(0,0,0);
    for (let y=0; y<top; y++) {
      base(left,y,0);
      base(right,y,0);
    }
    for (let x=left; x<=right; x++) {
      base(x,top,0);
      for (let z=-1; z<=1; z++) base(x,-1,z);
    }
  } else if (layout === 'stairs') {
    for (let x=-1; x<=1; x++) {
      for (let step=0; step<3; step++) {
        const z = (1-step)*depth;
        place(x*width,step*height,z);
        for (let y=-1; y<step*height; y++) base(x*width,y,z);
      }
    }
  } else {
    const radius = layout === 'seams' ? 1 : 0;
    const spacing = Math.max(width,depth);
    for (let z=-radius; z<=radius; z++) for (let x=-radius; x<=radius; x++) {
      const tile = cellGroup(main,[{x:0,y:0,z:0,material:main.material}]);
      tile.position.set(x*spacing,0,z*spacing);
      tiles.push(tile);
      root.add(tile);
    }
  }
  if (active.length) root.add(cellGroup(main,active));
  if (support.length) root.add(cellGroup(context,support));
  const bounds = new THREE.Box3().setFromObject(root);
  root.position.copy(bounds.getCenter(new THREE.Vector3())).negate();
  return {root,tiles,size:bounds.getSize(new THREE.Vector3())};
}
