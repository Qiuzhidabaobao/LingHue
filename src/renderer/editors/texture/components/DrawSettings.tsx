import { useTextureEditorStore } from '../state/editorStore';

/**
 * Drawing preferences moved out of the old horizontal toolbar into the
 * workspace sidebar's 属性 tab. Every control is wired to the existing
 * `useTextureEditorStore` actions, so nothing is lost functionally.
 */
export function DrawSettings(): React.ReactElement {
  const brushSize = useTextureEditorStore((s) => s.brushSize);
  const symmetry = useTextureEditorStore((s) => s.symmetry);
  const rectFilled = useTextureEditorStore((s) => s.rectFilled);
  const moveTarget = useTextureEditorStore((s) => s.moveTarget);
  const grid = useTextureEditorStore((s) => s.grid);
  const magnifier = useTextureEditorStore((s) => s.magnifier);
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const state = useTextureEditorStore.getState;
  const referenceReady = referenceState === 'ready';

  return (
    <div className="lh-ws-draw">
      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">笔刷</span>
        <div className="lh-ws-seg" role="group" aria-label="笔刷大小">
          {([1, 2, 4] as const).map((size) => (
            <button
              key={size}
              type="button"
              className={brushSize === size ? 'active' : ''}
              title={`${size}px 笔刷（[ / ] 调整）`}
              onClick={() => state().setBrushSize(size)}
            >
              {size}px
            </button>
          ))}
        </div>
      </div>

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
        <span className="lh-ws-draw-label">矩形</span>
        <label className="lh-ws-check" title="左键为描边 / 右键始终为填充">
          <input
            type="checkbox"
            checked={rectFilled}
            onChange={(event) => state().setRectFilled(event.target.checked)}
          />
          填充矩形
        </label>
        <span className="lh-ws-note inline">右键=填充</span>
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
        <button
          type="button"
          className={`lh-ws-toggle ${magnifier ? 'active' : ''}`}
          onClick={() => state().setMagnifier(!magnifier)}
          title="放大镜 (M)"
        >
          放大镜
        </button>
      </div>

      <div className="lh-ws-draw-row">
        <span className="lh-ws-draw-label">对照</span>
        <select
          className="lh-ws-select sm"
          value={compareMode}
          disabled={!referenceReady}
          onChange={(event) => state().setCompareMode(event.target.value as typeof compareMode)}
          title={referenceReady ? '画布上的原版对照方式' : '未载入原版贴图，暂不可用'}
        >
          <option value="side-by-side">并排</option>
          <option value="overlay">叠加</option>
          <option value="blink">闪烁</option>
        </select>
      </div>

      {compareMode === 'overlay' && referenceReady ? (
        <div className="lh-ws-draw-row">
          <span className="lh-ws-draw-label">对照不透明度</span>
          <input
            className="lh-ws-range"
            type="range"
            min={5}
            max={100}
            value={Math.round(compareOpacity * 100)}
            onChange={(event) => state().setCompareOpacity(Number(event.target.value) / 100)}
          />
          <span className="lh-ws-mono-value">{Math.round(compareOpacity * 100)}%</span>
        </div>
      ) : null}

      {compareMode === 'blink' && referenceReady ? (
        <div className="lh-ws-draw-row">
          <span className="lh-ws-draw-label">闪烁间隔</span>
          <input
            className="lh-ws-range"
            type="range"
            min={100}
            max={2000}
            step={50}
            value={blinkMs}
            onChange={(event) => state().setBlinkMs(Number(event.target.value))}
          />
          <span className="lh-ws-mono-value">{blinkMs}ms</span>
        </div>
      ) : null}

      {!referenceReady ? (
        <div className="lh-ws-note">
          未载入原版对照。导入原版包后可在画布上并排 / 叠加 / 闪烁比对，对照不会写入文件。
        </div>
      ) : null}
    </div>
  );
}
