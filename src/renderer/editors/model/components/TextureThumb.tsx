import { modelTexturePath } from '../textureToModelPaths';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { useModelSession } from '../session';

/** Model file the texture editor should return to when the 模型 tab is clicked. */
function modelReturnTarget(): string | null {
  const candidates = [useModelSession.getState().path, useProjectStore.getState().activePath];
  for (const candidate of candidates) {
    if (candidate && /\/(?:models|blockstates)\/.+\.json$/i.test(candidate.replace(/\\/g, '/'))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Opens a texture reference in the texture editor panel when it resolves.
 *
 * The model path is remembered so clicking the 「模型」 workspace tab returns to
 * the model and refreshes its texture previews (round 2 requirement M1).
 */
export function openTextureInEditor(ref: string): boolean {
  const path = modelTexturePath(ref);
  if (!path) return false;
  const info = useProjectStore.getState().info;
  if (!info?.files.some((file) => file.path === path)) {
    useUiStore.getState().notify('warning', '贴图不在项目内', '请先从原版包复制贴图');
    return false;
  }
  const returnPath = modelReturnTarget();
  if (returnPath) useUiStore.getState().setModelReturnTarget({ projectPath: info.filePath, modelPath: returnPath, texturePath: path });
  useProjectStore.getState().setActivePath(path);
  useUiStore.getState().requestPanel('texture');
  return true;
}
