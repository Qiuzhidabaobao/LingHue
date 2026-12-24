import { mappedFaces, type MappingEdit } from '@shared/model/faceUv';
import { faceUvOrDefault, type FaceName, type ModelElement } from '@shared/model/modelFormat';

export type SyncField = 'texture' | 'uv' | 'both';

/** A texture edit must not accidentally replace six different UV layouts. */
export function patchSelectedFaces(element: ModelElement, names: readonly FaceName[], edit: MappingEdit) {
  let result: ModelElement['faces'] | null = null;
  for (const name of new Set(names)) {
    const update = mappedFaces(element, [name], edit);
    if (!update) continue;
    result ??= { ...element.faces };
    result[name] = update[name];
  }
  return result;
}

export function primaryMapping(element: ModelElement, name: FaceName, field: SyncField): MappingEdit {
  const source = element.faces[name];
  if (!source) return {};
  return {
    ...(field !== 'uv' ? { texture: source.texture } : {}),
    ...(field !== 'texture' ? { uv: faceUvOrDefault(source, name, element), rotation: source.rotation ?? 0 } : {}),
  };
}
