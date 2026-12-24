import { useModelSession } from '../editors/model/session';
import { useBrushEditorStore } from '../editors/texture/state/brushEditorStore';
import { useTextureEditorStore } from '../editors/texture/state/editorStore';
import { hasDraft } from '../editors/texture/state/loadSave';
import { useProjectStore } from '../store/projectStore';

export function projectTransitionBlocker(): string | null {
  const project = useProjectStore.getState();
  if (project.loading || project.scanning) return '请等待项目加载完成。';
  if (!project.info) return null;
  const model = useModelSession.getState();
  if (model.saving || document.querySelector('[data-ui-writing="true"]')) return '请等待当前文件保存完成。';
  if (model.dirty || useTextureEditorStore.getState().doc?.dirty || useBrushEditorStore.getState().dirty ||
      document.querySelector('.lh-doc-badge.is-dirty, [data-ui-unsaved="true"]') ||
      project.info.files.some(f => hasDraft(f.path))) return '还有未保存的编辑，请先保存或撤销修改。';
  return null;
}
