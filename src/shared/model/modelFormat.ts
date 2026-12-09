// Java block model / blockstate schema helpers shared by the model editor and
// the export validator (§4.7).
//
// Round-trip policy (M7-①): parsing keeps every unknown JSON field in an `extra`
// bag so that saving never drops data the editor does not understand yet
// (`overrides`, `render_type`, NeoForge `loader`, …). `serializeModel` and
// `serializeModelWithRaw` both re-emit those fields.

export type FaceName = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
export const FACE_NAMES: FaceName[] = ['north', 'south', 'east', 'west', 'up', 'down'];
export const FACE_LABELS: Record<FaceName, string> = {
  north: '北',
  south: '南',
  east: '东',
  west: '西',
  up: '上',
  down: '下',
};

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

/**
 * 模型编辑/校验允许的空间：3×3 个方块，范围 -16..32。
 * 最中心的 0..16 仍是方块本体，四周各留出一格用于外部装饰。
 */
export const MODEL_COORD_MIN = -16;
export const MODEL_COORD_MAX = 32;
/** 方块本体在模型空间中的范围（中心 1×1×1）。 */
export const MODEL_BODY_MIN = 0;
export const MODEL_BODY_MAX = 16;

export interface ModelFace {
  uv?: Vec4;
  texture: string;
  cullface?: FaceName;
  rotation?: 0 | 90 | 180 | 270;
  tintindex?: number;
  /** Unknown face-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

export interface ElementRotation {
  origin: Vec3;
  axis: 'x' | 'y' | 'z';
  angle: number;
  rescale?: boolean;
  /** Unknown rotation-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

export interface ModelElement {
  from: Vec3;
  to: Vec3;
  rotation?: ElementRotation;
  shade?: boolean;
  /** Minecraft 1.21.4+ element-level minimum light level (0–15). */
  light_emission?: number;
  faces: Partial<Record<FaceName, ModelFace>>;
  name?: string;
  /** Unknown element-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

export interface ModelDisplay {
  rotation?: Vec3;
  translation?: Vec3;
  scale: Vec3;
  /** Unknown display-slot-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

export interface JavaModel {
  parent?: string;
  textures?: Record<string, string>;
  elements?: ModelElement[];
  display?: Partial<Record<DisplaySlot, ModelDisplay>>;
  ambientocclusion?: boolean;
  gui_light?: 'front' | 'side';
  /** Unknown top-level JSON fields kept for round-trip (`overrides`, …). */
  extra?: Record<string, unknown>;
}

export type DisplaySlot =
  | 'thirdperson_righthand'
  | 'thirdperson_lefthand'
  | 'firstperson_righthand'
  | 'firstperson_lefthand'
  | 'gui'
  | 'head'
  | 'ground'
  | 'fixed';

export const DISPLAY_SLOTS: DisplaySlot[] = [
  'thirdperson_righthand',
  'thirdperson_lefthand',
  'firstperson_righthand',
  'firstperson_lefthand',
  'gui',
  'head',
  'ground',
  'fixed',
];

export const DISPLAY_SLOT_LABELS: Record<DisplaySlot, string> = {
  thirdperson_righthand: '第三人称右手',
  thirdperson_lefthand: '第三人称左手',
  firstperson_righthand: '第一人称右手',
  firstperson_lefthand: '第一人称左手',
  gui: 'GUI',
  head: '头盔',
  ground: '地面',
  fixed: '展示框',
};

export interface BlockstateVariant {
  model: string;
  x?: number;
  y?: number;
  uvlock?: boolean;
  weight?: number;
  /** Unknown variant-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

export type BlockstateVariantValue = BlockstateVariant | BlockstateVariant[];

export interface BlockstateCase {
  when?: Record<string, string | string[]>;
  apply: BlockstateVariantValue;
  /** Unknown multipart-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

export interface BlockstateFile {
  variants?: Record<string, BlockstateVariantValue>;
  multipart?: BlockstateCase[];
  /** Unknown top-level JSON fields kept for round-trip. */
  extra?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/**
 * Returns the canonical `assets/<ns>/...` path for a project file. Version
 * overlay folders (`1.21.2/assets/...`) are supported because Minecraft's
 * multi-version packs keep per-version resource trees in sub-folders.
 */
function canonicalAssetPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.startsWith('assets/')) return normalized;
  const index = normalized.indexOf('/assets/');
  if (index > 0) return normalized.slice(index + 1);
  return null;
}

export function modelPathFromName(name: string, namespace = 'minecraft'): string {
  const clean = name.replace(/^minecraft:/, '').replace(/\.json$/, '');
  return `assets/${namespace}/models/${clean}.json`;
}

export function modelNameFromPath(filePath: string): string | null {
  const canonical = canonicalAssetPath(filePath);
  if (!canonical) return null;
  const match = /^assets\/([^/]+)\/models\/(.+)\.json$/.exec(canonical);
  if (!match) return null;
  return match[2];
}

export function blockstatePathFromName(name: string, namespace = 'minecraft'): string {
  const clean = name.replace(/^minecraft:/, '').replace(/\.json$/, '');
  return `assets/${namespace}/blockstates/${clean}.json`;
}

export function blockstateNameFromPath(filePath: string): string | null {
  const canonical = canonicalAssetPath(filePath);
  if (!canonical) return null;
  const match = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/.exec(canonical);
  if (!match) return null;
  return match[2];
}

/** Namespace of an asset path (`assets/minecraft/...` → `minecraft`). */
export function namespaceFromAssetPath(filePath: string): string | null {
  const match = /^assets\/([^/]+)\//.exec(filePath);
  return match ? match[1] : null;
}

/** Strips the implicit `minecraft:` prefix; other namespaces stay intact. */
export function normalizeModelRef(ref: string): string {
  const clean = ref.trim().replace(/\.json$/i, '');
  return clean.startsWith('minecraft:') ? clean.slice('minecraft:'.length) : clean;
}

/** Resolves a model reference (bare names mean `minecraft:`) to a pack path. */
export function modelPathFromRef(ref: string): string {
  const clean = ref.trim().replace(/\.json$/i, '');
  if (clean.includes(':')) {
    const [ns, name] = clean.split(':') as [string, string];
    return `assets/${ns}/models/${name}.json`;
  }
  return `assets/minecraft/models/${clean}.json`;
}

