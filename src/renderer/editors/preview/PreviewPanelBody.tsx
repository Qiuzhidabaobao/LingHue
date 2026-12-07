import { useEffect, useState } from 'react';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { projectWorkMode } from '../../utils/workMode';
import { AnimationMode } from './AnimationMode';
import { BlockMode } from './BlockMode';
import { TextureMode } from './TextureMode';
import { TileMode } from './TileMode';
import { usePreviewAssets } from './usePreviewAssets';
import type { PreviewMode } from './previewTypes';
import './preview.css';

const MODES: Array<{ id: PreviewMode; label: string }> = [
  { id: 'texture', label: '贴图' },
  { id: 'tile', label: '平铺' },
  { id: 'animation', label: '动画' },
  { id: 'block', label: '3D 方块' },
];

function baseName(path: string): string {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(index + 1) : path;
}

/**
 * Preview panel (§4.6): single texture, tiling, animation playback and a simple
 * three.js block. Follows `activePath`, disables modes that cannot work for the
 * current file and explains why.
 */
export function PreviewPanelBody(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const info = useProjectStore((s) => s.info);
  const setStatus = useUiStore((s) => s.setStatus);

  const [mode, setMode] = useState<PreviewMode>('texture');
  const assets = usePreviewAssets(activePath);

  const isPng = activePath !== null && /\.png$/i.test(activePath);
  const isBedrock = projectWorkMode(info) === 'bedrock';
  const assetsCurrent = isPng && assets.path === activePath;
  const animationStatus = assetsCurrent ? assets.animationStatus : isPng ? 'loading' : 'idle';
  const animationReady =
    assetsCurrent &&
    animationStatus === 'ready' &&
    assets.animation !== null &&
    assets.frames !== null &&
    assets.plan !== null;
  const referenceAvailable = info?.reference?.readable === true;
  const compareMode = info?.config.settings.compareMode ?? 'side-by-side';

  const animationReason = (() => {
    if (!isPng) return '仅 .png 贴图支持预览';
    if (!assetsCurrent) return '正在读取动画…';
    switch (animationStatus) {
      case 'loading':
        return '正在检测动画…';
      case 'none':
        return assets.animationNote ?? '该贴图没有动画定义';
      case 'error':
        return assets.animationNote ?? '动画元数据解析失败';
      case 'ready':
        return '';
      default:
        return '正在读取动画…';
    }
  })();

  // Keep the panel usable when the selection changes to a file that cannot be
  // previewed in the current mode.
  useEffect(() => {
    if (!isPng && mode !== 'texture') setMode('texture');
  }, [isPng, mode]);

  useEffect(() => {
    if (mode !== 'animation') return;
    if (animationStatus === 'none' || animationStatus === 'error') setMode('texture');
  }, [mode, animationStatus]);

  useEffect(() => {
    if (!activePath || !assetsCurrent || !assets.texture) return;
    setStatus({ file: activePath, size: `${assets.texture.width}×${assets.texture.height}` });
  }, [activePath, assetsCurrent, assets.texture, setStatus]);

  const modeEnabled = (id: PreviewMode): boolean => {
    if (!isPng) return false;
    if (id === 'animation') return animationReady;
    return true;
  };

  const modeReason = (id: PreviewMode): string | undefined => {
    if (!isPng) return '当前文件不是 .png 贴图';
    if (id === 'animation' && !animationReady) return animationReason || '动画不可用';
    return undefined;
  };

  const renderBody = (): React.ReactElement => {
    if (!info) {
      return (
        <div className="lh-panel-empty">
          <div style={{ fontSize: 28, opacity: 0.4 }}>◫</div>
          <div>尚未打开项目</div>
          <div className="lh-hint">打开或新建项目后即可预览贴图。</div>
        </div>
      );
    }

    if (!activePath) {
      return (
        <div className="lh-panel-empty">
          <div style={{ fontSize: 28, opacity: 0.4 }}>◫</div>
          <div>未选择文件</div>
          <div className="lh-hint">从左侧文件树选择一张 .png 贴图开始预览。</div>
        </div>
      );
    }

    if (isBedrock && mode === 'block') {
      return (
        <div className="lh-panel-empty">
          <div style={{ fontSize: 28, opacity: 0.4 }}>◫</div>
          <div>基岩版模式暂不支持 Java 3D 方块预览</div>
          <div className="lh-hint">
            可编辑贴图、语言与 JSON，并直接导出 .mcpack。
          </div>
        </div>
      );
    }

    if (!isPng) {
      return (
        <div className="lh-panel-empty">
          <div style={{ fontSize: 28, opacity: 0.4 }}>◫</div>
          <div>当前文件不是贴图</div>
          <div className="lh-mono" style={{ color: 'var(--text-dim)', wordBreak: 'break-all' }}>
            {activePath}
          </div>
          <div className="lh-hint">
            {isBedrock
              ? '基岩版请用 JSON / 文本编辑器编辑模型与清单；预览面板目前只支持 .png 贴图。'
              : '预览面板目前只支持 .png 贴图；模型 / blockstate 的 3D 编辑将在 M7 接入。'}
          </div>
        </div>
      );
    }

    if (assetsCurrent && assets.error) {
      return (
        <div className="lh-panel-empty">
          <div className="lh-inline-error">贴图加载失败：{assets.error}</div>
          <div className="lh-hint">请确认文件存在且为有效 PNG。</div>
        </div>
      );
    }

    if (!assetsCurrent || assets.loading || !assets.texture) {
      return (
        <div className="lh-panel-empty">
          <div className="lh-spinner" />
          <div>正在读取贴图…</div>
        </div>
      );
    }

    const { texture } = assets;
    switch (mode) {
      case 'tile':
        return (
          <TileMode
            key={activePath}
            texture={texture}
            path={activePath}
            referenceAvailable={referenceAvailable}
            compareMode={compareMode}
          />
        );
      case 'animation':
        if (assets.animation && assets.frames && assets.plan) {
          return (
            <AnimationMode
              key={activePath}
              texture={texture}
              path={activePath}
              animation={assets.animation}
              frames={assets.frames}
              plan={assets.plan}
            />
          );
        }
        return (
          <div className="lh-panel-empty">
            <div>动画不可用</div>
            <div className="lh-hint">{animationReason}</div>
          </div>
        );
      case 'block':
        return <BlockMode texture={texture} path={activePath} />;
      case 'texture':
      default:
        return (
          <TextureMode
            key={activePath}
            texture={texture}
            path={activePath}
            referenceAvailable={referenceAvailable}
            compareMode={compareMode}
          />
        );
    }
  };

  return (
    <div className="lh-panel">
      <div className="lh-panel-toolbar">
        <div className="lh-seg lh-preview-modes" role="tablist" aria-label="预览模式">
          {MODES.map((item) => {
            const enabled = modeEnabled(item.id);
            return (
              <button
                key={item.id}
                role="tab"
                aria-selected={mode === item.id}
                className={mode === item.id ? 'active' : ''}
                disabled={!enabled}
                title={
                  enabled
                    ? isBedrock && item.id === 'block'
                      ? '基岩模式暂不支持 Java 3D 方块预览'
                      : item.label
                    : modeReason(item.id)
                }
                onClick={() => setMode(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="lh-toolbar-spacer" />
        {isPng && (animationStatus === 'none' || animationStatus === 'error') && (
          <span className="lh-hint lh-preview-mode-note" title={animationReason}>
            动画不可用：{animationReason}
          </span>
        )}
        {activePath && (
          <span className="lh-hint lh-preview-file" title={activePath}>
            {baseName(activePath)}
          </span>
        )}
      </div>
      <div className="lh-panel-body lh-preview-body">{renderBody()}</div>
    </div>
  );
}
