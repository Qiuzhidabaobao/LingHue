import { javaAsset } from '@shared/resourceTools';
import { builtinPreviewModel, collectBlockstateVariants, flattenModelChain, modelPathFromRef, resolveFaceTexture, textureRefToPath, type BlockstateFile, type BlockstateVariant, type FlatModel, type JavaModel } from '@shared/model/modelFormat';

export interface PreviewModelPart {
  path: string;
  model: FlatModel;
  x: number;
  y: number;
  offset?: [number, number, number];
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
      const parent = models.get(parentPath) ?? builtinPreviewModel(ref);
      if (!parent) break;
      chain.push(parent);
      ref = parent.parent;
    }
    const flat = flattenModelChain(chain);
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

export function findPreviewModels(
  index: { models: Map<string, FlatModel>; states: Map<string, BlockstateFile> },
  texturePath: string,
): PreviewModelChoice[] {
  const target = javaAsset(texturePath)?.inner;
  if (!target) return [];
  const matching = new Set<string>();
  for (const [path, model] of index.models) {
    if (displaysTexture(model, target)) matching.add(path);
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
      parts.push({ path, model, x: variant.x ?? 0, y: variant.y ?? 0, offset: variant.offset });
    }
    if (!paths.some((path) => matching.has(path))) return;
    const signature = variants.map((variant) => [modelPathFromRef(variant.model), variant.x ?? 0, variant.y ?? 0, variant.offset?.join(',') ?? '0,0,0'].join(':')).join('|');
    if (seen.has(signature)) return;
    seen.add(signature);
    paths.forEach((path) => foundInState.add(path));
    choices.push({ id, label, parts });
  };

  const textureId = javaAsset(target)?.id.replace(/:block[s]?\//, ':');
  const states = [...index.states].sort(([a], [b]) =>
    Number(javaAsset(b)?.id === textureId) - Number(javaAsset(a)?.id === textureId) || a.localeCompare(b));
  for (const [path, state] of states) {
    const stateId = javaAsset(path)?.id ?? path;
    const multipart = state.multipart ?? [];
    const applies = multipart.map((entry) => Array.isArray(entry.apply) ? entry.apply[0] : entry.apply);
    const variants = Object.entries(state.variants ?? {}).map(([key, value]) => ({
      key, props: stateProperties(key), values: Array.isArray(value) ? value : [value],
    }));
    for (const location of collectBlockstateVariants(state)) {
      const { variant, key, arrayIndex, multipartIndex, applyIndex } = location;
      const modelLabel = variant.model;
      if (multipartIndex !== undefined) {
        const entry = multipart[multipartIndex];
        const values = Object.fromEntries(Object.entries(entry.when ?? {}).map(([name, raw]) =>
          [name, (Array.isArray(raw) ? raw[0] ?? '' : raw).split('|')[0]]));
        const parts = multipart.flatMap((other, index) => {
          if (index === multipartIndex) return [variant];
          const matches = Object.entries(other.when ?? {}).every(([name, raw]) =>
            (Array.isArray(raw) ? raw : raw.split('|')).includes(values[name]));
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
    if (foundInState.has(path)) continue;
    const model = index.models.get(path)!;
    choices.push({ id: path, label: javaAsset(path)?.id ?? path, parts: [{ path, model, x: 0, y: 0 }] });
  }
  const isAssembly = (choice: PreviewModelChoice): boolean => choice.parts.some((part) => Boolean(part.offset));
  return choices.sort((a, b) => Number(isAssembly(b)) - Number(isAssembly(a)));
}