/** Only `assets/<ns>/models/**.json` may be written by the model editor. */
export function isModelAssetPath(filePath: string): boolean {
  return /^assets\/[A-Za-z0-9_.-]+\/models\/(?!.*\.\.)[A-Za-z0-9_./-]+\.json$/.test(filePath);
}

/** Only `assets/<ns>/blockstates/**.json` may be written by the editor. */
export function isBlockstateAssetPath(filePath: string): boolean {
  return /^assets\/[A-Za-z0-9_.-]+\/blockstates\/(?!.*\.\.)[A-Za-z0-9_./-]+\.json$/.test(filePath);
}

/** Converts a texture reference like `block/stone` into its pack path. */
export function textureRefToPath(ref: string, namespace = 'minecraft'): string | null {
  if (!ref || ref.startsWith('#')) return null;
  const clean = ref.replace(/\.png$/i, '');
  const [ns, rest] = clean.includes(':') ? (clean.split(':') as [string, string]) : [namespace, clean];
  return `assets/${ns}/textures/${rest}.png`;
}

/** Converts `assets/minecraft/textures/block/stone.png` into `block/stone`. */
export function texturePathToRef(filePath: string): string | null {
  const canonical = canonicalAssetPath(filePath);
  if (!canonical) return null;
  const match = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(canonical);
  if (!match) return null;
  return match[2];
}

/** Sanitises a user-typed model name for `assets/<ns>/models/block/<name>.json`. */
export function sanitizeModelName(name: string): string {
  return name
    .trim()
    .replace(/\\/g, '/')
    .replace(/^assets\/[^/]+\/models\//, '')
    .replace(/\.json$/i, '')
    .replace(/\.\./g, '')
    .replace(/[^A-Za-z0-9_./-]/g, '_')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export class ModelParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelParseError';
  }
}

const MODEL_ROOT_KEYS = ['parent', 'textures', 'elements', 'display', 'ambientocclusion', 'gui_light'];
const ELEMENT_KEYS = ['from', 'to', 'rotation', 'shade', 'light_emission', 'faces', 'name'];
const FACE_KEYS = ['uv', 'texture', 'cullface', 'rotation', 'tintindex'];
const ROTATION_KEYS = ['origin', 'axis', 'angle', 'rescale'];
const DISPLAY_KEYS = ['rotation', 'translation', 'scale'];
const BLOCKSTATE_ROOT_KEYS = ['variants', 'multipart'];
const MULTIPART_KEYS = ['when', 'apply'];
const VARIANT_KEYS = ['model', 'x', 'y', 'uvlock', 'weight'];

function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = cloneJson(item);
  return out as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function collectExtra(
  source: Record<string, unknown>,
  known: readonly string[],
): Record<string, unknown> | undefined {
  let extra: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(source)) {
    if (known.includes(key)) continue;
    extra ??= {};
    extra[key] = cloneJson(value);
  }
  return extra;
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number');
}

function isVec4(value: unknown): value is Vec4 {
  return Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === 'number');
}

function parseRotation(value: unknown, context: string): ElementRotation | null {
  if (!isPlainObject(value)) return null;
  const rot = value as Record<string, unknown>;
  if (!isVec3(rot.origin)) return null;
  if (rot.axis !== 'x' && rot.axis !== 'y' && rot.axis !== 'z') return null;
  if (typeof rot.angle !== 'number') return null;
  const result: ElementRotation = {
    origin: [...rot.origin] as Vec3,
    axis: rot.axis,
    angle: rot.angle,
  };
  if (typeof rot.rescale === 'boolean') result.rescale = rot.rescale;
  const extra = collectExtra(rot, ROTATION_KEYS);
  if (extra) result.extra = extra;
  void context;
  return result;
}

function parseFace(value: unknown): ModelFace {
  if (!isPlainObject(value)) throw new ModelParseError('face 必须是对象');
  const face = value;
  const texture = typeof face.texture === 'string' ? face.texture : undefined;
  if (!texture) throw new ModelParseError('face 缺少 texture');
  const result: ModelFace = { texture };
  if (face.uv !== undefined) {
    if (!isVec4(face.uv)) throw new ModelParseError('face.uv 必须是 4 个数字');
    result.uv = [...face.uv] as Vec4;
  }
  if (typeof face.cullface === 'string' && FACE_NAMES.includes(face.cullface as FaceName)) {
    result.cullface = face.cullface as FaceName;
  }
  if (typeof face.rotation === 'number' && [0, 90, 180, 270].includes(face.rotation)) {
    result.rotation = face.rotation as 0 | 90 | 180 | 270;
  }
  if (typeof face.tintindex === 'number') result.tintindex = face.tintindex;
  const extra = collectExtra(face, FACE_KEYS);
  if (extra) result.extra = extra;
  return result;
}

