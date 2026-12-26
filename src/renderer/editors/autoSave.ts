// 切换工作区编辑器前，自动保存上一个编辑器里尚未写盘的修改。
//
// 保存失败只由各编辑器的保存函数 toast 提示，不阻断标签切换；JSON / 文本视图由 useFileDocument 在卸载时保存。

import type { WorkspaceEditor } from '../store/uiStore'
import { useModelSession } from './model/session'
import { useTextureEditorStore } from './texture/state/editorStore'
import { saveTexture } from './texture/state/loadSave'
import { isMapEditor } from './materialMaps/maps'

/** 上一个编辑器是否有需要自动保存的修改。 */
export function shouldSaveBeforeSwitch(prev: WorkspaceEditor | null): boolean {
  if (!prev) return false
  if (prev === 'model') {
    const session = useModelSession.getState()
    return !session.textureDraft && session.dirty && !session.saving
  }
  if (prev === 'texture' || prev === 'animation' || prev === 'preview' || isMapEditor(prev)) {
    return useTextureEditorStore.getState().doc?.dirty === true
  }
  return false
}

/**
 * 保存上一个编辑器的修改。失败时保存函数自己会 toast，这里只等待结果，
 * 不阻塞调用方，也不改动当前激活编辑器。
 */
export async function saveBeforeSwitch(prev: WorkspaceEditor | null): Promise<void> {
  if (!shouldSaveBeforeSwitch(prev)) return
  if (prev === 'model') {
    await useModelSession.getState().save()
    return
  }
  if (prev === 'texture' || prev === 'animation' || prev === 'preview') {
    await saveTexture()
  }
}
