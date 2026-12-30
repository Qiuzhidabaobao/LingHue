import * as THREE from 'three';
import { FACE_NAMES, resolveFaceTexture, type FaceName, type ModelElement, type Vec3 } from '@shared/model/modelFormat';
import { buildFaceQuad, faceCorners, faceQuadArea, FACE_NORMALS, quadIndices } from '../model/faceGeometry';
import type { PreviewModelChoice, PreviewModelPart } from './previewModelChoices';
import { blockKey } from './sceneModels';
import { SWATCHES, type Cell } from './scenePlan';

const radians = THREE.MathUtils.degToRad;
const vector = (xyz: Vec3) => new THREE.Vector3(...xyz);
const center = new THREE.Vector3(.5,.5,.5);

function elementMatrix(element: ModelElement): THREE.Matrix4 {
  const matrix = new THREE.Matrix4();
  const rotation = element.rotation;
  if (!rotation) return matrix;
  const origin = vector(rotation.origin).multiplyScalar(1/16);
  const axis = new THREE.Vector3();
  axis[rotation.axis] = 1;
  const angle = radians(rotation.angle);
  matrix.makeTranslation(origin).multiply(new THREE.Matrix4().makeRotationAxis(axis,angle));
  if (rotation.rescale && Math.abs(Math.cos(angle))>1e-5) {
    const scale = new THREE.Vector3().setScalar(1/Math.abs(Math.cos(angle)));
    scale[rotation.axis] = 1;
    matrix.scale(scale);
  }
  return matrix.multiply(new THREE.Matrix4().makeTranslation(origin.negate()));
}

function faceAxes(name: FaceName) {
  const corners = faceCorners(name,[0,0,0],[1,1,1]);
  return [vector(corners[1]).sub(vector(corners[0])),vector(corners[3]).sub(vector(corners[0]))];
}

/** uvlock follows the rotated face's world axes, without losing authored UV crops and rotations. */
export function lockedUVs(name: FaceName, rotation: THREE.Matrix4, uvs: [number,number][]): [number,number][] {
  const normal = vector(FACE_NORMALS[name]).transformDirection(rotation);
  const dest = FACE_NAMES.find(side=>vector(FACE_NORMALS[side]).dot(normal)>.99999);
  if (!dest) return uvs;
  const [right,down] = faceAxes(name).map(axis=>axis.transformDirection(rotation));
  const [u,v] = faceAxes(dest);
  return uvs.map(([s,t])=>{
    const uv=right.clone().multiplyScalar(s-.5).addScaledVector(down,.5-t);
    return [.5+uv.dot(u),.5-uv.dot(v)];
  });
}

export function blockRotation(part: PreviewModelPart): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-radians(part.x),-radians(part.y),0,'YXZ'));
}

interface GeometryBucket {
  positions: number[];
  uvs: number[];
  indices: number[];
  map: THREE.Texture | null;
  tint: string;
  emission: number;
  glass: boolean;
  offset: Vec3;
}

type SceneMesh = THREE.InstancedMesh<THREE.BufferGeometry,THREE.MeshLambertMaterial>;
/** Bake the exact rendered triangles once per material, instancing each texture/offset group across cells.
 *  The resulting instance matrix is translation only: face normals from raycasts are already in world axes. */
export function sceneMeshes(
  choice: PreviewModelChoice, cells: Cell[], getTexture: (ref: string)=>THREE.Texture | null,
): SceneMesh[] {
  if (!cells.length) return [];
  const key = blockKey(cells[0].material);
  const color = key ? SWATCHES[key][1] : '#a7a2b1';
  const glass = key==='glass' || /(?:^|\/|_)glass(?:_|\.|$)/.test(cells[0].material);
  const groups = new Map<string,GeometryBucket>();
  for (const part of choice.parts) {
    const rotation=blockRotation(part);
    const offset: Vec3=part.offset ?? [0,0,0];
    // Cells have y at the base and x/z at their centre. Never centre by model bounds:
    // a trapdoor remains 3/16 high and a bottom slab sits directly on its support.
    const transform = new THREE.Matrix4().makeTranslation(0,.5,0).multiply(rotation)
      .multiply(new THREE.Matrix4().makeTranslation(-center.x,-center.y,-center.z));
    for (const element of part.model.elements) {
      const matrix = transform.clone().multiply(elementMatrix(element));
      const emission = (element.light_emission ?? 0)/15;
      for (const name of FACE_NAMES) {
        const face = element.faces[name];
        if (!face || faceQuadArea(name,element)<=1e-9) continue;
        const ref = resolveFaceTexture(face.texture,part.model.textures);
        const map = ref ? getTexture(ref) : null;
        const tint = !map ? color : cells[0].material === 'minecraft:block:water' ? '#3f76e4' : face.tintindex != null && face.tintindex>=0 && (key==='moss' || key==='leaves')
          ? (key==='moss'?'#91bd59':'#709c55') : '#ffffff';
        const id = [map?.uuid,tint,emission,offset.join(',')].join('/');
        let bucket = groups.get(id);
        if (!bucket) {
          bucket = {positions:[],uvs:[],indices:[],map,tint,emission,glass,offset};
          groups.set(id,bucket);
        }
        const quad = buildFaceQuad(name,element,face);
        const uvs = part.uvlock ? lockedUVs(name,rotation,quad.uvs) : quad.uvs;
        const start = bucket.positions.length/3;
        for (const p of quad.corners) {
          const v=vector(p).multiplyScalar(1/16).applyMatrix4(matrix);
          bucket.positions.push(v.x,v.y,v.z);
        }
        for (const uv of uvs) bucket.uvs.push(...uv);
        for (const i of quadIndices(name,quad.corners)) bucket.indices.push(start+i);
      }
    }
  }
  const transform = new THREE.Matrix4();
  return [...groups.values()].map(({positions,uvs,indices,map,tint,emission,glass,offset})=>{
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const material = new THREE.MeshLambertMaterial({map,color:tint,alphaTest:glass ? .01 : .4,
      transparent:glass,opacity:glass&&!map ? .55 : 1,emissive:new THREE.Color(emission,emission,emission),
      emissiveMap:emission>0?map:null});
    const mesh = new THREE.InstancedMesh(geometry,material,cells.length);
    mesh.name = choice.id;
    cells.forEach((cell,i)=>mesh.setMatrixAt(i,transform.makeTranslation(cell.x+offset[0],cell.y+offset[1],cell.z+offset[2])));
    mesh.userData.cells=cells;
    mesh.userData.offset=offset;
    return mesh;
  });
}

/** Pick the nearest grid direction even on inclined custom elements and eliminate floating-point drift. */
export function adjacentCell(cell: Cell, normal: THREE.Vector3, offset: Vec3 = [0,0,0]): Cell {
  const values = normal.toArray();
  const axis = values.reduce((a,n,i)=>Math.abs(n)>Math.abs(values[a])?i:a,0);
  const next = { ...cell,x:cell.x+offset[0],y:cell.y+offset[1],z:cell.z+offset[2] };
  next[(['x','y','z'] as const)[axis]] += Math.sign(values[axis]);
  return next;
}