export function parseModelJson(raw: unknown): JavaModel {
  if (!isPlainObject(raw)) throw new ModelParseError('模型根节点必须是对象');
  const obj = raw;
  const model: JavaModel = {};
  if (typeof obj.parent === 'string') model.parent = obj.parent;
  if (obj.textures !== undefined) {
    if (!isPlainObject(obj.textures)) throw new ModelParseError('textures 必须是对象');
    const textures: Record<string, string> = {};
    for (const [slot, value] of Object.entries(obj.textures)) {
      if (typeof value !== 'string') throw new ModelParseError(`textures.${slot} 必须是字符串`);
      textures[slot] = value;
    }
    model.textures = textures;
  }
  if (obj.elements !== undefined) {
    if (!Array.isArray(obj.elements)) throw new ModelParseError('elements 必须是数组');
    model.elements = obj.elements.map((element, index) => {
      if (!isPlainObject(element)) throw new ModelParseError(`elements[${index}] 必须是对象`);
      const el = element;
      if (!isVec3(el.from) || !isVec3(el.to)) {
        throw new ModelParseError(`elements[${index}] 的 from/to 必须是三维坐标`);
      }
      let elementExtra = collectExtra(el, ELEMENT_KEYS);
      const result: ModelElement = {
        from: [...el.from] as Vec3,
        to: [...el.to] as Vec3,
        faces: {},
      };
      if (el.rotation !== undefined) {
        const rotation = parseRotation(el.rotation, `elements[${index}].rotation`);
        if (rotation) result.rotation = rotation;
        else {
          // Keep an invalid rotation verbatim instead of silently dropping it.
          elementExtra ??= {};
          elementExtra.rotation = cloneJson(el.rotation);
        }
      }
      if (typeof el.shade === 'boolean') result.shade = el.shade;
      if (el.light_emission !== undefined) {
        if (
          typeof el.light_emission !== 'number' ||
          !Number.isInteger(el.light_emission) ||
          el.light_emission < 0 ||
          el.light_emission > 15
        ) {
          throw new ModelParseError(
            `elements[${index}].light_emission 必须是 0–15 的整数`,
          );
        }
        result.light_emission = el.light_emission;
      }
      if (typeof el.name === 'string') result.name = el.name;
      if (el.faces !== undefined) {
        if (!isPlainObject(el.faces)) throw new ModelParseError(`elements[${index}].faces 必须是对象`);
        for (const [faceName, faceValue] of Object.entries(el.faces)) {
          if (!FACE_NAMES.includes(faceName as FaceName)) continue;
          try {
            result.faces[faceName as FaceName] = parseFace(faceValue);
          } catch (err) {
            throw new ModelParseError(`elements[${index}].faces.${faceName}: ${(err as Error).message}`);
          }
        }
      }
      if (elementExtra) result.extra = elementExtra;
      return result;
    });
  }
  if (obj.display !== undefined) {
    if (!isPlainObject(obj.display)) throw new ModelParseError('display 必须是对象');
    const display: Partial<Record<DisplaySlot, ModelDisplay>> = {};
    for (const [slot, value] of Object.entries(obj.display)) {
      if (!isPlainObject(value)) continue;
      if (!DISPLAY_SLOTS.includes(slot as DisplaySlot)) continue;
      const entry: ModelDisplay = {
        scale: isVec3(value.scale) ? ([...value.scale] as Vec3) : [1, 1, 1],
      };
      if (isVec3(value.rotation)) entry.rotation = [...value.rotation] as Vec3;
      if (isVec3(value.translation)) entry.translation = [...value.translation] as Vec3;
      const extra = collectExtra(value, DISPLAY_KEYS);
      if (extra) entry.extra = extra;
      display[slot as DisplaySlot] = entry;
    }
    model.display = display;
  }
  if (typeof obj.ambientocclusion === 'boolean') model.ambientocclusion = obj.ambientocclusion;
  if (obj.gui_light === 'front' || obj.gui_light === 'side') model.gui_light = obj.gui_light;
  const extra = collectExtra(obj, MODEL_ROOT_KEYS);
  if (extra) model.extra = extra;
  return model;
}

export function parseModelText(text: string): JavaModel {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ModelParseError(`JSON 解析失败：${(err as Error).message}`);
  }
  return parseModelJson(raw);
}

function parseVariant(value: unknown, context: string): BlockstateVariant {
  if (!isPlainObject(value)) throw new ModelParseError(`${context} 必须是对象`);
  if (typeof value.model !== 'string') throw new ModelParseError(`${context}.model 必须是字符串`);
  const variant: BlockstateVariant = { model: value.model };
  if (typeof value.x === 'number') variant.x = value.x;
  if (typeof value.y === 'number') variant.y = value.y;
  if (typeof value.uvlock === 'boolean') variant.uvlock = value.uvlock;
  if (typeof value.weight === 'number') variant.weight = value.weight;
  const extra = collectExtra(value, VARIANT_KEYS);
  if (extra) variant.extra = extra;
  return variant;
}

function parseVariantValue(value: unknown, context: string): BlockstateVariantValue {
  if (Array.isArray(value)) return value.map((item, i) => parseVariant(item, `${context}[${i}]`));
  return parseVariant(value, context);
}

export function parseBlockstateJson(raw: unknown): BlockstateFile {
  if (!isPlainObject(raw)) throw new ModelParseError('blockstate 根节点必须是对象');
  const obj = raw;
  const result: BlockstateFile = {};
  if (obj.variants !== undefined) {
    if (!isPlainObject(obj.variants)) throw new ModelParseError('variants 必须是对象');
    result.variants = {};
    for (const [key, value] of Object.entries(obj.variants)) {
      result.variants[key] = parseVariantValue(value, `variants["${key}"]`);
    }
  }
  if (obj.multipart !== undefined) {
    if (!Array.isArray(obj.multipart)) throw new ModelParseError('multipart 必须是数组');
    result.multipart = obj.multipart.map((item, index) => {
      if (!isPlainObject(item)) throw new ModelParseError(`multipart[${index}] 必须是对象`);
      const parsed: BlockstateCase = {
        apply: parseVariantValue(item.apply, `multipart[${index}].apply`),
      };
      if (item.when !== undefined) {
        if (!isPlainObject(item.when)) throw new ModelParseError(`multipart[${index}].when 必须是对象`);
        const when: Record<string, string | string[]> = {};
        for (const [key, value] of Object.entries(item.when)) {
          if (typeof value === 'string') when[key] = value;
          else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
            when[key] = [...value] as string[];
          }
        }
        parsed.when = when;
      }
      const extra = collectExtra(item, MULTIPART_KEYS);
      if (extra) parsed.extra = extra;
      return parsed;
    });
  }
  if (!result.variants && !result.multipart) {
    throw new ModelParseError('blockstate 至少需要 variants 或 multipart');
  }
  const extra = collectExtra(obj, BLOCKSTATE_ROOT_KEYS);
  if (extra) result.extra = extra;
  return result;
}

export function parseBlockstateText(text: string): BlockstateFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ModelParseError(`JSON 解析失败：${(err as Error).message}`);
  }
  return parseBlockstateJson(raw);
}

// ---------------------------------------------------------------------------
// Serialization (unknown fields are merged back in)
// ---------------------------------------------------------------------------

