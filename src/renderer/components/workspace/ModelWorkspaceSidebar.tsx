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
  type ModelDocIssue,
  type ModelElement,
  blockstateNameFromPath,
  createElement,
  modelNameFromPath,
  resolveFaceTexture,
} from '@shared/model/modelFormat';
import { useProjectStore } from '../../store/projectStore';
import { useModelSession } from '../../editors/model/session';
import { useModelWorkspaceStore } from '../../editors/model/state/workspaceStore';
import {
  TextureSlotThumb,
} from '../../editors/model/components/FaceTexturePreview';
import { FACE_LABELS, FacePanel } from '../../editors/model/components/FacePanel';
import { FacePropertyTable } from '../../editors/model/components/FacePropertyTable';
import { TextureArea } from '../../editors/model/components/TextureDialogs';
import './modelWorkspaceSidebar.css';

export type ModelSidebarTab = 'elements' | 'props';
type FaceTab = 'texture' | 'face';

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
  const issues = useModelSession((s) => s.issues);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const selectElement = useModelSession((s) => s.selectElement);
  const mutateModel = useModelSession((s) => s.mutateModel);
  const hiddenElements = useModelWorkspaceStore((s) => s.hiddenElements);
  const toggleElementVisibility = useModelWorkspaceStore((s) => s.toggleElementVisibility);
  const listRef = useRef<HTMLDivElement>(null);

  const elements = model?.elements ?? [];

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

      <FaceSubtabs sub={sub} onChange={setSub} />
      <TextureArea>
        {sub === 'texture' ? <FacePanel /> : <FacePropertyTable />}

        <TextureSlots
          epoch={textureEpoch}
          emptyNote="当前模型没有贴图槽位（父模型可能提供）。"
        />
      </TextureArea>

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

function PropertiesPage({ path }: { path: string }): React.ReactElement {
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

      <FaceSubtabs sub={sub} onChange={setSub} />

      <TextureArea>
        {sub === 'face' ? (
          <div className="lh-mws-face-panel">
            <FacePropertyTable />
          </div>
        ) : (
          <FacePanel />
        )}

        <TextureSlots epoch={textureEpoch} emptyNote="当前模型没有贴图槽位（父模型可能提供）。" />
      </TextureArea>

      <IssuePanel />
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
  const model = useModelSession((s) => s.model);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const mutateModel = useModelSession((s) => s.mutateModel);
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

  return (
    <div className="lh-mws-slots" aria-label="贴图槽位">
      {entries.length === 0 ? (
        <div className="lh-mws-note lh-mws-slots-empty">{props.emptyNote}</div>
      ) : null}
      {entries.map(([slot, ref]) => {
        const resolved = resolveFaceTexture(ref, effectiveTextures) ?? ref;
        const thumbRef = resolved.startsWith('#') ? null : resolved;
        const selected = ownParticle === `#${slot}` || ownParticle === ref;
        return (
          <div
            className={`lh-mws-slot${selected ? ' is-particle' : ''}`}
            key={slot}
            title={`#${slot} → ${ref}`}
          >
            <TextureSlotThumb textureRef={thumbRef} epoch={props.epoch} size={26} />
            <span className="lh-mws-slot-ref">{ref}</span>
            <span className="lh-mws-slot-key">#{slot}</span>
            <button
              type="button"
              className={`lh-mws-slot-pick${selected ? ' is-selected' : ''}`}
              title="选中后将设定为破坏粒子"
              aria-pressed={selected}
              onClick={() => setParticle(slot)}
            >
              {selected ? '破坏粒子' : '选中'}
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
