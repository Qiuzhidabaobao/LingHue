import { Fragment, useEffect, useRef, useState } from 'react';
import { useTextureEditorStore } from '../../editors/texture/state/editorStore';
import { saveTexture } from '../../editors/texture/state/loadSave';
import { resolveEditableTextureModels } from '../../editors/preview/previewModels';
import type { EditablePreviewModel } from '../../editors/preview/previewModelChoices';
import { ModelChoiceDialog } from './ModelChoiceDialog';
import { QueueAdvanceActions } from '../queue/QueueAdvanceActions';
import { useModelSession } from '../../editors/model/session';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore, type WorkspaceEditor } from '../../store/uiStore';
import { isModelWorkspacePath } from './ModelWorkspaceSidebar';
import { isMapEditor, MAP_TABS } from '../../editors/materialMaps/maps';
import { isBedrockProject } from '../../utils/workMode';

interface BaseTab {
  id: WorkspaceEditor;
  label: string;
}

const BASE_TABS: BaseTab[] = [
  { id: 'texture', label: '贴图' },
  { id: 'preview', label: '预览' },
  { id: 'animation', label: '动画' },
  { id: 'model', label: '模型' },
  { id: 'bedrock-ui', label: '界面设计' },
  { id: 'json', label: 'JSON 表单' },
  { id: 'text', label: '文本' },
  ...MAP_TABS,
];

const EXTRA_LABELS: Record<string, string> = {
  queue: '绘制队列',
  diff: '历史版本',
  'resource-tools': '资源工具',
  reference: '原版预览',
  brush: '画笔',
};

