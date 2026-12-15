// Right sidebar for model / blockstate files in the workspace.
//
// Design reference: 图 1（元素态） / 图 2（属性态）. Width 340, the 46px tab row
// lines up with `WorkspaceTabs`. It replaces the texture 画板/属性 panel only for
// `*/models/*.json` and `*/blockstates/*.json`; the texture sidebar code stays
// untouched.
//
// All edits go through `useModelSession().mutateModel`, so they participate in
// the model editor's undo/redo history and are persisted by the normal save.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type ModelDocIssue,
  type ModelElement,
  blockstateNameFromPath,
  createElement,
  modelNameFromPath,
  resolveFaceTexture,
  textureRefToPath,
} from '@shared/model/modelFormat';
import type { ModelElementGroup } from '@shared/types';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useTextureEditorStore } from '../../editors/texture/state/editorStore';
import { useModelSession } from '../../editors/model/session';
import { useModelWorkspaceStore } from '../../editors/model/state/workspaceStore';
import {
  copyModelElement,
  copyModelGroup,
  pasteModelElement,
  useModelAssetDrop,
} from '../../editors/model/modelTextureActions';
import {
  canPasteElementInto,
  useElementClipboardStore,
} from '../../editors/model/elementClipboard';
import {
  addElementsToGroup,
  createGroup,
  deleteGroup,
  groupMembersFromSelection,
  groupsForModel,
  nextGroupName,
  orderedElementIndexes,
  removeElementsFromGroup,
  renameGroup,
  setGroupCollapsed,
  ungroupedElementIndexes,
  useElementGroupSelectionStore,
  writeModelGroups,
} from '../../editors/model/elementGroups';
import { applyRangeSelection } from '../../utils/rangeSelection';
import { assetDragPayload, setAssetDragData } from '../../utils/assetTransfer';
import { HorizontalSplit } from './HorizontalSplit';
import {
  TextureSlotThumb,
} from '../../editors/model/components/FaceTexturePreview';
import { FACE_LABELS, FacePanel } from '../../editors/model/components/FacePanel';
import { FacePropertyTable } from '../../editors/model/components/FacePropertyTable';
import { TextureArea } from '../../editors/model/components/TextureDialogs';
import { openTextureInEditor } from '../../editors/model/components/TextureThumb';
import { deleteTextureVariants, inspectProjectTexture } from '../../utils/textureAsset';
// Group rows / inline rename styles live with the model editor styles; import
// them here so the sidebar is styled even while the 3D editor is unmounted.
import '../../editors/model/model.css';
import './modelWorkspaceSidebar.css';

export type ModelSidebarTab = 'elements' | 'props';
type FaceTab = 'texture' | 'face';

/**
 * Model path that currently owns `useModelWorkspaceStore.selectedElements`.
 * Module-level on purpose: it survives sidebar unmounts (e.g. switching to a
 * texture file and back), so a selection can never leak into another model.
 */
let elementSelectionOwnerPath: string | null = null;

/** 贴图 / 面属性 sub-tabs shared by the 元素 and 属性 pages. */
function FaceSubtabs({
  sub,
  onChange,
}: {
  sub: FaceTab;
  onChange(sub: FaceTab): void;
}): React.ReactElement {
  return (
    <div className="lh-mws-subtabs" role="tablist" aria-label="模型面视图">
      <button
        type="button"
        role="tab"
        aria-selected={sub === 'texture'}
        className={`lh-mws-subtab${sub === 'texture' ? ' active' : ''}`}
        onClick={() => onChange('texture')}
      >
        贴图
      </button>
      <span className="lh-mws-subtab-sep" aria-hidden="true" />
      <button
        type="button"
        role="tab"
        aria-selected={sub === 'face'}
        className={`lh-mws-subtab${sub === 'face' ? ' active' : ''}`}
        onClick={() => onChange('face')}
      >
        面属性
      </button>
      <span className="lh-mws-subtab-sep" aria-hidden="true" />
    </div>
  );
}

/** window event used by the canvas to open the 属性 tab (see `showModelWorkspaceTab`). */
export const MODEL_SIDEBAR_TAB_EVENT = 'linghue:model-sidebar-tab';

/** Opens the model sidebar on a specific tab (no-op while the sidebar is unmounted). */
export function showModelWorkspaceTab(tab: ModelSidebarTab): void {
  window.dispatchEvent(new CustomEvent<ModelSidebarTab>(MODEL_SIDEBAR_TAB_EVENT, { detail: tab }));
}

/** True for `assets/<ns>/models/**.json` and `assets/<ns>/blockstates/**.json`. */
export function isModelWorkspacePath(path: string | null | undefined): boolean {
  if (!path) return false;
  return /\/(?:models|blockstates)\/.*\.json$/i.test(path.replace(/\\/g, '/'));
}

function elementLabel(element: ModelElement | null, index: number): string {
  return element?.name ?? `Element ${index + 1}`;
}

// ---------------------------------------------------------------------------
// Top-level sidebar
// ---------------------------------------------------------------------------

