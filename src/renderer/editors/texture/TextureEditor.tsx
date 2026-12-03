import { useEffect, useRef } from 'react';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { CanvasStage } from './components/CanvasStage';
import { EditorToolbar } from './components/EditorToolbar';
import { FrameStrip } from './components/FrameStrip';
import { useTextureShortcuts } from './hooks/useTextureShortcuts';
import { loadTexture, refreshReferenceForActive, stashCurrentDraft } from './state/loadSave';
import { useTextureEditorStore } from './state/editorStore';
import './texture.css';

/** §4.3 pixel editor: layers, tools, undo, palette, symmetry, animation. */
export function TextureEditor(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const projectPath = useProjectStore((s) => s.info?.filePath ?? null);
  const referenceStamp = useProjectStore((s) => s.info?.reference?.importedAt ?? null);
  const doc = useTextureEditorStore((s) => s.doc);
  const loadState = useTextureEditorStore((s) => s.loadState);
  const error = useTextureEditorStore((s) => s.error);
  const revision = useTextureEditorStore((s) => s.revision);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const setStatus = useUiStore((s) => s.setStatus);
  const projectRef = useRef<string | null>(null);
  useTextureShortcuts();

  useEffect(() => {
    const projectChanged = projectRef.current !== projectPath;
    projectRef.current = projectPath;
    if (!projectPath) {
      useTextureEditorStore.getState().clearDocument();
      return;
    }
    if (projectChanged) {
      // Documents and drafts never carry over between projects.
      useTextureEditorStore.getState().clearDocument();
    }
    if (!activePath || !/\.png$/i.test(activePath)) {
      if (!projectChanged) stashCurrentDraft();
      useTextureEditorStore.getState().clearDocument();
      return;
    }
    void loadTexture(activePath, projectChanged ? { force: true } : undefined);
  }, [activePath, projectPath]);

  useEffect(() => {
    if (!doc) return;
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

  if (!doc) {
    if (!activePath || !/\.png$/i.test(activePath)) {
      return (
        <div className="lh-panel lh-tex-editor">
          <div className="lh-panel-empty">
            <div className="lh-tex-empty-mark">▧</div>
            <div>{activePath ? '该文件不是贴图' : '从左侧文件树选择一张贴图开始编辑'}</div>
            <div className="lh-hint">
              {activePath
                ? '模型 / blockstate 请在「模型」标签页编辑。'
                : '支持铅笔 / 橡皮 / 填充 / 直线 / 矩形 / 移动、多图层、动画与调色板。'}
            </div>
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
      <EditorToolbar />
      <div className="lh-tex-main">
        <CanvasStage />
        <FrameStrip />
      </div>
    </div>
  );
}
