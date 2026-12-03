// Right sidebar for the model / blockstate editor: file info, parent chain,
// texture slots and the clickable validation list (M7-A5 / M7-B7).

import { useEffect } from 'react';
import {
  type BlockstateFile,
  blockstateNameFromPath,
  collectBlockstateVariants,
  modelNameFromPath,
  modelPathFromRef,
  normalizeModelRef,
  resolveFaceTexture,
} from '@shared/model/modelFormat';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useModelSession } from './session';
import { openTextureInEditor, TextureThumb } from './components/TextureThumb';
import './model.css';

export function ModelSidebar({ path }: { path: string }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const sessionPath = useModelSession((s) => s.path);
  const sessionKind = useModelSession((s) => s.kind);
  const model = useModelSession((s) => s.model);
  const blockstate = useModelSession((s) => s.blockstate);
  const parents = useModelSession((s) => s.parents);
  const issues = useModelSession((s) => s.issues);
  const error = useModelSession((s) => s.error);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const load = useModelSession((s) => s.load);

  const isModel = Boolean(modelNameFromPath(path));
  const isBlockstate = Boolean(blockstateNameFromPath(path));
  const entry = info?.files.find((file) => file.path === path);
  const isCurrent = sessionPath === path;
  const kind = isModel ? 'model' : isBlockstate ? 'blockstate' : null;

  // Sidebar can be the first component to touch a file (model panel not open yet).
  useEffect(() => {
    if (!kind || sessionPath === path) return;
    void load(path);
  }, [kind, sessionPath, path, load]);

  const openEditor = (): void => {
    useUiStore.getState().requestPanel('model');
  };

  const openModelRef = (ref: string): void => {
    const refPath = modelPathFromRef(ref);
    if (!(info?.files ?? []).some((file) => file.path === refPath)) return;
    useProjectStore.getState().setActivePath(refPath);
    useUiStore.getState().requestPanel('model');
  };

  const focusIssue = (issue: (typeof issues)[number]): void => {
    useModelSession.getState().focusIssue(issue);
    openEditor();
  };

  const files = info?.files ?? [];
  const projectPaths = new Set(files.map((file) => file.path));
  const referencePaths = new Set(referenceFiles.map((file) => file.path));
  const sortedIssues = [...issues].sort(
    (a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1),
  );

  return (
    <div className="lh-msidebar">
      <div className="lh-section">
        <div className="lh-section-title">模型文件</div>
        <div className="lh-section-body">
          <div className="lh-mfield">
            <span>路径</span>
            <div className="lh-value lh-mpath-text">{path}</div>
          </div>
          <div className="lh-mrow">
            <span className="lh-hint">类型</span>
            <span className="lh-value">
              {kind === 'model' ? '方块模型' : kind === 'blockstate' ? 'blockstate' : '不支持的文件'}
            </span>
            <span className="lh-hint">大小</span>
            <span className="lh-value">{entry ? `${entry.size} B` : '—'}</span>
          </div>
          <div className="lh-mrow">
            <button className="lh-btn sm" onClick={openEditor}>
              打开模型编辑器
            </button>
            {isCurrent && sessionKind && <span className="lh-hint">已加载</span>}
          </div>
          {isCurrent && error && <div className="lh-inline-error">{error}</div>}
          {kind && !entry && <div className="lh-inline-warn">该路径不在项目文件列表中。</div>}
        </div>
      </div>

      {isCurrent && kind === 'model' && model && (
        <>
          <div className="lh-section">
            <div className="lh-section-title">概览</div>
            <div className="lh-section-body">
              <div className="lh-mrow">
                <span className="lh-hint">elements</span>
                <span className="lh-value">{model.elements?.length ?? 0}</span>
                <span className="lh-hint">贴图槽</span>
                <span className="lh-value">{Object.keys(model.textures ?? {}).length}</span>
                <span className="lh-hint">父链</span>
                <span className="lh-value">{parents.length}</span>
              </div>
              <div className="lh-mrow">
                <span className="lh-hint">ambientocclusion</span>
                <span className="lh-value">
                  {model.ambientocclusion === undefined ? '默认' : String(model.ambientocclusion)}
                </span>
                <span className="lh-hint">gui_light</span>
                <span className="lh-value">{model.gui_light ?? '默认'}</span>
              </div>
            </div>
          </div>

          <div className="lh-section">
            <div className="lh-section-title">父链</div>
            <div className="lh-section-body">
              <div className="lh-mchain vertical">
                <span className="lh-mchain-item current">当前模型</span>
                {parents.length === 0 && <span className="lh-hint">无父模型</span>}
                {parents.map((link) => (
                  <button
                    type="button"
                    key={link.path}
                    className={`lh-mchain-item ${
                      projectPaths.has(link.path) ? '' : link.model ? 'reference' : 'missing'
                    }`}
                    disabled={!link.model || !projectPaths.has(link.path)}
                    title={
                      projectPaths.has(link.path)
                        ? link.path
                        : link.model
                          ? `${link.ref} 来自原版参考包（只读）`
                          : `${link.ref} 不在项目内（可能由原版提供）`
                    }
                    onClick={() => openModelRef(link.ref)}
                  >
                    {link.ref}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="lh-section">
            <div className="lh-section-title">贴图槽位</div>
            <div className="lh-section-body">
              {Object.keys(model.textures ?? {}).length === 0 && (
                <div className="lh-hint">当前文件没有声明贴图槽位（可继承父模型）。</div>
              )}
              {Object.entries(model.textures ?? {}).map(([slot, ref]) => {
                const resolved = resolveFaceTexture(ref, effectiveTextures);
                return (
                  <div className="lh-mtex-row" key={slot}>
                    <TextureThumb
                      ref={resolved}
                      onClick={() => resolved && openTextureInEditor(resolved)}
                      title={resolved ?? ref}
                    />
                    <span className="lh-value lh-mtex-slot">{slot}</span>
                    <span className="lh-mono lh-mtex-ref" title={ref}>
                      {ref}
                    </span>
                    <button
                      className="lh-btn sm icon"
                      disabled={!resolved}
                      title="在贴图编辑器中打开"
                      onClick={() => resolved && openTextureInEditor(resolved)}
                    >
                      ↗
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {isCurrent && kind === 'blockstate' && blockstate && (
        <BlockstateSidebar
          blockstate={blockstate}
          onOpenModel={openModelRef}
          names={files.map((file) => file.path)}
          referenceNames={referenceFiles.map((file) => file.path)}
        />
      )}

      <div className="lh-section">
        <div className="lh-section-title">
          校验
          <span className={`lh-mchip ${issues.some((issue) => issue.severity === 'error') ? 'bad' : issues.length ? 'warn' : 'ok'}`}>
            {issues.length}
          </span>
        </div>
        <div className="lh-section-body">
          {!isCurrent && <div className="lh-hint">切换到该文件后执行校验。</div>}
          {isCurrent && issues.length === 0 && <div className="lh-hint">未发现问题。</div>}
          {isCurrent &&
            sortedIssues.map((issue, index) => (
              <button
                type="button"
                key={`${issue.code}-${index}`}
                className={`lh-missue ${issue.severity}`}
                onClick={() => focusIssue(issue)}
                title={issue.message}
              >
                <span className="lh-missue-dot" />
                <span className="lh-missue-text">{issue.message}</span>
                {issue.elementIndex !== undefined && (
                  <span className="lh-missue-loc">element #{issue.elementIndex + 1}</span>
                )}
              </button>
            ))}
          <div className="lh-hint">
            点击问题可定位到对应 element / 面。模型引用不存在的贴图时，3D 视图会用棋盘格占位。
          </div>
        </div>
      </div>

      <div className="lh-mnote">
        范围限制：首版只做方块模型（物品模型后置）。基岩版导出将自动丢弃 models/ 与 blockstates/，并写入打包报告。
      </div>
    </div>
  );
}

function BlockstateSidebar(props: {
  blockstate: BlockstateFile;
  onOpenModel(ref: string): void;
  names: string[];
  referenceNames: string[];
}): React.ReactElement {
  const variants = collectBlockstateVariants(props.blockstate);
  const models = [...new Set(variants.map((entry) => entry.variant.model).filter(Boolean))];
  const projectPaths = new Set(props.names);
  const referencePaths = new Set(props.referenceNames);
  return (
    <>
      <div className="lh-section">
        <div className="lh-section-title">blockstate 概览</div>
        <div className="lh-section-body">
          <div className="lh-mrow">
            <span className="lh-hint">variants</span>
            <span className="lh-value">{Object.keys(props.blockstate.variants ?? {}).length}</span>
            <span className="lh-hint">multipart</span>
            <span className="lh-value">{props.blockstate.multipart?.length ?? 0}</span>
            <span className="lh-hint">模型引用</span>
            <span className="lh-value">{models.length}</span>
          </div>
          <div className="lh-hint">同一条件多个模型会按 weight 随机。</div>
        </div>
      </div>
      <div className="lh-section">
        <div className="lh-section-title">引用的模型</div>
        <div className="lh-section-body">
          {models.length === 0 && <div className="lh-hint">没有模型引用。</div>}
          {models.map((ref) => {
            const refPath = modelPathFromRef(ref);
            const exists = projectPaths.has(refPath);
            const fromReference = !exists && referencePaths.has(refPath);
            return (
              <div className="lh-mrow" key={ref}>
                <span className="lh-mono lh-mtex-ref" title={ref}>
                  {normalizeModelRef(ref)}
                </span>
                <span className={`lh-mchip ${exists ? 'ok' : fromReference ? 'warn' : 'bad'}`}>
                  {exists ? '存在' : fromReference ? '原版参考' : '缺失'}
                </span>
                <button className="lh-btn sm ghost" disabled={!exists} onClick={() => props.onOpenModel(ref)}>
                  打开模型
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