export function ModelWorkspaceSidebar({ path }: { path: string }): React.ReactElement {
  const [tab, setTab] = useState<ModelSidebarTab>('elements');

  const sessionPath = useModelSession((s) => s.path);
  const kind = useModelSession((s) => s.kind);
  const model = useModelSession((s) => s.model);
  const blockstate = useModelSession((s) => s.blockstate);
  const loading = useModelSession((s) => s.loading);
  const error = useModelSession((s) => s.error);
  const load = useModelSession((s) => s.load);
  const focusNonce = useModelSession((s) => s.focusNonce);
  const loadNonce = useModelSession((s) => s.loadNonce);
  const clearHiddenElements = useModelWorkspaceStore((s) => s.clearHiddenElements);
  const clearElementSelection = useModelWorkspaceStore((s) => s.clearElementSelection);
  // Drag & drop / Ctrl+V are shared with the model panel itself, so dropping on
  // the right 贴图 area behaves exactly like dropping on the 3D canvas.
  const assetDrop = useModelAssetDrop();

  const supported = Boolean(modelNameFromPath(path) ?? blockstateNameFromPath(path));
  const current = sessionPath === path;
  // Never show another file's model while the session is still switching.
  const ready =
    current && (kind === 'model' ? Boolean(model) : kind === 'blockstate' ? Boolean(blockstate) : false);
  const pending = supported && (loading || !current);

  // The sidebar may be the first component to touch the file (e.g. the canvas
  // editor is closed); mirror `ModelSidebar`'s load-on-demand behaviour.
  useEffect(() => {
    if (!supported || sessionPath === path) return;
    void load(path);
  }, [path, sessionPath, supported, load]);

  // Visibility and the 元素/属性 tab reset when another file is selected. The
  // element multi-selection is reset by the path-tracking effect below.
  const lastPathRef = useRef(path);
  useEffect(() => {
    if (lastPathRef.current === path) return;
    lastPathRef.current = path;
    clearHiddenElements();
    setTab('elements');
  }, [path, clearHiddenElements]);

  // Element multi-selection belongs to one model path. This also runs on a
  // fresh mount, so a selection made before the sidebar was unmounted cannot
  // leak into another model's rows.
  useEffect(() => {
    if (elementSelectionOwnerPath === path) return;
    elementSelectionOwnerPath = path;
    clearElementSelection();
  }, [path, clearElementSelection]);

  // A fresh document load also drops stale hidden-element indices and any
  // multi-selection (element indices belong to the previous document).
  const lastLoadNonceRef = useRef(loadNonce);
  useEffect(() => {
    if (loadNonce === lastLoadNonceRef.current) return;
    lastLoadNonceRef.current = loadNonce;
    clearHiddenElements();
    clearElementSelection();
  }, [loadNonce, clearHiddenElements, clearElementSelection]);

  // Clicking a validation issue (canvas or issue list) focuses the properties.
  const lastFocusRef = useRef(focusNonce);
  useEffect(() => {
    if (focusNonce === lastFocusRef.current) return;
    lastFocusRef.current = focusNonce;
    setTab('props');
  }, [focusNonce]);

  // Integration point for the canvas: `showModelWorkspaceTab('props')`.
  useEffect(() => {
    const onTabEvent = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (detail === 'elements' || detail === 'props') setTab(detail);
    };
    window.addEventListener(MODEL_SIDEBAR_TAB_EVENT, onTabEvent);
    return () => window.removeEventListener(MODEL_SIDEBAR_TAB_EVENT, onTabEvent);
  }, []);

  return (
    <aside
      className={`lh-workspace-sidebar lh-mws lh-mws-drop-host${
        assetDrop.dragging && !assetDrop.overTexture ? ' is-drop-target' : ''
      }${assetDrop.overTexture ? ' is-texture-drop-target' : ''}`}
      aria-label="模型元素与属性"
      {...assetDrop.dropProps}
    >
      <div className="lh-mws-tabs" role="tablist" aria-label="模型侧栏面板">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'elements'}
          data-model-sidebar-tab="elements"
          className={`lh-mws-tab${tab === 'elements' ? ' active' : ''}`}
          onClick={() => setTab('elements')}
        >
          元素
        </button>
        <span className="lh-mws-tab-sep" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'props'}
          data-model-sidebar-tab="properties"
          className={`lh-mws-tab${tab === 'props' ? ' active' : ''}`}
          onClick={() => setTab('props')}
        >
          属性
        </button>
        <span className="lh-mws-tab-sep" aria-hidden="true" />
      </div>

      {!supported ? (
        <div className="lh-mws-body">
          <div className="lh-mws-empty">
            <div className="lh-mws-empty-title">无法打开该文件</div>
            <div className="lh-mws-note">仅支持 assets/&lt;命名空间&gt;/models 或 blockstates 下的 JSON 文件。</div>
          </div>
        </div>
      ) : !ready ? (
        <SessionState
          path={path}
          pending={pending}
          error={error}
          onRetry={() => {
            void load(path, { force: true });
          }}
        />
      ) : kind === 'blockstate' ? (
        <BlockstatePage path={path} />
      ) : tab === 'elements' ? (
        <ElementsPage
          path={path}
          onOpenProps={() => setTab('props')}
          textureDropActive={assetDrop.overTexture}
        />
      ) : (
        <PropertiesPage path={path} textureDropActive={assetDrop.overTexture} />
      )}
      {assetDrop.overlay}
    </aside>
  );
}

