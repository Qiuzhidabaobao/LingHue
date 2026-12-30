/**
 * Pure model-data layer behind `entityModelIcons.ts`.
 *
 * Parses OptiFine CEM (.jem/.jpm) and GeckoLib/Bedrock (.geo.json) entity models into plain, unlit quad
 * geometry (Y up, block units, UVs normalized with V pointing down from the texture's top edge, as viewed
 * in game). Also finds candidate models/textures in a file list. No DOM, no WebGL, no three.js, no store
 * access and no import-time side effects: the engine calls these from `entityModelIcons.ts`.
 */

export type EntityModelKind = 'cem' | 'geckolib';
export type EntityFace = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
export type EntityVec3 = readonly [number, number, number];

export interface EntityBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface EntityTextureSize {
  width: number;
  height: number;
}

/** One textured quad, already in the renderer's final space (Y up, in-game handedness, block units). */
export interface EntityQuad {
  /** Face label in the final visual frame. */
  face: EntityFace;
  /** Corners 0..3 as x,y,z triples; counter-clockwise seen from outside, 16 model pixels = 1 block. */
  positions: number[];
  /** Corners 0..3 as u,v pairs; normalized, V counts down from the top edge of the texture. */
  uvs: number[];
}

export interface ParsedEntityModel {
  kind: EntityModelKind;
  quads: EntityQuad[];
  /** Bounds of all quads in render space (block units). All zero when there are no quads. */
  bounds: EntityBounds;
  /** Root texture size in pixels; quad UVs were already normalized per part with its effective size. */
  textureSize: EntityTextureSize;
  /** CEM parts (including submodels) or GeckoLib bones that were read. */
  partCount: number;
  /** Boxes/cubes that produced at least one quad. */
  cubeCount: number;
  quadCount: number;
  /** CEM entity name or GeckoLib geometry identifier, when known. */
  identifier: string | null;
  /** Texture references declared inside the model (CEM `texture`), unresolved. */
  textureHints: string[];
  warnings: string[];
}

export interface EntityModelDiscovery {
  kind: EntityModelKind;
  /** Model file path (normalized with '/'). */
  path: string;
  /** Sibling/dedicated .jpm part files when they can be found from the list alone (CEM only). */
  parts: string[];
  /** Candidate texture files in preference order. */
  textures: string[];
}

export interface EntityModelHint {
  /** Group id or entity/file name hint used to prefer a matching candidate. */
  name?: string | null;
  kind?: EntityModelKind | null;
  modelPath?: string | null;
}

export interface EntityTextureQuery {
  kind: EntityModelKind;
  modelPath: string;
  /** Overrides the name derived from the model path (e.g. a GeckoLib geometry identifier). */
  entityName?: string | null;
  /** Group id / name hint; may supply the entity name for part files such as chest_base.jpm. */
  hint?: string | null;
}

export interface CemParseOptions {
  /** Vanilla entity name used to look up vanilla part base poses (e.g. "chest", "pig"). */
  entity?: string | null;
  /** Resolves a `.jem` part's `model` reference to its parsed `.jpm` JSON object (or null). */
  readJpm?: ((reference: string) => unknown) | null;
}

export interface GeckoLibParseOptions {
  /** Preferred geometry name (file stem / entity name): the matching identifier wins. */
  preferredName?: string | null;
  /**
   * Optional UV normalization size overriding the geometry's own declaration.
   * Used when official Bedrock sample metadata does not match the Java pack's
   * base texture dimensions (e.g. zombie 64x64, sheep 64x32).
   */
  textureSize?: EntityTextureSize | null;
}

const PX_PER_BLOCK = 16;
const DEFAULT_CEM_SIZE: EntityTextureSize = { width: 64, height: 32 };
const DEFAULT_GEO_SIZE = 64;
const DEG = Math.PI / 180;
const MAX_CEM_DEPTH = 48;
const MAX_WARNINGS = 24;
const IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function numberOr(value: unknown, fallback: number): number {
  const n = finiteNumber(value);
  return n === null ? fallback : n;
}

