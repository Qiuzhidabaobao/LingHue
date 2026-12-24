import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { parseAnimationMeta } from '../src/shared/animation';
import type { Vec3 } from '../src/shared/model/modelFormat';
import { modelAnimation } from '../src/renderer/editors/preview/previewMath';
import { resizeAnchor, scaleCorner } from '../src/renderer/editors/model/resize';

describe('animated model faces', () => {
  it('plays a 16×256 strip as sixteen sprites with 3-tick interpolation and wraps', () => {
    const plan = modelAnimation(16, 256, parseAnimationMeta({ animation: { frametime: 3, interpolate: true } }))!;
    expect(plan).toMatchObject({ w: 16, h: 16, columns: 1, playing: true });
    expect(plan.sample(1)).toEqual({ frame: 0, next: 1, blend: 1 / 3 });
    expect(plan.sample(47)).toEqual({ frame: 15, next: 0, blend: 2 / 3 });
    expect(plan.sample(48)).toEqual(plan.sample(0));
  });

  it('respects custom grid order, per-frame times and still-frame selections', () => {
    const plan = modelAnimation(32, 16, parseAnimationMeta({
      animation: { width: 16, height: 8, frames: [{ index: 3, time: 4 }, 0, 2] },
    }))!;
    expect(plan.columns).toBe(2);
    expect([0, 3, 4, 5, 6].map(t => plan.sample(t).frame)).toEqual([3, 3, 0, 2, 3]);
    expect(plan.sample(1).blend).toBe(0);
    const still = modelAnimation(16, 64, parseAnimationMeta({ animation: { frames: [2] } }))!;
    expect(still.playing).toBe(false);
    expect(still.sample(0).frame).toBe(2);
  });

  it('does not crop static or malformed sheets', () => {
    expect(modelAnimation(16, 256, null)).toBeNull();
    expect(modelAnimation(16, 33, parseAnimationMeta({ animation: {} }))).toBeNull();
    expect(modelAnimation(16, 32, parseAnimationMeta({ animation: { width: -1 } }))).toBeNull();
  });
});

describe('model resize handles', () => {
  const from: Vec3 = [0, 0, 6];
  const to: Vec3 = [16, 16, 10];
  it.each([0, 1, 2])('fixes the opposite face on both ends of local axis %i', i => {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 4);
    for (const sign of [-1, 1]) {
      const grab = new Vector3().setComponent(i, sign).applyQuaternion(rotation);
      const anchor = resizeAnchor(from, to, 'XYZ'[i], grab, rotation);
      for (const factor of [0.5, 1.5]) {
        const scale = new Vector3(1, 1, 1).setComponent(i, factor);
        const fixed = sign > 0 ? from : to;
        const moving = sign > 0 ? to : from;
        expect(scaleCorner(fixed, anchor, scale)).toEqual(fixed);
        const expected = [...moving];
        expected[i] += sign * (to[i] - from[i]) * (factor - 1);
        expect(scaleCorner(moving, anchor, scale)).toEqual(expected);
      }
    }
  });

  it('keeps symmetric scaling and does not give a flat face extra thickness', () => {
    const center: Vec3 = [8, 8, 6];
    const scale = new Vector3(1.5, 1, 1);
    expect(scaleCorner(from, center, scale)).toEqual([-4, 0, 6]);
    expect(scaleCorner([16, 16, 6], center, scale)).toEqual([20, 16, 6]);
  });
});
