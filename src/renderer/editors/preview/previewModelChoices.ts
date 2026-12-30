import { shapeParent, approximateShape } from './sceneShapes';
import { javaAsset } from '@shared/resourceTools';
import { builtinPreviewModel, collectBlockstateVariants, flattenModelChain, modelPathFromRef, resolveFaceTexture, textureRefToPath, type BlockstateCondition, type BlockstateFile, type BlockstateVariant, type FlatModel, type JavaModel } from '@shared/model/modelFormat';

export interface PreviewModelPart {
  path: string;
  model: FlatModel;
  x: number;
  y: number;
  offset?: [number, number, number];
  uvlock?: boolean;
}

export interface PreviewModelChoice {
  id: string;
  label: string;
  parts: PreviewModelPart[];
}

export function flattenPreviewModels(models: Map<string, JavaModel>): Map<string, FlatModel> {
  const resolved = new Map<string, FlatModel>();
  for (const [file, model] of models) {
    const chain = [model];
    const seen = new Set([file]);
    let ref = model.parent;
    while (ref && chain.length < 32) {
      const parentPath = modelPathFromRef(ref);
      if (seen.has(parentPath)) break;
      seen.add(parentPath);
      const parent = models.get(parentPath) ?? builtinPreviewModel(ref) ?? shapeParent(ref);
      if (!parent) break;
      chain.push(parent);
      ref = parent.parent;
    }
    const flat = flattenModelChain(chain);
    // Incomplete user packs sometimes omit custom parents that supply the shape. Recover only
    // unambiguous non-cubes with a real texture, never empty templates or particle-only aliases.
    if (!flat.elements.length && ref && !chain.some(part=>part.elements)) {
      const name = file.split('/').pop()!.replace(/\.json$/,'');
      const slot = ['texture','all','side','cross','pane','top','bottom', ...Object.keys(flat.textures)]
        .find(key=>key!=='particle' && !!resolveFaceTexture('#'+key,flat.textures));
      if (slot && /trap_?door|stairs?|slab|fence|button|pressure_plate|carpet|pane/.test(name)) {
        flat.elements = approximateShape(name);
        for (const element of flat.elements) for (const face of Object.values(element.faces)) {
          if (face) face.texture='#'+slot;
        }
      }
    }
    if (flat.elements.length) resolved.set(file, flat);
  }
  return resolved;
}

type PlacedVariant = BlockstateVariant & Pick<PreviewModelPart, 'offset'>;

function stateProperties(key: string): Record<string, string> {
  return Object.fromEntries(key.split(',').flatMap((property) => {
    const [name, value] = property.split('=').map((item) => item.trim());
    return name && value ? [[name, value]] : [];
  }));
}

const BED_HEAD_OFFSET: Record<string, NonNullable<PreviewModelPart['offset']>> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0],
};

function displaysTexture(model: FlatModel, path: string): boolean {
  return model.elements.some((element) => Object.values(element.faces).some((face) => {
    const ref = face && resolveFaceTexture(face.texture, model.textures);
    return ref && textureRefToPath(ref) === path;
  }));
}

export interface EditablePreviewModel {
  path: string;
  label: string;
}

export function listEditablePreviewModels(
  choices: readonly PreviewModelChoice[],
  projectPaths: ReadonlyMap<string, string>,
  texturePath: string,
  preferredId?: string,
): EditablePreviewModel[] {
  const preferred = choices.find((choice) => choice.id === preferredId);
  const ordered = preferred ? [preferred, ...choices.filter((choice) => choice !== preferred)] : choices;
  const results = new Map<string, EditablePreviewModel>();
  for (const choice of ordered) {
    for (const part of choice.parts) {
      const path = projectPaths.get(part.path);
      if (!path || results.has(path) || !displaysTexture(part.model, texturePath)) continue;
      const half = choice.parts.some((item) => item.offset?.[1] === 1)
        ? (part.offset?.[1] === 1 ? '上半部' : '下半部')
        : undefined;
      results.set(path, { path, label: half ? choice.label + ' · ' + half : choice.label });
    }
  }
  return [...results.values()];
}

export function findEditablePreviewModel(
  choices: readonly PreviewModelChoice[],
  projectPaths: ReadonlyMap<string, string>,
  texturePath: string,
): string | undefined {
  return listEditablePreviewModels(choices, projectPaths, texturePath)[0]?.path;
}

type PreviewIndex = { models: Map<string, FlatModel>; states: Map<string, BlockstateFile> };
export interface PreviewAssetIndex extends PreviewIndex {
  paths: Map<string, string>;
  /** Canonical texture paths in the effective project and reference pack. */
  assets?: Set<string>;
}
type Relations = { modelsByTexture: Map<string, Set<string>>; statesByModel: Map<string, Set<string>> };
const relationCache = new WeakMap<PreviewIndex, Relations>();