function vectorOf(value: unknown, length: number): number[] | null {
  if (!Array.isArray(value) || value.length < length) return null;
  const out: number[] = [];
  for (let i = 0; i < length; i++) {
    const n = finiteNumber(value[i]);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

function tuple3(value: number[] | null): EntityVec3 {
  return value ? [value[0], value[1], value[2]] : [0, 0, 0];
}

function positiveDimension(value: unknown, fallback: number): number {
  const n = finiteNumber(value);
  return n !== null && n > 0 ? n : fallback;
}

function textureSizeOf(value: unknown): EntityTextureSize | null {
  const v = vectorOf(value, 2);
  if (!v || !(v[0] > 0) || !(v[1] > 0)) return null;
  return { width: v[0], height: v[1] };
}

// ---------------------------------------------------------------------------------------------
// Small column-major 4x4 matrix helpers (same layout as three.js, but pure numbers).
// ---------------------------------------------------------------------------------------------

type Mat4 = number[];
const MAT_IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function matMultiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function matChain(...matrices: Mat4[]): Mat4 {
  let out = matrices[0];
  for (let i = 1; i < matrices.length; i++) out = matMultiply(out, matrices[i]);
  return out;
}

function translationMatrix(x: number, y: number, z: number): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

function scalingMatrix(x: number, y: number, z: number): Mat4 {
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
}

function rotationXMatrix(degrees: number): Mat4 {
  const a = degrees * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}

function rotationYMatrix(degrees: number): Mat4 {
  const a = degrees * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

function rotationZMatrix(degrees: number): Mat4 {
  const a = degrees * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** Vanilla/CEM part transform: translate, then rotate Z, Y, X (ModelPart.translateAndRotate order). */
function poseMatrix(pos: EntityVec3, rot: EntityVec3): Mat4 {
  return matChain(
    translationMatrix(pos[0], pos[1], pos[2]),
    rotationZMatrix(rot[2]),
    rotationYMatrix(rot[1]),
    rotationXMatrix(rot[0]),
  );
}

function transformPoint(m: Mat4, x: number, y: number, z: number): number[] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformDirection(m: Mat4, x: number, y: number, z: number): number[] {
  return [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
}

// ---------------------------------------------------------------------------------------------
// Quad sink
// ---------------------------------------------------------------------------------------------

class MeshBuilder {
  readonly quads: EntityQuad[] = [];
  readonly warnings: string[] = [];
  private minX = Infinity;
  private minY = Infinity;
  private minZ = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;
  private maxZ = -Infinity;

  warn(message: string): void {
    if (this.warnings.length < MAX_WARNINGS && !this.warnings.includes(message)) this.warnings.push(message);
  }

  /**
   * Adds one box face. `corners` holds 4 source-space corners as x,y,z triples; their UVs follow the
   * Minecraft convention corner 0=(u2,v1), 1=(u1,v1), 2=(u1,v2), 3=(u2,v2). `matrix` maps source space
   * to final render space (including any X/Y mirror that yields in-game handedness).
   */
  addFace(
    face: EntityFace,
    corners: readonly number[],
    normal: readonly [number, number, number],
    rect: readonly number[],
    texWidth: number,
    texHeight: number,
    matrix: Mat4,
  ): void {
    if (!(texWidth > 0) || !(texHeight > 0)) return;
    if (rect.length < 4) return;
    const u1 = rect[0];
    const v1 = rect[1];
    const u2 = rect[2];
    const v2 = rect[3];
    if (![u1, v1, u2, v2].every(Number.isFinite)) return;
    const px: number[] = [];
    const py: number[] = [];
    const pz: number[] = [];
    for (let i = 0; i < 4; i++) {
      const p = transformPoint(matrix, corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]);
      if (!p.every(Number.isFinite)) return;
      px.push(p[0] / PX_PER_BLOCK);
      py.push(p[1] / PX_PER_BLOCK);
      pz.push(p[2] / PX_PER_BLOCK);
    }
    let n = transformDirection(matrix, normal[0], normal[1], normal[2]);
    const nLen = Math.hypot(n[0], n[1], n[2]);
    if (!(nLen > 1e-9)) return;
    n = [n[0] / nLen, n[1] / nLen, n[2] / nLen];
    let order = [0, 1, 2, 3];
    const winding = cross3(px[1] - px[0], py[1] - py[0], pz[1] - pz[0], px[2] - px[0], py[2] - py[0], pz[2] - pz[0]);
    if (winding[0] * n[0] + winding[1] * n[1] + winding[2] * n[2] < 0) order = [3, 2, 1, 0];
    const area = cross3(
      px[order[1]] - px[order[0]], py[order[1]] - py[order[0]], pz[order[1]] - pz[order[0]],
      px[order[2]] - px[order[0]], py[order[2]] - py[order[0]], pz[order[2]] - pz[order[0]],
    );
    if (!(Math.hypot(area[0], area[1], area[2]) > 1e-10)) return;
    const localU = [u2, u1, u1, u2];
    const localV = [v1, v1, v2, v2];
    const positions: number[] = [];
    const uvs: number[] = [];
    for (const i of order) {
      positions.push(px[i], py[i], pz[i]);
      uvs.push(localU[i] / texWidth, localV[i] / texHeight);
      if (px[i] < this.minX) this.minX = px[i];
      if (py[i] < this.minY) this.minY = py[i];
      if (pz[i] < this.minZ) this.minZ = pz[i];
      if (px[i] > this.maxX) this.maxX = px[i];
      if (py[i] > this.maxY) this.maxY = py[i];
      if (pz[i] > this.maxZ) this.maxZ = pz[i];
    }
    this.quads.push({ face, positions, uvs });
  }

  bounds(): EntityBounds {
    if (this.quads.length === 0) return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
    return { minX: this.minX, minY: this.minY, minZ: this.minZ, maxX: this.maxX, maxY: this.maxY, maxZ: this.maxZ };
  }
}

function cross3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

// ---------------------------------------------------------------------------------------------
// Face tables
// ---------------------------------------------------------------------------------------------

type CemFace = 'down' | 'up' | 'north' | 'south' | 'west' | 'east';
const CEM_FACES: readonly CemFace[] = ['down', 'up', 'north', 'south', 'west', 'east'];

/** Java-frame outward normals of a CEM box (Y points down before the final X/Y flip). */
const CEM_NORMALS: Record<CemFace, readonly [number, number, number]> = {
  down: [0, -1, 0],
  up: [0, 1, 0],
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0],
};

/** Java faces end up on these visual faces after the entity frame flip (x,y -> -x,-y). */
const CEM_OUTPUT_FACE: Record<CemFace, EntityFace> = {
  down: 'up',
  up: 'down',
  north: 'north',
  south: 'south',
  west: 'east',
  east: 'west',
};

/**
 * CEM per-face UV names use the direction the face has in game, which for the Y axis is the opposite
 * Java box side (OptiFine's per-face Cube constructor: uvUp -> minY, uvDown -> maxY, uvEast -> minX,
 * uvWest -> maxX, uvNorth -> minZ, uvSouth -> maxZ).
 */
const CEM_UV_FACES: readonly { face: CemFace; names: readonly string[] }[] = [
  { face: 'down', names: ['uvUp'] },
  { face: 'up', names: ['uvDown'] },
  { face: 'west', names: ['uvEast', 'uvRight'] },
  { face: 'east', names: ['uvWest', 'uvLeft'] },
  { face: 'north', names: ['uvNorth', 'uvFront'] },
  { face: 'south', names: ['uvSouth', 'uvBack'] },
];

function cemFaceCorners(face: CemFace, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): number[] {
  switch (face) {
    case 'down':
      return [x1, y0, z1, x0, y0, z1, x0, y0, z0, x1, y0, z0];
    case 'up':
      return [x1, y1, z0, x0, y1, z0, x0, y1, z1, x1, y1, z1];
    case 'north':
      return [x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0];
    case 'south':
      return [x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
    case 'west':
      return [x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0];
    case 'east':
      return [x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1];
  }
}

const GEO_NORMALS: Record<EntityFace, readonly [number, number, number]> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  up: [0, 1, 0],
  down: [0, -1, 0],
};

/**
 * GeckoLib corner order / UV attachment in raw Bedrock model space. Bedrock model space is X-mirrored
 * against the rendered world, so these corners are laid out to read correctly in game *after* the
 * engine's X mirror; `MeshBuilder.addFace` fixes winding for the mirrored matrix automatically.
 */
function geoFaceCorners(face: EntityFace, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): number[] {
  switch (face) {
    case 'north':
      return [x1, y1, z0, x0, y1, z0, x0, y0, z0, x1, y0, z0];
    case 'south':
      return [x0, y1, z1, x1, y1, z1, x1, y0, z1, x0, y0, z1];
    case 'east':
      return [x1, y1, z1, x1, y1, z0, x1, y0, z0, x1, y0, z1];
    case 'west':
      return [x0, y1, z0, x0, y1, z1, x0, y0, z1, x0, y0, z0];
    case 'up':
      return [x1, y1, z1, x0, y1, z1, x0, y1, z0, x1, y1, z0];
    case 'down':
      return [x1, y0, z0, x0, y0, z0, x0, y0, z1, x1, y0, z1];
  }
}

// ---------------------------------------------------------------------------------------------
// Vanilla part poses (base pose only). Top-level CEM parts are children of the vanilla part with the
// same name in OptiFine, so their boxes are relative to these pivots. Tables verified against the
// 1.21.1 vanilla model layer definitions. Parts/entities not listed fall back to a zero pose.
// ---------------------------------------------------------------------------------------------

interface VanillaPose {
  pos: EntityVec3;
  rot: EntityVec3;
}

function pose(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): VanillaPose {
  return { pos: [x, y, z], rot: [rx, ry, rz] };
}

type PoseTable = Readonly<Record<string, VanillaPose>>;

const HUMAN_POSES: PoseTable = {
  head: pose(0, 0, 0),
  headwear: pose(0, 0, 0),
  hat: pose(0, 0, 0),
  body: pose(0, 0, 0),
  right_arm: pose(-5, 2, 0),
  left_arm: pose(5, 2, 0),
  right_leg: pose(-1.9, 12, 0),
  left_leg: pose(1.9, 12, 0),
  right_sleeve: pose(-5, 2, 0),
  left_sleeve: pose(5, 2, 0),
  right_pants: pose(-1.9, 12, 0),
  left_pants: pose(1.9, 12, 0),
  jacket: pose(0, 0, 0),
  cloak: pose(0, 0, 0),
};

const CHICKEN_POSES: PoseTable = {
  head: pose(0, 15, -4),
  bill: pose(0, 15, -4),
  chin: pose(0, 15, -4),
  body: pose(0, 16, 0, 90, 0, 0),
  right_leg: pose(-2, 19, 1),
  left_leg: pose(1, 19, 1),
  right_wing: pose(-4, 13, 0),
  left_wing: pose(4, 13, 0),
};

const PIG_POSES: PoseTable = {
  head: pose(0, 12, -6),
  body: pose(0, 11, 2, 90, 0, 0),
  leg1: pose(-3, 18, 7),
  leg2: pose(3, 18, 7),
  leg3: pose(-3, 18, -5),
  leg4: pose(3, 18, -5),
};

const COW_POSES: PoseTable = {
  head: pose(0, 4, -8),
  body: pose(0, 5, 2, 90, 0, 0),
  leg1: pose(-4, 12, 7),
  leg2: pose(4, 12, 7),
  leg3: pose(-4, 12, -6),
  leg4: pose(4, 12, -6),
};

const SHEEP_POSES: PoseTable = {
  head: pose(0, 6, -8),
  body: pose(0, 5, 2, 90, 0, 0),
  leg1: pose(-3, 12, 7),
  leg2: pose(3, 12, 7),
  leg3: pose(-3, 12, -5),
  leg4: pose(3, 12, -5),
};

const CREEPER_POSES: PoseTable = {
  head: pose(0, 6, 0),
  body: pose(0, 6, 0),
  leg1: pose(-2, 18, 4),
  leg2: pose(2, 18, 4),
  leg3: pose(-2, 18, -4),
  leg4: pose(2, 18, -4),
};

const ENDERMAN_POSES: PoseTable = {
  head: pose(0, -13, 0),
  headwear: pose(0, -13, 0),
  hat: pose(0, -13, 0),
  body: pose(0, -14, 0),
  right_arm: pose(-5, -12, 0),
  left_arm: pose(5, -12, 0),
  right_leg: pose(-2, -5, 0),
  left_leg: pose(2, -5, 0),
};

const VILLAGER_POSES: PoseTable = {
  head: pose(0, 0, 0),
  headwear: pose(0, 0, 0),
  headwear2: pose(0, 0, 0, -90, 0, 0),
  body: pose(0, 0, 0),
  bodywear: pose(0, 0, 0),
  jacket: pose(0, 0, 0),
  nose: pose(0, -2, 0),
  arms: pose(0, 3, -1, -42.9718, 0, 0),
  right_leg: pose(-2, 12, 0),
  left_leg: pose(2, 12, 0),
};

/** Vanilla chest (ChestRenderer.createSingleBodyLayer, 1.21.1). CEM calls the parts base/lid/knob. */
const CHEST_POSES: PoseTable = {
  base: pose(0, 0, 0),
  bottom: pose(0, 0, 0),
  lid: pose(0, 9, 1),
  knob: pose(0, 9, 1),
  lock: pose(0, 9, 1),
};

const HUMAN_ENTITIES = new Set([
  'zombie',
  'husk',
  'drowned',
  'giant',
  'skeleton',
  'stray',
  'wither_skeleton',
  'bogged',
  'parched',
  'zombified_piglin',
  'piglin',
  'piglin_brute',
  'player',
  'evoker',
  'vindicator',
  'pillager',
  'illusioner',
  'vex',
  'allay',
  'armor_stand',
]);

const CHEST_ENTITIES = new Set([
  'chest',
  'chest_left',
  'chest_right',
  'chest_large',
  'trapped_chest',
  'trapped_chest_left',
  'trapped_chest_right',
  'ender_chest',
]);

/** CEM names of block entities: their vanilla models are already in Y-up block space (no entity flip). */
const BLOCK_ENTITY_CEM_NAMES = new Set([
  ...CHEST_ENTITIES,
  'shulker',
  'shulker_box',
  'banner',
  'banner_base',
  'banner_flag',
  'bell',
  'book',
  'enchanting_book',
  'lectern_book',
  'conduit',
  'decorated_pot',
  'bed',
  'head_creeper',
  'head_dragon',
  'head_piglin',
  'head_player',
  'head_skeleton',
  'head_wither_skeleton',
  'head_zombie',
]);

function normalizeEntityName(entity: string | null | undefined): string {
  if (typeof entity !== 'string') return '';
  let name = entity.trim().toLowerCase().replace(/\\/g, '/');
  const slash = name.lastIndexOf('/');
  if (slash >= 0) name = name.slice(slash + 1);
  const colon = name.lastIndexOf(':');
  if (colon >= 0) name = name.slice(colon + 1);
  return name.replace(/\.(jem|jpm|json)$/i, '').replace(/\d+$/, '');
}

export function isChestEntityName(entity: string | null | undefined): boolean {
  return CHEST_ENTITIES.has(normalizeEntityName(entity));
}

function poseTableForEntity(entity: string): PoseTable | null {
  if (!entity) return null;
  if (CHEST_ENTITIES.has(entity)) return CHEST_POSES;
  if (HUMAN_ENTITIES.has(entity)) return HUMAN_POSES;
  switch (entity) {
    case 'chicken':
    case 'cold_chicken':
      return CHICKEN_POSES;
    case 'pig':
      return PIG_POSES;
    case 'cow':
    case 'mooshroom':
    case 'cold_cow':
      return COW_POSES;
    case 'sheep':
    case 'sheep_wool':
    case 'sheep_wool_undercoat':
    case 'cold_sheep':
      return SHEEP_POSES;
    case 'creeper':
    case 'creeper_charge':
      return CREEPER_POSES;
    case 'enderman':
      return ENDERMAN_POSES;
    case 'villager':
      return VILLAGER_POSES;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// File lists: normalization, model discovery, texture inference
// ---------------------------------------------------------------------------------------------

/** Normalizes a pack-relative file path for comparisons ('/' separators, no leading './' or '/'). */
export function normalizeEntityPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

function dirName(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i) : '';
}

function assetNamespace(path: string): string | null {
  const m = /(?:^|\/)assets\/([^/]+)\//i.exec(path);
  return m ? m[1].toLowerCase() : null;
}

function normalizeFileList(files: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (typeof file !== 'string') continue;
    const path = normalizeEntityPath(file);
    if (!path) continue;
    const key = path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

function findListedFile(files: readonly string[], wanted: string): string | null {
  const key = wanted.toLowerCase();
  for (const file of files) if (file.toLowerCase() === key) return file;
  return null;
}

export function kindFromModelPath(path: string): EntityModelKind | null {
  const lower = normalizeEntityPath(path).toLowerCase();
  if (lower.endsWith('.geo.json')) return 'geckolib';
  if (lower.endsWith('.jem') || lower.endsWith('.jpm')) return 'cem';
  return null;
}

/** Entity name encoded in a CEM model path: chicken.jem, chicken2.jem and chest_base.jpm all work. */
export function cemEntityNameFromPath(modelPath: string): string {
  return baseName(normalizeEntityPath(modelPath))
    .toLowerCase()
    .replace(/\.(jem|jpm)$/i, '')
    .replace(/\d+$/, '');
}

/** Name encoded in a GeckoLib model path: foo.geo.json -> foo. */
export function geckoEntityNameFromPath(modelPath: string): string {
  return baseName(normalizeEntityPath(modelPath))
    .toLowerCase()
    .replace(/\.geo\.json$/i, '')
    .replace(/^geometry\./, '');
}

function stripFileExtension(name: string): string {
  return name.replace(/\.(geo\.json|jem|jpm|json|png|jpe?g|webp|gif)$/i, '');
}

/** Name tokens from a group id or path, e.g. `minecraft:entity:pig` -> [minecraft, entity, pig]. */
export function hintTokens(hint: string | null | undefined): string[] {
  if (typeof hint !== 'string') return [];
  const cleaned = hint.trim().toLowerCase().replace(/\\/g, '/');
  if (!cleaned) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (token: string): void => {
    const name = stripFileExtension(token.trim()).replace(/\d+$/, '');
    if (name.length < 2 || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  for (const piece of cleaned.split(/[:/]+/)) push(piece);
  push(cleaned);
  return out;
}

function imageFilesFrom(files: readonly string[]): string[] {
  const out: string[] = [];
  for (const file of normalizeFileList(files)) if (IMAGE_RE.test(file)) out.push(file);
  return out;
}

function resolveTextureEntityName(kind: EntityModelKind, modelPath: string, explicit: string | null | undefined, tokens: readonly string[]): string {
  let entity = typeof explicit === 'string' && explicit.trim() ? explicit.trim().toLowerCase() : '';
  if (!entity) entity = kind === 'cem' ? cemEntityNameFromPath(modelPath) : geckoEntityNameFromPath(modelPath);
  entity = entity.replace(/^geometry\./i, '');
  const colon = entity.lastIndexOf(':');
  if (colon >= 0) entity = entity.slice(colon + 1);
  if (kind === 'cem' && tokens.length > 0 && !tokens.includes(entity)) {
    const match = tokens.find((token) => entity.startsWith(token + '_'));
    if (match) entity = match;
  }
  return entity;
}

function chestTextureVariants(entity: string): string[] {
  const out: string[] = [entity];
  if (entity.includes('trapped')) out.push('trapped_chest', 'trapped');
  else if (entity.includes('ender')) out.push('ender_chest', 'ender');
  out.push('chest', 'normal');
  return Array.from(new Set(out));
}

function entityTextureScore(path: string, entity: string, namespace: string): number {
  const lower = path.toLowerCase();
  if (!/(^|\/)textures\//.test(lower)) return -100;
  let score = 0;
  const ns = assetNamespace(lower);
  if ((ns ?? 'minecraft') === namespace) score += 12;
  if (/(^|\/)textures\/entity\//.test(lower)) score += 30;
  else if (/(^|\/)textures\/chest\//.test(lower)) score += 20;
  const stem = baseName(lower).replace(IMAGE_RE, '');
  if (stem === entity) score += 60;
  else if (stem.startsWith(entity + '_')) score += 16;
  else if (entity.length >= 3 && stem.includes(entity)) score += 6;
  if (lower.includes('/textures/entity/' + entity + '/')) score += 10;
  if (lower.endsWith('/textures/entity/' + entity + '.png')) score += 10;
  return score;
}

/**
 * Candidate textures for a model, best first. Images that do not match the entity name at all are kept
 * at the end so the engine can still fall back to the first texture it was given. Chest models prefer
 * textures/entity/chest/<variant>.png before anything else.
 */
export function inferEntityTextures(files: readonly string[], query: EntityTextureQuery): string[] {
  const images = imageFilesFrom(files);
  if (images.length === 0) return [];
  const modelPath = normalizeEntityPath(query.modelPath || '');
  const namespace = assetNamespace(modelPath) ?? 'minecraft';
  const entity = resolveTextureEntityName(query.kind, modelPath, query.entityName, hintTokens(query.hint));
  if (!entity) return images;
  const byScore = (list: string[]): string[] =>
    list
      .map((path, index) => ({ path, index, score: entityTextureScore(path, entity, namespace) }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((entry) => entry.path);
  if (query.kind === 'cem' && isChestEntityName(entity)) {
    const chest: string[] = [];
    for (const ns of Array.from(new Set([namespace, 'minecraft']))) {
      for (const variant of chestTextureVariants(entity)) {
        const suffix = 'textures/entity/chest/' + variant + '.png';
        const wanted = ['assets/' + ns + '/' + suffix, suffix];
        const hit = images.find((path) => {
          const lower = path.toLowerCase();
          return wanted.some((want) => lower === want || lower.endsWith('/' + want));
        });
        if (hit && !chest.includes(hit)) chest.push(hit);
      }
    }
    for (const path of images) {
      if (!chest.includes(path) && /(^|\/)textures\/entity\/chest\//i.test(path)) chest.push(path);
    }
    return [...chest, ...byScore(images.filter((path) => !chest.includes(path)))];
  }
  return byScore(images);
}

function finishDiscovery(files: readonly string[], kind: EntityModelKind, path: string, tokens: readonly string[]): EntityModelDiscovery {
  const directory = dirName(path);
  const parts =
    kind === 'cem'
      ? files.filter((file) => /\.jpm$/i.test(file) && dirName(file) === directory).sort((a, b) => a.localeCompare(b))
      : [];
  const entityName = resolveTextureEntityName(kind, path, null, tokens);
  const textures = inferEntityTextures(files, { kind, modelPath: path, entityName, hint: tokens.join(' ') });
  return { kind, path, parts, textures };
}

/**
 * Picks the entity model file to use for a group. Explicit `modelPath` wins; otherwise CEM files and
 * GeckoLib `.geo.json` files are scored by how well their name matches the group/entity hint.
 */
export function discoverEntityModel(files: readonly string[], hint?: EntityModelHint | string | null): EntityModelDiscovery | null {
  const listed = normalizeFileList(files);
  const options: EntityModelHint = typeof hint === 'string' ? { name: hint } : hint ?? {};
  const tokens = hintTokens(options.name ?? null);
  if (typeof options.modelPath === 'string' && options.modelPath.trim()) {
    const wanted = normalizeEntityPath(options.modelPath.trim());
    const actual = findListedFile(listed, wanted) ?? wanted;
    const kind = options.kind ?? kindFromModelPath(actual);
    if (!kind) return null;
    return finishDiscovery(listed, kind, actual, tokens);
  }
  const candidates: { kind: EntityModelKind; path: string; score: number }[] = [];
  for (const path of listed) {
    const kind = kindFromModelPath(path);
    if (!kind || (options.kind && kind !== options.kind)) continue;
    const isJpm = /\.jpm$/i.test(path);
    const entity = kind === 'cem' ? cemEntityNameFromPath(path) : geckoEntityNameFromPath(path);
    let score = kind === 'geckolib' ? 8 : isJpm ? 6 : 12;
    if (tokens.includes(entity)) score += 60;
    else if (tokens.some((token) => token.length >= 3 && (entity.startsWith(token + '_') || token.startsWith(entity + '_')))) score += 15;
    candidates.push({ kind, path, score });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const depthDiff = a.path.split('/').length - b.path.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const chosen = candidates[0];
  return finishDiscovery(listed, chosen.kind, chosen.path, tokens);
}

/**
 * Resolves a CEM reference (`model` in a .jem part, or the root `texture`) the way OptiFine does:
 * `name` -> sibling file, `./x` -> relative to the .jem's folder, `~/x` -> the optifine folder,
 * `ns:path` -> assets/<ns>/path, any other path -> relative to assets/<namespace>/.
 */
export function resolveCemAssetReference(reference: string, modelPath: string, extension: string): string[] {
  const raw = typeof reference === 'string' ? reference.trim().replace(/\\/g, '/') : '';
  if (!raw) return [];
  const ext = extension.startsWith('.') ? extension : '.' + extension;
  const withExt = raw.toLowerCase().endsWith(ext.toLowerCase()) ? raw : raw + ext;
  const model = normalizeEntityPath(modelPath);
  const assets = /^(.*?assets\/)([^/]+)\/(.*)$/i.exec(model);
  const assetRoot = assets ? assets[1] : '';
  const assetNamespace = assets ? assets[2] : '';
  const directory = dirName(model);
  const out: string[] = [];
  const add = (candidate: string): void => {
    const normalized = normalizeEntityPath(candidate);
    if (normalized && !out.some((existing) => existing.toLowerCase() === normalized.toLowerCase())) out.push(normalized);
  };
  const namespaced = /^([^:/]+):(.*)$/.exec(withExt);
  if (namespaced) {
    const ns = namespaced[1];
    const rest = namespaced[2].replace(/^\/+/, '');
    if (assetRoot) add(assetRoot + ns + '/' + rest);
    add('assets/' + ns + '/' + rest);
    add(rest);
    return out;
  }
  if (withExt.startsWith('./')) {
    add((directory ? directory + '/' : '') + withExt.slice(2));
    return out;
  }
  if (withExt.startsWith('~/')) {
    const rest = withExt.slice(2);
    if (assetRoot) add(assetRoot + assetNamespace + '/optifine/' + rest);
    add('optifine/' + rest);
    return out;
  }
  if (!withExt.includes('/')) {
    add((directory ? directory + '/' : '') + withExt);
    return out;
  }
  if (assetRoot) add(assetRoot + assetNamespace + '/' + withExt);
  add(withExt);
  return out;
}

// ---------------------------------------------------------------------------------------------
// CEM (.jem + .jpm) parser
// ---------------------------------------------------------------------------------------------

function readInvertFlags(value: unknown): [boolean, boolean, boolean] {
  if (typeof value === 'boolean') return [value, value, value];
  if (typeof value !== 'string') return [false, false, false];
  const axes = value.toLowerCase();
  return [axes.includes('x'), axes.includes('y'), axes.includes('z')];
}

function readMirror(value: unknown): { u: boolean; v: boolean } {
  if (typeof value === 'boolean') return { u: value, v: false };
  if (typeof value !== 'string') return { u: false, v: false };
  const axes = value.toLowerCase();
  return { u: axes.includes('u'), v: axes.includes('v') };
}

function copyMissingKeys(from: Record<string, unknown>, to: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...to };
  for (const key of Object.keys(from)) {
    if (key !== 'id' && !(key in out)) out[key] = from[key];
  }
  return out;
}

function readUvRect(value: unknown): number[] | null {
  const rect = vectorOf(value, 4);
  return rect && rect[2] !== rect[0] && rect[3] !== rect[1] ? rect : null;
}

function flipRectU(rect: number[]): number[] {
  return [rect[2], rect[1], rect[0], rect[3]];
}

function flipRectV(rect: number[]): number[] {
  return [rect[0], rect[3], rect[2], rect[1]];
}

function cemBoxRegions(u: number, v: number, w: number, h: number, d: number): Record<CemFace, number[]> {
  return {
    down: [u + d, v, u + d + w, v + d],
    up: [u + d + w, v, u + d + w + w, v + d],
    west: [u, v + d, u + d, v + d + h],
    north: [u + d, v + d, u + d + w, v + d + h],
    east: [u + d + w, v + d, u + d + w + d, v + d + h],
    south: [u + d + w + d, v + d, u + d + w + d + w, v + d + h],
  };
}

function addCemBox(
  builder: MeshBuilder,
  rawBox: Record<string, unknown>,
  partInvert: readonly [boolean, boolean, boolean],
  partMirror: { u: boolean; v: boolean },
  size: EntityTextureSize,
  matrix: Mat4,
): boolean {
  const coordinates = vectorOf(rawBox.coordinates, 6);
  if (!coordinates) return false;
  let [x, y, z, w, h, d] = coordinates;
  if (w < 0 || h < 0 || d < 0 || w + h + d <= 0) return false;
  const extra = readInvertFlags(rawBox.invertAxis);
  if (partInvert[0] !== extra[0]) x = -x - w;
  if (partInvert[1] !== extra[1]) y = -y - h;
  if (partInvert[2] !== extra[2]) z = -z - d;
  let addX = 0;
  let addY = 0;
  let addZ = 0;
  const sizesAdd = vectorOf(rawBox.sizesAdd, 3);
  if (sizesAdd) {
    addX = sizesAdd[0];
    addY = sizesAdd[1];
    addZ = sizesAdd[2];
  } else {
    const add = numberOr(rawBox.sizeAdd, 0);
    addX = add;
    addY = add;
    addZ = add;
  }
  const x0 = x - addX;
  const x1 = x + w + addX;
  const y0 = y - addY;
  const y1 = y + h + addY;
  const z0 = z - addZ;
  const z1 = z + d + addZ;
  const rects: Partial<Record<CemFace, number[]>> = {};
  const offset = vectorOf(rawBox.textureOffset, 2);
  if (offset) {
    const regions = cemBoxRegions(offset[0], offset[1], w, h, d);
    const boxMirror = readMirror(rawBox.mirrorTexture);
    let mirrorU = partMirror.u !== boxMirror.u;
    const mirrorV = partMirror.v !== boxMirror.v;
    if (rawBox.mirror === true) mirrorU = !mirrorU;
    if (mirrorU) {
      const swap = regions.west;
      regions.west = regions.east;
      regions.east = swap;
      for (const face of CEM_FACES) regions[face] = flipRectU(regions[face]);
    }
    if (mirrorV) {
      const swap = regions.down;
      regions.down = regions.up;
      regions.up = swap;
      for (const face of CEM_FACES) regions[face] = flipRectV(regions[face]);
    }
    for (const face of CEM_FACES) rects[face] = regions[face];
  } else {
    for (const entry of CEM_UV_FACES) {
      for (const name of entry.names) {
        const rect = readUvRect(rawBox[name]);
        if (rect) {
          rects[entry.face] = rect;
          break;
        }
      }
    }
    const boxMirror = readMirror(rawBox.mirrorTexture);
    let mirrorU = partMirror.u !== boxMirror.u;
    if (rawBox.mirror === true) mirrorU = !mirrorU;
    if (mirrorU) {
      // Per-face UV boxes: mirroring swaps the east/west faces and flips U (OptiFine passes only its
      // horizontal mirror flag to the custom per-face cube).
      const eastRect = rects.west;
      const westRect = rects.east;
      if (eastRect) rects.west = flipRectU(eastRect);
      if (westRect) rects.east = flipRectU(westRect);
      for (const face of CEM_FACES) {
        const rect = rects[face];
        if (rect && face !== 'west' && face !== 'east') rects[face] = flipRectU(rect);
      }
    }
    if (Object.keys(rects).length === 0) return false;
  }
  let emitted = 0;
  for (const face of CEM_FACES) {
    const rect = rects[face];
    if (!rect) continue;
    builder.addFace(
      CEM_OUTPUT_FACE[face],
      cemFaceCorners(face, x0, x1, y0, y1, z0, z1),
      CEM_NORMALS[face],
      rect,
      size.width,
      size.height,
      matrix,
    );
    emitted++;
  }
  return emitted > 0;
}

/**
 * Parses a `.jem` (or a standalone `.jpm` wrapped as { models: [part] }). The returned quads are ready to
 * render. `.jpm` references reachable through `model` are resolved synchronously via `readJpm`. Only
 * the first level resolves `.jpm` references, matching OptiFine; animations/attachments are ignored.
 */
export function parseCemModel(jem: unknown, options: CemParseOptions = {}): ParsedEntityModel | null {
  if (!isRecord(jem)) return null;
  const builder = new MeshBuilder();
  const entity = normalizeEntityName(options.entity ?? null);
  const poseTable = poseTableForEntity(entity);
  const frame: Mat4 = BLOCK_ENTITY_CEM_NAMES.has(entity) ? MAT_IDENTITY : scalingMatrix(-1, -1, 1);
  const rootSize = textureSizeOf(jem.textureSize) ?? DEFAULT_CEM_SIZE;
  const models = Array.isArray(jem.models) ? jem.models : [];
  if (models.length === 0) return null;
  const hints: string[] = [];
  if (typeof jem.texture === 'string' && jem.texture.trim()) hints.push(jem.texture.trim());
  const idMap = new Map<string, Record<string, unknown>>();
  let partCount = 0;
  let cubeCount = 0;

  const visit = (
    entry: Record<string, unknown>,
    partName: string,
    parentWorld: Mat4,
    inheritedSize: EntityTextureSize,
    topLevel: boolean,
    depth: number,
  ): void => {
    if (depth > MAX_CEM_DEPTH) {
      builder.warn('CEM submodels are nested too deeply; remaining parts were skipped');
      return;
    }
    partCount++;
    const invert = readInvertFlags(entry.invertAxis);
    const size = textureSizeOf(entry.textureSize) ?? inheritedSize;
    const rawTranslate = vectorOf(entry.translate, 3) ?? [0, 0, 0];
    const translate: EntityVec3 = [
      invert[0] ? -rawTranslate[0] : rawTranslate[0],
      invert[1] ? -rawTranslate[1] : rawTranslate[1],
      invert[2] ? -rawTranslate[2] : rawTranslate[2],
    ];
    const rawRotate = vectorOf(entry.rotate, 3) ?? [0, 0, 0];
    const rotate: EntityVec3 = [
      invert[0] ? -rawRotate[0] : rawRotate[0],
      invert[1] ? -rawRotate[1] : rawRotate[1],
      invert[2] ? -rawRotate[2] : rawRotate[2],
    ];
    const scale = numberOr(entry.scale, 1);
    let world = matMultiply(poseMatrix(translate, rotate), scalingMatrix(scale, scale, scale));
    if (topLevel && partName) {
      const vanilla = poseTable ? poseTable[partName.toLowerCase()] : undefined;
      if (vanilla) world = matMultiply(poseMatrix(vanilla.pos, vanilla.rot), world);
    }
    world = matMultiply(parentWorld, world);
    const matrix = matMultiply(frame, world);
    const mirror = readMirror(entry.mirrorTexture);
    if (Array.isArray(entry.boxes)) {
      for (const rawBox of entry.boxes) {
        if (!isRecord(rawBox)) continue;
        if (addCemBox(builder, rawBox, invert, mirror, size, matrix)) cubeCount++;
      }
    }
    const children: unknown[] = [];
    if (entry.submodel !== undefined && entry.submodel !== null) children.push(entry.submodel);
    if (Array.isArray(entry.submodels)) children.push(...entry.submodels);
    for (const child of children) {
      if (isRecord(child)) visit(child, '', world, size, false, depth + 1);
    }
  };

  for (const rawEntry of models) {
    if (!isRecord(rawEntry)) continue;
    let entry: Record<string, unknown> = { ...rawEntry };
    if (typeof entry.baseId === 'string') {
      const parent = idMap.get(entry.baseId);
      if (parent) entry = copyMissingKeys(parent, entry);
    }
    if (typeof entry.model === 'string' && entry.model.length > 0 && typeof options.readJpm === 'function') {
      let referenced: unknown = null;
      try {
        referenced = options.readJpm(entry.model);
      } catch {
        referenced = null;
      }
      if (isRecord(referenced)) entry = copyMissingKeys(referenced, entry);
    }
    const id = typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : null;
    if (id !== null && !idMap.has(id)) idMap.set(id, entry);
    if (typeof entry.texture === 'string' && entry.texture.trim() && !hints.includes(entry.texture.trim())) {
      hints.push(entry.texture.trim());
    }
    const part = typeof entry.part === 'string' && entry.part.length > 0 ? entry.part : null;
    if (!part) continue;
    visit(entry, part, MAT_IDENTITY, rootSize, true, 0);
  }

  if (partCount === 0) return null;
  return {
    kind: 'cem',
    quads: builder.quads,
    bounds: builder.bounds(),
    textureSize: rootSize,
    partCount,
    cubeCount,
    quadCount: builder.quads.length,
    identifier: entity || null,
    textureHints: hints,
    warnings: builder.warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// GeckoLib / Bedrock (.geo.json) parser
// ---------------------------------------------------------------------------------------------

interface GeckoBone {
  name: string;
  parent: string | null;
  pivot: EntityVec3;
  rotation: EntityVec3;
  /** `bind_pose_rotation`: static rotation of this bone's own cubes only (not inherited by children). */
  bindPoseRotation: EntityVec3;
  mirror: boolean;
  inflate: number;
  cubes: unknown[];
}

function countCubes(bones: readonly unknown[]): number {
  let count = 0;
  for (const bone of bones) if (isRecord(bone) && Array.isArray(bone.cubes)) count += bone.cubes.length;
  return count;
}

function normalizeGeoName(value: string): string {
  let name = value.trim().toLowerCase();
  if (name.startsWith('geometry.')) name = name.split(':')[0];
  else name = name.slice(name.lastIndexOf(':') + 1);
  return name.replace(/^geometry\./, '').replace(/\.v\d+(?:\.\d+)*$/, '');
}

function geoNameMatches(identifier: string, preferred: string): boolean {
  const id = normalizeGeoName(identifier);
  const want = normalizeGeoName(preferred);
  if (!id || !want) return false;
  return id === want || id.replace(/\d+$/, '') === want.replace(/\d+$/, '');
}

function geckoUvRects(cube: Record<string, unknown>, w: number, h: number, d: number, mirror: boolean): Partial<Record<EntityFace, number[]>> {
  let rects: Partial<Record<EntityFace, number[]>> = {};
  const uv = cube.uv;
  if (Array.isArray(uv) && uv.length >= 2) {
    const u = finiteNumber(uv[0]);
    const v = finiteNumber(uv[1]);
    if (u === null || v === null) return rects;
    rects = {
      up: [u + d, v, u + d + w, v + d],
      down: [u + d + w, v, u + d + w + w, v + d],
      west: [u, v + d, u + d, v + d + h],
      north: [u + d, v + d, u + d + w, v + d + h],
      east: [u + d + w, v + d, u + d + w + d, v + d + h],
      south: [u + d + w + d, v + d, u + d + w + d + w, v + d + h],
    };
  } else if (isRecord(uv)) {
    for (const face of ['north', 'south', 'east', 'west', 'up', 'down'] as const) {
      const spec = uv[face];
      if (!isRecord(spec)) continue;
      const origin = vectorOf(spec.uv, 2);
      const extent = vectorOf(spec.uv_size, 2);
      if (!origin || !extent) continue;
      if (origin[0] === origin[0] + extent[0] || origin[1] === origin[1] + extent[1]) continue;
      rects[face] = [origin[0], origin[1], origin[0] + extent[0], origin[1] + extent[1]];
    }
  }
  if (mirror && Object.keys(rects).length > 0) {
    const east = rects.east;
    const west = rects.west;
    if (east) rects.west = flipRectU(east);
    if (west) rects.east = flipRectU(west);
    for (const face of ['north', 'south', 'up', 'down'] as const) {
      const rect = rects[face];
      if (rect) rects[face] = flipRectU(rect);
    }
  }
  return rects;
}

/**
 * Parses a GeckoLib/Bedrock geometry file (format_version 1.8.x legacy entries or 1.12.x+
 * `minecraft:geometry` entries). Returns null for malformed JSON, unsupported shapes, or missing bones.
 * Animations, locators, poly meshes and other fields are ignored; the static bind pose is used.
 */
export function parseGeckoLibModel(input: string | unknown, options: GeckoLibParseOptions = {}): ParsedEntityModel | null {
  let root: unknown = input;
  if (typeof input === 'string') {
    try {
      root = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isRecord(root)) return null;
  const candidates: { identifier: string; textureWidth: number; textureHeight: number; bones: unknown[] }[] = [];
  const addGeometry = (geometry: unknown): void => {
    if (!isRecord(geometry)) return;
    const description = isRecord(geometry.description) ? geometry.description : {};
    if (!Array.isArray(geometry.bones)) return;
    candidates.push({
      identifier: typeof description.identifier === 'string' ? description.identifier : '',
      textureWidth: positiveDimension(description.texture_width, DEFAULT_GEO_SIZE),
      textureHeight: positiveDimension(description.texture_height, DEFAULT_GEO_SIZE),
      bones: geometry.bones,
    });
  };
  const modern = root['minecraft:geometry'];
  if (Array.isArray(modern)) modern.forEach(addGeometry);
  else if (isRecord(modern)) addGeometry(modern);
  for (const key of Object.keys(root)) {
    if (key === 'format_version' || key === 'minecraft:geometry') continue;
    const value = root[key];
    if (!isRecord(value) || !Array.isArray(value.bones)) continue;
    candidates.push({
      identifier: key,
      textureWidth: positiveDimension(value.texturewidth ?? value.texture_width, DEFAULT_GEO_SIZE),
      textureHeight: positiveDimension(value.textureheight ?? value.texture_height, DEFAULT_GEO_SIZE),
      bones: value.bones,
    });
  }
  if (candidates.length === 0) return null;
  const preferred = typeof options.preferredName === 'string' ? options.preferredName : '';
  let best = candidates[0];
  let bestScore = -Infinity;
  let bestCubes = -1;
  for (const candidate of candidates) {
    const cubes = countCubes(candidate.bones);
    if (!cubes) continue;
    const score = preferred && normalizeGeoName(candidate.identifier) === normalizeGeoName(preferred) ? 2
      : preferred && geoNameMatches(candidate.identifier, preferred) ? 1 : 0;
    if (score > bestScore || (score === bestScore && cubes > bestCubes)) {
      best = candidate;
      bestScore = score;
      bestCubes = cubes;
    }
  }
  const textureSize: EntityTextureSize = {
    width: positiveDimension(options.textureSize?.width, best.textureWidth),
    height: positiveDimension(options.textureSize?.height, best.textureHeight),
  };
  const bones: GeckoBone[] = [];
  for (const rawBone of best.bones) {
    if (!isRecord(rawBone) || typeof rawBone.name !== 'string' || rawBone.name.length === 0) continue;
    bones.push({
      name: rawBone.name,
      parent: typeof rawBone.parent === 'string' && rawBone.parent.length > 0 ? rawBone.parent : null,
      pivot: tuple3(vectorOf(rawBone.pivot, 3)),
      rotation: tuple3(vectorOf(rawBone.rotation, 3)),
      bindPoseRotation: tuple3(vectorOf(rawBone.bind_pose_rotation, 3)),
      mirror: rawBone.mirror === true,
      inflate: numberOr(rawBone.inflate, 0),
      cubes: rawBone.neverRender !== true && rawBone.never_render !== true && Array.isArray(rawBone.cubes) ? rawBone.cubes : [],
    });
  }
  if (bones.length === 0) return null;
  const builder = new MeshBuilder();
  const mirrorX = scalingMatrix(-1, 1, 1);
  const byName = new Map<string, GeckoBone>();
  for (const bone of bones) {
    const key = bone.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, bone);
  }
  const worldCache = new Map<string, Mat4>();
  const visiting = new Set<string>();
  // Bedrock bone rotation in model space: Rz(-z) * Ry(y) * Rx(-x), about the pivot.
  const pivotRotation = (pivot: EntityVec3, rotation: EntityVec3): Mat4 =>
    matChain(
      translationMatrix(pivot[0], pivot[1], pivot[2]),
      rotationZMatrix(-rotation[2]),
      rotationYMatrix(rotation[1]),
      rotationXMatrix(-rotation[0]),
      translationMatrix(-pivot[0], -pivot[1], -pivot[2]),
    );
  const worldOf = (bone: GeckoBone, depth: number): Mat4 => {
    const key = bone.name.toLowerCase();
    const cached = worldCache.get(key);
    if (cached) return cached;
    if (visiting.has(key) || depth > 256) return MAT_IDENTITY;
    visiting.add(key);
    const parent = bone.parent ? byName.get(bone.parent.toLowerCase()) : undefined;
    const parentWorld = parent && parent !== bone ? worldOf(parent, depth + 1) : MAT_IDENTITY;
    // Explicit `rotation` is the inherited pose rotation: children see it too. `bind_pose_rotation`
    // is applied below to this bone's own cubes only, so children never inherit it.
    const local = pivotRotation(bone.pivot, bone.rotation);
    const world = matMultiply(parentWorld, local);
    visiting.delete(key);
    worldCache.set(key, world);
    return world;
  };
  let cubeCount = 0;
  for (const bone of bones) {
    const boneWorld = worldOf(bone, 0);
    const hasBindPose =
      bone.bindPoseRotation[0] !== 0 || bone.bindPoseRotation[1] !== 0 || bone.bindPoseRotation[2] !== 0;
    const cubeWorld = hasBindPose
      ? matMultiply(boneWorld, pivotRotation(bone.pivot, bone.bindPoseRotation))
      : boneWorld;
    for (const rawCube of bone.cubes) {
      if (!isRecord(rawCube)) continue;
      const origin = vectorOf(rawCube.origin, 3);
      const extent = vectorOf(rawCube.size, 3);
      if (!origin || !extent || extent[0] < 0 || extent[1] < 0 || extent[2] < 0) continue;
      if (extent[0] + extent[1] + extent[2] <= 0) continue;
      const inflate = numberOr(rawCube.inflate, bone.inflate);
      const x0 = origin[0] - inflate;
      const y0 = origin[1] - inflate;
      const z0 = origin[2] - inflate;
      const x1 = origin[0] + extent[0] + inflate;
      const y1 = origin[1] + extent[1] + inflate;
      const z1 = origin[2] + extent[2] + inflate;
      const mirror = typeof rawCube.mirror === 'boolean' ? rawCube.mirror : bone.mirror;
      const rects = geckoUvRects(rawCube, extent[0], extent[1], extent[2], mirror);
      if (Object.keys(rects).length === 0) continue;
      const cubePivot = vectorOf(rawCube.pivot, 3) ?? [origin[0] + extent[0] / 2, origin[1] + extent[1] / 2, origin[2] + extent[2] / 2];
      const cubeRotation = vectorOf(rawCube.rotation, 3) ?? [0, 0, 0];
      const cubeLocal = matChain(
        translationMatrix(cubePivot[0], cubePivot[1], cubePivot[2]),
        rotationZMatrix(-cubeRotation[2]),
        rotationYMatrix(cubeRotation[1]),
        rotationXMatrix(-cubeRotation[0]),
        translationMatrix(-cubePivot[0], -cubePivot[1], -cubePivot[2]),
      );
      const matrix = matChain(mirrorX, cubeWorld, cubeLocal);
      let emitted = 0;
      for (const face of ['north', 'south', 'east', 'west', 'up', 'down'] as const) {
        const rect = rects[face];
        if (!rect) continue;
        builder.addFace(
          face,
          geoFaceCorners(face, x0, x1, y0, y1, z0, z1),
          GEO_NORMALS[face],
          rect,
          textureSize.width,
          textureSize.height,
          matrix,
        );
        emitted++;
      }
      if (emitted > 0) cubeCount++;
    }
  }
  return {
    kind: 'geckolib',
    quads: builder.quads,
    bounds: builder.bounds(),
    textureSize,
    partCount: bones.length,
    cubeCount,
    quadCount: builder.quads.length,
    identifier: best.identifier || null,
    textureHints: [],
    warnings: builder.warnings,
  };
}