function rotationToJson(rotation: ElementRotation): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(rotation.extra ? cloneJson(rotation.extra) : {}) };
  out.origin = [...rotation.origin];
  out.axis = rotation.axis;
  out.angle = rotation.angle;
  if (typeof rotation.rescale === 'boolean') out.rescale = rotation.rescale;
  else delete out.rescale;
  return out;
}

function faceToJson(face: ModelFace): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(face.extra ? cloneJson(face.extra) : {}) };
  out.texture = face.texture;
  if (face.uv) out.uv = [...face.uv];
  else delete out.uv;
  if (face.cullface) out.cullface = face.cullface;
  else delete out.cullface;
  if (typeof face.rotation === 'number') out.rotation = face.rotation;
  else delete out.rotation;
  if (typeof face.tintindex === 'number') out.tintindex = face.tintindex;
  else delete out.tintindex;
  return out;
}

function elementToJson(element: ModelElement): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(element.extra ? cloneJson(element.extra) : {}) };
  out.from = [...element.from];
  out.to = [...element.to];
  if (element.rotation) out.rotation = rotationToJson(element.rotation);
  if (typeof element.shade === 'boolean') out.shade = element.shade;
  else delete out.shade;
  if (typeof element.light_emission === 'number') out.light_emission = element.light_emission;
  else delete out.light_emission;
  if (element.name !== undefined) out.name = element.name;
  else delete out.name;
  const faces: Record<string, unknown> = {};
  for (const faceName of FACE_NAMES) {
    const face = element.faces[faceName];
    if (face) faces[faceName] = faceToJson(face);
  }
  out.faces = faces;
  return out;
}

function displayToJson(display: Partial<Record<DisplaySlot, ModelDisplay>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const slot of DISPLAY_SLOTS) {
    const entry = display[slot];
    if (!entry) continue;
    const value: Record<string, unknown> = { ...(entry.extra ? cloneJson(entry.extra) : {}) };
    if (entry.rotation) value.rotation = [...entry.rotation];
    else delete value.rotation;
    if (entry.translation) value.translation = [...entry.translation];
    else delete value.translation;
    value.scale = [...entry.scale];
    out[slot] = value;
  }
  return out;
}

/** Plain JSON object for a model, including preserved unknown fields. */
export function modelToJson(model: JavaModel): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(model.extra ? cloneJson(model.extra) : {}) };
  if (model.parent !== undefined) out.parent = model.parent;
  else delete out.parent;
  if (model.textures !== undefined) out.textures = { ...model.textures };
  else delete out.textures;
  if (model.elements !== undefined) out.elements = model.elements.map(elementToJson);
  else delete out.elements;
  if (model.display !== undefined) out.display = displayToJson(model.display);
  else delete out.display;
  if (typeof model.ambientocclusion === 'boolean') out.ambientocclusion = model.ambientocclusion;
  else delete out.ambientocclusion;
  if (model.gui_light) out.gui_light = model.gui_light;
  else delete out.gui_light;
  return out;
}

/** Merges editor state over the original file so unknown fields survive (§4.7-A1). */
export function mergeModelWithRaw(raw: unknown, model: JavaModel): Record<string, unknown> {
  const out = modelToJson(model);
  if (isPlainObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (MODEL_ROOT_KEYS.includes(key)) continue;
      out[key] = cloneJson(value);
    }
  }
  return out;
}

export function serializeModel(model: JavaModel): string {
  return `${JSON.stringify(modelToJson(model), null, 2)}\n`;
}

export function serializeModelWithRaw(model: JavaModel, raw: unknown): string {
  return `${JSON.stringify(mergeModelWithRaw(raw, model), null, 2)}\n`;
}

function variantToJson(variant: BlockstateVariant): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(variant.extra ? cloneJson(variant.extra) : {}) };
  out.model = variant.model;
  if (typeof variant.x === 'number') out.x = variant.x;
  else delete out.x;
  if (typeof variant.y === 'number') out.y = variant.y;
  else delete out.y;
  if (typeof variant.uvlock === 'boolean') out.uvlock = variant.uvlock;
  else delete out.uvlock;
  if (typeof variant.weight === 'number') out.weight = variant.weight;
  else delete out.weight;
  return out;
}

function variantValueToJson(value: BlockstateVariantValue): unknown {
  return Array.isArray(value) ? value.map(variantToJson) : variantToJson(value);
}

function caseToJson(entry: BlockstateCase): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(entry.extra ? cloneJson(entry.extra) : {}) };
  if (entry.when !== undefined) out.when = cloneJson(entry.when);
  else delete out.when;
  out.apply = variantValueToJson(entry.apply);
  return out;
}

/** Plain JSON object for a blockstate, including preserved unknown fields. */
export function blockstateToJson(blockstate: BlockstateFile): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(blockstate.extra ? cloneJson(blockstate.extra) : {}) };
  if (blockstate.variants !== undefined) {
    const variants: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(blockstate.variants)) {
      variants[key] = variantValueToJson(value);
    }
    out.variants = variants;
  } else delete out.variants;
  if (blockstate.multipart !== undefined) out.multipart = blockstate.multipart.map(caseToJson);
  else delete out.multipart;
  return out;
}

export function mergeBlockstateWithRaw(raw: unknown, blockstate: BlockstateFile): Record<string, unknown> {
  const out = blockstateToJson(blockstate);
  if (isPlainObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (BLOCKSTATE_ROOT_KEYS.includes(key)) continue;
      out[key] = cloneJson(value);
    }
  }
  return out;
}

export function serializeBlockstate(blockstate: BlockstateFile): string {
  return `${JSON.stringify(blockstateToJson(blockstate), null, 2)}\n`;
}

