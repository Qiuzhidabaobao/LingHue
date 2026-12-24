import type { Vec3 } from '@shared/model/modelFormat';
import type { Quaternion, Vector3 } from 'three';

/** Both ends of a TransformControls scale axis share the same name. Capture
 * the grabbed side once, in the element's local axes, before the drag moves. */
export function resizeAnchor(
  from: Vec3, to: Vec3, axis: string | null, pointStart: Vector3, rotation: Quaternion,
): Vec3 {
  const local = pointStart.clone().applyQuaternion(rotation.clone().invert());
  return from.map((value, i) =>
    axis === 'XYZ'[i] && local.getComponent(i) < 0
      ? Math.max(value, to[i])
      : Math.min(value, to[i]),
  ) as Vec3;
}

export function scaleCorner(corner: Vec3, anchor: Vec3, factors: Vector3): Vec3 {
  return corner.map((value, i) => {
    const scale = factors.getComponent(i);
    if (scale === 1 || value === anchor[i]) return value;
    return Math.round((anchor[i] + (value - anchor[i]) * scale) * 1000) / 1000;
  }) as Vec3;
}
