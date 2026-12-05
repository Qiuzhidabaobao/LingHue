import { useProjectStore } from '../../../store/projectStore';
import { useTextureEditorStore } from '../state/editorStore';
import { CompareScaleControl } from './CompareScaleControl';

export function ComparePanel(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const reference = useTextureEditorStore((s) => s.reference);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const compareEnabled = useTextureEditorStore((s) => s.compareEnabled);
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareScale = useTextureEditorStore((s) => s.compareScale);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const state = useTextureEditorStore.getState;
  const summary = info?.reference ?? null;
  const referenceReady = referenceState === 'ready';
  const controlsDisabled = !referenceReady || !compareEnabled;

  return (
    <div className="lh-tex-panel">
      <div className="lh-tex-subtitle">原版包</div>
      {summary?.available ? (
        <div className="lh-hint">
          来源：{summary.sourceKind ?? '未知'} · 已索引 {summary.fileCount} 个文件
          {summary.sourcePath ? <div className="lh-mono lh-tex-path">{summary.sourcePath}</div> : null}
        </div>
      ) : (
        <div className="lh-hint">未导入原版包。可在右侧下方「原版对照」区域导入 jar / zip / 文件夹。</div>
      )}

      <div className="lh-tex-subtitle">对照</div>
      <label
        className="lh-tex-compare-toggle"
        title={referenceReady ? '打开后在画布上显示原版贴图（默认关闭）' : '未载入原版贴图，暂不可用'}
      >
        <input
          type="checkbox"
          checked={compareEnabled}
          disabled={!referenceReady}
          onChange={(event) => state().setCompareEnabled(event.target.checked)}
        />
        打开原版对照
        <span className={`lh-tex-compare-state ${compareEnabled ? 'on' : ''}`}>
          {compareEnabled ? '已打开' : '默认关闭'}
        </span>
      </label>
      {!referenceReady ? (
        <div className="lh-hint">导入原版包并打开当前贴图的原版文件后才能启用对照。</div>
      ) : !compareEnabled ? (
        <div className="lh-hint">
          原版对照默认关闭；关闭时不会绘制原版画布，适应窗口也只按当前贴图尺寸计算。
        </div>
      ) : null}

      <div className="lh-tex-subtitle">比较方式</div>
      <div className="lh-seg">
        <button
          className={compareMode === 'side-by-side' ? 'active' : ''}
          disabled={controlsDisabled}
          onClick={() => state().setCompareMode('side-by-side')}
        >
          并排
        </button>
        <button
          className={compareMode === 'overlay' ? 'active' : ''}
          disabled={controlsDisabled}
          onClick={() => state().setCompareMode('overlay')}
        >
          叠加
        </button>
        <button
          className={compareMode === 'blink' ? 'active' : ''}
          disabled={controlsDisabled}
          onClick={() => state().setCompareMode('blink')}
        >
          闪烁
        </button>
      </div>

      {compareMode === 'side-by-side' ? (
        <div className="lh-tex-compare-field">
          <span>对照大小</span>
          <CompareScaleControl disabled={controlsDisabled} />
        </div>
      ) : null}

      {compareMode === 'overlay' ? (
        <div className="lh-tex-compare-field">
          <span>不透明度</span>
          <div className="lh-tex-compare-inline">
            <input
              className="lh-ws-range"
              type="range"
              min={5}
              max={100}
              value={Math.round(compareOpacity * 100)}
              disabled={controlsDisabled}
              onChange={(event) => state().setCompareOpacity(Number(event.target.value) / 100)}
            />
            <span className="lh-mono">{Math.round(compareOpacity * 100)}%</span>
          </div>
        </div>
      ) : null}

      {compareMode === 'blink' ? (
        <div className="lh-tex-compare-field">
          <span>闪烁间隔</span>
          <div className="lh-tex-compare-inline">
            <input
              className="lh-ws-range"
              type="range"
              min={100}
              max={2000}
              step={50}
              value={blinkMs}
              disabled={controlsDisabled}
              onChange={(event) => state().setBlinkMs(Number(event.target.value))}
            />
            <span className="lh-mono">{blinkMs}ms</span>
          </div>
        </div>
      ) : null}

      <div className="lh-tex-stat-row">
        <span>状态</span>
        <span className="lh-mono">
          {referenceState === 'ready'
            ? '已载入'
            : referenceState === 'loading'
              ? '读取中…'
              : referenceState === 'unavailable'
                ? '不可读'
                : '未就绪'}
        </span>
        <span>对照</span>
        <span className="lh-mono">{compareEnabled ? '已打开' : '已关闭'}</span>
        <span>原版尺寸</span>
        <span className="lh-mono">{reference ? `${reference.width}×${reference.height}` : '—'}</span>
        <span>对照缩放</span>
        <span className="lh-mono">{Math.round(compareScale * 100)}%</span>
      </div>

      {referenceState === 'unavailable' ? (
        <div className="lh-hint">
          原版包内找不到同路径贴图或读取失败，已静默降级为不显示对照。绘制功能不受影响。
        </div>
      ) : null}
      {referenceReady ? (
        <button className="lh-btn sm" onClick={() => state().requestFit()}>
          适应窗口
        </button>
      ) : null}

      <div className="lh-hint">
        取色提示：选「取色」工具后，在并排模式的对照面板内点击可从原版图（含动画帧切片）对应像素取色；
        点击主画布仍取当前贴图颜色。叠加 / 闪烁模式取当前合成图颜色。
      </div>
      <div className="lh-hint">
        对照只是视觉参考，不产生差异列表；闪烁模式下画布上的标签会提示当前显示的是「当前」还是「原版」。
      </div>
    </div>
  );
}