export function serializeBlockstateWithRaw(blockstate: BlockstateFile, raw: unknown): string {
  return `${JSON.stringify(mergeBlockstateWithRaw(raw, blockstate), null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Defaults / templates
// ---------------------------------------------------------------------------

export function emptyModel(): JavaModel {
  return {
    textures: { all: 'block/stone', particle: '#all' },
    elements: [
      {
        from: [0, 0, 0],
        to: [16, 16, 16],
        faces: {
          north: { uv: [0, 0, 16, 16], texture: '#all' },
          south: { uv: [0, 0, 16, 16], texture: '#all' },
          east: { uv: [0, 0, 16, 16], texture: '#all' },
          west: { uv: [0, 0, 16, 16], texture: '#all' },
          up: { uv: [0, 0, 16, 16], texture: '#all' },
          down: { uv: [0, 0, 16, 16], texture: '#all' },
        },
      },
    ],
  };
}

export type ModelTemplateId = 'cube_all' | 'cube_column' | 'empty';

export interface ModelTemplateInfo {
  id: ModelTemplateId;
  label: string;
  description: string;
}

export const MODEL_TEMPLATES: ModelTemplateInfo[] = [
  { id: 'cube_all', label: '完整方块（cube_all）', description: '继承 block/cube_all，六个面同一贴图。' },
  { id: 'cube_column', label: '柱状方块（cube_column）', description: '继承 block/cube_column，顶/底与侧面分开。' },
  { id: 'empty', label: '空模型', description: '不继承父模型，仅含 particle 槽位与空 elements 列表。' },
];

/** Creates a starter model for the "新建方块模型" dialog (§4.7-A4). */
export function createModelFromTemplate(
  template: ModelTemplateId,
  texture: string,
  secondTexture?: string,
): JavaModel {
  const primary = texture.trim() || 'block/stone';
  if (template === 'cube_column') {
    const side = (secondTexture ?? texture).trim() || 'block/oak_log';
    return {
      parent: 'block/cube_column',
      textures: { end: primary, side, particle: '#side' },
    };
  }
  if (template === 'empty') {
    return { textures: { particle: primary }, elements: [] };
  }
  return {
    parent: 'block/cube_all',
    textures: { all: primary, particle: '#all' },
  };
}

/** Builds a blank model element covering the whole block. */
export function createElement(from: Vec3 = [0, 0, 0], to: Vec3 = [16, 16, 16]): ModelElement {
  const faces: Partial<Record<FaceName, ModelFace>> = {};
  for (const face of FACE_NAMES) {
    faces[face] = { uv: defaultFaceUv(face, from, to), texture: '#all' };
  }
  return { from: [...from] as Vec3, to: [...to] as Vec3, faces };
}

/**
 * Minecraft's derived UV rectangle for a face (§4.7 "未给出 uv 时按元素尺寸推导").
 * Order is `[u1, v1, u2, v2]` in 0–16 texture space with V pointing down.
 */
export function defaultFaceUv(face: FaceName, from: Vec3, to: Vec3): Vec4 {
  const [x1, y1, z1] = from;
  const [x2, y2, z2] = to;
  switch (face) {
    case 'north':
      return [16 - x2, 16 - y2, 16 - x1, 16 - y1];
    case 'south':
      return [x1, 16 - y2, x2, 16 - y1];
    case 'west':
      return [z1, 16 - y2, z2, 16 - y1];
    case 'east':
      return [16 - z2, 16 - y2, 16 - z1, 16 - y1];
    case 'up':
      return [x1, 16 - z2, x2, 16 - z1];
    case 'down':
    default:
      return [x1, z1, x2, z2];
  }
}

export function faceUvOrDefault(face: ModelFace, faceName: FaceName, element: ModelElement): Vec4 {
  return face.uv ?? defaultFaceUv(faceName, element.from, element.to);
}

// ---------------------------------------------------------------------------
// Built-in parent previews
// ---------------------------------------------------------------------------

function cubeForTextures(faceTextures: Partial<Record<FaceName, string>>): ModelElement[] {
  const faces: Partial<Record<FaceName, ModelFace>> = {};
  for (const faceName of FACE_NAMES) {
    const texture = faceTextures[faceName];
    if (texture) faces[faceName] = { texture };
  }
  return [{ from: [0, 0, 0], to: [16, 16, 16], faces }];
}

/**
 * Synthetic geometry for common vanilla parents that usually live in the game
 * jar, not in the project. Used only by the 3D preview so a freshly created
 * `cube_all` / `cube_column` model is not an empty viewport.
 */
export function builtinPreviewModel(ref: string): JavaModel | null {
  switch (normalizeModelRef(ref.trim())) {
    case 'block/cross':
    case 'block/tinted_cross':
      return {
        elements: [-45, 45].map((angle) => ({
          from: [0.8, 0, 8],
          to: [15.2, 16, 8],
          rotation: { origin: [8, 8, 8], axis: 'y', angle },
          faces: { north: { texture: '#cross' }, south: { texture: '#cross' } },
        })),
      };
    case 'block/cube_all':
      return {
        elements: cubeForTextures({
          north: '#all',
          south: '#all',
          east: '#all',
          west: '#all',
          up: '#all',
          down: '#all',
        }),
      };
    case 'block/cube_column':
      return {
        elements: cubeForTextures({
          north: '#side',
          south: '#side',
          east: '#side',
          west: '#side',
          up: '#end',
          down: '#end',
        }),
      };
    case 'block/cube_bottom_top':
      return {
        elements: cubeForTextures({
          north: '#side',
          south: '#side',
          east: '#side',
          west: '#side',
          up: '#top',
          down: '#bottom',
        }),
      };
    case 'block/cube':
      return {
        elements: cubeForTextures({
          north: '#particle',
          south: '#particle',
          east: '#particle',
          west: '#particle',
          up: '#particle',
          down: '#particle',
        }),
      };
    default:
      return null;
  }
}

/** Snaps a model coordinate to the 1/16 block grid. */
export function snapModelUnit(value: number, unit = 1): number {
  if (!Number.isFinite(value) || unit <= 0) return value;
  return Math.round(value / unit) * unit;
}

// ---------------------------------------------------------------------------
// Parent chain helpers
// ---------------------------------------------------------------------------

/** Walks the parent chain from the given model up to the root (cycle safe). */
export function resolveParentChain(
  name: string,
  getModel: (name: string) => JavaModel | null,
  limit = 32,
): { chain: JavaModel[]; missing: string[]; cycle: boolean } {
  const chain: JavaModel[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = name;
  while (current) {
    if (seen.has(current)) return { chain, missing, cycle: true };
    seen.add(current);
    const model = getModel(current);
    if (!model) {
      missing.push(current);
      break;
    }
    chain.push(model);
    current = model.parent;
  }
  return { chain, missing, cycle: false };
}

export interface FlatModel {
  elements: ModelElement[];
  textures: Record<string, string>;
  display: Partial<Record<DisplaySlot, ModelDisplay>>;
  ambientocclusion: boolean;
}

/** Flattens a parent chain into the effective geometry/textures of a model. */
export function flattenModelChain(chain: JavaModel[]): FlatModel {
  const textures: Record<string, string> = {};
  let elements: ModelElement[] | undefined;
  const display: Partial<Record<DisplaySlot, ModelDisplay>> = {};
  let ambientocclusion: boolean | undefined;
  // chain[0] is the child: children override parents.
  for (const model of chain) {
    if (model.textures) {
      for (const [slot, ref] of Object.entries(model.textures)) {
        if (!(slot in textures)) textures[slot] = ref;
      }
    }
    if (model.elements && !elements) elements = model.elements;
    if (model.display) {
      for (const [slot, value] of Object.entries(model.display)) {
        if (value && !display[slot as DisplaySlot]) display[slot as DisplaySlot] = value;
      }
    }
    if (ambientocclusion === undefined && typeof model.ambientocclusion === 'boolean') {
      ambientocclusion = model.ambientocclusion;
    }
  }
  return {
    elements: elements ?? [],
    textures,
    display,
    ambientocclusion: ambientocclusion ?? true,
  };
}

/** Resolves a face texture reference (`#all`) through the texture map. */
export function resolveFaceTexture(faceTexture: string, textures: Record<string, string>): string | null {
  let ref = faceTexture;
  const seen = new Set<string>();
  while (ref.startsWith('#')) {
    if (seen.has(ref)) return null;
    seen.add(ref);
    const next = textures[ref.slice(1)];
    if (!next) return null;
    ref = next;
  }
  return ref;
}

// ---------------------------------------------------------------------------
// Validation (export-wide + editor document level)
// ---------------------------------------------------------------------------

export interface ModelIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  path?: string;
}

