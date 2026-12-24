import { useEffect } from 'react';
import { saveActiveEditor } from '../queue/queueNavigation';
import { flushDrawQueue } from '../store/queueStore';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { useTextureEditorStore } from '../editors/texture/state/editorStore';
import { useModelSession } from '../editors/model/session';
import { projectTransitionBlocker } from './projectTransition';

type DocumentSave = () => Promise<boolean>;
let documentSave: DocumentSave | null = null;

/** Text and JSON views keep their edits local until explicitly saved. */
export function useDocumentSave(handler: DocumentSave) {
  useEffect(() => {
    documentSave = handler;
    return () => { if (documentSave === handler) documentSave = null; };
  }, [handler]);
}

export async function flushCurrentDocument(): Promise<boolean> {
  const { info, activePath } = useProjectStore.getState();
  if (!info) return false;
  const editor = useUiStore.getState().activeEditor;
  const saved = (editor === 'text' || editor === 'json') && documentSave
    ? await documentSave() : await saveActiveEditor();
  if (!saved || !(await flushDrawQueue())) return false;
  const current = useProjectStore.getState();
  return current.info?.filePath === info.filePath && activePath === current.activePath &&
    editor === useUiStore.getState().activeEditor;
}

export async function saveWorkspace() {
  if (await flushCurrentDocument()) await useProjectStore.getState().save();
}

export async function openValidatedExport() {
  const ui = useUiStore.getState();
  const active = ui.activeEditor;
  const hasChanges = (['texture', 'animation', 'preview'].includes(active) && useTextureEditorStore.getState().doc?.dirty)
    || (active === 'model' && useModelSession.getState().dirty)
    || document.querySelector('.lh-doc-badge.is-dirty');
  if (hasChanges && !window.confirm('当前文件有修改。保存并继续导出校验？')) return;
  if (!(await flushCurrentDocument())) return;
  const reason = projectTransitionBlocker();
  if (reason && !window.confirm(reason + '\n本次仅校验并导出已保存的文件，是否继续？')) return;
  ui.setDialog('export', true);
}
