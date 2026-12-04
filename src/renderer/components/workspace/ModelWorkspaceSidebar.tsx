// Right sidebar for model / blockstate files in the workspace.
//
// Design reference: 图 1（元素态） / 图 2（属性态）. Width 340, the 46px tab row
// lines up with `WorkspaceTabs`. It replaces the texture 画板/属性 panel only for
// `*/models/*.json` and `*/blockstates/*.json`; the texture sidebar code stays
// untouched.
//
// All edits go through `useModelSession().mutateModel`, so they participate in
// the model editor's undo/redo history and are persisted by the normal save.

import { useEffect, useRef, useState } from 'react';
import {
  FACE_NAMES,
  type FaceName,
  type JavaModel,
  type ModelElement,
  type ModelFace,
  type Vec4,
  blockstateNameFromPath,
  createElement,
  defaultFaceUv,
  modelNameFromPath,
  resolveFaceTexture,
} from '@shared/model/modelFormat';
import { useProjectStore } from '../../store/projectStore';
import { useModelSession } from '../../editors/model/session';
import { useModelWorkspaceStore } from '../../editors/model/state/workspaceStore';
import {
  FaceTexturePreview,
  TextureSlotThumb,
} from '../../editors/model/components/FaceTexturePreview';
import { openTextureInEditor } from '../../editors/model/components/TextureThumb';
import './modelWorkspaceSidebar.css';

export type ModelSidebarTab = 'elements' | 'props';
type FaceTab = 'texture' | 'face';

/** Design order: 北 南 东 西 顶 底. */
const FACE_LABELS: Record<FaceName, string> = {
  north: '北',
  south: '南',
  east: '东',
  west: '西',
  up: '顶',
  down: '底',
};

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

/** Face texture used when a deleted face is restored / a missing face is added. */
function defaultFaceTexture(model: JavaModel | null, textures: Record<string, string>): string {
  if (model?.textures?.all !== undefined || textures.all !== undefined) return '#all';
  const slot = Object.keys(textures)[0] ?? Object.keys(model?.textures ?? {})[0];
  return slot ? `#${slot}` : '#all';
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

  // Visibility and the 元素/属性 tab reset when another file is selected.
  const lastPathRef = useRef(path);
  useEffect(() => {
    if (lastPathRef.current === path) return;
    lastPathRef.current = path;
    clearHiddenElements();
    setTab('elements');
  }, [path, clearHiddenElements]);

  // A fresh document load also drops stale hidden-element indices (the sidebar
  // may be the component that triggered the load).
  const lastLoadNonceRef = useRef(loadNonce);
  useEffect(() => {
    if (loadNonce === lastLoadNonceRef.current) return;
    lastLoadNonceRef.current = loadNonce;
    clearHiddenElements();
  }, [loadNonce, clearHiddenElements]);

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
    <aside className="lh-workspace-sidebar lh-mws" aria-label="模型元素与属性">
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
        <ElementsPage onOpenProps={() => setTab('props')} />
      ) : (
        <PropertiesPage path={path} />
      )}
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