export interface ModelValidationInput {
  models: Map<string, JavaModel>;
  blockstates: Map<string, BlockstateFile>;
  textureExists: (ref: string) => boolean;
  modelExists: (name: string) => boolean;
}

/** Validates parent links, texture references, UV bounds and element bounds (§4.7). */
export function validateModelReferences(input: ModelValidationInput): ModelIssue[] {
  const issues: ModelIssue[] = [];
  for (const [name, model] of input.models) {
    if (model.parent && !input.modelExists(model.parent)) {
      issues.push({
        code: 'model.parent-missing',
        severity: 'error',
        path: modelPathFromName(name),
        message: `模型 ${name} 的父模型不存在：${model.parent}`,
      });
    }
    const { chain, missing } = resolveParentChain(name, (n) => (n === name ? model : input.models.get(n) ?? null));
    if (missing.length > 0) {
      issues.push({
        code: 'model.chain-missing',
        severity: 'error',
        path: modelPathFromName(name),
        message: `父模型链断裂：${missing.join(' → ')}`,
      });
    }
    const flat = flattenModelChain(chain.length ? chain : [model]);
    for (const [slot, ref] of Object.entries(flat.textures)) {
      if (ref.startsWith('#')) continue;
      if (!input.textureExists(ref)) {
        issues.push({
          code: 'model.texture-missing',
          severity: 'error',
          path: modelPathFromName(name),
          message: `贴图槽 ${slot} 引用的贴图不存在：${ref}`,
        });
      }
    }
    const faces = flat.elements.flatMap((element) => Object.values(element.faces));
    for (const face of faces) {
      if (!face) continue;
      const resolved = resolveFaceTexture(face.texture, flat.textures);
      if (!resolved) {
        issues.push({
          code: 'model.slot-missing',
          severity: 'error',
          path: modelPathFromName(name),
          message: `面引用的贴图槽无法解析：${face.texture}`,
        });
      } else if (!input.textureExists(resolved)) {
        issues.push({
          code: 'model.texture-missing',
          severity: 'error',
          path: modelPathFromName(name),
          message: `面引用的贴图不存在：${resolved}`,
        });
      }
      if (face.uv) {
        const [u1, v1, u2, v2] = face.uv;
        if ([u1, v1, u2, v2].some((n) => n < 0 || n > 16)) {
          issues.push({
            code: 'model.uv-out-of-bounds',
            severity: 'warning',
            path: modelPathFromName(name),
            message: `UV 超出 0–16 范围：${face.texture} → [${face.uv.join(', ')}]`,
          });
        }
      }
    }
    for (const element of flat.elements) {
      if (
        element.from.some((n) => n < MODEL_COORD_MIN || n > MODEL_COORD_MAX) ||
        element.to.some((n) => n < MODEL_COORD_MIN || n > MODEL_COORD_MAX)
      ) {
        issues.push({
          code: 'model.element-out-of-bounds',
          severity: 'warning',
          path: modelPathFromName(name),
          message: `element 超出 ${MODEL_COORD_MIN}–${MODEL_COORD_MAX} 空间（3×3 方块，中心 ${MODEL_BODY_MIN}–${MODEL_BODY_MAX} 为方块本体）：${element.from.join(',')} → ${element.to.join(',')}`,
        });
      }
    }
  }
  for (const [name, blockstate] of input.blockstates) {
    const variants: BlockstateVariant[] = [];
    if (blockstate.variants) {
      for (const value of Object.values(blockstate.variants)) {
        if (Array.isArray(value)) variants.push(...value);
        else variants.push(value);
      }
    }
    for (const entry of blockstate.multipart ?? []) {
      if (Array.isArray(entry.apply)) variants.push(...entry.apply);
      else variants.push(entry.apply);
    }
    for (const variant of variants) {
      if (!input.modelExists(variant.model)) {
        issues.push({
          code: 'blockstate.model-missing',
          severity: 'error',
          path: blockstatePathFromName(name),
          message: `blockstate 引用的模型不存在：${variant.model}`,
        });
      }
    }
  }
  return issues;
}