/** Height 46px tab strip between the workspace header and the body. */
export function WorkspaceTabs(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const activeSource = useProjectStore((s) => s.activeSource);
  const hasPbr = useProjectStore((s) => Boolean(s.activePath && s.info?.config.materialGroups?.[s.activePath]));
  const activeEditor = useUiStore((s) => s.activeEditor);
  const extraEditors = useUiStore((s) => s.extraEditors);
  const openEditor = useUiStore((s) => s.openEditor);
  const closeEditor = useUiStore((s) => s.closeEditor);
  const fileView = useUiStore((s) => s.fileView);
  const setFileView = useUiStore((s) => s.setFileView);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const requestFit = useTextureEditorStore((s) => s.requestFit);
  const tabsRef = useRef<HTMLElement | null>(null);

  // Keep the active tab visible when extra editors (queue / diff)
  // are opened and the tab strip has to scroll horizontally.
  useEffect(() => {
    const active = tabsRef.current?.querySelector<HTMLElement>(
      '.lh-workspace-editor-tab.active, .lh-workspace-extra-tab.active',
    );
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeEditor, extraEditors]);

  const displayPath = info ? info.filePath.replace(/\\/g, '/') : '';
  const referenceMode = activeSource === 'reference';

  const zoomBy = (factor: number): void => {
    const store = useTextureEditorStore.getState();
    store.setZoom(store.zoom * factor);
  };

  const openingModelRef = useRef(false);
  const [modelChoices, setModelChoices] = useState<{
    models: EditablePreviewModel[];
    choose(path: string): Promise<void>;
  } | null>(null);
  const openTextureTab = async (): Promise<void> => {
    const ui = useUiStore.getState();
    const binding = ui.modelReturnTarget;
    if (!binding) {
      ui.openEditor('texture');
      return;
    }

    const isPairedModelActive = (): boolean => {
      const project = useProjectStore.getState();
      const currentUi = useUiStore.getState();
      return currentUi.activeEditor === 'model' && currentUi.modelReturnTarget === binding
        && project.info?.filePath === binding.projectPath && project.activeSource === 'project'
        && project.activePath === binding.modelPath;
    };
    if (!isPairedModelActive()) {
      ui.openEditor('texture');
      return;
    }

    const session = useModelSession.getState();
    if (session.path === binding.modelPath) {
      if (session.saving || (session.dirty && !(await session.save()))) return;
    }
    if (!isPairedModelActive()) return;

    const project = useProjectStore.getState();
    if (project.info?.files.some((file) => file.path === binding.texturePath)) {
      project.setActivePath(binding.texturePath, 'project');
    } else {
      ui.setModelReturnTarget(null);
      ui.setTextureReturnView(null);
      ui.notify('warning', '原贴图已移除');
    }
    ui.openEditor('texture');
  };

  const openModelTab = async (): Promise<void> => {
    if (openingModelRef.current) return;
    const { activePath, activeSource, info } = useProjectStore.getState();
    const ui = useUiStore.getState();
    if (!info || activeSource !== 'project' || !activePath || !/\.png$/i.test(activePath)) {
      ui.openEditor('model');
      return;
    }

    const stillCurrent = (): boolean => {
      const project = useProjectStore.getState();
      return project.info?.filePath === info.filePath && project.activeSource === activeSource
        && project.activePath === activePath && useUiStore.getState().activeEditor === ui.activeEditor;
    };
    openingModelRef.current = true;
    try {
      const binding = ui.modelReturnTarget;
      const returnPath = binding?.projectPath === info.filePath && binding.texturePath === activePath
        ? binding.modelPath : null;
      const canReturn = returnPath && isModelWorkspacePath(returnPath)
        && info.files.some((file) => file.path === returnPath);
      const preference = ui.previewModelPreference;
      const preferredId = preference?.projectPath === info.filePath && preference.texturePath === activePath
        ? preference.id : undefined;
      const choices = canReturn ? [{ path: returnPath, label: returnPath }]
        : await resolveEditableTextureModels(info, activePath, preferredId).catch(() => []);
      if (!stillCurrent()) return;
      const openMatched = async (matched: string): Promise<void> => {
        if (!stillCurrent() || !useProjectStore.getState().info?.files.some((file) => file.path === matched)) return;
        const state = useTextureEditorStore.getState();
        if (state.doc?.dirty && state.doc.path === activePath) {
          const saved = await saveTexture();
          if (!stillCurrent()) return;
          if (!saved && !window.confirm('贴图保存失败，仍打开模型？未保存的修改将保留在内存草稿中。')) return;
        }
        if (state.doc?.path === activePath) {
          const view = useTextureEditorStore.getState();
          ui.setTextureReturnView({
            projectPath: info.filePath, texturePath: activePath, modelPath: matched,
            zoom: view.zoom, pan: view.pan, selection: view.selection,
          });
        }
        ui.setModelReturnTarget({ projectPath: info.filePath, texturePath: activePath, modelPath: matched });
        useProjectStore.getState().setActivePath(matched, 'project');
        useModelSession.setState((state) => ({ textureEpoch: state.textureEpoch + 1 }));
        ui.openEditor('model');
      };
      if (choices.length > 1) setModelChoices({ models: choices, choose: openMatched });
      else if (choices.length === 1) await openMatched(choices[0].path);
      else ui.openEditor('model');
    } finally {
      openingModelRef.current = false;
    }
  };

  return (
    <div className="lh-workspace-tabs">
      {modelChoices && (
        <ModelChoiceDialog models={modelChoices.models} onClose={() => setModelChoices(null)}
          onChoose={(path) => { setModelChoices(null); void modelChoices.choose(path); }} />
      )}
      <div className="lh-workspace-tabs-left" role="group" aria-label="文件视图">
        <button
          type="button"
          className={`lh-workspace-view-tab${fileView === 'project' ? ' active' : ''}`}
          aria-pressed={fileView === 'project'}
          onClick={() => setFileView('project')}
        >
          项目文件
        </button>
        <button
          type="button"
          className={`lh-workspace-view-tab${fileView === 'reference' ? ' active' : ''}`}
          aria-pressed={fileView === 'reference'}
          title={info?.reference?.sourcePath ?? '未导入原版包'}
          onClick={() => setFileView('reference')}
        >
          原版文件
        </button>
      </div>

      <div className="lh-workspace-tabs-main">
        <nav className="lh-workspace-editor-tabs" aria-label="编辑器" ref={tabsRef}>
          {BASE_TABS.filter((tab) => (tab.id !== 'bedrock-ui' || isBedrockProject(info))
            && (hasPbr || !isMapEditor(tab.id))).map((tab, index) => (
            <Fragment key={tab.id}>
              {index > 0 && <span className="lh-workspace-tab-sep" aria-hidden="true" />}
              <button
                type="button"
                className={`lh-workspace-editor-tab${activeEditor === tab.id ? ' active' : ''}`}
                aria-pressed={activeEditor === tab.id}
                disabled={referenceMode}
                title={referenceMode ? '原版文件为只读预览；复制到项目后可编辑' : undefined}
                onClick={() => {
                  if (tab.id === 'model') void openModelTab();
                  else if (tab.id === 'texture') void openTextureTab();
                  else openEditor(tab.id);
                }}
              >
                {tab.label}
              </button>
            </Fragment>
          ))}

          {extraEditors.length > 0 && <span className="lh-workspace-tab-sep" aria-hidden="true" />}
          {extraEditors.map((view, index) => (
            <Fragment key={view}>
              {index > 0 && <span className="lh-workspace-tab-sep" aria-hidden="true" />}
              <div
                className={`lh-workspace-extra-tab${activeEditor === view ? ' active' : ''}`}
              >
                <button
                  type="button"
                  className="lh-workspace-extra-label"
                  aria-pressed={activeEditor === view}
                  disabled={referenceMode && view !== 'reference' && view !== 'queue'}
                  title={referenceMode && view !== 'reference' && view !== 'queue' ? '原版文件为只读预览' : undefined}
                  onClick={() => openEditor(view)}
                >
                  {EXTRA_LABELS[view] ?? view}
                </button>
                {view !== 'reference' && (
                  <button
                    type="button"
                    className="lh-workspace-extra-close"
                    title={`关闭${EXTRA_LABELS[view] ?? view}`}
                    aria-label={`关闭${EXTRA_LABELS[view] ?? view}`}
                    onClick={() => closeEditor(view)}
                  >
                    ✕
                  </button>
                )}
                {view === 'reference' && (
                  <button
                    type="button"
                    className="lh-workspace-extra-close"
                    title="关闭原版预览"
                    aria-label="关闭原版预览"
                    onClick={() => {
                      // Leaving the read-only viewer returns to the project side.
                      useProjectStore.getState().setActivePath(null, 'project');
                      closeEditor(view);
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            </Fragment>
          ))}
        </nav>

        {(activeEditor === 'texture' || activeEditor === 'animation' || activeEditor === 'preview' || activeEditor === 'model') && <QueueAdvanceActions />}
        {!referenceMode && activeEditor !== 'brush' && activeEditor !== 'bedrock-ui' && !isMapEditor(activeEditor) && (
          <div className="lh-workspace-zoom" role="group" aria-label="缩放">
            <button type="button" className="lh-workspace-zoom-btn" title="缩小" onClick={() => zoomBy(1 / 1.2)}>
              −
            </button>
            <button
              type="button"
              className="lh-workspace-zoom-value"
              title="适应窗口"
              onClick={() => requestFit()}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" className="lh-workspace-zoom-btn" title="放大" onClick={() => zoomBy(1.2)}>
              +
            </button>
          </div>
        )}

        {extraEditors.length === 0 && !isMapEditor(activeEditor) && (
          <span className="lh-workspace-tabs-path" title={info?.filePath ?? ''}>
            {displayPath}
          </span>
        )}
      </div>
    </div>
  );
}