function ElementsPage({ onOpenProps }: { onOpenProps(): void }): React.ReactElement {
  const [sub, setSub] = useState<FaceTab>('texture');

  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const issues = useModelSession((s) => s.issues);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const selectElement = useModelSession((s) => s.selectElement);
  const selectFace = useModelSession((s) => s.selectFace);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const hiddenElements = useModelWorkspaceStore((s) => s.hiddenElements);
  const toggleElementVisibility = useModelWorkspaceStore((s) => s.toggleElementVisibility);
  const listRef = useRef<HTMLDivElement>(null);

  const elements = model?.elements ?? [];
  const element = elements[selectedElement] ?? null;
  const face = element?.faces[selectedFace] ?? null;
  const resolved = face ? resolveFaceTexture(face.texture, effectiveTextures) : null;

  // Keep the selected element visible when selection comes from the canvas or
  // from the 「＋」 button (the list scrolls independently from the page).
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('.lh-mws-el-row.active');
    active?.scrollIntoView({ block: 'nearest' });
  }, [selectedElement, elements.length]);

  const addElement = (): void => {
    const index = elements.length;
    mutateModel((draft) => {
      // faces use `#all`; the shared helper also derives the default UVs.
      draft.elements = [...(draft.elements ?? []), createElement([0, 0, 0], [16, 16, 16])];
    }, 'sidebar-add-element');
    selectElement(index);
  };

  return (
    <div className="lh-mws-body lh-mws-page lh-mws-elements-page">
      <div className="lh-mws-upper">
        <div className="lh-mws-el-list" ref={listRef}>
          {elements.length === 0 ? (
            <div className="lh-mws-note lh-mws-el-empty">
              该模型没有自有 elements（可能继承父模型，仅供预览）。点下方「＋」新增一个 16×16×16 的方块元素。
            </div>
          ) : (
            elements.map((item, index) => {
              const hidden = hiddenElements.includes(index);
              return (
                <div
                  key={index}
                  className={`lh-mws-el-row${index === selectedElement ? ' active' : ''}${
                    hidden ? ' is-hidden' : ''
                  }`}
                  onClick={() => selectElement(index)}
                  title={hidden ? `${elementLabel(item, index)}（已隐藏）` : elementLabel(item, index)}
                >
                  <span className="lh-mws-el-name">{elementLabel(item, index)}</span>
                  <span className="lh-mws-el-leader" aria-hidden="true" />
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
            })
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
        </div>
      </div>

      <div className="lh-mws-subtabs" role="tablist" aria-label="元素视图">
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'texture'}
          className={`lh-mws-subtab${sub === 'texture' ? ' active' : ''}`}
          onClick={() => setSub('texture')}
        >
          贴图
        </button>
        <span className="lh-mws-subtab-sep" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'face'}
          className={`lh-mws-subtab${sub === 'face' ? ' active' : ''}`}
          onClick={() => setSub('face')}
        >
          面属性
        </button>
        <span className="lh-mws-subtab-sep" aria-hidden="true" />
      </div>

      {sub === 'texture' ? (
        <>
          <div className="lh-mws-faces" role="tablist" aria-label="面方向">
            {FACE_NAMES.map((faceName) => (
              <button
                key={faceName}
                type="button"
                role="tab"
                aria-selected={faceName === selectedFace}
                className={`lh-mws-face-btn${faceName === selectedFace ? ' active' : ''}`}
                title={`${faceName}（${FACE_LABELS[faceName]}）`}
                onClick={() => selectFace(faceName)}
              >
                {FACE_LABELS[faceName]}
              </button>
            ))}
          </div>
          <FacePreviewBlock />
          <div className="lh-mws-preview-bar">
            <span className="lh-mws-face-tag">{FACE_LABELS[selectedFace]}</span>
            <span className="lh-mws-preview-ref" title={face?.texture}>
              {resolved ?? (face ? face.texture : '—')}
            </span>
            <button
              type="button"
              className="lh-mws-icon-btn"
              disabled={!resolved}
              title="在贴图编辑器中打开"
              onClick={() => {
                if (resolved) openTextureInEditor(resolved);
              }}
            >
              ↗
            </button>
            <button
              type="button"
              className={`lh-mws-icon-btn${issues.length > 0 ? ' warn' : ''}`}
              title={`${issues.length} 个异常（点击查看属性）`}
              onClick={onOpenProps}
            >
              ⚠{issues.length > 0 ? <span className="lh-mws-icon-count">{issues.length}</span> : null}
            </button>
          </div>
        </>
      ) : (
        <div className="lh-mws-face-panel">
          <ElementFacePanel />
        </div>
      )}

      <TextureSlots
        epoch={textureEpoch}
        emptyNote="当前模型没有贴图槽位（父模型可能提供）。"
      />
    </div>
  );
}

/** Large square preview of the selected element + face. */
function FacePreviewBlock({ compact = false }: { compact?: boolean }): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const textureEpoch = useModelSession((s) => s.textureEpoch);

  const element = model?.elements?.[selectedElement] ?? null;
  const face = element?.faces[selectedFace] ?? null;
  const resolved = face ? resolveFaceTexture(face.texture, effectiveTextures) : null;
  const emptyText = !element
    ? '未选择元素'
    : !face
      ? '该面已删除'
      : '无法解析贴图引用';

  return (
    <div className={`lh-mws-preview-wrap${compact ? ' is-compact' : ''}`}>
      <FaceTexturePreview
        textureRef={resolved}
        epoch={textureEpoch}
        emptyText={emptyText}
        detail={face?.texture}
      />
    </div>
  );
}

