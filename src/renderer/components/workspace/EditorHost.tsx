import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { TextureEditor } from '../../editors/texture/TextureEditor';
import { ModelEditor } from '../../editors/model/ModelEditor';
import { QueueBoard } from '../queue/QueueBoard';
import { DiffView } from '../diff/DiffView';
import { useUiStore } from '../../store/uiStore';
import { useProjectStore } from '../../store/projectStore';
import { JsonFormView } from './JsonFormView';
import { TextView } from './TextView';
import { ReferenceView } from './ReferenceView';
import { BrushEditor } from '../../editors/brush/BrushEditor';
import { saveBeforeSwitch } from '../../editors/autoSave';
import { MaterialMapEditor } from '../../editors/materialMaps/MaterialMapEditor';
import { isMapEditor } from '../../editors/materialMaps/maps';
import { ResourceTools } from '../../editors/resourceTools/ResourceTools';
import { useUiPaint } from '../../editors/bedrockUi/paintSession';
const Atlas = lazy(() => import('../../editors/atlas/Atlas'));
const Maintenance = lazy(() => import('../../editors/maintenance/Maintenance'));
const PaintPreview = lazy(() => import('../../editors/bedrockUi/PaintPreview'));
const BedrockDesigner = lazy(() => import('../../editors/bedrockUi/BedrockDesigner'));

/**
 * Switches the workspace centre column between editors.
 *
 * The texture editor stays mounted while the user is on other tabs: its pixel
 * document lives in a module store and remounting would re-load the file from
 * disk, silently dropping unsaved layer edits. It is simply hidden instead.
 */
export function EditorHost({ materialProperties }: { materialProperties?: HTMLDivElement | null }): React.ReactElement {
  const activeEditor = useUiStore((s) => s.activeEditor);
  const diffSnapshotId = useUiStore((s) => s.diffSnapshotId);
  const activeSource = useProjectStore((s) => s.activeSource);
  const projectPath = useProjectStore((s) => s.info?.filePath);
  const hasPbr = useProjectStore((s) => Boolean(s.activePath && s.info?.config.materialGroups?.[s.activePath]));
  const externalVersion = useProjectStore(s=>s.externalDocumentVersion);
  const referenceMode = activeSource === 'reference';
  const paint = useUiPaint(s=>s.session);
  const path = useProjectStore(s=>s.activePath);
  useEffect(()=>{
    if(paint&&(paint.project!==projectPath||paint.texture!==path||referenceMode||activeEditor!=='texture')){
      useUiPaint.setState({session:null});
    }
  },[paint,projectPath,path,referenceMode,activeEditor]);

  // 记录上一个编辑器：切换标签后异步保存它的修改，保存失败不阻断切换。
  const previousEditorRef = useRef(activeEditor);

  useEffect(() => {
    const previous = previousEditorRef.current;
    previousEditorRef.current = activeEditor;
    if (previous === activeEditor) return;
    void saveBeforeSwitch(previous);
  }, [activeEditor]);

  const materialEditor = hasPbr && isMapEditor(activeEditor) ? activeEditor : null;
  const [showDrawing, setShowDrawing] = useState(false);
  const textureVisible = activeEditor === 'texture' || activeEditor === 'animation' || activeEditor === 'preview' || isMapEditor(activeEditor);

  // Vanilla/reference files are read-only and must never be routed through the
  // project editors (they read the project source tree). The texture editor
  // stays mounted but hidden so its module-level draft survives.
  if (referenceMode && !['queue','atlas','maintenance','resource-tools'].includes(activeEditor)) {
    return (
      <section className="lh-editor-host" aria-label="编辑器">
        <div className="lh-editor-host-layer is-hidden">
          <TextureEditor focus="paint" />
        </div>
        <div className="lh-editor-host-layer">
          <ReferenceView />
        </div>
        {activeEditor === 'brush' && (
          <div className="lh-editor-host-layer">
            <BrushEditor />
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="lh-editor-host" aria-label="编辑器">
      <div className={`lh-editor-host-layer${textureVisible ? '' : ' is-hidden'}`}>
        <TextureEditor
          focus={activeEditor === 'animation' ? 'animation' : 'paint'}
          uiPreview={paint&&activeEditor==='texture'&&path===paint.texture&&projectPath===paint.project?
            <Suspense fallback={null}><PaintPreview session={paint}/></Suspense>:undefined}
          previewWorkspace={activeEditor === 'preview'}
          materialPreview={materialEditor ? (
            <MaterialMapEditor key={projectPath} editor={materialEditor} properties={materialProperties ?? null} visible={!showDrawing} />
          ) : undefined}
          showDrawing={showDrawing}
          toggleDrawing={() => setShowDrawing((show) => !show)}
        />
      </div>

      {activeEditor === 'model' && (
        <div className="lh-editor-host-layer">
          <ModelEditor />
        </div>
      )}

      {activeEditor === 'bedrock-ui' && (
        <div className="lh-editor-host-layer">
          <Suspense fallback={<div className="lh-doc-empty">正在打开界面设计…</div>}>
            <BedrockDesigner key={projectPath} sidebar={materialProperties ?? null} />
          </Suspense>
        </div>
      )}

      {activeEditor === 'json' && (
        <div className="lh-editor-host-layer">
          <JsonFormView key={externalVersion} />
        </div>
      )}

      {activeEditor === 'text' && (
        <div className="lh-editor-host-layer">
          <TextView key={externalVersion} />
        </div>
      )}

      {activeEditor === 'queue' && (
        <div className="lh-editor-host-layer">
          <QueueBoard />
        </div>
      )}

      {activeEditor === 'diff' && (
        <div className="lh-editor-host-layer">
          <DiffView snapshotId={diffSnapshotId ?? undefined} />
        </div>
      )}

      {(activeEditor === 'atlas' || activeEditor === 'maintenance') && (
        <div className="lh-editor-host-layer">
          <Suspense fallback={<div className="lh-doc-empty">正在读取项目…</div>}>
            {activeEditor === 'atlas' ? <Atlas key={projectPath} /> : <Maintenance key={projectPath} />}
          </Suspense>
        </div>
      )}

      {activeEditor === 'resource-tools' && (
        <div className="lh-editor-host-layer">
          <ResourceTools />
        </div>
      )}

      {activeEditor === 'reference' && (
        <div className="lh-editor-host-layer">
          <ReferenceView />
        </div>
      )}

      {activeEditor === 'brush' && (
        <div className="lh-editor-host-layer">
          <BrushEditor />
        </div>
      )}
    </section>
  );
}