export interface ModelDocIssue extends ModelIssue {
  /** Index into `JavaModel.elements` (set for element/face scoped issues). */
  elementIndex?: number;
  face?: FaceName;
  slot?: string;
  /** Parent reference related to the issue. */
  parent?: string;
}

export interface ModelDocValidationInput {
  model: JavaModel;
  /** Texture slots inherited from the parent chain (child slots override). */
  inheritedTextures?: Record<string, string>;
  modelExists: (ref: string) => boolean;
  textureExists: (ref: string) => boolean;
  /** True when a parent file could not be read (vanilla parents are common). */
  chainIncomplete?: boolean;
}

/**
 * Validates a single model document for the editor side panel. Unlike
 * `validateModelReferences` this keeps element/face indices so the UI can jump
 * to the offending row. A missing vanilla parent is only a warning because the
 * base game usually supplies it.
 */
export function validateModelDoc(input: ModelDocValidationInput): ModelDocIssue[] {
  const issues: ModelDocIssue[] = [];
  const model = input.model;
  const textures: Record<string, string> = { ...(input.inheritedTextures ?? {}), ...(model.textures ?? {}) };
  const chainIncomplete = Boolean(input.chainIncomplete);
  const slotSeverity: 'error' | 'warning' = chainIncomplete ? 'warning' : 'error';
  const chainHint = chainIncomplete ? '（父模型未加载，可能由游戏原版提供）' : '';

  if (model.parent && !input.modelExists(model.parent)) {
    const customNamespace = model.parent.includes(':') && !model.parent.startsWith('minecraft:');
    issues.push({
      code: 'model.parent-missing',
      severity: customNamespace ? 'error' : 'warning',
      parent: model.parent,
      message: customNamespace
        ? `父模型不存在：${model.parent}`
        : `父模型不在项目内（可能由游戏原版提供）：${model.parent}`,
    });
  }

  for (const [slot, ref] of Object.entries(model.textures ?? {})) {
    const resolved = resolveFaceTexture(`#${slot}`, textures);
    if (resolved === null) {
      issues.push({
        code: 'model.slot-missing',
        severity: slotSeverity,
        slot,
        message: ref.startsWith('#')
          ? `贴图槽 ${slot} 指向不存在的槽位：${ref}${chainHint}`
          : `贴图槽 ${slot} 引用的贴图不存在：${ref}`,
      });
    } else if (!input.textureExists(resolved)) {
      issues.push({
        code: 'model.texture-missing',
        severity: 'warning',
        slot,
        message: `贴图槽 ${slot} 的贴图不在项目/参考包内（可能由游戏原版提供）：${resolved}`,
      });
    }
  }

  if (textures.particle === undefined) {
    issues.push({
      code: 'model.particle-default',
      severity: 'info',
      message: '当前模型未指定破坏粒子，将使用游戏默认方式。',
    });
  }

  (model.elements ?? []).forEach((element, index) => {
    const values = [...element.from, ...element.to];
    if (values.some((n) => n < MODEL_COORD_MIN || n > MODEL_COORD_MAX)) {
      issues.push({
        code: 'model.element-out-of-bounds',
        severity: 'warning',
        elementIndex: index,
        message: `element #${index + 1} 超出 ${MODEL_COORD_MIN}–${MODEL_COORD_MAX} 方块空间（3×3，中心 ${MODEL_BODY_MIN}–${MODEL_BODY_MAX} 为方块本体）：[${element.from.join(', ')}] → [${element.to.join(', ')}]`,
      });
    }
    if (element.from.some((n, axis) => n > element.to[axis])) {
      issues.push({
        code: 'model.element-inverted',
        severity: 'warning',
        elementIndex: index,
        message: `element #${index + 1} 的 from 大于 to（负尺寸）`,
      });
    }
    if (element.rotation) {
      const { origin, angle } = element.rotation;
      if (!Number.isFinite(angle) || Math.abs(angle) > 45 || Math.abs(angle % 22.5) > 1e-6) {
        issues.push({
          code: 'model.rotation-invalid',
          severity: 'warning',
          elementIndex: index,
          message: `element #${index + 1} 的旋转角度应为 -45–45 之间的 22.5 倍数：${angle}`,
        });
      }
      if (origin.some((n) => n < MODEL_COORD_MIN || n > MODEL_COORD_MAX)) {
        issues.push({
          code: 'model.rotation-origin',
          severity: 'warning',
          elementIndex: index,
          message: `element #${index + 1} 的旋转原点超出 ${MODEL_COORD_MIN}–${MODEL_COORD_MAX}：${origin.join(', ')}`,
        });
      }
    }
    for (const faceName of FACE_NAMES) {
      const face = element.faces[faceName];
      if (!face) continue;
      const resolved = resolveFaceTexture(face.texture, textures);
      if (resolved === null) {
        issues.push({
          code: 'model.slot-missing',
          severity: slotSeverity,
          elementIndex: index,
          face: faceName,
          message: `element #${index + 1} 的 ${FACE_LABELS[faceName]} 面引用的贴图槽无法解析：${face.texture}${chainHint}`,
        });
      } else if (!input.textureExists(resolved)) {
        issues.push({
          code: 'model.texture-missing',
          severity: 'warning',
          elementIndex: index,
          face: faceName,
          message: `element #${index + 1} 的 ${FACE_LABELS[faceName]} 面贴图不在项目/参考包内（可能由游戏原版提供）：${resolved}`,
        });
      }
      if (face.uv) {
        const [u1, v1, u2, v2] = face.uv;
        if ([u1, v1, u2, v2].some((n) => n < 0 || n > 16)) {
          issues.push({
            code: 'model.uv-out-of-bounds',
            severity: 'warning',
            elementIndex: index,
            face: faceName,
            message: `element #${index + 1} 的 ${FACE_LABELS[faceName]} 面 UV 超出 0–16：${face.uv.join(', ')}`,
          });
        } else if (u1 > u2 || v1 > v2) {
          issues.push({
            code: 'model.uv-inverted',
            severity: 'warning',
            elementIndex: index,
            face: faceName,
            message: `element #${index + 1} 的 ${FACE_LABELS[faceName]} 面 UV 顺序反了：${face.uv.join(', ')}`,
          });
        }
      }
    }
  });

  return issues;
}

