interface Bone {
  name: string;
  cubes?: { origin: number[]; size: number[] }[];
  rotation?: number[];
  bind_pose_rotation?: number[];
}
interface Rig { bones: Bone[] }

/** Java thumbnails have no animation controller. Supply only missing poses on
 * the known sample rigs, leaving user-authored CEM/Geo files untouched. */
export function vanillaPose(name: string, source: string, parent?: string): string {
  if (!['witch', 'cat', 'ocelot', 'polar_bear', 'fox', 'blaze', 'bat'].includes(name)) return source;
  try {
    const data = JSON.parse(source);
    const key = Object.keys(data).find(key => key.startsWith('geometry.'));
    const rig: Rig = data['minecraft:geometry']?.[0] ?? (key && data[key]);
    if (!Array.isArray(rig?.bones)) return source;
    if (name === 'witch' && parent && key?.includes(':geometry.villager')) {
      const base: Rig = JSON.parse(parent)[key.split(':')[1]];
      const merged = new Map(base.bones.map(b => [b.name, b]));
      for (const b of rig.bones) {
        const inherited = merged.get(b.name);
        merged.set(b.name, inherited ? { ...inherited, ...b, cubes: [...inherited.cubes ?? [], ...b.cubes ?? []] } : b);
      }
      rig.bones = [...merged.values()];
    }
    if (name === 'fox') rig.bones = rig.bones.filter(b => b.name !== 'head_sleeping');
    for (const b of rig.bones) {
      if (b.rotation || b.bind_pose_rotation || !b.cubes?.length) continue;
      if (name === 'blaze' && /^upperBodyParts\d+$/.test(b.name)) {
        const i = Number(b.name.slice('upperBodyParts'.length));
        const layer = Math.floor(i / 4);
        const a = i * Math.PI / 2 + layer * 0.7;
        const r = [9, 7, 5][layer];
        if (r && b.cubes[0].origin.join() === '0,16,0') {
          b.cubes[0].origin = [Math.cos(a) * r - 1, 18 - layer * 6 + Math.sin(a), Math.sin(a) * r - 1];
        }
      }
      if (['cat', 'ocelot', 'polar_bear', 'fox'].includes(name)) {
        const [,, depth] = b.cubes[0].size;
        if ((b.name === 'body' || /^tail[12]?$/.test(b.name)) && b.cubes[0].size[1] > depth) {
          b.bind_pose_rotation = [b.name === 'tail' ? 55 : b.name === 'tail2' ? 64 : 90, 0, 0];
        }
      }
    }
    // The old bat sample uses a 64px layout. Modern Java uses a 32px sheet.
    if (name === 'bat' && rig.bones.some(b => b.name === 'rightWingTip')) {
      const cubes = [
        { origin: [-1.5, 5, -2], size: [3, 4, 2], uv: [0, 0] },
        { origin: [-1.5, 0, -1], size: [3, 5, 2], uv: [0, 7] },
        { origin: [-1.5, -2, 0], size: [3, 2, 0.1], uv: [12, 2] },
      ];
      for (const side of [-1, 1]) {
        cubes.push({ origin: [side < 0 ? -3 : 0, 8, -1], size: [3, 3, 1], uv: [side < 0 ? 0 : 7, 15] },
          { origin: [side < 0 ? -7 : 1, 0, 0], size: [6, 6, 0.1], uv: [16, 0] },
          { origin: [side < 0 ? -13 : 7, -1, 0], size: [6, 7, 0.1], uv: [16, 7] });
      }
      rig.bones = [{ name: 'body', cubes }];
    }
    return JSON.stringify(data);
  } catch {
    return source;
  }
}
