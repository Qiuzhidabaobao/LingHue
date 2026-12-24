import { modelNameFromPath } from '@shared/model/modelFormat';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useModelSession } from './session';

type Binding = NonNullable<ReturnType<typeof useUiStore.getState>['modelReturnTarget']>;

/** A temporary model and its source texture can be visited freely. Other
 *  file-tree destinations would sever the return link, so resolve edits first. */
export function canOpenTreePath(path: string, source: 'project' | 'reference'): boolean {
  const session = useModelSession.getState();
  const draft = session.textureDraft;
  if (!draft || useProjectStore.getState().info?.filePath !== draft.projectPath) return true;
  if (source === 'project' && (path === draft.texturePath || path === session.path)) return true;
  if (session.saving) {
    useUiStore.getState().notify('info', '正在创建模型，请稍候');
    return false;
  }
  if (session.dirty && !window.confirm('临时模型有未保存的修改，放弃后切换文件？\n' +
    draft.label + '\n取消可继续编辑，或点击「创建模型」保存。')) return false;
  session.reset();
  return true;
}

/** Cancel a generated model without touching a file that may have appeared since it was opened. */
export function discardTextureModel(): boolean {
  const session = useModelSession.getState();
  const draft = session.textureDraft;
  const project = useProjectStore.getState();
  const ui = useUiStore.getState();
  if (!draft || session.saving || session.loading || project.info?.filePath !== draft.projectPath ||
      project.activePath !== session.path || ui.activeEditor !== 'model') return false;
  const sourceExists = project.info.files.some(file => file.path === draft.texturePath);
  if ((!sourceExists || session.dirty) && !window.confirm(
    (sourceExists ? '放弃对临时模型的修改并返回贴图？' : '原贴图已移除，仍要放弃临时模型并返回文件列表？') +
    '\n' + draft.texturePath + '\n项目文件不会被修改。')) return false;
  session.reset();
  ui.setModelReturnTarget(null);
  if (!sourceExists) ui.setTextureReturnView(null);
  project.setActivePath(sourceExists ? draft.texturePath : null, 'project');
  ui.openEditor('texture');
  return true;
}

/** The active-path setter drops unrelated texture/model pairs. Move both ends of
 *  the return link first, retaining the original texture viewport and selection. */
export async function switchBoundModel(binding: Binding, nextPath: string): Promise<boolean> {
  if (binding.modelPath === nextPath || !modelNameFromPath(nextPath)) return false;
  const current = () => {
    const project = useProjectStore.getState();
    const ui = useUiStore.getState();
    const session = useModelSession.getState();
    return ui.activeEditor === 'model' && ui.modelReturnTarget === binding &&
      project.activeSource === 'project' && project.activePath === binding.modelPath &&
      project.info?.filePath === binding.projectPath && project.info.files.some(file => file.path === nextPath) &&
      session.path === binding.modelPath && !session.loading && !session.saving;
  };
  if (!current()) return false;
  const session = useModelSession.getState();
  if (session.dirty && !(await session.save())) return false;
  if (!current() || useModelSession.getState().dirty) return false;
  const view = useUiStore.getState().textureReturnView;
  const linked = view?.projectPath === binding.projectPath && view.texturePath === binding.texturePath &&
    view.modelPath === binding.modelPath;
  useUiStore.setState({
    modelReturnTarget: { ...binding, modelPath: nextPath },
    textureReturnView: linked ? { ...view, modelPath: nextPath } : null,
  });
  useProjectStore.getState().setActivePath(nextPath, 'project');
  return true;
}
