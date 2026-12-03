import { useTextureEditorStore } from '../state/editorStore';

/** Compact animation frame bar shown under the canvas. */
export function FrameStrip(): React.ReactElement | null {
  const doc = useTextureEditorStore((s) => s.doc);
  const canvasTick = useTextureEditorStore((s) => s.canvasTick);
  void canvasTick;
  const animation = doc?.animation ?? null;
  if (!doc || !animation) return null;
  const frameCount = Math.max(1, Math.round(doc.height / doc.frameHeight));
  const sequenceIndex = animation.order.indexOf(doc.frameIndex);
  const duration =
    sequenceIndex >= 0 ? (animation.times[sequenceIndex] ?? animation.frametime) : animation.frametime;
  const state = useTextureEditorStore.getState;

  return (
    <div className="lh-tex-frame-strip">
      <div className="lh-tex-frame-controls">
        <button className="lh-btn sm icon" title="上一帧" onClick={() => state().stepFrame(-1)}>
          ◀
        </button>
        <button
          className={`lh-btn sm ${animation.playing ? 'active' : ''}`}
          title={animation.playing ? '暂停播放 (P)' : '播放预览 (P)'}
          onClick={() => state().togglePlayback()}
        >
          {animation.playing ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <button className="lh-btn sm icon" title="下一帧" onClick={() => state().stepFrame(1)}>
          ▶
        </button>
        <span className="lh-tex-frame-index lh-mono">
          {doc.frameIndex + 1} / {frameCount}
        </span>
        <label className="lh-tex-inline-field">
          <span>本帧时长</span>
          <input
            type="number"
            min={1}
            max={200}
            value={duration}
            onChange={(event) => state().setFrameDuration(doc.frameIndex, Number(event.target.value))}
            title="单位：tick（20 tick = 1 秒）"
          />
          <span className="lh-hint">tick</span>
        </label>
        <button className="lh-btn sm" onClick={() => state().addFrame()} title="复制当前帧并插入到后面">
          ＋ 帧
        </button>
        <button
          className="lh-btn sm"
          onClick={() => state().deleteFrame()}
          disabled={frameCount <= 1}
          title="删除当前帧"
        >
          − 帧
        </button>
        <div className="lh-toolbar-spacer" />
        <span className="lh-hint">保存贴图时同步写入 .mcmeta</span>
      </div>
      <div className="lh-tex-frame-list lh-scroll">
        {Array.from({ length: frameCount }, (_, index) => (
          <button
            key={index}
            className={`lh-tex-frame ${index === doc.frameIndex ? 'active' : ''}`}
            onClick={() => state().selectFrame(index)}
            title={`第 ${index + 1} 帧`}
          >
            {index + 1}
          </button>
        ))}
      </div>
    </div>
  );
}
