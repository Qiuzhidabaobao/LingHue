import { describe, expect, it } from 'vitest'
import {
  FACE_NORMALS,
  buildFaceQuad,
  faceQuadArea,
  quadArea,
  quadIndices,
} from '../src/renderer/editors/model/faceGeometry'
import {
  FACE_NAMES,
  type FaceName,
  type ModelElement,
  type Vec3,
} from '../src/shared/model/modelFormat'

function box(from: Vec3, to: Vec3): ModelElement {
  return { from, to, faces: {} }
}

function triangleNormal(corners: Vec3[], indices: [number, number, number, number, number, number]): Vec3 {
  const a = corners[indices[0]]
  const b = corners[indices[1]]
  const c = corners[indices[2]]
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  return [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ]
}

describe('faceQuadArea', () => {
  it('一个完整立方体六面面积都是 16 × 16', () => {
    const cube = box([0, 0, 0], [16, 16, 16])
    for (const face of FACE_NAMES) {
      expect(faceQuadArea(face, cube)).toBeCloseTo(256, 10)
    }
  })

  it('x 轴零厚度时 east / west 保留面积，其余四面退化', () => {
    const flat = box([8, 0, 0], [8, 16, 16])
    expect(faceQuadArea('east', flat)).toBeCloseTo(256, 10)
    expect(faceQuadArea('west', flat)).toBeCloseTo(256, 10)
    for (const face of ['north', 'south', 'up', 'down'] as FaceName[]) {
      expect(faceQuadArea(face, flat)).toBe(0)
    }
  })

  it('y / z 轴零厚度时只保留垂直于厚度轴的两个面', () => {
    const flatY = box([0, 8, 0], [16, 8, 16])
    expect(faceQuadArea('up', flatY)).toBeCloseTo(256, 10)
    expect(faceQuadArea('down', flatY)).toBeCloseTo(256, 10)
    for (const face of ['north', 'south', 'east', 'west'] as FaceName[]) {
      expect(faceQuadArea(face, flatY)).toBe(0)
    }

    const flatZ = box([0, 0, 8], [16, 16, 8])
    expect(faceQuadArea('north', flatZ)).toBeCloseTo(256, 10)
    expect(faceQuadArea('south', flatZ)).toBeCloseTo(256, 10)
    for (const face of ['east', 'west', 'up', 'down'] as FaceName[]) {
      expect(faceQuadArea(face, flatZ)).toBe(0)
    }
  })

  it('完全退化成点的元素所有面面积都是 0', () => {
    const point = box([4, 4, 4], [4, 4, 4])
    for (const face of FACE_NAMES) {
      expect(faceQuadArea(face, point)).toBe(0)
    }
  })

  it('quadArea 用对角线叉积处理非正方形四边形', () => {
    const rectangle: Vec3[] = [
      [0, 0, 0],
      [4, 0, 0],
      [4, 3, 0],
      [0, 3, 0],
    ]
    expect(quadArea(rectangle)).toBeCloseTo(12, 10)
    expect(quadArea([[0, 0, 0], [1, 0, 0]])).toBe(0)
  })
})

describe('quadIndices', () => {
  it('所有有效面的绕序仍与外法线方向一致', () => {
    const cases = [
      box([0, 0, 0], [16, 16, 16]),
      box([16, 16, 16], [0, 0, 0]),
      box([8, 0, 0], [8, 16, 16]),
      box([0, 8, 0], [16, 8, 16]),
      box([0, 0, 8], [16, 16, 8]),
    ]
    for (const element of cases) {
      for (const face of FACE_NAMES) {
        // 零面积面不会创建 mesh；这里只验证真正渲染出来的面。
        if (faceQuadArea(face, element) <= 1e-9) continue
        const quad = buildFaceQuad(face, element, { texture: '#all' })
        const indices = quadIndices(face, quad.corners)
        const normal = FACE_NORMALS[face]
        const triangle = triangleNormal(quad.corners, indices)
        const dot = triangle[0] * normal[0] + triangle[1] * normal[1] + triangle[2] * normal[2]
        expect(dot).toBeGreaterThan(0)
      }
    }
  })
})