/** Asset indexes are immutable snapshots. Walk all model faces and states only once per snapshot. */
function relations(index: PreviewIndex): Relations {
  const cached = relationCache.get(index);
  if (cached) return cached;
  const modelsByTexture = new Map<string, Set<string>>();
  const statesByModel = new Map<string, Set<string>>();
  function add(dest: Map<string, Set<string>>, key: string, value: string) {
    if (!dest.has(key)) dest.set(key, new Set());
    dest.get(key)!.add(value);
  }
  for (const [path, model] of index.models) {
    for (const element of model.elements) for (const face of Object.values(element.faces)) {
      const ref = face && resolveFaceTexture(face.texture, model.textures);
      const texture = ref && textureRefToPath(ref);
      if (texture) add(modelsByTexture, texture, path);
    }
  }
  for (const [path, state] of index.states) {
    for (const { variant } of collectBlockstateVariants(state)) {
      add(statesByModel, modelPathFromRef(variant.model), path);
    }
  }
  const result = { modelsByTexture, statesByModel };
  relationCache.set(index, result);
  return result;
}

// Preserve nested logical predicates. Treating them as empty conditions
// attaches mutually exclusive parts (notably wires, walls and panes).
export function matchesState(condition: BlockstateCondition = {}, values: Record<string,string>): boolean {
  return Object.entries(condition).every(([key,raw]) => {
    if (Array.isArray(raw) && (key === 'OR' || key === 'AND')) {
      const test = (v: string | BlockstateCondition) => typeof v === 'object' && matchesState(v,values);
      return key === 'OR' ? raw.some(test) : raw.every(test);
    }
    if (!Object.hasOwn(values,key)) return false;
    const rule = Array.isArray(raw) ? raw.join('|') : raw;
    const negative = rule.startsWith('!');
    return rule.replace(/^!/, '').split('|').includes(values[key]) !== negative;
  });
}

function sampleState(condition: BlockstateCondition = {}, values: Record<string,string> = Object.create(null)) {
  for (const [key,raw] of Object.entries(condition)) {
    if (Array.isArray(raw) && (key === 'OR' || key === 'AND')) {
      for (const child of raw) {
        if (typeof child === 'object') sampleState(child,values);
        if (key === 'OR') break;
      }
    } else {
      const value = String(Array.isArray(raw) ? raw[0] : raw).split('|')[0];
      values[key] = value.startsWith('!') ? (value === '!true' ? 'false' : 'true') : value;
    }
  }
  return values;
}

function variantPreference(id: string): number {
  // Pick an upright, closed, straight block by default, regardless of JSON insertion order.
  const props = stateProperties(id.split(':')[1] ?? '');
  const defaults: Record<string, string> = {
    open: 'false', powered: 'false', axis: 'y', type: 'bottom', half: 'bottom', shape: 'straight',
    facing: 'north', waterlogged: 'false', snowy: 'false', lit: 'false',
  };
  return Object.entries(props).reduce((score, [key, value]) =>
    score + (defaults[key] === value ? (key === 'facing' ? 1 : 2) : 0), 0);
}

