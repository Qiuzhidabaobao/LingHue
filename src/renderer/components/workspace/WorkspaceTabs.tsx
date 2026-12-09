import { Fragment, useEffect, useRef } from 'react';
import { useTextureEditorStore } from '../../editors/texture/state/editorStore';
import { saveTexture } from '../../editors/texture/state/loadSave';
import { useModelSession } from '../../editors/model/session';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore, type WorkspaceEditor } from '../../store/uiStore';
import { isModelWorkspacePath } from './ModelWorkspaceSidebar';
import { isMapEditor, MAP_TABS } from '../../editors/materialMaps/maps';

interface BaseTab {
  id: WorkspaceEditor;
  label: string;
}

const BASE_TABS: BaseTab[] = [
  { id: 'texture', label: '贴图' },
  { id: 'preview', label: '预览' },
  { id: 'animation', label: '动画' },
  { id: 'model', label: '模型' },
  { id: 'json', label: 'json表单' },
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

  /**
   * Round 2 M1: clicking 「模型」 while a texture is active returns to the model
   * that opened it. Unsaved texture pixels are written back first (a failed save
   * keeps the in-memory draft and asks before leaving); the model's texture
   * previews are then refreshed explicitly.
   */
  const openModelTab = async (): Promise<void> => {
    const project = useProjectStore.getState();
    const ui = useUiStore.getState();
    const returnPath = ui.modelReturnPath;
    // Only the texture (or animation) page returns to the model it was opened
    // from; json / text / queue tabs keep the normal 模型 behaviour.
    const drawingTexture = Boolean(project.activePath && /\.png$/i.test(project.activePath));
    if (returnPath && drawingTexture && !isModelWorkspacePath(project.activePath) &&
        (ui.activeEditor === 'texture' || ui.activeEditor === 'animation')) {
      const doc = useTextureEditorStore.getState().doc;
      if (doc?.dirty && doc.path === project.activePath) {
        const saved = await saveTexture();
        if (!saved) {
          const proceed = window.confirm(
            '贴图保存失败，仍返回模型？\n未保存的修改会保留在内存草稿中，可稍后重新打开该贴图继续编辑。',
          );
          if (!proceed) return;
        }
      }
      project.setActivePath(returnPath);
      ui.openEditor('model');
      ui.setModelReturnPath(null);
      // markSaved() already bumps the epoch through the project hash watcher;
      // bump once more so a no-op save (same bytes) still refreshes the preview.
      useModelSession.setState((session) => ({ textureEpoch: session.textureEpoch + 1 }));
      return;
    }
    ui.openEditor('model');
  };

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
          {BASE_TABS.filter((tab) => hasPbr || !isMapEditor(tab.id)).map((tab, index) => (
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

        {!referenceMode && activeEditor !== 'brush' && !isMapEditor(activeEditor) && (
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
