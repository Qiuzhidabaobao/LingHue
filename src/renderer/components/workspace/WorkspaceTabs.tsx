import { Fragment, useEffect, useRef } from 'react';
import { useTextureEditorStore } from '../../editors/texture/state/editorStore';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore, type WorkspaceEditor } from '../../store/uiStore';

interface BaseTab {
  id: WorkspaceEditor;
  label: string;
}

const BASE_TABS: BaseTab[] = [
  { id: 'texture', label: '贴图' },
  { id: 'animation', label: '动画' },
  { id: 'model', label: '模型' },
  { id: 'json', label: 'json表单' },
  { id: 'text', label: '文本' },
];

const EXTRA_LABELS: Record<string, string> = {
  preview: '预览',
  queue: '绘制队列',
  diff: '文件对比',
  reference: '原版预览',
};

/** Height 46px tab strip between the workspace header and the body. */
export function WorkspaceTabs(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const activeSource = useProjectStore((s) => s.activeSource);
  const activeEditor = useUiStore((s) => s.activeEditor);
  const extraEditors = useUiStore((s) => s.extraEditors);
  const openEditor = useUiStore((s) => s.openEditor);
  const closeEditor = useUiStore((s) => s.closeEditor);
  const fileView = useUiStore((s) => s.fileView);
  const setFileView = useUiStore((s) => s.setFileView);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const requestFit = useTextureEditorStore((s) => s.requestFit);
  const tabsRef = useRef<HTMLElement | null>(null);

  // Keep the active tab visible when extra editors (preview / queue / diff)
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
          {BASE_TABS.map((tab, index) => (
            <Fragment key={tab.id}>
              {index > 0 && <span className="lh-workspace-tab-sep" aria-hidden="true" />}
              <button
                type="button"
                className={`lh-workspace-editor-tab${activeEditor === tab.id ? ' active' : ''}`}
                aria-pressed={activeEditor === tab.id}
                disabled={referenceMode}
                title={referenceMode ? '原版文件为只读预览；复制到项目后可编辑' : undefined}
                onClick={() => openEditor(tab.id)}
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
                  disabled={referenceMode && view !== 'reference'}
                  title={referenceMode && view !== 'reference' ? '原版文件为只读预览' : undefined}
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

        {!referenceMode && (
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

        {extraEditors.length === 0 && (
          <span className="lh-workspace-tabs-path" title={info?.filePath ?? ''}>
            {displayPath}
          </span>
        )}
      </div>
    </div>
  );
}
