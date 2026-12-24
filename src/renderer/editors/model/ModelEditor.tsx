// Model workspace (design mock 1).
//
// A model / blockstate file renders as a 46px vertical tool rail plus a 3D
// canvas. The old embedded toolbar / ①JSON ②表单 ③预览 ④拖拽 tabs / right form
// pane / preview note are gone: JSON + text editing live in the workspace's
// top tabs, while element and property editing live in the right sidebar.
//
// blockstate files are not models: they show a short prompt that points at the
// top 「JSON 表单 / 文本」 tabs instead of a 3D canvas.

import { useEffect, useRef, useState } from 'react';
import {
  type Vec3,
  blockstateNameFromPath,
  modelNameFromPath,
} from '@shared/model/modelFormat';
import { resolveEditableTextureModels } from '../preview/previewModels';
import type { EditablePreviewModel } from '../preview/previewModelChoices';
import { ModelChoiceDialog } from '../../components/workspace/ModelChoiceDialog';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useQueueStore } from '../../store/queueStore';
import { navigateQueue } from '../../queue/queueNavigation';
import { matchesShortcut } from '../../shortcuts';
import { showModelWorkspaceTab } from '../../components/workspace/ModelWorkspaceSidebar';
import {
  createGroup,
  groupMembersFromSelection,
  nextGroupName,
  readModelGroups,
  useElementGroupSelectionStore,
  writeModelGroups,
} from './elementGroups';
import { ModelToolRail } from './components/ModelToolRail';
import {
  ModelViewport,
  type ModelTool,
  type ModelViewportHandle,
} from './components/ModelViewport';
import { NewModelDialog } from './components/NewModelDialog';
import { useModelWorkspaceStore } from './state/workspaceStore';
import { useModelSession } from './session';
import { discardTextureModel, switchBoundModel } from './switchBoundModel';
import { useModelAssetDrop } from './modelTextureActions';
import { editorViews } from '../editorViews';
import './model.css';

/**
 * Opens the model sidebar's 属性 tab. The sidebar (owned by the workspace
 * agent) exports `showModelWorkspaceTab` for exactly this; a DOM click remains
 * as a fallback so the canvas does not depend on one implementation detail.
 */
function revealModelPropertiesTab(): void {
  // The model sidebar exports this integration hook (see ModelWorkspaceSidebar):
  // it switches 元素/属性 without touching any store contract.
  showModelWorkspaceTab('props');
  window.dispatchEvent(
    new CustomEvent('linghue:model-workspace-tab', { detail: { tab: 'properties' } }),
  );
  // Fallback when the sidebar implementation is replaced: click its 属性 tab.
  const sidebar = document.querySelector<HTMLElement>('.lh-workspace-sidebar');
  if (!sidebar) return;
  const direct = sidebar.querySelector<HTMLElement>(
    '[data-model-sidebar-tab="properties"], [data-model-sidebar-tab="props"], [data-sidebar-tab="props"], [data-tab="properties"]',
  );
  if (direct) {
    direct.click();
    return;
  }
  if (sidebar.querySelector('.lh-mws-tab.active')?.textContent?.trim() === '属性') return;
  const button = [...sidebar.querySelectorAll<HTMLElement>('button')].find((item) => {
    const text = (item.textContent ?? '').trim();
    return text === '属性' && !item.hasAttribute('disabled');
  });
  button?.click();
}

function WarningTriangle({ active }: { active: boolean }): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
      <path
        d="M12 2.4 23 21.3H1Z"
        fill={active ? '#e8913a' : '#35434a'}
        stroke={active ? '#f2a24f' : '#415155'}
        strokeWidth="0.8"
        strokeLinejoin="round"
      />
      <path
        d="M12 8.9v5.6"
        stroke={active ? '#07131d' : '#637175'}
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <circle cx="12" cy="17.8" r="1.15" fill={active ? '#07131d' : '#637175'} />
    </svg>
  );
}

