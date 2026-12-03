// M7 model editor shell. The four steps are exposed as independent tabs:
//   ① JSON round-trip · ② structured form · ③ three.js preview · ④ gizmo drag
// plus the blockstate variant table (M7-B). All steps share one editor session so
// form values, 3D geometry and undo/redo stay in sync.

import { useEffect, useRef, useState } from 'react';
import { blockstateNameFromPath, modelNameFromPath } from '@shared/model/modelFormat';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { BlockstateForm } from './components/BlockstateForm';
import { FormPanel } from './components/FormPanel';
import { JsonPanel } from './components/JsonPanel';
import { ModelViewport } from './components/ModelViewport';
import { NewModelDialog } from './components/NewModelDialog';
import { useModelSession } from './session';
import './model.css';

type Tab = 'json' | 'form' | 'preview' | 'gizmo' | 'variants';

export function ModelEditor(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const info = useProjectStore((s) => s.info);
  const projectFile = info?.filePath ?? null;

  const load = useModelSession((s) => s.load);
  const reset = useModelSession((s) => s.reset);
  const sessionPath = useModelSession((s) => s.path);
  const kind = useModelSession((s) => s.kind);
  const model = useModelSession((s) => s.model);
  const blockstate = useModelSession((s) => s.blockstate);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const previewElements = useModelSession((s) => s.previewElements);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const issues = useModelSession((s) => s.issues);
  const dirty = useModelSession((s) => s.dirty);
  const saving = useModelSession((s) => s.saving);
  const error = useModelSession((s) => s.error);
  const loading = useModelSession((s) => s.loading);
  const undoDepth = useModelSession((s) => s.undoDepth);
  const redoDepth = useModelSession((s) => s.redoDepth);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const rebuildNonce = useModelSession((s) => s.rebuildNonce);
  const focusNonce = useModelSession((s) => s.focusNonce);
  const selectElement = useModelSession((s) => s.selectElement);
  const beginDrag = useModelSession((s) => s.beginDrag);
  const updateDrag = useModelSession((s) => s.updateDrag);
  const endDrag = useModelSession((s) => s.endDrag);
  const undo = useModelSession((s) => s.undo);
  const redo = useModelSession((s) => s.redo);
  const save = useModelSession((s) => s.save);
  const openCreateDialog = useModelSession((s) => s.openCreateDialog);

  const [tab, setTab] = useState<Tab>('form');
  const [snap, setSnap] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);

  const isModel = Boolean(activePath && modelNameFromPath(activePath));
  const isBlockstate = Boolean(activePath && blockstateNameFromPath(activePath));
  const inProject = Boolean(activePath && (info?.files ?? []).some((file) => file.path === activePath));

  // Reset when the project changes (not on every refresh of the same project).
  const lastProjectRef = useRef(projectFile);
  useEffect(() => {
    if (lastProjectRef.current === projectFile) return;
    lastProjectRef.current = projectFile;
    reset();
  }, [projectFile, reset]);

  useEffect(() => {
    if (!activePath) return;
    if (!modelNameFromPath(activePath) && !blockstateNameFromPath(activePath)) return;
    // Non-forced: reopening the same healthy file keeps selection/history.
    void load(activePath);
  }, [activePath, projectFile, load]);

  // Blockstate files open as raw JSON text by default (easy hand-editing);
  // models open on the structured form. Re-evaluated only when the kind changes.
  const kindRef = useRef(kind);
  useEffect(() => {
    if (kindRef.current === kind) return;
    kindRef.current = kind;
    if (kind === 'blockstate') setTab('json');
    else if (kind === 'model') setTab('form');
  }, [kind]);

  useEffect(() => {
    if (focusNonce <= 0) return;
    setTab((current) => (current === 'json' ? (kind === 'blockstate' ? 'variants' : 'form') : current));
  }, [focusNonce, kind]);

  useEffect(() => {
    if (!activePath) return;
    const entry = (info?.files ?? []).find((file) => file.path === activePath);
    useUiStore.getState().setStatus({
      file: activePath,
      size: entry ? `${entry.size} B` : '—',
      zoom: '—',
      coords: '—',
    });
  }, [activePath, info]);

  // Undo/redo keyboard shortcut, scoped to the model editor panel.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      const target = event.target as HTMLElement | null;
      if (target && target.tagName === 'TEXTAREA') return;
      const root = rootRef.current;
      const active = document.activeElement;
      const inside =
        (!!target && !!root?.contains(target)) || (!!active && !!root?.contains(active));
      if (!inside && active !== document.body) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'y' || (key === 'z' && event.shiftKey)) useModelSession.getState().redo();
      else useModelSession.getState().undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!activePath || (!isModel && !isBlockstate)) {
    return (
      <div className="lh-panel" ref={rootRef}>
        <div className="lh-panel-empty">
          <div style={{ fontSize: 28, opacity: 0.4 }}>▦</div>
          <div>从左侧文件树选择 models/ 或 blockstates/ 下的 JSON 文件</div>
          <div className="lh-hint">
            模型编辑器支持 parent 继承、textures 槽位、elements、display，以及 three.js 3D 拖拽。
          </div>
        </div>
      </div>
    );
  }

  const docReady = kind === 'model' ? Boolean(model) : kind === 'blockstate' ? Boolean(blockstate) : false;
  const showJson = tab === 'json' || !docReady;
  const loadingDoc = loading || sessionPath !== activePath;
  const modelTabs: Array<{ id: Tab; label: string; title: string }> = [
    { id: 'json', label: '① JSON', title: 'JSON 往返（宽容解析 + 未知字段保留）' },
    { id: 'form', label: '② 表单', title: '结构化表单 + 实时 3D 预览' },
    { id: 'preview', label: '③ 3D 预览', title: 'three.js 视口预览（OrbitControls）' },
    { id: 'gizmo', label: '④ 拖拽 Gizmo', title: 'TransformControls 拖拽（1/16 吸附 + 撤销联动）' },
  ];
  const blockstateTabs: Array<{ id: Tab; label: string; title: string }> = [
    { id: 'json', label: '① 文本', title: '直接编辑 blockstate 的 JSON 文本' },
    { id: 'variants', label: '② 变体表格', title: 'variants / multipart 表格编辑' },
  ];
  const tabs = kind === 'blockstate' ? blockstateTabs : modelTabs;
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const ownElements = model?.elements ?? [];
  const viewportElements = ownElements.length > 0 ? ownElements : previewElements;
  const inheritedPreview = Boolean(model) && ownElements.length === 0 && viewportElements.length > 0;

  return (
    <div className="lh-panel lh-mpanel" ref={rootRef}>
      <div className="lh-panel-toolbar">
        <span className="lh-mono lh-mpath" title={activePath}>
          {activePath}
        </span>
        <span className="lh-mchip">{kind === 'model' ? '模型' : 'blockstate'}</span>
        {dirty && <span className="lh-mchip warn">未保存</span>}
        {inheritedPreview && (
          <span className="lh-mchip" title="当前文件没有自有 elements，3D 视图显示父模型/内置模板几何，仅用于预览">
            继承几何预览
          </span>
        )}
        {issues.length > 0 && (
          <span className={`lh-mchip ${errorCount > 0 ? 'bad' : 'warn'}`} title="详见右侧模型属性面板">
            校验 {issues.length}
          </span>
        )}
        <div className="lh-toolbar-spacer" />
        <button className="lh-btn sm ghost" disabled={undoDepth === 0} onClick={() => undo()} title="撤销（Ctrl+Z）">
          撤销 {undoDepth > 0 ? `(${undoDepth})` : ''}
        </button>
        <button className="lh-btn sm ghost" disabled={redoDepth === 0} onClick={() => redo()} title="重做（Ctrl+Shift+Z）">
          重做 {redoDepth > 0 ? `(${redoDepth})` : ''}
        </button>
        <button className="lh-btn sm primary" disabled={!dirty || saving} onClick={() => void save()} title="写入项目文件并标记为已修改">
          {saving ? '保存中…' : '保存'}
        </button>
        <button
          className="lh-btn sm"
          onClick={() => openCreateDialog(isModel && !inProject ? activePath : null)}
          title="选择模板与贴图创建新的方块模型"
        >
          新建方块模型
        </button>
      </div>

      <div className="lh-mtabs">
        {tabs.map((item) => (
          <button
            key={item.id}
            className={`lh-mtab ${tab === item.id ? 'active' : ''}`}
            title={item.title}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
        {tab === 'gizmo' && (
          <label className="lh-check-row lh-mtab-extra" title="拖拽与表单数值都吸附到 1/16 方块">
            <input type="checkbox" checked={snap} onChange={(event) => setSnap(event.target.checked)} />
            吸附 1/16
          </label>
        )}
      </div>

      {isModel && !inProject && (
        <div className="lh-mbanner">
          该模型路径在项目中尚不存在：<span className="lh-mono">{activePath}</span>
          <button className="lh-btn sm primary" onClick={() => openCreateDialog(activePath)}>
            按此路径新建
          </button>
        </div>
      )}
      {isBlockstate && !inProject && (
        <div className="lh-mbanner">该 blockstate 路径在项目中尚不存在：<span className="lh-mono">{activePath}</span></div>
      )}
      {error && (
        <div className="lh-mbanner error">
          <span>{error}</span>
          <button className="lh-btn sm ghost" onClick={() => void load(activePath, { force: true })}>
            重新读取
          </button>
        </div>
      )}

      <div className={`lh-mcontent ${showJson ? 'json' : ''}`}>
        {loadingDoc ? (
          <div className="lh-panel-empty">
            <div className="lh-spinner" />
            <div>读取模型…</div>
          </div>
        ) : showJson ? (
          <JsonPanel />
        ) : kind === 'blockstate' ? (
          <BlockstateForm />
        ) : (
          <div className="lh-mworkspace">
            <div className="lh-mviewport-wrap">
              <ModelViewport
                model={model!}
                elements={viewportElements}
                textures={effectiveTextures}
                selectedElement={selectedElement}
                gizmo={tab === 'gizmo'}
                snap={snap}
                textureEpoch={textureEpoch}
                rebuildNonce={rebuildNonce}
                onSelectElement={(index) => selectElement(ownElements.length > 0 ? index : -1)}
                onDragStart={(index) => {
                  selectElement(index);
                  beginDrag(index);
                }}
                onDragUpdate={updateDrag}
                onDragEnd={endDrag}
              />
            </div>
            {(tab === 'form' || tab === 'gizmo') && (
              <aside className="lh-mformpane lh-scroll">
                <div className="lh-mpane-title">
                  {tab === 'gizmo' ? '拖拽 Gizmo（选中元素整体平移）' : '结构化表单'}
                  <span className="lh-hint">
                    {tab === 'gizmo'
                      ? inheritedPreview
                        ? '继承几何仅供预览；先新增自有 element 才能拖拽'
                        : '松手提交一次历史；Ctrl+Z 撤销'
                      : '改动实时同步到 3D 视图'}
                  </span>
                </div>
                <FormPanel />
              </aside>
            )}
          </div>
        )}
      </div>

      <NewModelDialog />
      {tab === 'preview' && (
        <div className="lh-mpreview-note">
          <span>③ 只读预览：点击元素高亮 · 拖拽旋转 · 滚轮缩放。</span>
          <span className="lh-hint">
            选中块在「④ 拖拽 Gizmo」中可用 TransformControls 平移；display 各槽位在表单中编辑。
          </span>
        </div>
      )}
    </div>
  );
}