export interface VariantCondition {
  property: string;
  value: string;
}

/** Parses `facing=north,half=bottom` (empty key = default variant). */
export function parseVariantKey(key: string): VariantCondition[] | null {
  const trimmed = key.trim();
  if (!trimmed) return [];
  const result: VariantCondition[] = [];
  for (const part of trimmed.split(',')) {
    const piece = part.trim();
    const eq = piece.indexOf('=');
    if (eq <= 0 || eq === piece.length - 1) return null;
    const property = piece.slice(0, eq).trim();
    const value = piece.slice(eq + 1).trim();
    if (!property || !value) return null;
    result.push({ property, value });
  }
  return result;
}

export function formatVariantKey(conditions: VariantCondition[]): string {
  return conditions.map((c) => `${c.property}=${c.value}`).join(',');
}

export interface BlockstateVariantLocation {
  variant: BlockstateVariant;
  key?: string;
  arrayIndex?: number;
  multipartIndex?: number;
  applyIndex?: number;
}

/** Flattens variants + multipart applies into one list for tables/validation. */
export function collectBlockstateVariants(blockstate: BlockstateFile): BlockstateVariantLocation[] {
  const result: BlockstateVariantLocation[] = [];
  for (const [key, value] of Object.entries(blockstate.variants ?? {})) {
    if (Array.isArray(value)) {
      value.forEach((variant, i) => result.push({ variant, key, arrayIndex: i }));
    } else {
      result.push({ variant: value, key });
    }
  }
  (blockstate.multipart ?? []).forEach((entry, multipartIndex) => {
    if (Array.isArray(entry.apply)) {
      entry.apply.forEach((variant, applyIndex) =>
        result.push({ variant, multipartIndex, applyIndex }),
      );
    } else {
      result.push({ variant: entry.apply, multipartIndex });
    }
  });
  return result;
}

export interface BlockstateDocIssue extends ModelIssue {
  variantKey?: string;
  arrayIndex?: number;
  multipartIndex?: number;
  applyIndex?: number;
}

/** Validates a blockstate document (model refs, rotations, weights, conditions). */
export function validateBlockstateDoc(
  blockstate: BlockstateFile,
  modelExists: (ref: string) => boolean,
): BlockstateDocIssue[] {
  const issues: BlockstateDocIssue[] = [];
  const checkVariant = (variant: BlockstateVariant, loc: Omit<BlockstateDocIssue, 'code' | 'severity' | 'message'>): void => {
    const where =
      loc.variantKey !== undefined
        ? `变体「${loc.variantKey || '默认'}」`
        : `multipart #${(loc.multipartIndex ?? 0) + 1}`;
    const suffix = loc.arrayIndex !== undefined ? `[${loc.arrayIndex}]` : loc.applyIndex !== undefined ? `[${loc.applyIndex}]` : '';
    if (!variant.model) {
      issues.push({ code: 'blockstate.model-empty', severity: 'error', message: `${where}${suffix} 缺少 model`, ...loc });
    } else if (!modelExists(variant.model)) {
      issues.push({
        code: 'blockstate.model-missing',
        severity: 'error',
        message: `${where}${suffix} 引用的模型不存在：${variant.model}`,
        ...loc,
      });
    }
    if (variant.x !== undefined && ![0, 90, 180, 270].includes(variant.x)) {
      issues.push({
        code: 'blockstate.rotation-invalid',
        severity: 'warning',
        message: `${where}${suffix} 的 x 旋转应为 0/90/180/270：${variant.x}`,
        ...loc,
      });
    }
    if (variant.y !== undefined && ![0, 90, 180, 270].includes(variant.y)) {
      issues.push({
        code: 'blockstate.rotation-invalid',
        severity: 'warning',
        message: `${where}${suffix} 的 y 旋转应为 0/90/180/270：${variant.y}`,
        ...loc,
      });
    }
    if (variant.weight !== undefined && variant.weight <= 0) {
      issues.push({
        code: 'blockstate.weight-invalid',
        severity: 'warning',
        message: `${where}${suffix} 的 weight 应大于 0：${variant.weight}`,
        ...loc,
      });
    }
  };

  for (const [key, value] of Object.entries(blockstate.variants ?? {})) {
    if (parseVariantKey(key) === null) {
      issues.push({
        code: 'blockstate.variant-key',
        severity: 'warning',
        variantKey: key,
        message: `变体条件格式可疑（应为 prop=value[,prop=value]）：${key}`,
      });
    }
    if (Array.isArray(value)) {
      if (value.length === 0) {
        issues.push({
          code: 'blockstate.variant-empty',
          severity: 'warning',
          variantKey: key,
          message: `变体「${key || '默认'}」没有任何模型`,
        });
      }
      value.forEach((variant, index) => checkVariant(variant, { variantKey: key, arrayIndex: index }));
    } else {
      checkVariant(value, { variantKey: key });
    }
  }

  (blockstate.multipart ?? []).forEach((entry, multipartIndex) => {
    for (const [property, value] of Object.entries(entry.when ?? {})) {
      if (typeof value === 'string' && !value.trim()) {
        issues.push({
          code: 'blockstate.when-empty',
          severity: 'warning',
          multipartIndex,
          message: `multipart #${multipartIndex + 1} 的条件 ${property} 值为空`,
        });
      }
      if (Array.isArray(value) && value.length === 0) {
        issues.push({
          code: 'blockstate.when-empty',
          severity: 'warning',
          multipartIndex,
          message: `multipart #${multipartIndex + 1} 的条件 ${property} 值为空数组`,
        });
      }
    }
    const applies = Array.isArray(entry.apply) ? entry.apply : [entry.apply];
    if (applies.length === 0) {
      issues.push({
        code: 'blockstate.apply-empty',
        severity: 'warning',
        multipartIndex,
        message: `multipart #${multipartIndex + 1} 没有 apply 模型`,
      });
    }
    applies.forEach((variant, applyIndex) =>
      checkVariant(variant, Array.isArray(entry.apply) ? { multipartIndex, applyIndex } : { multipartIndex }),
    );
  });

  return issues;
}
