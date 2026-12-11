import { useProjectStore } from '../../../store/projectStore';
import { useTextureEditorStore } from '../state/editorStore';

export function useCurrentTexturePalette() {
  const root = useProjectStore((state) => state.info?.filePath);
  const path = useProjectStore((state) => state.activeSource === 'project' ? state.activePath : null);
  const canExtract = useTextureEditorStore((state) => Boolean(root && path && state.doc?.path === path));
  const key = root && path ? JSON.stringify([root, path]) : '';
  const colors = useTextureEditorStore((state) => state.extractedPalettes.get(key));
  return { canExtract, colors };
}
