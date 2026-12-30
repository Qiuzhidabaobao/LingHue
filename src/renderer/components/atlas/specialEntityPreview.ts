// Small preview rigs for Java's built-in renderers. UVs are expressed in base
// texture pixels, so the same geometry works with high-resolution packs.
type Vec = [number, number, number];
type UV = [number, number] | Record<string, { uv: number[]; uv_size: number[] }>;
type Box = { origin: Vec; size: Vec; uv: UV; rotation?: Vec; pivot?: Vec };
const face = (x: number, y: number, w: number, h: number) => ({ uv: [x, y], uv_size: [w, h] });
const box = (origin: Vec, size: Vec, uv: UV): Box => ({ origin, size, uv });

export function specialPreviewKind(path: string): string | null {
  const match = /(?:^|\/)(?:assets\/([^/]+)\/)?textures\/entity\/(chest|bed|boat|chest_boat|raft|chest_raft)\/([\w-]+)\.png$/i.exec(path.replace(/\\/g, '/').toLowerCase());
  if (!match || (match[1] && match[1] !== 'minecraft') || /assets\/(?!minecraft\/)/i.test(path)) return null;
  const [, , kind, id] = match;
  if (kind === 'chest') {
    if (!/^(normal|trapped|christmas|ender|copper(?:_[a-z]+)?|chest)(?:_left|_right|_double)?$/.test(id)) return null;
    return /_left$/.test(id) ? 'chest_left' : /_right$/.test(id) ? 'chest_right' : /_double$/.test(id) ? 'chest_double' : 'chest';
  }
  if (kind === 'bed') return 'bed';
  return kind.replace('boat', id === 'bamboo' ? 'raft' : 'boat');
}

function chest(width: number, y = 0, v = 0): Box[] {
  const x = -width / 2;
  return [
    box([x, y, -7], [width, 10, 14], [0, v + 19]),
    box([x, y + 10, -7], [width, 5, 14], [0, v]),
    box([-1, y + 8, -8], [2, 4, 1], [0, v]),
  ];
}

function halfChest(left: boolean): Box[] {
  const panel = (y: number, v: number, height: number) => {
    const side = face(left ? 29 : 0, v + 14, 14, height);
    return box([-7.5, y, -7], [15, height, 14], {
      up: face(14, v, 15, 14), down: face(29, v, 15, 14),
      north: face(14, v + 14, 15, height), south: face(43, v + 14, 15, height),
      east: side, west: side,
    });
  };
  return [panel(0, 19, 10), panel(10, 0, 5), box([left ? -7.5 : 6.5, 8, -8], [1, 4, 1], [0, 0])];
}

function bed(): Box[] {
  const cubes: Box[] = [];
  for (const end of [0, 1]) {
    const v = end * 22;
    cubes.push(box([-8, 3, -16 + 16 * end], [16, 6, 16], {
      up: face(6, v + 22, 16, -16), down: face(28, v + 6, 16, 16),
      north: face(6, 0, 16, 6), south: face(22, 28, 16, -6),
      east: face(22, v + 6, 6, 16), west: face(0, v + 6, 6, 16),
    }));
    for (const side of [0, 1]) cubes.push(box([-8 + side * 13, 0, -16 + end * 29], [3, 3, 3], [50, end * 12 + side * 6]));
  }
  return cubes;
}

function boat(raft: boolean, cargo: boolean): Box[] {
  const cubes: Box[] = raft ? [
    box([-14, 0, -10], [28, 4, 20], { up: face(4, 4, 28, 20), down: face(36, 4, 28, 20),
      north: face(4, 0, 28, 4), south: face(32, 0, 28, 4), east: face(32, 4, 4, 20), west: face(0, 4, 4, 20) }),
  ] : [
    box([-14, 0, -8], [28, 3, 16], { up: face(3, 3, 28, 16), down: face(34, 3, 28, 16),
      north: face(3, 0, 28, 3), south: face(31, 0, 28, 3), east: face(31, 3, 3, 16), west: face(0, 3, 3, 16) }),
    box([-14, 3, -10], [28, 6, 2], [0, 35]), box([-14, 3, 8], [28, 6, 2], [0, 43]),
  ];
  if (!raft) for (const side of [0, 1]) {
    cubes.push({ ...box([-8, 3, -1], [16, 6, 2], [0, 19 + side * 8]), pivot: [0, 0, 0], rotation: [0, 90, 0],
      origin: [-8, 3, side ? 12 : -14] });
  }
  for (const sign of [-1, 1]) {
    const u = raft ? (sign > 0 ? 0 : 40) : 62;
    const v = raft ? 24 : (sign > 0 ? 0 : 20);
    const pivot: Vec = [0, raft ? 5 : 8, sign * 9];
    const rotation: Vec = [0, -sign * 48, 21];
    const shaft = box([-5, pivot[1] - 1, pivot[2] - 1], [18, 2, 2], {
      up: face(u + 18, v, 2, 18), down: face(u + 20, v, 2, 18),
      north: face(u, v + 18, 18, 2), south: face(u + 20, v + 18, 18, 2),
    });
    const blade = face(u, v + 7, 7, 6);
    cubes.push({ ...shaft, pivot, rotation }, {
      ...box([10, pivot[1] - 1, pivot[2] - 3], [7, 1, 6], { up: blade, down: blade }), pivot, rotation,
    });
  }
  if (cargo) {
    const y = raft ? 4 : 3;
    cubes.push(box([-11, y, -6], [12, 8, 12], [0, 76]), box([-11, y + 8, -6], [12, 5, 12], [0, 59]),
      box([-6, y + 6, -7], [2, 4, 1], [0, 59]));
  }
  return cubes;
}

export function specialPreviewGeometry(kind: string): string | null {
  let width = 64, height = 64;
  let cubes: Box[];
  if (kind === 'bed') cubes = bed();
  else if (kind === 'chest') cubes = chest(14);
  else if (kind === 'chest_left' || kind === 'chest_right') cubes = halfChest(kind === 'chest_left');
  else if (kind === 'chest_double') { width = 128; cubes = chest(30); }
  else if (['boat', 'raft', 'chest_boat', 'chest_raft'].includes(kind)) {
    width = 128;
    const cargo = kind.startsWith('chest_');
    if (cargo) height = 128;
    cubes = boat(kind.endsWith('raft'), cargo);
  } else return null;
  return JSON.stringify({ 'minecraft:geometry': [{
    description: { identifier: 'geometry.' + kind, texture_width: width, texture_height: height },
    bones: [{ name: 'preview', cubes }],
  }] });
}
