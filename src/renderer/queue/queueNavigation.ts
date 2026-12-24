// Queue previous/next navigation shared by the texture toolbar, the model tool
// rail and the JSON (blockstate) header.
//
// Before moving, the currently edited document is written with its existing
// save mechanism. A failed save cancels the navigation: silently switching
// files would drop pixel/model edits.

import type { ProgressState } from '@shared/types';
import { errorMessage } from '../api';
import { useProjectStore } from '../store/projectStore';
import { saveTexture } from '../editors/texture/state/loadSave';
import { useTextureEditorStore } from '../editors/texture/state/editorStore';
import { useModelSession } from '../editors/model/session';
import { useUiStore } from '../store/uiStore';
import { useQueueStore } from '../store/queueStore';

export type QueueDirection = 'next' | 'prev' | 'skip';

export interface QueueNavigationOptions {
  /** Set to false when the caller already saved (e.g. the JSON form header). */
  saveCurrent?: boolean;
}

/**
 * Saves whatever the active editor holds, using the editor's own save path.
 * Returns false when a save was attempted and failed.
 */
export async function saveActiveEditor(): Promise<boolean> {
  const editor = useUiStore.getState().activeEditor;
  if (editor === 'model') {
    const session = useModelSession.getState();
    if (session.dirty && session.path) return session.save();
    return true;
  }
  if (editor === 'texture' || editor === 'animation' || editor === 'preview') {
    const doc = useTextureEditorStore.getState().doc;
    if (doc?.dirty) return saveTexture();
    return true;
  }
  return true;
}

/** Saves the active editor (when needed) and steps through the persisted queue. */
export async function navigateQueue(
  direction: QueueDirection,
  options: QueueNavigationOptions = {},
): Promise<void> {
  const ui = useUiStore.getState();
  const store = useQueueStore.getState();
  if (store.queue.length === 0) {
    ui.notify('info', '请先生成绘制队列');
    return;
  }
  if (direction === 'prev' && store.index <= 0) {
    ui.notify('info', '已经是队列第一项');
    return;
  }
  if (direction !== 'prev' && store.index + 1 >= store.queue.length) {
    ui.notify('info', '队列已到末尾');
    return;
  }

  if (options.saveCurrent !== false) {
    const saved = await saveActiveEditor();
    if (!saved) {
      ui.notify('warning', '保存失败，已取消翻页');
      return;
    }
  }

  const latest = useQueueStore.getState();
  if (direction === 'prev') latest.prev();
  else if (direction === 'skip') latest.skip();
  else latest.next();
}

export async function completeQueueItemAndOpenNext(
  current: string, status: Exclude<ProgressState, 'todo'>, saveCurrent = saveActiveEditor,
): Promise<void> {
  const project = useProjectStore.getState();
  const projectPath = project.info?.filePath;
  const activePath = project.activePath;
  const ui = useUiStore.getState();
  if (!projectPath || !useQueueStore.getState().queue.includes(current)) return;
  try {
    const editor = useUiStore.getState().activeEditor;
    const saved = editor === 'queue' && useTextureEditorStore.getState().doc?.path === current
      && useTextureEditorStore.getState().doc?.dirty ? await saveTexture() : await saveCurrent();
    if (!saved) {
      ui.notify('warning', '已取消切换', '当前文件保存失败');
      return;
    }
    const stillCurrent = (): boolean => {
      const now = useProjectStore.getState();
      return now.info?.filePath === projectPath && now.activePath === activePath
        && useUiStore.getState().activeEditor === editor;
    };
    if (!stillCurrent()) return;
    if (status === 'finished' && !useProjectStore.getState().info?.files.some(f => f.path === current)) {
      ui.notify('warning', '请先将文件复制到项目或选择沿用原版');
      return;
    }
    await useProjectStore.getState().setProgress(current, status);
    if (!stillCurrent()) return;
    const queue = useQueueStore.getState();
    const index = queue.queue.indexOf(current);
    if (index >= 0 && index + 1 < queue.queue.length) queue.open(index + 1);
    else ui.notify('success', '已记录队列状态', '当前已是队列最后一项');
  } catch (error) {
    ui.notify('error', '更新绘制队列失败', errorMessage(error));
  }
}
