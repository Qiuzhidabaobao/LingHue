// Queue previous/next navigation shared by the texture toolbar, the model tool
// rail and the JSON (blockstate) header.
//
// Before moving, the currently edited document is written with its existing
// save mechanism. A failed save cancels the navigation: silently switching
// files would drop pixel/model edits.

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
  if (editor === 'texture' || editor === 'animation') {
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
    ui.notify('info', '还没有绘制队列', '在绘制队列面板中选择范围并生成');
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
      ui.notify('warning', '已取消翻页', '当前文件保存失败，请先处理保存错误后再翻页');
      return;
    }
  }

  const latest = useQueueStore.getState();
  if (direction === 'prev') latest.prev();
  else if (direction === 'skip') latest.skip();
  else latest.next();
}
