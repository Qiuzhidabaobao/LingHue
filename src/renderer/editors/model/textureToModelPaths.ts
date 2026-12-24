import { textureRefToPath } from '@shared/model/modelFormat';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { resolveModelAsset } from './textureToModel';

/** Resolve all components of the same model using the same overlay precedence. */
export function modelAssetPath(canonical: string): string {
  const { info, activePath } = useProjectStore.getState();
  if (!info?.packMeta?.overlays?.entries?.length) return canonical;
  const pair = useUiStore.getState().modelReturnTarget;
  const texture = pair?.projectPath === info.filePath && pair.modelPath === activePath ? pair.texturePath : undefined;
  return resolveModelAsset(info, canonical, activePath, texture);
}

export function modelTexturePath(ref: string): string | null {
  const path = textureRefToPath(ref);
  return path && modelAssetPath(path);
}
