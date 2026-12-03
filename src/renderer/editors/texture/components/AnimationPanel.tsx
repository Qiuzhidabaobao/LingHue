import { useState } from 'react';
import { currentMcmetaText, importAnimationMetaFromDisk } from '../state/loadSave';
import { useTextureEditorStore } from '../state/editorStore';
import { useUiStore } from '../../../store/uiStore';

export function AnimationPanel(): React.ReactElement | null {
  const doc = useTextureEditorStore((s) => s.doc);
  const canvasTick = useTextureEditorStore((s) => s.canvasTick);
  void canvasTick;
  const state = useTextureEditorStore.getState;
  const notify = useUiStore((s) => s.notify);
  const [metaOpen, setMetaOpen] = useState(false);
  const [metaText, setMetaText] = useState('');
  const [metaError, setMetaError] = useState<string | null>(null);

  if (!doc) return null;
  const frameCount = Math.max(1, Math.round(doc.height / doc.frameHeight));
  const animation = doc.animation;

  const openMeta = (): void => {
    setMetaText(currentMcmetaText());
    setMetaError(null);
    setMetaOpen(true);
  };

  const applyMeta = (): void => {
    const result = state().applyAnimationMeta(metaText);
    if (!result.ok) {
      setMetaError(result.error ?? '应用失败');
      return;
    }
    setMetaOpen(false);
    notify('success', '动画元数据已应用', '保存贴图时写入 .mcmeta');
  };

  return (
    <div className="lh-tex-panel">
      <div className="lh-tex-stat-row">
        <span>帧数</span>
        <span className="lh-mono">{frameCount}</span>
        <span>帧尺寸</span>
        <span className="lh-mono">
          {doc.width}×{doc.frameHeight}
        </span>
        <span>总尺寸</span>
        <span className="lh-mono">
          {doc.width}×{doc.height}
        </span>
      </div>

      {!animation ? (
        <>
          <div className="lh-hint">
            当前贴图没有动画：未找到 <span className="lh-mono">{doc.path}.mcmeta</span>，或其中没有 animation 字段。
          </div>
          <button className="lh-btn primary" onClick={() => state().createAnimation()}>
            从当前贴图创建动画
          </button>
          <div className="lh-hint">
            方形贴图会复制当前帧为 2 帧；已经是纵向分帧的贴图会按宽度识别帧数。保存贴图时同步写入 .mcmeta。
          </div>
        </>
      ) : (
        <>
          <div className="lh-tex-panel-actions wrap">
            <button className="lh-btn sm" onClick={() => state().stepFrame(-1)}>
              ◀ 上一帧
            </button>
            <button
              className={`lh-btn sm ${animation.playing ? 'active' : ''}`}
              onClick={() => state().togglePlayback()}
            >
              {animation.playing ? '⏸ 暂停' : '▶ 播放'}
            </button>
            <button className="lh-btn sm" onClick={() => state().stepFrame(1)}>
              下一帧 ▶
            </button>
            <button className="lh-btn sm" onClick={() => state().addFrame()}>
              ＋ 新增帧
            </button>
            <button className="lh-btn sm" onClick={() => state().deleteFrame()} disabled={frameCount <= 1}>
              − 删除帧
            </button>
          </div>

          <div className="lh-row">
            <label>默认帧时长</label>
            <input
              type="number"
              min={1}
              max={200}
              value={animation.frametime}
              onChange={(event) => state().setFrametime(Number(event.target.value))}
            />
            <span className="lh-hint">tick（20 = 1 秒）</span>
          </div>
          <label className="lh-check-row">
            <input
              type="checkbox"
              checked={animation.interpolate}
              onChange={(event) => state().setInterpolate(event.target.checked)}
            />
            帧间插值（interpolate）
          </label>

          <div className="lh-tex-subtitle">
            播放顺序
            <button className="lh-btn sm" onClick={() => state().resetFrameOrder()} title="恢复为 1 → 2 → … 顺序">
              重置顺序
            </button>
          </div>
          <div className="lh-mono lh-tex-order" title={animation.order.map((index) => index + 1).join(' → ')}>
            {animation.order.map((index) => index + 1).join(' → ')}
          </div>

          <div className="lh-tex-subtitle">帧列表</div>
          <div className="lh-tex-anim-frames lh-scroll">
            {Array.from({ length: frameCount }, (_, frame) => {
              const sequenceIndex = animation.order.indexOf(frame);
              const duration = sequenceIndex >= 0 ? animation.times[sequenceIndex] : null;
              return (
                <div
                  key={frame}
                  className={`lh-tex-anim-frame-row ${frame === doc.frameIndex ? 'active' : ''}`}
                >
                  <button className="lh-tex-frame-link" onClick={() => state().selectFrame(frame)}>
                    第 {frame + 1} 帧
                  </button>
                  {duration === null ? (
                    <span className="lh-hint">不参与播放</span>
                  ) : (
                    <label className="lh-tex-inline-field">
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={duration}
                        onChange={(event) => state().setFrameDuration(frame, Number(event.target.value))}
                      />
                      <span className="lh-hint">tick</span>
                    </label>
                  )}
                </div>
              );
            })}
          </div>

          <div className="lh-tex-panel-actions">
            <button className="lh-btn sm" onClick={openMeta}>
              编辑元数据 (JSON)
            </button>
            <button
              className="lh-btn sm"
              onClick={() => {
                void (async () => {
                  if (doc.dirty && !window.confirm('从磁盘导入 mcmeta 会覆盖当前动画设置，继续？')) return;
                  const result = await importAnimationMetaFromDisk();
                  if (result.ok) notify('success', '已从磁盘导入动画元数据');
                  else notify('error', '导入 mcmeta 失败', result.error);
                })();
              }}
            >
              导入磁盘 mcmeta
            </button>
            <button
              className="lh-btn sm"
              onClick={() => {
                void (async () => {
                  try {
                    if (!navigator.clipboard) throw new Error('剪贴板 API 不可用');
                    await navigator.clipboard.writeText(currentMcmetaText());
                    notify('success', '已复制 mcmeta JSON');
                  } catch {
                    notify('warning', '剪贴板不可用，请从元数据编辑器手动复制');
                  }
                })();
              }}
            >
              复制 JSON
            </button>
          </div>
          <div className="lh-hint">
            保存贴图（写回项目）时会同步写入 <span className="lh-mono">{doc.path}.mcmeta</span>；
            帧按纵向堆叠，帧高 {doc.frameHeight}px。
          </div>
        </>
      )}

      {metaOpen ? (
        <div
          className="lh-modal-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setMetaOpen(false);
          }}
        >
          <div className="lh-modal lh-tex-meta-modal">
            <div className="lh-modal-header">
              <span>动画元数据（.mcmeta）</span>
              <button className="lh-btn sm icon" onClick={() => setMetaOpen(false)}>
                ×
              </button>
            </div>
            <div className="lh-modal-body">
              <div className="lh-hint">
                可编辑 animation.frametime / interpolate / frames / width / height。
                应用后只影响内存中的动画，需「写回项目」才会写入磁盘。
              </div>
              <textarea
                className="lh-mono"
                rows={16}
                value={metaText}
                onChange={(event) => setMetaText(event.target.value)}
                spellCheck={false}
              />
              {metaError ? <div className="lh-inline-error">{metaError}</div> : null}
            </div>
            <div className="lh-modal-footer">
              <button className="lh-btn sm ghost" onClick={() => setMetaOpen(false)}>
                取消
              </button>
              <button className="lh-btn sm primary" onClick={applyMeta}>
                应用
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