/** Compact per-face editor shown by the 元素 → 面属性 sub-tab. */
function ElementFacePanel(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const mutateModel = useModelSession((s) => s.mutateModel);

  const element = model?.elements?.[selectedElement] ?? null;
  const face = element?.faces[selectedFace] ?? null;

  const patchFace = (mutator: (target: ModelFace) => void, historyKey: string): void => {
    mutateModel((draft) => {
      const target = draft.elements?.[selectedElement]?.faces[selectedFace];
      if (target) mutator(target);
    }, historyKey);
  };

  if (!element) {
    return <div className="lh-mws-empty-inline">先在元素列表中选择一个元素。</div>;
  }

  if (!face) {
    return (
      <div className="lh-mws-empty-inline">
        <div>
          {elementLabel(element, selectedElement)} 的 {FACE_LABELS[selectedFace]}面已删除。
        </div>
        <button
          type="button"
          className="lh-mws-wide-btn"
          onClick={() =>
            mutateModel((draft) => {
              const target = draft.elements?.[selectedElement];
              if (!target) return;
              target.faces[selectedFace] = {
                texture: defaultFaceTexture(draft, effectiveTextures),
                uv: defaultFaceUv(selectedFace, target.from, target.to),
              };
            }, `sidebar-face-add-${selectedFace}`)
          }
        >
          恢复该面
        </button>
      </div>
    );
  }

  const uv = face.uv ?? defaultFaceUv(selectedFace, element.from, element.to);

  return (
    <div className="lh-mws-fp">
      <div className="lh-mws-fp-title">
        {elementLabel(element, selectedElement)}
        <span className="lh-mws-fp-sep">/</span>
        {FACE_LABELS[selectedFace]}面
      </div>

      <label className="lh-mws-fp-row">
        <span className="lh-mws-fp-label">贴图</span>
        <input
          className="lh-mws-input lh-mono"
          value={face.texture}
          placeholder="#all"
          title="贴图引用：#槽位 或 block/xxx"
          onChange={(event) => {
            const value = event.target.value;
            patchFace((target) => {
              target.texture = value;
            }, `sidebar-face-texture-${selectedFace}`);
          }}
        />
      </label>

      <div className="lh-mws-fp-row">
        <span className="lh-mws-fp-label">UV</span>
        <div className="lh-mws-uv">
          {uv.map((value, index) => (
            <input
              key={index}
              type="number"
              min={-32}
              max={32}
              step={1}
              className="lh-mws-input lh-mono lh-mws-uv-input"
              value={value}
              title={['u1', 'v1', 'u2', 'v2'][index]}
              onWheel={(event) => event.currentTarget.blur()}
              onChange={(event) => {
                const raw = Number(event.target.value);
                if (!Number.isFinite(raw)) return;
                const next = [...uv] as Vec4;
                next[index] = raw;
                patchFace((target) => {
                  target.uv = next;
                }, `sidebar-uv-${selectedFace}-${index}`);
              }}
            />
          ))}
        </div>
      </div>

      <div className="lh-mws-fp-grid">
        <label className="lh-mws-fp-field">
          <span>旋转</span>
          <select
            className="lh-mws-select"
            value={String(face.rotation ?? 0)}
            onChange={(event) => {
              const value = Number(event.target.value) as 0 | 90 | 180 | 270;
              patchFace((target) => {
                if (value === 0) delete target.rotation;
                else target.rotation = value;
              }, `sidebar-face-rotation-${selectedFace}`);
            }}
          >
            <option value="0">0°</option>
            <option value="90">90°</option>
            <option value="180">180°</option>
            <option value="270">270°</option>
          </select>
        </label>
        <label className="lh-mws-fp-field">
          <span>着色</span>
          <input
            type="number"
            className="lh-mws-input lh-mono"
            value={face.tintindex ?? ''}
            placeholder="无"
            onWheel={(event) => event.currentTarget.blur()}
            onChange={(event) => {
              const raw = event.target.value;
              patchFace((target) => {
                if (raw === '') delete target.tintindex;
                else {
                  const parsed = Number(raw);
                  if (Number.isFinite(parsed)) target.tintindex = parsed;
                }
              }, `sidebar-face-tint-${selectedFace}`);
            }}
          />
        </label>
        <label className="lh-mws-fp-field">
          <span>面剔除</span>
          <select
            className="lh-mws-select"
            value={face.cullface ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              patchFace((target) => {
                if (!value) delete target.cullface;
                else target.cullface = value as FaceName;
              }, `sidebar-face-cull-${selectedFace}`);
            }}
          >
            <option value="">无</option>
            {FACE_NAMES.map((faceName) => (
              <option key={faceName} value={faceName}>
                {FACE_LABELS[faceName]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <button
        type="button"
        className="lh-mws-danger-btn"
        onClick={() =>
          mutateModel((draft) => {
            const target = draft.elements?.[selectedElement];
            if (target) delete target.faces[selectedFace];
          }, `sidebar-face-delete-${selectedFace}`)
        }
      >
        删除该面
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 属性 page
// ---------------------------------------------------------------------------

function PropertiesPage({ path }: { path: string }): React.ReactElement {
  const [sub, setSub] = useState<FaceTab>('face');

  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const issues = useModelSession((s) => s.issues);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const focusIssue = useModelSession((s) => s.focusIssue);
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
          <label className="lh-mws-toggle" title="gui_light">
            发光
            <select
              className="lh-mws-select"
              value={model.gui_light ?? ''}
              onChange={(event) => {
                const value = event.target.value;
                mutateModel((draft) => {
                  if (value === '') delete draft.gui_light;
                  else draft.gui_light = value as 'front' | 'side';
                }, 'sidebar-gui-light');
              }}
            >
              <option value="">默认</option>
              <option value="front">front</option>
              <option value="side">side</option>
            </select>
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

      <div className="lh-mws-subtabs" role="tablist" aria-label="属性视图">
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'texture'}
          className={`lh-mws-subtab${sub === 'texture' ? ' active' : ''}`}
          onClick={() => setSub('texture')}
        >
          贴图
        </button>
        <span className="lh-mws-subtab-sep" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'face'}
          className={`lh-mws-subtab${sub === 'face' ? ' active' : ''}`}
          onClick={() => setSub('face')}
        >
          面属性
        </button>
        <span className="lh-mws-subtab-sep" aria-hidden="true" />
      </div>

      {sub === 'face' ? (
        <FaceTable />
      ) : (
        <div className="lh-mws-props-preview">
          <FacePreviewBlock compact />
          <div className="lh-mws-note">
            当前选中面：{FACE_LABELS[selectedFace]}面
            {element ? ` · ${elementLabel(element, selectedElement)}` : ''}
          </div>
        </div>
      )}

      <TextureSlots epoch={textureEpoch} emptyNote="当前模型没有贴图槽位（父模型可能提供）。" />

      {issues.length > 0 ? (
        <button
          type="button"
          className="lh-mws-issue-row"
          title="定位第一个异常"
          onClick={() => {
            const first = issues[0];
            if (first) focusIssue(first);
          }}
        >
          <span className="lh-mws-issue-dot" aria-hidden="true" />
          {issues.length} 个异常
        </button>
      ) : (
        <div className="lh-mws-ok-row">校验通过</div>
      )}
    </div>
  );
}

/** Six-row face table: 删除面 / 贴图 / 着色 / 面剔除. */
function FaceTable(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const mutateModel = useModelSession((s) => s.mutateModel);

  const element = model?.elements?.[selectedElement] ?? null;

  if (!model) return <div className="lh-mws-empty-inline">模型未加载。</div>;
  if (!element) {
    return <div className="lh-mws-empty-inline">先在「元素」页选择一个元素，再编辑它的 6 个面。</div>;
  }

  return (
    <div className="lh-mws-facetable">
      <div className="lh-mws-facetable-head" aria-hidden="true">
        <span />
        <span>删除面</span>
        <span>贴图</span>
        <span>着色</span>
        <span>面剔除</span>
      </div>
      {FACE_NAMES.map((faceName) => {
        const face = element.faces[faceName];
        const deleted = !face;
        return (
          <div className={`lh-mws-facetable-row${deleted ? ' is-deleted' : ''}`} key={faceName}>
            <span className="lh-mws-facetable-face">{FACE_LABELS[faceName]}</span>

            <label className="lh-mws-cell-check" title={deleted ? '恢复该面' : '删除该面'}>
              <input
                type="checkbox"
                checked={deleted}
                aria-label={`${FACE_LABELS[faceName]}面：删除`}
                onChange={(event) => {
                  const checked = event.target.checked;
                  mutateModel((draft) => {
                    const target = draft.elements?.[selectedElement];
                    if (!target) return;
                    if (checked) {
                      delete target.faces[faceName];
                    } else {
                      target.faces[faceName] = {
                        texture: defaultFaceTexture(draft, effectiveTextures),
                        uv: defaultFaceUv(faceName, target.from, target.to),
                      };
                    }
                  }, `sidebar-table-delete-${faceName}`);
                }}
              />
            </label>

            <input
              className="lh-mws-cell-input lh-mono"
              value={face?.texture ?? ''}
              disabled={deleted}
              placeholder="#all"
              title={deleted ? '该面已删除' : `贴图引用：${face?.texture ?? ''}`}
              onChange={(event) => {
                const value = event.target.value;
                mutateModel((draft) => {
                  const target = draft.elements?.[selectedElement]?.faces[faceName];
                  if (target) target.texture = value;
                }, `sidebar-table-texture-${faceName}`);
              }}
            />

            <label
              className="lh-mws-cell-check"
              title={face?.tintindex === undefined ? '着色（tintindex）：无' : `着色（tintindex）：${face.tintindex}`}
            >
              <input
                type="checkbox"
                checked={face?.tintindex !== undefined}
                disabled={deleted}
                aria-label={`${FACE_LABELS[faceName]}面：着色`}
                onChange={(event) => {
                  const checked = event.target.checked;
                  mutateModel((draft) => {
                    const target = draft.elements?.[selectedElement]?.faces[faceName];
                    if (!target) return;
                    if (checked) target.tintindex = target.tintindex ?? 0;
                    else delete target.tintindex;
                  }, `sidebar-table-tint-${faceName}`);
                }}
              />
            </label>

            <select
              className="lh-mws-cell-select"
              value={face?.cullface ?? ''}
              disabled={deleted}
              aria-label={`${FACE_LABELS[faceName]}面：面剔除`}
              onChange={(event) => {
                const value = event.target.value;
                mutateModel((draft) => {
                  const target = draft.elements?.[selectedElement]?.faces[faceName];
                  if (!target) return;
                  if (!value) delete target.cullface;
                  else target.cullface = value as FaceName;
                }, `sidebar-table-cull-${faceName}`);
              }}
            >
              <option value="">无</option>
              {FACE_NAMES.map((name) => (
                <option key={name} value={name}>
                  {FACE_LABELS[name]}
                </option>
              ))}
            </select>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function TextureSlots(props: {
  epoch: number;
  emptyNote: string;
}): React.ReactElement {
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const entries = Object.entries(effectiveTextures);

  if (entries.length === 0) {
    return (
      <div className="lh-mws-slots">
        <div className="lh-mws-note lh-mws-slots-empty">{props.emptyNote}</div>
      </div>
    );
  }

  return (
    <div className="lh-mws-slots" aria-label="贴图槽位">
      {entries.map(([slot, ref]) => {
        const resolved = resolveFaceTexture(ref, effectiveTextures) ?? ref;
        const thumbRef = resolved.startsWith('#') ? null : resolved;
        return (
          <div className="lh-mws-slot" key={slot} title={`#${slot} → ${ref}`}>
            <TextureSlotThumb textureRef={thumbRef} epoch={props.epoch} size={26} />
            <span className="lh-mws-slot-ref">{ref}</span>
            <span className="lh-mws-slot-key">#{slot}</span>
            {slot === 'particle' ? <span className="lh-mws-slot-badge">破坏粒子</span> : null}
          </div>
        );
      })}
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
          blockstate 的 variants / multipart 请使用顶部的「json表单」或「文本」标签编辑；此面板保持只读概览。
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