function SessionState(props: {
  path: string;
  pending: boolean;
  error: string | null;
  onRetry(): void;
}): React.ReactElement {
  return (
    <div className="lh-mws-body">
      <div className="lh-mws-empty">
        {props.pending ? (
          <>
            <span className="lh-mws-spinner" aria-hidden="true" />
            <div className="lh-mws-empty-title">读取模型…</div>
          </>
        ) : props.error ? (
          <>
            <div className="lh-mws-empty-title">无法读取该文件</div>
            <div className="lh-mws-note">{props.error}</div>
            <button type="button" className="lh-mws-wide-btn" onClick={props.onRetry}>
              重新读取
            </button>
          </>
        ) : (
          <>
            <div className="lh-mws-empty-title">未加载模型</div>
            <div className="lh-mws-note">选择 assets/&lt;命名空间&gt;/models 或 blockstates 下的 JSON 文件。</div>
          </>
        )}
        <div className="lh-mws-note lh-mono" title={props.path}>
          {props.path}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 元素 page
// ---------------------------------------------------------------------------

/** Stable empty list so the group memo keeps a stable dependency while unloaded. */
const NO_ELEMENTS: ModelElement[] = [];

type RenameTarget = { kind: 'group'; id: string } | { kind: 'element'; index: number };

/**
 * Inline rename input shared by group and element rows.
 *
 * Enter commits (through blur), Esc cancels (through blur), plain blur commits;
 * the ref stops the Esc blur from committing the cancelled text. IME composing
 * keys are left to the input so Chinese names can be typed.
 */
function InlineRename(props: {
  value: string;
  placeholder?: string;
  onChange(value: string): void;
  onCommit(): void;
  onCancel(): void;
}): React.ReactElement {
  const cancelledRef = useRef(false);
  return (
    <input
      className="lh-mws-rename-input"
      value={props.value}
      placeholder={props.placeholder}
      autoFocus
      spellCheck={false}
      onFocus={(event) => event.currentTarget.select()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          cancelledRef.current = true;
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (cancelledRef.current) {
          cancelledRef.current = false;
          props.onCancel();
          return;
        }
        props.onCommit();
      }}
    />
  );
}

function ElementsPage({
  path,
  onOpenProps,
  textureDropActive,
}: {
  path: string;
  onOpenProps(): void;
  textureDropActive: boolean;
}): React.ReactElement {
  const [sub, setSub] = useState<FaceTab>('texture');
  /** `null` = no inline editor; one target at a time (group or element). */
  const [rename, setRename] = useState<{ target: RenameTarget; value: string } | null>(null);
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const issues = useModelSession((s) => s.issues);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const selectElement = useModelSession((s) => s.selectElement);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const hiddenElements = useModelWorkspaceStore((s) => s.hiddenElements);
  const toggleElementVisibility = useModelWorkspaceStore((s) => s.toggleElementVisibility);
  const selectedElements = useModelWorkspaceStore((s) => s.selectedElements);
  const setSelectedElements = useModelWorkspaceStore((s) => s.setSelectedElements);
  const clearElementSelection = useModelWorkspaceStore((s) => s.clearElementSelection);
  const copiedItem = useElementClipboardStore((s) => s.copied);
  const settings = useProjectStore((s) => s.info?.config.settings);
  const selectedGroupId = useElementGroupSelectionStore((s) => s.selectedGroupId);
  const selectGroup = useElementGroupSelectionStore((s) => s.select);
  const clearGroupSelection = useElementGroupSelectionStore((s) => s.clear);
  const listRef = useRef<HTMLDivElement>(null);
  /** Start point of a Shift range: the last plain click in this list. */
  const anchorRef = useRef<string | null>(null);

  const elements = model?.elements ?? NO_ELEMENTS;
  // Multi-selection wins; an empty multi-selection falls back to the primary
  // element. Used by 新建组 / 组行「＋」 so both target the same elements.
  const selectionMembers = useMemo(
    () => groupMembersFromSelection(selectedElements, selectedElement, elements.length),
    [selectedElements, selectedElement, elements.length],
  );
  // Groups live in the project settings (`settings.modelGroups[path]`); reading
  // through `groupsForModel` drops stale member indices after a document change.
  const groups = useMemo(
    () => groupsForModel(settings, path, elements.length),
    [settings, path, elements.length],
  );
  const ungrouped = useMemo(
    () => ungroupedElementIndexes(groups, elements.length),
    [groups, elements.length],
  );
  // Exact row order of the list: visible groups (collapsed ones are skipped),
  // their members, then ungrouped elements. Group headings are not elements.
  const elementOrder = useMemo(
    () => orderedElementIndexes(groups, elements.length),
    [groups, elements.length],
  );
  const elementOrderIds = useMemo(
    () => elementOrder.map((index) => String(index)),
    [elementOrder],
  );

  const canPasteElement = Boolean(copiedItem) && canPasteElementInto(model);
  const pasteLabel = copiedItem?.kind === 'group' ? '粘贴组' : '粘贴元素';
  const pasteTitle = !copiedItem
    ? `${pasteLabel}（支持跨模型文件）：剪贴板为空，先复制一个元素或组`
    : !canPasteElementInto(model)
      ? `${pasteLabel}（支持跨模型文件）：当前模型没有 elements，请先点「＋」新增一个元素`
      : copiedItem.kind === 'group'
        ? `按整组粘贴组「${copiedItem.name}」（${copiedItem.elements.length} 个元素，可跨模型文件；粘贴后自动重建同名组）${
            copiedItem.label ? ` · 来自 ${copiedItem.label}` : ''
          } · Ctrl+V`
        : `粘贴元素（支持跨模型文件）${copiedItem.label ? `：来自 ${copiedItem.label}` : ''} · Ctrl+V`;

  // Group selection belongs to the document being edited: drop it (and any
  // inline rename / Shift anchor) when the sidebar switches files.
  const lastPathRef = useRef(path);
  useEffect(() => {
    if (lastPathRef.current === path) return;
    lastPathRef.current = path;
    clearGroupSelection();
    anchorRef.current = null;
    setRename(null);
  }, [path, clearGroupSelection]);

  // Collapsing a group / a document change can hide selected elements; keep the
  // highlight limited to rows that are actually rendered.
  useEffect(() => {
    const visible = new Set(elementOrder);
    const current = useModelWorkspaceStore.getState().selectedElements;
    const next = current.filter((index) => visible.has(index));
    if (next.length !== current.length) {
      useModelWorkspaceStore.getState().setSelectedElements(next);
    }
  }, [elementOrder]);

  // Keep the selected element visible when selection comes from the canvas or
  // from the 「＋」 button (the list scrolls independently from the page).
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('.lh-mws-el-row.active');
    active?.scrollIntoView({ block: 'nearest' });
  }, [selectedElement, selectedGroupId, elements.length, groups]);

  const persistGroups = (next: ModelElementGroup[]): void => {
    void writeModelGroups(path, next, elements.length);
  };

  const beginRename = (target: RenameTarget, value: string): void => {
    setRename({ target, value });
  };
  const closeRename = (): void => setRename(null);

  const commitRename = (): void => {
    const current = rename;
    if (!current) return;
    const value = current.value.trim();
    if (current.target.kind === 'group') {
      if (value) persistGroups(renameGroup(groups, current.target.id, value));
    } else {
      // Element names are stored in the model JSON itself (`ModelElement.name`),
      // so renaming marks the model dirty; a blank name falls back to `Element N`.
      const index = current.target.index;
      mutateModel((draft) => {
        const element = draft.elements?.[index];
        if (!element) return;
        if (value) element.name = value;
        else delete element.name;
      }, `sidebar-element-name-${index}`);
      // The name is organizational data: save right away so switching to
      // another model (or closing the project) cannot silently lose it.
      void (async () => {
        const saved = await useModelSession.getState().save();
        if (!saved) {
          useUiStore
            .getState()
            .notify('warning', '元素已重命名，但模型未保存', '请在模型编辑器中手动保存');
        }
      })();
    }
    closeRename();
  };

  const addElement = (): void => {
    const index = elements.length;
    mutateModel((draft) => {
      // faces use `#all`; the shared helper also derives the default UVs.
      draft.elements = [...(draft.elements ?? []), createElement([0, 0, 0], [16, 16, 16])];
    }, 'sidebar-add-element');
    selectElement(index);
  };

  /**
   * Selecting a group row highlights the group *and* its first element: the
   * element selection change clears the group highlight synchronously, so the
   * group must be selected afterwards. The element multi-selection is dropped:
   * a group row only selects the group.
   */
  const selectGroupRow = (group: ModelElementGroup): void => {
    const first = group.elements.find((index) => index >= 0 && index < elements.length);
    if (first !== undefined) selectElement(first);
    anchorRef.current = first !== undefined ? String(first) : null;
    clearElementSelection();
    selectGroup(group.id);
  };

  const toggleGroupCollapsed = (group: ModelElementGroup): void => {
    // Fold state is persisted with the group so it survives file/project switches.
    persistGroups(setGroupCollapsed(groups, group.id, group.collapsed !== true));
  };

  const addSelectedToGroup = (group: ModelElementGroup): void => {
    if (selectionMembers.length === 0) return;
    persistGroups(addElementsToGroup(groups, group.id, selectionMembers));
  };

  const deleteGroupRow = (group: ModelElementGroup): void => {
    // Dissolving a group must never delete geometry: only the metadata goes.
    const ok = window.confirm(`删除组「${group.name}」？\n只解散分组，不会删除元素。`);
    if (!ok) return;
    persistGroups(deleteGroup(groups, group.id));
    if (selectedGroupId === group.id) clearGroupSelection();
  };

  const createGroupFromSelection = (): void => {
    if (selectionMembers.length === 0) return;
    const created = createGroup(groups, nextGroupName(groups), selectionMembers);
    persistGroups(created.groups);
    const first = selectionMembers[0];
    if (first !== undefined) selectElement(first);
    selectGroup(created.group.id);
  };

  const renderElementRow = (index: number, group?: ModelElementGroup): React.ReactElement => {
    const item = elements[index];
    if (!item) return <></>;
    const hidden = hiddenElements.includes(index);
    const renaming = rename?.target.kind === 'element' && rename.target.index === index;
    const isSelected = selectedElements.includes(index);
    const isPrimary = index === selectedElement;
    const label = elementLabel(item, index);
    return (
      <div
        key={`el-${index}`}
        className={`lh-mws-el-row${isPrimary ? ' active' : ''}${isSelected ? ' selected' : ''}${
          isSelected && selectedElements.length > 1 ? ' is-multi' : ''
        }${hidden ? ' is-hidden' : ''}${group ? ' is-grouped' : ''}`}
        aria-selected={isSelected || isPrimary}
        onClick={(event) => {
          // Clicking an element leaves group mode — also when it already is the
          // selected element (then `selectElement` is a no-op).
          clearGroupSelection();
          const next = applyRangeSelection(
            elementOrderIds,
            { selected: selectedElements.map((item) => String(item)), anchor: anchorRef.current },
            String(index),
            {
              shiftKey: event.shiftKey,
              ctrlKey: event.ctrlKey,
              metaKey: event.metaKey,
            },
          );
          anchorRef.current = next.anchor;
          const indices = next.selected.map((value) => Number(value));
          // The last clicked element stays the primary selection for 属性 / 3D,
          // also when Ctrl just removed it from the highlighted set.
          selectElement(index);
          setSelectedElements(indices);
        }}
        title={hidden ? `${label}（已隐藏）` : label}
      >
        {renaming ? (
          <InlineRename
            key={`el-rename-${index}`}
            value={rename?.value ?? ''}
            placeholder={label}
            onChange={(value) =>
              setRename({ target: { kind: 'element', index }, value })
            }
            onCommit={commitRename}
            onCancel={closeRename}
          />
        ) : (
          <span
            className="lh-mws-el-name"
            title="双击重命名元素"
            onDoubleClick={(event) => {
              event.stopPropagation();
              beginRename({ kind: 'element', index }, item.name ?? '');
            }}
          >
            {label}
          </span>
        )}
        {renaming ? null : <span className="lh-mws-el-leader" aria-hidden="true" />}
        {group ? (
          <button
            type="button"
            className="lh-mws-el-ungroup"
            title={`移出组「${group.name}」（只解除分组，不删除元素）`}
            aria-label={`移出组 ${group.name}`}
            onClick={(event) => {
              event.stopPropagation();
              persistGroups(removeElementsFromGroup(groups, [index]));
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            ⤴
          </button>
        ) : null}
        <button
          type="button"
          className="lh-mws-el-copy"
          title={`复制元素（可跨模型文件粘贴）：${label}`}
          aria-label={`复制元素 ${label}`}
          onClick={(event) => {
            event.stopPropagation();
            copyModelElement(index);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <CopyIcon />
        </button>
        <button
          type="button"
          className={`lh-mws-eye${hidden ? ' off' : ''}`}
          aria-label={hidden ? '显示元素' : '隐藏元素'}
          title={hidden ? '显示元素' : '隐藏元素'}
          onClick={(event) => {
            event.stopPropagation();
            toggleElementVisibility(index);
          }}
        >
          <EyeIcon off={hidden} />
        </button>
      </div>
    );
  };

  return (
    <div className="lh-mws-body lh-mws-page lh-mws-elements-page">
      <div className="lh-mws-upper">
        <div className="lh-mws-el-list" ref={listRef}>
          {selectedElements.length > 1 ? (
            <div className="lh-mws-el-multi-note" role="status">
              已选 {selectedElements.length} 项 · Shift 连选 / Ctrl 多选
            </div>
          ) : null}
          {elements.length === 0 ? (
            <div className="lh-mws-note lh-mws-el-empty">
              该模型没有自有 elements（可能继承父模型，仅供预览）。点下方「＋」新增一个 16×16×16 的方块元素。
            </div>
          ) : (
            <>
              {groups.map((group) => {
                const members = group.elements.filter(
                  (index) => index >= 0 && index < elements.length,
                );
                const collapsed = group.collapsed === true;
                const active = group.id === selectedGroupId;
                // 组行「＋」consumes the whole multi-selection, not just the primary.
                const pendingSelected = selectionMembers.filter(
                  (index) => !group.elements.includes(index),
                );
                const renamingGroup =
                  rename?.target.kind === 'group' && rename.target.id === group.id;
                return (
                  <div className="lh-mws-grp-block" key={group.id}>
                    <div
                      className={`lh-mws-grp-row${active ? ' active' : ''}`}
                      onClick={() => selectGroupRow(group)}
                      title={`${group.name} · ${members.length} 个元素${
                        collapsed ? '（已折叠）' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className={`lh-mws-grp-caret${collapsed ? '' : ' is-open'}`}
                        title={collapsed ? '展开组' : '折叠组'}
                        aria-label={collapsed ? '展开组' : '折叠组'}
                        aria-expanded={!collapsed}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleGroupCollapsed(group);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        ▸
                      </button>
                      {renamingGroup ? (
                        <InlineRename
                          key={`grp-rename-${group.id}`}
                          value={rename?.value ?? ''}
                          placeholder={group.name}
                          onChange={(value) =>
                            setRename({ target: { kind: 'group', id: group.id }, value })
                          }
                          onCommit={commitRename}
                          onCancel={closeRename}
                        />
                      ) : (
                        <span
                          className="lh-mws-grp-name"
                          title="双击重命名组"
                          onDoubleClick={(event) => {
                            event.stopPropagation();
                            beginRename({ kind: 'group', id: group.id }, group.name);
                          }}
                        >
                          {group.name}
                        </span>
                      )}
                      <span className="lh-mws-grp-count" title={`${members.length} 个元素`}>
                        {members.length}
                      </span>
                      <button
                        type="button"
                        className="lh-mws-grp-btn"
                        disabled={members.length === 0}
                        title={
                          members.length === 0
                            ? `组「${group.name}」为空，无法复制`
                            : `按整组复制组「${group.name}」（${members.length} 个元素，可跨模型文件粘贴）`
                        }
                        aria-label={`复制组 ${group.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          copyModelGroup(group.id);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        <CopyIcon />
                      </button>
                      <button
                        type="button"
                        className="lh-mws-grp-btn lh-mws-grp-add"
                        disabled={pendingSelected.length === 0}
                        title={
                          selectionMembers.length === 0
                            ? '把选中的元素加入组：先在元素列表选择元素'
                            : pendingSelected.length === 0
                              ? `选中的元素已全部在组「${group.name}」中`
                              : `把选中的 ${pendingSelected.length} 个元素加入组「${group.name}」`
                        }
                        aria-label={`把选中的元素加入组 ${group.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          addSelectedToGroup(group);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        ＋
                      </button>
                      <button
                        type="button"
                        className="lh-mws-grp-btn is-danger"
                        title={`删除组「${group.name}」（只解散分组，不删除元素）`}
                        aria-label={`删除组 ${group.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          deleteGroupRow(group);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        ✕
                      </button>
                    </div>
                    {collapsed ? null : members.length === 0 ? (
                      <div className="lh-mws-grp-empty">空组 · 选中元素后点组行的「＋」加入</div>
                    ) : (
                      members.map((index) => renderElementRow(index, group))
                    )}
                  </div>
                );
              })}
              {groups.length > 0 && ungrouped.length > 0 ? (
                <div className="lh-mws-el-section">未分组</div>
              ) : null}
              {ungrouped.map((index) => renderElementRow(index))}
            </>
          )}
        </div>
        <div className="lh-mws-add-row">
          <button
            type="button"
            className="lh-mws-add"
            onClick={addElement}
            disabled={!model}
            title="新增默认方块元素（from 0,0,0 → to 16,16,16，faces 使用 #all）"
            aria-label="新增元素"
          >
            ＋
          </button>
          <span className="lh-mws-add-hint">新增元素</span>
          <button
            type="button"
            className="lh-mws-newgroup"
            disabled={selectionMembers.length === 0}
            title={
              selectionMembers.length === 0
                ? '新建组：先在元素列表选择一个元素（可 Ctrl / Shift 多选）'
                : `把选中的 ${selectionMembers.length} 个元素建立为一个组（Ctrl+G）`
            }
            onClick={createGroupFromSelection}
          >
            新建组
          </button>
          <button
            type="button"
            className="lh-mws-paste"
            onClick={() => pasteModelElement()}
            disabled={!canPasteElement}
            title={pasteTitle}
          >
            {pasteLabel}
          </button>
        </div>
      </div>

      <FaceSubtabs sub={sub} onChange={setSub} />
      <TextureDropZone active={textureDropActive}>
        <TextureArea>
          {/* Top: UV preview / 面属性; bottom: 贴图库 fills the rest. */}
          <HorizontalSplit
            storageKey="modelSidebar.texture.elements"
            label="调整贴图预览与贴图库的高度"
            className="lh-mws-texture-split"
            minTop={160}
            minBottom={140}
            top={sub === 'texture' ? <FacePanel /> : <FacePropertyTable />}
            bottom={
              <TextureSlots
                epoch={textureEpoch}
                emptyNote="当前模型没有贴图槽位（父模型可能提供）。"
              />
            }
          />
        </TextureArea>
      </TextureDropZone>

      {issues.length > 0 ? (
        <button
          type="button"
          className="lh-mws-issue-row"
          title="查看校验异常（切换到属性页）"
          onClick={onOpenProps}
        >
          <span className="lh-mws-issue-dot" aria-hidden="true" />
          {issues.length} 个{issues.every((issue) => issue.severity === 'info') ? '提示' : '异常'}
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 属性 page
// ---------------------------------------------------------------------------

function PropertiesPage({
  path,
  textureDropActive,
}: {
  path: string;
  textureDropActive: boolean;
}): React.ReactElement {
  const [sub, setSub] = useState<FaceTab>('face');

  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const info = useProjectStore((s) => s.info);

  const elements = model?.elements ?? [];
  const element = elements[selectedElement] ?? null;
  const shade = element ? element.shade !== false : true;
  const projectPath = info?.filePath ? info.filePath.replace(/\\/g, '/') : '未打开项目';
  const javaVersion =
    info?.config?.settings?.exportTargets?.find((target) => target.edition === 'java')?.version ?? '1.21.1';

  const patchSelectedElement = (mutator: (target: ModelElement) => void, historyKey: string): void => {
    mutateModel((draft) => {
      const target = draft.elements?.[selectedElement];
      if (target) mutator(target);
    }, historyKey);
  };

  if (!model) {
    return <div className="lh-mws-body" />;
  }

  return (
    <div className="lh-mws-body lh-mws-page lh-mws-props-page">
      {/* Model metadata scrolls on its own so the split below always keeps room. */}
      <div className="lh-mws-props-meta">
        <div className="lh-mws-group">
          <div className="lh-mws-field">
            <label className="lh-mws-field-label" htmlFor="lh-mws-parent">
              父模型
            </label>
            <input
              id="lh-mws-parent"
              className="lh-mws-input lh-mono"
              value={model.parent ?? ''}
              placeholder="如 block/cube_all"
              title="parent 可留空；指向原版或项目内模型"
              onChange={(event) => {
                const value = event.target.value;
                mutateModel((draft) => {
                  if (value.trim()) draft.parent = value;
                  else delete draft.parent;
                }, 'sidebar-parent');
              }}
            />
            <span className="lh-mws-field-hint">可留空</span>
          </div>

          <div className="lh-mws-toggle-row">
            <label className="lh-mws-toggle" title="ambientocclusion（默认开启）">
              <input
                type="checkbox"
                checked={model.ambientocclusion !== false}
                onChange={(event) => {
                  const checked = event.target.checked;
                  mutateModel((draft) => {
                    draft.ambientocclusion = checked;
                  }, 'sidebar-ao');
                }}
              />
              环境光遮蔽
            </label>
            <label
              className={`lh-mws-toggle${element ? '' : ' is-disabled'}`}
              title={element ? `${elementLabel(element, selectedElement)} 的 element.shade` : '先在元素列表选择元素'}
            >
              <input
                type="checkbox"
                checked={shade}
                disabled={!element}
                onChange={(event) => {
                  const checked = event.target.checked;
                  patchSelectedElement((target) => {
                    target.shade = checked;
                  }, 'sidebar-shade');
                }}
              />
              阴影
            </label>
          </div>
        </div>

        <div className="lh-mws-info">
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">项目</span>
            <span className="lh-mws-info-val" title={projectPath}>
              {projectPath}
            </span>
          </div>
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">模型</span>
            <span className="lh-mws-info-val" title={path}>
              {path}
            </span>
          </div>
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">模型版本</span>
            <span className="lh-mws-info-val">{javaVersion}</span>
          </div>
        </div>
      </div>

      <FaceSubtabs sub={sub} onChange={setSub} />

      <TextureDropZone active={textureDropActive}>
        <TextureArea>
          <HorizontalSplit
            storageKey="modelSidebar.texture.props"
            label="调整贴图预览与贴图库的高度"
            className="lh-mws-texture-split"
            minTop={160}
            minBottom={140}
            top={
              sub === 'face' ? (
                <div className="lh-mws-face-panel">
                  <FacePropertyTable />
                </div>
              ) : (
                <FacePanel />
              )
            }
            bottom={
              <TextureSlots
                epoch={textureEpoch}
                emptyNote="当前模型没有贴图槽位（父模型可能提供）。"
              />
            }
          />
        </TextureArea>
      </TextureDropZone>

      <IssuePanel />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

/**
 * Drop target for the 贴图 area. `display: contents` keeps the existing
 * FacePanel/slots flex layout; `data-model-texture-drop` lets `useModelAssetDrop`
 * route a drop here to the selected face(s) instead of the generic texture
 * library. Dragging a specific face chip (`data-face-name`) replaces just it.
 */
function TextureDropZone({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={`lh-mws-texture-drop${active ? ' is-drop-target' : ''}`}
      data-model-texture-drop="true"
    >
      {active ? (
        <div className="lh-mws-texture-drop-hint" role="status">
          松开以附着贴图（替换当前面材质）
        </div>
      ) : null}
      {children}
    </div>
  );
}

function TextureSlots(props: {
  epoch: number;
  emptyNote: string;
}): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const notify = useUiStore((s) => s.notify);
  const [deleting, setDeleting] = useState<string | null>(null);
  const entries = Object.entries(effectiveTextures).filter(([slot]) => slot !== 'particle');
  const ownParticle = model?.textures?.particle;

  const setParticle = (slot: string): void => {
    mutateModel((draft) => {
      const textures = { ...(draft.textures ?? {}) };
      if (textures.particle === `#${slot}`) delete textures.particle;
      else textures.particle = `#${slot}`;
      if (Object.keys(textures).length === 0) delete draft.textures;
      else draft.textures = textures;
    }, `sidebar-particle-${slot}`);
  };

  /**
   * Deletes one texture slot (round 2 requirement M2):
   *  1. resolve slot → texture path (no file work when it is not a project PNG);
   *  2. inspect the PNG: empty = one confirm, content/unknown = two confirms;
   *  3. remove the PNG + overlays + `.mcmeta`, then the model slot + faces;
   *  4. persist the model and report file/slot counts.
   */
  const deletingRef = useRef(false);
  /**
   * Set on mousedown when the gesture starts on a row button, so pressing
   * 选中 / ✕ never turns into an HTML5 drag of the row.
   */
  const dragBlockedRef = useRef(false);
  const deleteSlot = async (slot: string, ref: string): Promise<void> => {
    if (deletingRef.current) return;
    const session = useModelSession.getState();
    if (!session.model) return;
    deletingRef.current = true;
    setDeleting(slot);
    try {
      const resolved = resolveFaceTexture(ref, session.effectiveTextures);
      const relPath = resolved && !resolved.startsWith('#') ? textureRefToPath(resolved) : null;
      const projectFiles = useProjectStore.getState().info?.files ?? [];
      const inProject = Boolean(
        relPath &&
          projectFiles.some(
            (file) => file.path === relPath || file.path.endsWith(`/${relPath}`),
          ),
      );

      let deletedFiles: string[] = [];
      if (relPath && inProject) {
        const info = await inspectProjectTexture(relPath);
        if (info && !info.hasContent) {
          const ok = window.confirm(
            `删除空贴图 ${relPath}？\n将从项目中删除该文件（含 overlay / .mcmeta），并移除模型槽位 #${slot}。`,
          );
          if (!ok) return;
        } else {
          const first = window.confirm(
            `${info ? '该贴图有内容' : '无法读取该贴图内容'}：${relPath}\n` +
              `仍要删除？删除后模型槽位 #${slot} 也会被移除。`,
          );
          if (!first) return;
          const second = window.confirm(
            '再次确认：该贴图有内容，删除后将从项目中所有位置移除，可用快照回滚。\n' +
              `${relPath}`,
          );
          if (!second) return;
        }

        try {
          deletedFiles = await deleteTextureVariants(
            useProjectStore.getState().info?.files ?? [],
            relPath,
          );
          await useProjectStore.getState().refresh();
        } catch (err) {
          notify('error', '删除贴图失败', errorMessage(err));
          return;
        }

        // Never keep editing a file that no longer exists.
        if (useTextureEditorStore.getState().doc?.path === relPath) {
          useTextureEditorStore.getState().clearDocument();
          const modelPath = useModelSession.getState().path;
          if (modelPath) useProjectStore.getState().setActivePath(modelPath);
        }
      }

      // Remaining normal slots after this one is gone (inherited slots count);
      // skip aliases that would themselves become dangling.
      const texturesAfter = { ...session.effectiveTextures };
      delete texturesAfter[slot];
      const fallbackSlot = Object.keys(texturesAfter)
        .filter((key) => key !== 'particle')
        .find((key) => resolveFaceTexture(`#${key}`, texturesAfter) !== null);
      const fallback = fallbackSlot ? `#${fallbackSlot}` : '#missing';

      mutateModel((draft) => {
        const textures = draft.textures ?? {};
        delete textures[slot];
        for (const element of draft.elements ?? []) {
          for (const face of Object.values(element.faces)) {
            if (face && face.texture === `#${slot}`) face.texture = fallback;
          }
        }
        if (textures.particle === `#${slot}`) delete textures.particle;
        if (Object.keys(textures).length === 0) delete draft.textures;
        else draft.textures = textures;
      }, `sidebar-texture-delete-${slot}`);

      const saved = await useModelSession.getState().save();
      if (saved) {
        notify(
          'success',
          deletedFiles.length > 0
            ? `已删除贴图并移除槽位 #${slot}`
            : `已移除槽位 #${slot}`,
          deletedFiles.length > 0
            ? `${deletedFiles.length} 个文件 · ${relPath}`
            : '该贴图不在项目内，仅移除模型引用',
        );
      } else {
        notify('warning', '槽位已移除但模型未保存', '请在模型编辑器中手动保存');
      }
    } finally {
      deletingRef.current = false;
      setDeleting(null);
    }
  };

  return (
    <div className="lh-mws-slots" aria-label="贴图槽位">
      {entries.length === 0 ? (
        <div className="lh-mws-note lh-mws-slots-empty">{props.emptyNote}</div>
      ) : null}
      {entries.map(([slot, ref]) => {
        const resolved = resolveFaceTexture(ref, effectiveTextures) ?? ref;
        const thumbRef = resolved.startsWith('#') ? null : resolved;
        // Real pack PNG behind the slot (null for `#alias` chains that never
        // reach a texture). It is what the drag payload carries, so dropping it
        // on the UV area re-binds this exact texture.
        const dragPath = thumbRef ? textureRefToPath(thumbRef) : null;
        const dragPayload = dragPath ? assetDragPayload(dragPath) : null;
        const selected = ownParticle === `#${slot}` || ownParticle === ref;
        return (
          <div
            className={`lh-mws-slot${selected ? ' is-particle' : ''}${
              dragPayload ? ' is-draggable' : ''
            }`}
            key={slot}
            draggable={Boolean(dragPayload)}
            title={
              dragPayload
                ? `#${slot} → ${ref} · 拖到上方 UV 区域可附着到该面 · 双击打开贴图绘制`
                : `#${slot} → ${ref} · 双击打开贴图绘制`
            }
            onMouseDown={(event) => {
              dragBlockedRef.current =
                event.target instanceof Element && Boolean(event.target.closest('button'));
            }}
            onDragStart={(event) => {
              // Some browsers fire dragstart on the draggable row even when the
              // gesture began on a child button: check both the recorded origin
              // and the native event target.
              const origin = event.nativeEvent.target;
              if (
                dragBlockedRef.current ||
                (origin instanceof Element && Boolean(origin.closest('button')))
              ) {
                event.preventDefault();
                return;
              }
              if (!dragPayload) {
                event.preventDefault();
                return;
              }
              setAssetDragData(event.dataTransfer, dragPayload);
            }}
            onDragEnd={() => {
              dragBlockedRef.current = false;
            }}
            onDoubleClick={() => {
              if (thumbRef) openTextureInEditor(thumbRef);
            }}
          >
            <TextureSlotThumb textureRef={thumbRef} epoch={props.epoch} size={26} />
            <span className="lh-mws-slot-ref">{ref}</span>
            <span className="lh-mws-slot-key">#{slot}</span>
            <button
              type="button"
              className={`lh-mws-slot-pick${selected ? ' is-selected' : ''}`}
              title="选中后将设定为破坏粒子"
              aria-pressed={selected}
              onClick={(event) => {
                event.stopPropagation();
                setParticle(slot);
              }}
            >
              {selected ? '破坏粒子' : '选中'}
            </button>
            <button
              type="button"
              className="lh-mws-slot-del"
              title="删除贴图（移除槽位；项目内贴图会一并删除）"
              aria-label={`删除贴图槽位 #${slot}`}
              disabled={deleting !== null}
              onClick={(event) => {
                event.stopPropagation();
                void deleteSlot(slot, ref);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              {deleting === slot ? '…' : '✕'}
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Validation issues (属性 → 「N 个异常」展开)
// ---------------------------------------------------------------------------

function issueLocation(issue: ModelDocIssue): string | null {
  const parts: string[] = [];
  if (issue.elementIndex !== undefined) parts.push(`element #${issue.elementIndex + 1}`);
  if (issue.face) parts.push(`${FACE_LABELS[issue.face]}面`);
  if (issue.slot) parts.push(`#${issue.slot}`);
  if (issue.parent) parts.push(`parent ${issue.parent}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Collapsible validation list; the caret in front of the count toggles it. */
function IssuePanel(): React.ReactElement {
  const issues = useModelSession((s) => s.issues);
  const focusIssue = useModelSession((s) => s.focusIssue);
  const [open, setOpen] = useState(false);

  if (issues.length === 0) {
    return <div className="lh-mws-ok-row">校验通过</div>;
  }

  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const onlyInfo = issues.every((issue) => issue.severity === 'info');

  return (
    <div className={`lh-mws-issues${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="lh-mws-issue-row"
        aria-expanded={open}
        title={open ? '收起异常列表' : '展开异常列表'}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={`lh-mws-issue-caret${open ? ' is-open' : ''}`} aria-hidden="true" />
        <span className="lh-mws-issue-title">
          {issues.length} 个{onlyInfo ? '提示' : '异常'}
        </span>
        {errors > 0 ? <span className="lh-mws-issue-errors">{errors} 错误</span> : null}
        <span className="lh-mws-issue-toggle">{open ? '收起' : '展开'}</span>
      </button>
      {open ? (
        <div className="lh-mws-issue-list">
          {issues.map((issue, index) => {
            const location = issueLocation(issue);
            return (
              <button
                key={`${issue.code}-${index}`}
                type="button"
                className={`lh-mws-issue-item is-${issue.severity}`}
                title={issue.message}
                onClick={() => focusIssue(issue)}
              >
                <span className="lh-mws-issue-item-dot" aria-hidden="true" />
                <span className="lh-mws-issue-item-main">
                  <span className="lh-mws-issue-item-text">{issue.message}</span>
                  {location ? (
                    <span className="lh-mws-issue-item-loc lh-mono">{location}</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function BlockstatePage({ path }: { path: string }): React.ReactElement {
  const blockstate = useModelSession((s) => s.blockstate);
  const issues = useModelSession((s) => s.issues);
  const variants = Object.keys(blockstate?.variants ?? {}).length;
  const multipart = blockstate?.multipart?.length ?? 0;

  return (
    <div className="lh-mws-body lh-mws-scroll">
      <div className="lh-mws-empty lh-mws-blockstate">
        <div className="lh-mws-empty-title">blockstate 文件</div>
        <div className="lh-mws-note">
          blockstate 的 variants / multipart 请使用顶部的「JSON 表单」或「文本」标签编辑；此面板保持只读概览。
        </div>
        <div className="lh-mws-info">
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">路径</span>
            <span className="lh-mws-info-val" title={path}>
              {path}
            </span>
          </div>
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">variants</span>
            <span className="lh-mws-info-val">{variants}</span>
          </div>
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">multipart</span>
            <span className="lh-mws-info-val">{multipart}</span>
          </div>
          <div className="lh-mws-info-row">
            <span className="lh-mws-info-key">异常</span>
            <span className="lh-mws-info-val">{issues.length}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function CopyIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="11" height="11" rx="1.6" />
      <path d="M15 9V5.6A1.6 1.6 0 0 0 13.4 4H5.6A1.6 1.6 0 0 0 4 5.6v7.8A1.6 1.6 0 0 0 5.6 15H9" />
    </svg>
  );
}

function EyeIcon({ off }: { off?: boolean }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.6" />
      {off ? <path d="M4 20 20 4" /> : null}
    </svg>
  );
}
