import { useEffect } from 'react';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useWorkspaceSidebarStore } from '../../components/workspace/WorkspaceSidebar';
import { PreviewWorkspace } from '../preview/PreviewWorkspace';
import { CanvasStage } from './components/CanvasStage';
import { EditorToolbar } from './components/EditorToolbar';
import { FrameStrip, FrameImport } from './components/FrameStrip';
import { useTextureShortcuts } from './hooks/useTextureShortcuts';
import {
  loadTexture,
  refreshReferenceForActive,
  stashCurrentDraft,
} from './state/loadSave';
import { useTextureEditorStore } from './state/editorStore';
import './texture.css';

export interface TextureEditorProps {
  /**
   * Which sub-view opened the editor. `animation` keeps the frame strip
   * visible/expanded and switches the workspace sidebar to 属性 so the
   * animation properties are one click away.
   */
  focus?: 'paint' | 'animation';
  previewWorkspace?: boolean;
  uiPreview?: React.ReactNode;
  materialPreview?: React.ReactNode;
  showDrawing?: boolean;
  toggleDrawing?(): void;
}

/** Prompt shown above the canvas when 动画 is opened for a still texture. */
function AnimationEmptyBar(): React.ReactElement {
  const state = useTextureEditorStore.getState;
  const bedrock = useProjectStore(s => s.info?.workMode === 'bedrock');

  return (
    <div className="lh-tex-anim-bar">
      <span className="lh-tex-anim-bar-title">静态贴图</span>
      <button className="lh-btn sm" onClick={() => state().createAnimation()}>
        创建动画
      </button>
      <FrameImport />
      <span className="lh-hint">保存时更新{bedrock ? '基岩版 flipbook' : ' .mcmeta'}。</span>
    </div>
  );
}

/** §4.3 pixel editor: layers, tools, undo, palette, symmetry, animation. */
export function TextureEditor({ focus = 'paint', previewWorkspace, uiPreview, materialPreview, showDrawing, toggleDrawing }: TextureEditorProps): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const activeSource = useProjectStore((s) => s.activeSource);
  const projectPath = useProjectStore((s) => s.info?.filePath ?? null);
  const referenceStamp = useProjectStore((s) => s.info?.reference?.importedAt ?? null);
  const doc = useTextureEditorStore((s) => s.doc);
  const loadState = useTextureEditorStore((s) => s.loadState);
  const error = useTextureEditorStore((s) => s.error);
  const revision = useTextureEditorStore((s) => s.revision);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const setSidebarTab = useWorkspaceSidebarStore((s) => s.setTab);
  const setStatus = useUiStore((s) => s.setStatus);
  useTextureShortcuts(Boolean(materialPreview && showDrawing), Boolean(previewWorkspace));

  useEffect(() => {
    if (focus !== 'animation') return;
    setSidebarTab('props');
  }, [focus, setSidebarTab]);

  useEffect(() => {
    if (!projectPath || activeSource === 'reference' || !activePath || !/\.png$/i.test(activePath)) {
      const editor = useTextureEditorStore.getState();
      if (editor.loadState !== 'idle') {
        stashCurrentDraft();
        editor.clearDocument();
      }
      return;
    }
    // Switching between painting, animation and previews retains history and viewport.
    void loadTexture(activePath);
  }, [activePath, activeSource, projectPath]);

  useEffect(() => {
    if (!doc || doc !== useTextureEditorStore.getState().doc) return;
    void refreshReferenceForActive();
  }, [referenceStamp, doc]);

  useEffect(() => {
    if (!doc) return;
    setStatus({
      file: doc.path,
      size: `${doc.width}×${doc.height}`,
      zoom: `${Math.round(zoom * 100)}%`,
      validation: doc.dirty ? '贴图未保存' : '贴图已同步',
    });
    // `revision` is intentionally a dependency: it changes when dirty/flags change.
  }, [doc, revision, zoom, setStatus]);

  useEffect(() => {
    if (!doc) return;
    setStatus({ coords: '—' });
  }, [doc?.path, setStatus]);

  if (!doc && materialPreview) return <div className="lh-panel lh-tex-editor">{materialPreview}</div>;

  if (!doc) {
    if (!activePath || !/\.png$/i.test(activePath)) {
      return (
        <div className="lh-panel lh-tex-editor">
          <div className="lh-panel-empty">
            <div className="lh-tex-empty-mark">▧</div>
            <div>{activePath ? '该文件不是贴图' : '请选择 PNG 贴图'}</div>
          </div>
        </div>
      );
    }
    if (loadState === 'error') {
      return (
        <div className="lh-panel lh-tex-editor">
          <div className="lh-panel-empty">
            <div className="lh-inline-error">{error ?? '读取贴图失败'}</div>
            <button
              className="lh-btn ghost"
              onClick={() => void loadTexture(activePath, { force: true })}
            >
              重试
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="lh-panel lh-tex-editor">
        <div className="lh-panel-empty">
          <div className="lh-spinner" />
          <div>正在读取贴图…</div>
          <div className="lh-mono lh-hint">{activePath}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="lh-panel lh-tex-editor">
      <div className="lh-tex-shell">
        <EditorToolbar />
        <div className="lh-tex-main">
          {materialPreview && (
            <div className="lh-tex-anim-bar" role="group" aria-label="贴图画布">
              <button type="button" className="lh-btn ghost sm" onClick={toggleDrawing}>
                {showDrawing ? '返回生成预览' : '绘制原图'}
              </button>
            </div>
          )}
          {uiPreview?<div className="lh-ui-paint-split">
            <div className="lh-tex-main"><CanvasStage showReference={false} /></div>
            {uiPreview}
          </div>:previewWorkspace ? (
            <PreviewWorkspace key={doc.path} doc={doc} drawingCanvas={<CanvasStage showReference={false} preserveViewportOnResize />} />
          ) : (!materialPreview || showDrawing) && <CanvasStage />}
          {(!materialPreview || showDrawing) && (doc.animation ? <FrameStrip key={doc.path} /> : focus === 'animation' ? <AnimationEmptyBar /> : null)}
          {materialPreview && <div className="lh-map-preview-slot" hidden={showDrawing}>{materialPreview}</div>}
        </div>
      </div>
    </div>
  );
}
