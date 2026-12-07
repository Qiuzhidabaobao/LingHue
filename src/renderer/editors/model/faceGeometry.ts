// Pure face-quad math for the 3D preview (no DOM / three.js imports so it can be
// unit tested). Model units are 1/16 of a block; UVs are returned in three.js
// texture space (0–1, V up).

import {
  type FaceName,
  type ModelElement,
  type ModelFace,
  type Vec3,
  type Vec4,
  defaultFaceUv,
} from '@shared/model/modelFormat';

export const FACE_NORMALS: Record<FaceName, Vec3> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0],
  up: [0, 1, 0],
  down: [0, -1, 0],
};

/**
 * Quad corners in order TL, TR, BR, BL as seen from outside the block, using the
 * same UV orientation Minecraft derives by default (see `defaultFaceUv`).
 */
export function faceCorners(face: FaceName, from: Vec3, to: Vec3): Vec3[] {
  const [x1, y1, z1] = from;
  const [x2, y2, z2] = to;
  switch (face) {
    case 'north':
      return [
        [x2, y2, z1],
        [x1, y2, z1],
        [x1, y1, z1],
        [x2, y1, z1],
      ];
    case 'south':
      return [
        [x1, y2, z2],
        [x2, y2, z2],
        [x2, y1, z2],
        [x1, y1, z2],
      ];
    case 'west':
      return [
        [x1, y2, z1],
        [x1, y2, z2],
        [x1, y1, z2],
        [x1, y1, z1],
      ];
    case 'east':
      return [
        [x2, y2, z2],
        [x2, y2, z1],
        [x2, y1, z1],
        [x2, y1, z2],
      ];
    case 'up':
      return [
        [x1, y2, z2],
        [x2, y2, z2],
        [x2, y2, z1],
        [x1, y2, z1],
      ];
    case 'down':
    default:
      return [
        [x1, y1, z1],
        [x2, y1, z1],
        [x2, y1, z2],
        [x1, y1, z2],
      ];
  }
}

/** Inverse of the texture rotation, mapping quad UV → source UV in the rect. */
export function rotateSourceUv(u: number, v: number, rotation: number): [number, number] {
  switch (rotation) {
    case 90:
      return [v, 1 - u];
    case 180:
      return [1 - u, 1 - v];
    case 270:
      return [1 - v, u];
    default:
      return [u, v];
  }
}

export interface FaceQuad {
  /** Corner positions in model units (0–16), order TL, TR, BR, BL. */
  corners: Vec3[];
  /** Three.js UVs for the same corners (0–1, V up). */
  uvs: Array<[number, number]>;
  /** UV rectangle actually used ([u1,v1,u2,v2], V down). */
  uvRect: Vec4;
}

export function buildFaceQuad(faceName: FaceName, element: ModelElement, face: ModelFace): FaceQuad {
  const corners = faceCorners(faceName, element.from, element.to);
  // Minecraft derives UVs from the element bounds when the face has no `uv`.
  const uvRect = face.uv ?? defaultFaceUv(faceName, element.from, element.to);
  const [u1, v1, u2, v2] = uvRect;
  const quadUv: Array<[number, number]> = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const rotation = face.rotation ?? 0;
  const uvs = quadUv.map(([quadU, quadV]) => {
    const [sourceU, sourceV] = rotateSourceUv(quadU, quadV, rotation);
    const texU = u1 + sourceU * (u2 - u1);
    const texV = v1 + sourceV * (v2 - v1);
    return [texU / 16, 1 - texV / 16] as [number, number];
  });
  return { corners, uvs, uvRect };
}

/**
 * 四边形面积（模型单位²）。用两条对角线的叉积计算：四边形退化成线段或点时
 * 结果为 0，便于调用方跳过零面积面。
 */
export function quadArea(corners: Vec3[]): number {
  if (corners.length < 4) return 0;
  const [p0, p1, p2, p3] = corners;
  const d1x = p2[0] - p0[0];
  const d1y = p2[1] - p0[1];
  const d1z = p2[2] - p0[2];
  const d2x = p3[0] - p1[0];
  const d2y = p3[1] - p1[1];
  const d2z = p3[2] - p1[2];
  const cx = d1y * d2z - d1z * d2y;
  const cy = d1z * d2x - d1x * d2z;
  const cz = d1x * d2y - d1y * d2x;
  return Math.hypot(cx, cy, cz) / 2;
}

/**
 * 某个面在当前元素尺寸下的面积（模型单位²）。元素在某一轴 from == to 时，
 * 垂直于该轴的面仍保留面积，只有真正压扁的面返回 0。
 */
export function faceQuadArea(faceName: FaceName, element: ModelElement): number {
  return quadArea(faceCorners(faceName, element.from, element.to));
}

/**
 * Index order for the quad whose face normal points in the face's outward
 * direction. Returned as two triangles (TL,?,?) with consistent winding.
 */
export function quadIndices(
  faceName: FaceName,
  corners: Vec3[],
): [number, number, number, number, number, number] {
  const [p0, p1, , p3] = corners;
  const normal = FACE_NORMALS[faceName];
  const ax = p1[0] - p0[0];
  const ay = p1[1] - p0[1];
  const az = p1[2] - p0[2];
  const bx = p3[0] - p0[0];
  const by = p3[1] - p0[1];
  const bz = p3[2] - p0[2];
  const cross = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const dot = cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2];
  return dot >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 3, 2, 0, 2, 1];
}
