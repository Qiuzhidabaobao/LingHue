import { useModelSession } from '../editors/model/session';
import { useTextureEditorStore } from '../editors/texture/state/editorStore';
import { hasDraft } from '../editors/texture/state/loadSave';

export function ensureResourceEditsHaveNoDrafts(paths: Iterable<string>): void {
  const texture = useTextureEditorStore.getState().doc;
  const model = useModelSession.getState();
  for (const path of paths) {
    if ((texture?.path === path && texture.dirty) || (model.path === path && (model.dirty || model.saving)) || hasDraft(path)) {
      throw new Error('请先保存或放弃此文件未保存的修改：' + path);
    }
  }
}
