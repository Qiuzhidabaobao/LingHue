import { javaEntityMesh } from '../atlas/vanillaEntityIcons';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useTextureEditorStore } from '../../editors/texture/state/editorStore';
import { saveTexture } from '../../editors/texture/state/loadSave';
import { prepareTextureModel, waitForModelIndex } from '../../editors/model/textureToModelRuntime';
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
  atlas: '资源图鉴',
  maintenance: '资源包维护',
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
  const lastModelPreference = useRef(useUiStore.getState().previewModelPreference);
  const [openingModel, setOpeningModel] = useState(false);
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
      if (session.saving) return;
      if (!session.textureDraft && session.dirty) {
        if (!window.confirm('保存当前模型的修改并返回贴图？') || !(await session.save())) return;
      }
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

  const openModelTab = useCallback(async (): Promise<void> => {
    if (openingModelRef.current) return;
    const { activePath, activeSource, info } = useProjectStore.getState();
    const ui = useUiStore.getState();
    if (!info || info.workMode !== 'java' || activeSource !== 'project' || !activePath || !/\.png$/i.test(activePath)) {
      ui.openEditor('model');
      return;
    }

    const stillCurrent = (): boolean => {
      const project = useProjectStore.getState();
      return project.info?.filePath === info.filePath && project.activeSource === activeSource
        && project.activePath === activePath && useUiStore.getState().activeEditor === ui.activeEditor;
    };
    openingModelRef.current = true;
    setOpeningModel(true);
    try {
      if (info.partialIndex || info.indexPending) {
        ui.notify('info', '核对索引后将自动匹配模型');
      }
      const ready = await waitForModelIndex(stillCurrent);
      if (!ready || !stillCurrent()) return;
      const doc = useTextureEditorStore.getState().doc;
      if (doc?.dirty && doc.path === activePath) {
        if (!window.confirm('保存贴图修改并打开匹配模型？')) return;
        if (!await saveTexture() || !stillCurrent() || useTextureEditorStore.getState().doc?.dirty) return;
      }

      const binding = ui.modelReturnTarget;
      const session = useModelSession.getState();
      const temporary = session.textureDraft;
      const resume = temporary?.projectPath === ready.filePath && temporary.texturePath === activePath;
      const returnPath = binding?.projectPath === ready.filePath && binding.texturePath === activePath
        ? binding.modelPath : null;
      const canReturn = returnPath && isModelWorkspacePath(returnPath)
        && (ready.files.some(file => file.path === returnPath) || temporary?.path === returnPath);
      const preference = ui.previewModelPreference;
      const preferredId = preference?.projectPath === ready.filePath && preference.texturePath === activePath
        ? preference.id : undefined;
      // Selection objects are replaced on explicit changes in the preview.
      // A previously opened model should not mask a new preview selection.
      const reselect = Boolean(preferredId && preference !== lastModelPreference.current && !session.dirty);
      const target = !reselect && resume ? { path: temporary.path }
        : !reselect && canReturn && returnPath ? { path: returnPath }
        : await prepareTextureModel(useProjectStore.getState().info!, activePath, preferredId);
      if (!stillCurrent()) return;
      // Built-in renderers have no editable block JSON. Keep explicit matches and existing drafts.
      if (target.draft && target.source === 'shape' && await javaEntityMesh(activePath, preferredId !== undefined ? preference?.atlasGroup : undefined)) {
        if (!stillCurrent()) return;
        ui.setPreviewModelPreference({
          projectPath: ready.filePath, texturePath: activePath, id: '',
          atlasGroup: preferredId !== undefined ? preference?.atlasGroup : undefined, focusEntity: true,
        });
        ui.openEditor('preview');
        ui.notify('info', 'Java 内置实体模型', '几何由游戏代码定义，可在预览中旋转模型和绘制贴图。');
        return;
      }
      const project = useProjectStore.getState();
      const current = useModelSession.getState();
      const texture = useTextureEditorStore.getState();
      if (texture.doc?.dirty && texture.doc.path === activePath) {
        ui.notify('warning', '识别期间贴图已更改，请重新打开模型');
        return;
      }
      if (current.loading || current.saving || current !== session && current.path !== session.path) {
        ui.notify('warning', '当前模型会话已更改，请重新打开');
        return;
      }
      if (current.dirty && (current.path !== target.path || target.draft)) {
        if (current.textureDraft) {
          if (!window.confirm('放弃另一个临时模型的修改并继续？\n' + current.path)) return;
          current.reset();
        } else if (!window.confirm('先保存上一个模型的修改再继续？') || !await current.save() || !stillCurrent()) {
          return;
        }
      }
      if (!target.draft && current.textureDraft?.path !== target.path && !project.info?.files.some(file => file.path === target.path)) {
        ui.notify('warning', '匹配模型已移除，请重新识别');
        return;
      }
      if (target.draft) {
        await useModelSession.getState().load(target.path, { fromTexture: { draft: target.draft, model: target.model } });
        if (!stillCurrent()) return;
        const loaded = useModelSession.getState();
        if (loaded.textureDraft !== target.draft || !loaded.model || loaded.error) {
          throw new Error(loaded.error || '临时模型加载失败');
        }
      }
      lastModelPreference.current = preference;
      const pair = { projectPath: ready.filePath, texturePath: activePath, modelPath: target.path };
      if (texture.doc?.path === activePath) {
        ui.setTextureReturnView({ ...pair, zoom: texture.zoom, pan: texture.pan, selection: texture.selection });
      }
      ui.setModelReturnTarget(pair);
      project.setActivePath(target.path, 'project');
      useModelSession.setState(state => ({ textureEpoch: state.textureEpoch + 1 }));
      ui.openEditor('model');
      // A temporary model is not a file. Restore the source PNG on the next launch.
      if (useModelSession.getState().textureDraft?.path === target.path) {
        project.updateUiState({ activePath, activeEditor: 'texture' });
      }
    } catch (error) {
      if (stillCurrent()) ui.notify('warning', '无法从贴图打开模型', (error as Error).message);
    } finally {
      openingModelRef.current = false;
      setOpeningModel(false);
    }
  }, []);

  useEffect(() => {
    const open = () => { void openModelTab(); };
    window.addEventListener('linghue:open-texture-model', open);
    return () => window.removeEventListener('linghue:open-texture-model', open);
  }, [openModelTab]);

  return (
    <div className="lh-workspace-tabs">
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
                disabled={referenceMode || (tab.id === 'model' && openingModel)}
                title={referenceMode ? '原版文件为只读预览；复制到项目后可编辑'
                  : tab.id === 'model' && info?.workMode === 'java' ? '打开匹配模型或生成临时模型' : undefined}
                onClick={() => {
                  if (tab.id === 'model') void openModelTab();
                  else if (tab.id === 'texture') void openTextureTab();
                  else openEditor(tab.id);
                }}
              >
                {tab.id === 'model' && openingModel ? '识别中…' : tab.label}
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
                  disabled={referenceMode && !['reference','queue','resource-tools','atlas','maintenance'].includes(view)}
                  title={referenceMode && !['reference','queue','resource-tools','atlas','maintenance'].includes(view) ? '原版文件为只读预览' : undefined}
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
        {!referenceMode && ['texture', 'animation', 'preview'].includes(activeEditor) && (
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
