import { useProjectStore } from '../../../store/projectStore';
import { useTextureEditorStore } from '../state/editorStore';

export function ComparePanel(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const reference = useTextureEditorStore((s) => s.reference);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const state = useTextureEditorStore.getState;
  const summary = info?.reference ?? null;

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

      <div className="lh-tex-subtitle">比较方式</div>
      <div className="lh-seg">
        <button
          className={compareMode === 'side-by-side' ? 'active' : ''}
          onClick={() => state().setCompareMode('side-by-side')}
        >
          并排
        </button>
        <button
          className={compareMode === 'overlay' ? 'active' : ''}
          onClick={() => state().setCompareMode('overlay')}
        >
          叠加
        </button>
        <button
          className={compareMode === 'blink' ? 'active' : ''}
          onClick={() => state().setCompareMode('blink')}
        >
          闪烁
        </button>
      </div>

      {compareMode === 'overlay' ? (
        <div className="lh-row">
          <label>不透明度</label>
          <input
            type="range"
            min={5}
            max={100}
            value={Math.round(compareOpacity * 100)}
            onChange={(event) => state().setCompareOpacity(Number(event.target.value) / 100)}
          />
          <span className="lh-mono">{Math.round(compareOpacity * 100)}%</span>
        </div>
      ) : null}
      {compareMode === 'blink' ? (
        <div className="lh-row">
          <label>闪烁间隔</label>
          <input
            type="range"
            min={100}
            max={2000}
            step={50}
            value={blinkMs}
            onChange={(event) => state().setBlinkMs(Number(event.target.value))}
          />
          <span className="lh-mono">{blinkMs}ms</span>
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
        {reference ? (
          <>
            <span>原版尺寸</span>
            <span className="lh-mono">
              {reference.width}×{reference.height}
            </span>
          </>
        ) : null}
      </div>

      {referenceState === 'unavailable' ? (
        <div className="lh-hint">
          原版包内找不到同路径贴图或读取失败，已静默降级为不显示对照。绘制功能不受影响。
        </div>
      ) : null}
      {referenceState === 'ready' ? (
        <button className="lh-btn sm" onClick={() => state().requestFit()}>
          适应窗口
        </button>
      ) : null}

      <div className="lh-hint">
        对照只是视觉参考，不产生差异列表；闪烁模式下画布上的标签会提示当前显示的是「当前」还是「原版」。
      </div>
    </div>
  );
}
