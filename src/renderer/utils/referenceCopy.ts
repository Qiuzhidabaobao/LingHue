// Copy vanilla/reference files into the project, with an overwrite confirmation
// and an optional "open the copied file in its editor" follow-up.

import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { openEditorForPath } from './openFile';

export interface CopyReferenceOptions {
  /** Switch to the project copy and open its editor after a successful copy. */
  open?: boolean;
}

export async function copyReferenceFiles(
  paths: string[],
  options: CopyReferenceOptions = {},
): Promise<boolean> {
  const store = useProjectStore.getState();
  const notify = useUiStore.getState().notify;
  if (paths.length === 0) return false;

  let result = await store.copyReference(paths, { overwrite: false });
  if (!result) return false;

  if (result.skipped.length > 0) {
    const preview = result.skipped.slice(0, 6).join('\n');
    const more = result.skipped.length > 6 ? `\n… 共 ${result.skipped.length} 个` : '';
    const overwrite = window.confirm(
      `项目里已有 ${result.skipped.length} 个同名文件：\n${preview}${more}\n\n是否覆盖？`,
    );
    if (overwrite) {
      result = await store.copyReference(paths, { overwrite: true });
      if (!result) return false;
    } else if (result.copied.length === 0) {
      return false;
    }
  }

  if (result.copied.length === 0) {
    notify('info', '没有复制任何文件', '同名文件已存在');
    return false;
  }

  const summary =
    result.overwritten.length > 0
      ? `${result.copied.length} 个文件（覆盖 ${result.overwritten.length} 个）`
      : `${result.copied.length} 个文件`;
  notify('success', '已复制到项目', summary);

  if (options.open && paths.length === 1) {
    const target = paths[0];
    if (result.copied.includes(target)) {
      store.setActivePath(target, 'project');
      useUiStore.getState().setFileView('project');
      openEditorForPath(target);
    }
  }
  return true;
}
