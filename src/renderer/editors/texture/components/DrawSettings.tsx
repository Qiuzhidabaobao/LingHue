import '../texture.css';
import { useTextureEditorStore } from '../state/editorStore';
import { CompareScaleControl } from './CompareScaleControl';

/**
 * Drawing preferences in the workspace sidebar's 属性 tab. Brush size lives in
 * the left tool rail only (presets + custom popover); rectangle / ellipse fill
 * is chosen by the mouse button instead of a stored checkbox.
 */
export function DrawSettings(): React.ReactElement {
  const symmetry = useTextureEditorStore((s) => s.symmetry);
  const moveTarget = useTextureEditorStore((s) => s.moveTarget);
  const grid = useTextureEditorStore((s) => s.grid);
  const compareEnabled = useTextureEditorStore((s) => s.compareEnabled);
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const state = useTextureEditorStore.getState;
  const referenceReady = referenceState === 'ready';
  const compareControlsDisabled = !referenceReady || !compareEnabled;

  return (
    <div className="lh-ws-draw">
      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">对称</span>
        <select
          className="lh-ws-select sm"
          value={symmetry}
          onChange={(event) => state().setSymmetry(event.target.value as typeof symmetry)}
          title="绘制时同时镜像落点"
        >
          <option value="off">关闭</option>
          <option value="horizontal">水平（左右）</option>
          <option value="vertical">垂直（上下）</option>
          <option value="quad">四向</option>
        </select>
      </div>

      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">移动范围</span>
        <select
          className="lh-ws-select sm"
          value={moveTarget}
          onChange={(event) => state().setMoveTarget(event.target.value as 'all' | 'active')}
          title="拖拽移动的像素范围"
        >
          <option value="all">整幅（所有图层）</option>
          <option value="active">仅当前图层</option>
        </select>
      </div>

      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">显示</span>
        <button
          type="button"
          className={`lh-ws-toggle ${grid ? 'active' : ''}`}
          onClick={() => state().setGrid(!grid)}
          title="像素网格"
        >
          网格
        </button>
      </div>

      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">对照</span>
        <label
          className="lh-ws-check"
          title={
            referenceReady
              ? '打开后在画布右侧显示原版贴图（默认关闭）'
              : '未载入原版贴图，暂不可用'
          }
        >
          <input
            type="checkbox"
            checked={compareEnabled}
            disabled={!referenceReady}
            onChange={(event) => state().setCompareEnabled(event.target.checked)}
          />
          打开原版对照
        </label>
        <span className={`lh-ws-note inline ${compareEnabled ? 'on' : ''}`}>
          {compareEnabled ? '已打开' : '默认关闭'}
        </span>
      </div>

      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">对照方式</span>
        <select
          className="lh-ws-select sm"
          value={compareMode}
          disabled={compareControlsDisabled}
          onChange={(event) => state().setCompareMode(event.target.value as typeof compareMode)}
          title={compareControlsDisabled ? '原版对照已关闭或未载入' : '画布上的原版对照方式'}
        >
          <option value="side-by-side">并排</option>
          <option value="overlay">叠加</option>
          <option value="blink">闪烁</option>
        </select>
      </div>

      {compareMode === 'side-by-side' ? (
        <div className="lh-ws-draw-row">
          <span className="lh-ws-draw-label">对照大小</span>
          <CompareScaleControl disabled={compareControlsDisabled} />
        </div>
      ) : null}

      {compareMode === 'overlay' ? (
        <div className="lh-ws-draw-row">
          <span className="lh-ws-draw-label">对照不透明度</span>
          <input
            className="lh-ws-range"
            type="range"
            min={5}
            max={100}
            value={Math.round(compareOpacity * 100)}
            disabled={compareControlsDisabled}
            onChange={(event) => state().setCompareOpacity(Number(event.target.value) / 100)}
          />
          <span className="lh-ws-mono-value">{Math.round(compareOpacity * 100)}%</span>
        </div>
      ) : null}

      {compareMode === 'blink' ? (
        <div className="lh-ws-draw-row">
          <span className="lh-ws-draw-label">闪烁间隔</span>
          <input
            className="lh-ws-range"
            type="range"
            min={100}
            max={2000}
            step={50}
            value={blinkMs}
            disabled={compareControlsDisabled}
            onChange={(event) => state().setBlinkMs(Number(event.target.value))}
          />
          <span className="lh-ws-mono-value">{blinkMs}ms</span>
        </div>
      ) : null}

      {!referenceReady ? (
        <div className="lh-ws-note">
          未载入原版对照。导入原版包后可在画布上并排 / 叠加 / 闪烁比对，对照不会写入文件。
        </div>
      ) : !compareEnabled ? (
        <div className="lh-ws-note">原版对照默认关闭；打开后可并排 / 叠加 / 闪烁比对，设置按贴图分别保存。</div>
      ) : compareMode === 'side-by-side' ? (
        <div className="lh-ws-note">
          并排模式：选「取色」工具后点击右侧原版图可从原版像素取色；点击主画布仍取当前贴图颜色。
        </div>
      ) : null}
      <div className="lh-ws-note">
        提示：Ctrl+V 或把贴图拖到画布可粘贴贴图；粘贴按左上角对齐，超出部分会被裁剪。
      </div>
    </div>
  );
}