export function ModelEditor(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const modelBinding = useUiStore((s) => s.modelReturnTarget);
  const info = useProjectStore((s) => s.info);
  const projectFile = info?.filePath ?? null;
  const openEditor = useUiStore((s) => s.openEditor);

  const load = useModelSession((s) => s.load);
  const sessionPath = useModelSession((s) => s.path);
  const kind = useModelSession((s) => s.kind);
  const textureDraft = useModelSession(s => s.textureDraft);
  const model = useModelSession((s) => s.model);
  const blockstate = useModelSession((s) => s.blockstate);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const previewElements = useModelSession((s) => s.previewElements);
  const templatePreview = useModelSession(s =>
    s.parents.find(parent => !parent.model || parent.model.elements?.length)?.model === null);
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
  const selectElement = useModelSession((s) => s.selectElement);
  const selectFace = useModelSession((s) => s.selectFace);
  const toggleFace = useModelSession((s) => s.toggleFace);
  const beginDrag = useModelSession((s) => s.beginDrag);
  const updateDrag = useModelSession((s) => s.updateDrag);
  const endDrag = useModelSession((s) => s.endDrag);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const undo = useModelSession((s) => s.undo);
  const redo = useModelSession((s) => s.redo);
  const save = useModelSession((s) => s.save);
  const openCreateDialog = useModelSession((s) => s.openCreateDialog);

  const queueTotal = useQueueStore((s) => s.queue.length);
  const queueIndex = useQueueStore((s) => s.index);
  const queuePosition = queueTotal === 0 ? 0 : Math.min(queueIndex + 1, queueTotal);

  const hiddenElements = useModelWorkspaceStore((s) => s.hiddenElements);

  const [tool, setTool] = useState<ModelTool>(() => editorViews.get(projectFile).modelTool ?? 'move');
  const [switchChoices, setSwitchChoices] = useState<EditablePreviewModel[] | null>(null);
  const [findingModels, setFindingModels] = useState(false);
  const boundModel = modelBinding?.projectPath === projectFile && modelBinding.modelPath === activePath ? modelBinding : null;
  const [vertexSnap, setVertexSnap] = useState(() => editorViews.get(projectFile).snap ?? true);
  const viewportRef = useRef<ModelViewportHandle>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Round 2 M3: internal texture/model drags, OS file drops and Ctrl+V paste.
  const assetDrop = useModelAssetDrop();

  const findModelsToSwitch = async (): Promise<void> => {
    if (!info || !boundModel || findingModels) return;
    setFindingModels(true);
    try {
      const choices = await resolveEditableTextureModels(info, boundModel.texturePath);
      const project = useProjectStore.getState();
      const ui = useUiStore.getState();
      if (project.activePath !== boundModel.modelPath || project.info?.filePath !== boundModel.projectPath
        || ui.modelReturnTarget !== boundModel || ui.activeEditor !== 'model') return;
      if (choices.some((choice) => choice.path !== boundModel.modelPath)) setSwitchChoices(choices);
      else ui.notify('info', '当前贴图只匹配到这一个可编辑模型');
    } catch {
      useUiStore.getState().notify('warning', '暂时无法读取关联模型');
    } finally {
      setFindingModels(false);
    }
  };

  const isModel = Boolean(activePath && modelNameFromPath(activePath));
  const isBlockstate = Boolean(activePath && blockstateNameFromPath(activePath));
  const inProject = Boolean(activePath && (info?.files ?? []).some((file) => file.path === activePath));

  useEffect(() => {
    const prefs = editorViews.get(projectFile);
    setTool(prefs.modelTool ?? 'move');
    setVertexSnap(prefs.snap ?? true);
    setSwitchChoices(null);
  }, [projectFile]);

  useEffect(() => {
    if (!activePath) return;
    if (!modelNameFromPath(activePath) && !blockstateNameFromPath(activePath)) return;
    // Non-forced: reopening the same healthy file keeps selection/history.
    void load(activePath);
  }, [activePath, projectFile, load]);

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

  // Undo/redo, delete-selection and group-selection keyboard shortcuts, scoped
  // to the model workspace. Bindings come from the shared registry (Settings →
  // 快捷键), with a second editable redo binding so Ctrl+Shift+Z keeps working.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const undo = matchesShortcut(event, 'model.undo');
      const redo =
        matchesShortcut(event, 'model.redo') || matchesShortcut(event, 'model.redoAlt');
      const remove = matchesShortcut(event, 'model.deleteElement');
      const group = matchesShortcut(event, 'model.groupElements');
      if (!undo && !redo && !remove && !group) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (remove || group) {
        if (useUiStore.getState().activeEditor !== 'model') return;
        // A modal (import / create / settings…) owns the keyboard while open.
        if (document.querySelector('.lh-modal-backdrop')) return;
        // Never steal Delete from the project tree / texture editor.
        if (target?.closest('.lh-project-tree, .lh-tree-embedded, .lh-tex-editor')) return;
      }
      const root = rootRef.current;
      const active = document.activeElement;
      const insideRoot =
        (!!target && !!root?.contains(target)) || (!!active && !!root?.contains(active));
      // Delete / group also fire while the model sidebar has focus; undo / redo
      // keep the original canvas-only scope so a texture sidebar cannot undo the
      // model document.
      const insideSidebar =
        !!target?.closest('.lh-workspace-sidebar') ||
        !!active?.closest('.lh-workspace-sidebar');
      const inside = insideRoot || ((remove || group) && insideSidebar);
      if (!inside && active !== document.body) return;

      if (remove) {
        const session = useModelSession.getState();
        const count = session.model?.elements?.length ?? 0;
        const indexes = groupMembersFromSelection(
          useModelWorkspaceStore.getState().selectedElements,
          session.selectedElement,
          count,
        );
        if (indexes.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const removed = session.deleteElements(indexes);
        if (removed > 1) {
          useUiStore
            .getState()
            .notify('success', `已删除 ${removed} 个元素`, '可 Ctrl+Z 撤销');
        }
        return;
      }

      if (group) {
        const session = useModelSession.getState();
        const count = session.model?.elements?.length ?? 0;
        const members = groupMembersFromSelection(
          useModelWorkspaceStore.getState().selectedElements,
          session.selectedElement,
          count,
        );
        event.preventDefault();
        event.stopPropagation();
        if (!session.path || members.length === 0) {
          useUiStore
            .getState()
            .notify('warning', '没有可打组的元素', '先选择元素，支持 Ctrl / Shift 多选');
          return;
        }
        const groups = readModelGroups(session.path, count);
        const created = createGroup(groups, nextGroupName(groups), members);
        void writeModelGroups(session.path, created.groups, count);
        // Selecting the first member collapses the multi-selection; select the
        // new group afterwards so its row stays highlighted (same as the row UI).
        session.selectElement(members[0]);
        useElementGroupSelectionStore.getState().select(created.group.id);
        useUiStore
          .getState()
          .notify('success', `已创建组「${created.group.name}」`, `${members.length} 个元素`);
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (redo) useModelSession.getState().redo();
      else useModelSession.getState().undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!activePath || (!isModel && !isBlockstate)) {
    return (
      <div className="lh-panel lh-mmodel" ref={rootRef} {...assetDrop.dropProps}>
        <div className="lh-panel-empty">
          <div style={{ fontSize: 28, opacity: 0.4 }}>▦</div>
          <div>请选择模型或方块状态文件</div>
        </div>
        {assetDrop.overlay}
      </div>
    );
  }

  const docReady = kind === 'model' ? Boolean(model) : kind === 'blockstate' ? Boolean(blockstate) : false;
  const loadingDoc = loading || sessionPath !== activePath || (!docReady && !error);

  if (isBlockstate) {
    return (
      <div
        className="lh-panel lh-mpanel lh-mmodel lh-mmodel-simple"
        ref={rootRef}
        {...assetDrop.dropProps}
      >
        <div className="lh-mmodel-blockstate">
          <div className="lh-mmodel-blockstate-mark">▤</div>
          <div className="lh-mmodel-blockstate-title">方块状态文件</div>
          <div className="lh-mmodel-blockstate-path lh-mono" title={activePath}>
            {activePath}
          </div>
          {error && <div className="lh-mmodel-inline-error">{error}</div>}
          <div className="lh-mmodel-actions">
            <button className="lh-btn sm primary" onClick={() => openEditor('json')}>
              打开 JSON 表单
            </button>
            <button className="lh-btn sm" onClick={() => openEditor('text')}>
              打开文本
            </button>
            <button className="lh-btn sm ghost" onClick={() => void load(activePath, { force: true })}>
              重新读取
            </button>
            <span className="lh-mmodel-queue-nav">
              <span className="lh-hint">{queueTotal > 0 ? `绘制队列 ${queuePosition} / ${queueTotal}` : '无绘制队列'}</span>
              <button
                className="lh-btn sm ghost"
                disabled={queuePosition <= 1}
                title="上一项（保存当前模型后翻页）"
                onClick={() => void navigateQueue('prev')}
              >
                ◀ 上一项
              </button>
              <button
                className="lh-btn sm ghost"
                disabled={queueTotal === 0 || queuePosition >= queueTotal}
                title="下一项（保存当前模型后翻页）"
                onClick={() => void navigateQueue('next')}
              >
                下一项 ▶
              </button>
            </span>
          </div>
          {!inProject && (
            <div className="lh-mmodel-inline-warn">项目中未找到此文件。</div>
          )}
        </div>
        {!textureDraft && <NewModelDialog />}
        {assetDrop.overlay}
      </div>
    );
  }

  const ownElements = model?.elements ?? [];
  const viewportElements = ownElements.length > 0 ? ownElements : previewElements;
  const inheritedPreview = Boolean(model) && ownElements.length === 0 && viewportElements.length > 0;
  const selectedHidden = selectedElement >= 0 && hiddenElements.includes(selectedElement);
  const canTransform = Boolean(model && ownElements.length > 0 && selectedElement >= 0 && !selectedHidden);
  const issueCount = issues.length;

  return (
    <div className="lh-panel lh-mpanel lh-mmodel" ref={rootRef} {...assetDrop.dropProps}>
      <div className="lh-mmodel-workspace">
        <ModelToolRail
          tool={tool}
          onToolChange={value => {
            editorViews.set(projectFile, '', { modelTool: value });
            setTool(value);
          }}
          vertexSnap={vertexSnap}
          onToggleVertexSnap={() => {
            editorViews.set(projectFile, '', { snap: !vertexSnap });
            setVertexSnap(!vertexSnap);
          }}
          canTransform={canTransform}
          canUndo={undoDepth > 0}
          canRedo={redoDepth > 0}
          dirty={dirty}
          saving={saving}
          onUndo={() => undo()}
          onRedo={() => redo()}
          onSave={() => void save()}
          onFitView={() => viewportRef.current?.resetView()}
          textureDraft={Boolean(textureDraft)}
          onNewModel={textureDraft ? undefined : () => openCreateDialog(isModel && !inProject ? activePath : null)}
          queuePosition={queuePosition}
          queueTotal={queueTotal}
          onQueuePrev={() => void navigateQueue('prev')}
          onQueueNext={() => void navigateQueue('next')}
        />

        <div className="lh-mmodel-canvas">
          {boundModel && (
            <button type="button" className="lh-btn sm lh-mmodel-switch-model"
              disabled={findingModels || saving || loading} onClick={() => void findModelsToSwitch()}>
              {findingModels ? '查找中…' : '切换模型'}
            </button>
          )}
          {boundModel && switchChoices && (
            <ModelChoiceDialog models={switchChoices} currentPath={activePath}
              onClose={() => setSwitchChoices(null)} onChoose={path => {
                setSwitchChoices(null);
                void switchBoundModel(boundModel, path);
              }} />
          )}
          {loadingDoc ? (
            <div className="lh-mmodel-loading">
              <div className="lh-spinner" />
              <span>读取模型…</span>
            </div>
          ) : model ? (
            <ModelViewport
              key={JSON.stringify([projectFile, sessionPath])}
              projectFile={projectFile}
              modelPath={sessionPath}
              ref={viewportRef}
              model={model}
              elements={viewportElements}
              textures={effectiveTextures}
              selectedElement={selectedElement}
              tool={tool}
              vertexSnap={vertexSnap}
              hiddenElements={hiddenElements}
              textureEpoch={textureEpoch}
              rebuildNonce={rebuildNonce}
              onSelectElement={(index) => selectElement(ownElements.length > 0 ? index : -1)}
              onSelectFace={(face, multi) => multi ? toggleFace(face) : selectFace(face)}
              onDragStart={(index) => {
                selectElement(index);
                beginDrag(index);
              }}
              onDragUpdate={updateDrag}
              onDragEnd={endDrag}
              onRotationCommit={(index, rotation) => {
                mutateModel((draft) => {
                  const element = draft.elements?.[index];
                  if (element) element.rotation = rotation;
                });
              }}
              onResizeCommit={(index, from, to) => {
                mutateModel((draft) => {
                  const element = draft.elements?.[index];
                  if (!element) return;
                  element.from = [from[0], from[1], from[2]] as Vec3;
                  element.to = [to[0], to[1], to[2]] as Vec3;
                });
              }}
              onPivotSet={(index, origin) => {
                mutateModel((draft) => {
                  const element = draft.elements?.[index];
                  if (!element) return;
                  if (element.rotation) {
                    element.rotation = { ...element.rotation, origin: [origin[0], origin[1], origin[2]] as Vec3 };
                  } else {
                    element.rotation = {
                      origin: [origin[0], origin[1], origin[2]] as Vec3,
                      axis: 'y',
                      angle: 0,
                    };
                  }
                });
              }}
            />
          ) : (
            <div className="lh-mmodel-loaderror">
              <div className="lh-mmodel-loaderror-title">无法读取模型</div>
              <div className="lh-mmodel-loaderror-text">{error ?? '文件内容无法解析为方块模型。'}</div>
              <div className="lh-mmodel-actions">
                <button className="lh-btn sm primary" onClick={() => void load(activePath, { force: true })}>
                  重新读取
                </button>
                <button className="lh-btn sm" onClick={() => openEditor('json')}>
                  用 JSON 表单编辑
                </button>
                <button className="lh-btn sm" onClick={() => openEditor('text')}>
                  用文本编辑
                </button>
              </div>
            </div>
          )}

          {!loadingDoc && model && (
            <div className="lh-mmodel-notices">
              {inheritedPreview && (
                <div className="lh-mmodel-float-note" title="预览形状不会写入模型">
                  {templatePreview ? '缺少父模型，显示近似形状' : '父模型预览'} · 新增元素后可编辑
                </div>
              )}
              {textureDraft ? (
                <div className="lh-mmodel-float-note warn lh-mmodel-texture-draft">
                  <div>
                    <strong>临时模型</strong> · {textureDraft.label}
                    <div className="lh-mono" title={activePath}>{activePath}</div>
                    <span>{inProject ? '此路径已有文件，无法覆盖。' : '确认创建后写入项目。'}</span>
                  </div>
                  <button type="button" className="lh-btn sm primary" disabled={saving}
                    onClick={() => void save()}>{saving ? '创建中…' : '创建模型'}</button>
                  <button type="button" className="lh-btn sm ghost" disabled={saving}
                    onClick={() => discardTextureModel()}>放弃并返回贴图</button>
                </div>
              ) : !inProject && (
                <div className="lh-mmodel-float-note warn">
                  项目中未找到此模型
                  <button
                    className="lh-btn sm primary"
                    onClick={() => openCreateDialog(activePath)}
                    title="按当前路径创建一个新的方块模型"
                  >
                    按此路径新建
                  </button>
                </div>
              )}
              {error && (
                <div className="lh-mmodel-float-note error">
                  <span>{error}</span>
                  {!textureDraft && <button className="lh-btn sm ghost" onClick={() => void load(activePath, { force: true })}>
                    重新读取
                  </button>}
                </div>
              )}
            </div>
          )}

          {!loadingDoc && model && (
            <div className="lh-mmodel-drop-tip" title="拖入贴图绑定选中面，拖入模型合并元素。Ctrl+Z 撤销">
              拖入贴图或模型 · Ctrl+V 粘贴
            </div>
          )}

          <button
            type="button"
            className={`lh-mmodel-issues${issueCount > 0 ? ' has-issues' : ''}`}
            title={
              issueCount > 0
                ? `${issueCount} 个异常 · 查看属性`
                : '校验通过 · 查看属性'
            }
            onClick={revealModelPropertiesTab}
          >
            <span className="lh-mmodel-issues-text">{issueCount} 个异常</span>
            <WarningTriangle active={issueCount > 0} />
          </button>
        </div>
      </div>

      {!textureDraft && <NewModelDialog />}
      {assetDrop.overlay}
    </div>
  );
}