export function findPreviewModels(
  index: PreviewIndex,
  texturePath: string,
  /** Resolve exactly this block, even if it uses a differently named texture. */
  blockStatePath?: string,
): PreviewModelChoice[] {
  const target = javaAsset(texturePath)?.inner;
  if (!target && !blockStatePath) return [];
  const statePaths = new Set<string>();
  let matching: ReadonlySet<string>;
  if (blockStatePath) {
    const state = index.states.get(blockStatePath);
    if (!state) return [];
    statePaths.add(blockStatePath);
    matching = new Set(collectBlockstateVariants(state).map(({variant}) => modelPathFromRef(variant.model)));
  } else {
    const { modelsByTexture, statesByModel } = relations(index);
    matching = modelsByTexture.get(target!) ?? new Set();
    for (const model of matching) for (const path of statesByModel.get(model) ?? []) statePaths.add(path);
  }

  const choices: PreviewModelChoice[] = [];
  const foundInState = new Set<string>();
  const seen = new Set<string>();
  const addState = (id: string, label: string, variants: PlacedVariant[]): void => {
    const parts: PreviewModelPart[] = [];
    const paths: string[] = [];
    for (const variant of variants) {
      const path = modelPathFromRef(variant.model);
      const model = index.models.get(path);
      if (!model) continue;
      paths.push(path);
      parts.push({ path, model, x: variant.x ?? 0, y: variant.y ?? 0, offset: variant.offset, uvlock: variant.uvlock });
    }
    if (!paths.some((path) => matching.has(path))) return;
    const signature = variants.map((variant) => [modelPathFromRef(variant.model), variant.x ?? 0, variant.y ?? 0, variant.uvlock ?? false, variant.offset?.join(',') ?? '0,0,0'].join(':')).join('|');
    if (seen.has(signature)) return;
    seen.add(signature);
    paths.forEach((path) => foundInState.add(path));
    choices.push({ id, label, parts });
  };

  const textureId = target && javaAsset(target)?.id.replace(/:block[s]?\//, ':');
  const states = [...statePaths].sort((a, b) =>
    Number(javaAsset(b)?.id === textureId) - Number(javaAsset(a)?.id === textureId) || a.localeCompare(b));
  for (const path of states) {
    const state = index.states.get(path)!;
    const stateId = javaAsset(path)?.id ?? path;
    const multipart = state.multipart ?? [];
    const applies = multipart.map((entry) => Array.isArray(entry.apply)
      ? [...entry.apply].sort((a,b)=>(b.weight ?? 1)-(a.weight ?? 1))[0] : entry.apply);
    const variants = Object.entries(state.variants ?? {}).map(([key, value]) => ({
      key, props: stateProperties(key), values: Array.isArray(value) ? value : [value],
    }));
    const locations = collectBlockstateVariants(state);
    // Keep the original index in each choice ID, but prefer the common
    // variant within an array when the pack supplies explicit weights.
    const order = new Map<string, number>();
    const bucket = (loc: typeof locations[number]) => loc.key ?? '#' + loc.multipartIndex;
    for (const loc of locations) if (!order.has(bucket(loc))) order.set(bucket(loc),order.size);
    locations.sort((a,b)=>order.get(bucket(a))! - order.get(bucket(b))! || (b.variant.weight ?? 1) - (a.variant.weight ?? 1));
    for (const location of locations) {
      const { variant, key, arrayIndex, multipartIndex, applyIndex } = location;
      const modelLabel = variant.model;
      if (multipartIndex !== undefined) {
        const entry = multipart[multipartIndex];
        const values = sampleState(entry.when);
        const parts = multipart.flatMap((other, index) => {
          if (index === multipartIndex) return [variant];
          const matches = matchesState(other.when,values);
          return matches && applies[index] ? [applies[index]] : [];
        });
        addState(path + ':' + multipartIndex + ':' + (applyIndex ?? 0), stateId + ' · ' + modelLabel, parts);
        continue;
      }

      const props = stateProperties(key ?? '');
      const { half, part, facing } = props;
      const vertical = half === 'upper' || half === 'lower';
      const bedOffset = (part === 'head' || part === 'foot') ? BED_HEAD_OFFSET[facing] : undefined;
      const axis = vertical ? 'half' : bedOffset ? 'part' : null;
      if (axis) {
        const isFirst = vertical ? half === 'lower' : part === 'foot';
        const wanted = vertical ? (isFirst ? 'upper' : 'lower') : (isFirst ? 'head' : 'foot');
        const shared = Object.keys(props).filter((name) => name !== axis);
        const partner = variants.find(({ props: other }) => other[axis] === wanted
          && Object.keys(other).length === Object.keys(props).length
          && shared.every((name) => other[name] === props[name]));
        const counterpart = partner?.values[arrayIndex ?? 0] ?? partner?.values[0];
        if (counterpart && index.models.has(modelPathFromRef(variant.model))
          && index.models.has(modelPathFromRef(counterpart.model))) {
          const first = isFirst ? variant : counterpart;
          const second = isFirst ? counterpart : variant;
          const placement: PreviewModelPart['offset'] = vertical ? [0, 1, 0] : bedOffset;
          const label = [stateId, shared.map((name) => name + '=' + props[name]).join(','), first.model + ' + ' + second.model]
            .filter(Boolean).join(' · ');
          addState(path + ':' + key + ':' + (arrayIndex ?? 0), label, [first, { ...second, offset: placement }]);
          continue;
        }
      }

      addState(path + ':' + key + ':' + (arrayIndex ?? 0), [stateId, key, modelLabel].filter(Boolean).join(' · '), [variant]);
    }
  }

  for (const path of [...matching].sort()) {
    if (blockStatePath || foundInState.has(path)) continue;
    const model = index.models.get(path)!;
    choices.push({ id: path, label: javaAsset(path)?.id ?? path, parts: [{ path, model, x: 0, y: 0 }] });
  }
  const isAssembly = (choice: PreviewModelChoice): boolean => choice.parts.some((part) => Boolean(part.offset));
  const isItem = !!target && /\/textures\/items?\//.test(target);
  const family = textureId?.replace(/_(bottom|top|lower|upper|end|front|back|side|overlay)$/,'');
  const rank = (choice: PreviewModelChoice): number => {
    const file = choice.id.split(':')[0];
    const id = javaAsset(file)?.id.replace(/:blocks?\//, ':');
    const rightKind = isItem === /\/models\/items?\//.test(file);
    const sameNamespace = !!textureId && id?.split(':')[0]===textureId.split(':')[0];
    return (rightKind ? 300 : 0) + (id===textureId ? 160 : id===family ? 100 : 0)
      + (sameNamespace ? 40 : 0) + (isAssembly(choice) ? 50 : 0)
      + (choice.id.includes('/blockstates/') ? 20 : 0) + variantPreference(choice.id);
  };
  const scores = new Map(choices.map(choice => [choice, rank(choice)]));
  return choices.sort((a, b) => scores.get(b)! - scores.get(a)!);
}
