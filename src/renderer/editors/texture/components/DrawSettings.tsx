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
      <div className="lh-ws-note">
        选择工具：矩形 (M)、圆形/弧形 (Shift+M)、自定义形状 (Q)。建立选区后铅笔、橡皮、直线、形状与填充只作用于选区内；
        Ctrl+A 全选，Ctrl+D 取消。
      </div>
      <div className="lh-ws-note">
        画笔形状：左侧「粗细」组中的画笔按钮，左键启用当前画笔，右键选择画笔形状、进入画笔编辑或导入导出画笔。
      </div>
      <div className="lh-ws-note">
        渐变填充 (Shift+G)：设置面板显示在画板右上角，可调起止颜色与角度；在画布拖动决定方向，单击按角度填充。
        填充 / 形状 / 选择等同类工具可折叠，设置 → 外观 中可切换「工具折叠 / 全部展开」。
      </div>
    </div>
  );
}
