import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useElementSize } from './useElementSize';
import {
  advanceCursor,
  buildAnimationSteps,
  cursorForStep,
  fitZoomPercent,
  interpolationAlpha,
  totalDurationMs,
} from './previewMath';
import type { AnimationCursor } from './previewMath';
import type { AnimationModeProps } from './previewTypes';

const SPEEDS = [0.5, 1, 2] as const;

/**
 * Animation playback (§4.6 / §4.3): slices the vertical sprite sheet, loops by
 * per-frame tick durations (1 tick = 50 ms) and approximates `interpolate` with
 * a crossfade between the current and next frame.
 */
export function AnimationMode({ path, animation, frames, plan }: AnimationModeProps): React.ReactElement {
  const steps = useMemo(() => buildAnimationSteps(animation, frames.length), [animation, frames.length]);
  const totalMs = useMemo(() => totalDurationMs(steps), [steps]);

  const [stageRef, stageSize] = useElementSize();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorRef = useRef<AnimationCursor>({ index: 0, elapsedMs: 0 });
  const shownIndexRef = useRef(0);
  const [shownIndex, setShownIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);

  const drawFrame = useCallback(
    (cursor: AnimationCursor): void => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const step = steps[cursor.index];
      if (!step) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const frame = frames[step.frameIndex];
      if (!frame) return;
      ctx.drawImage(frame, 0, 0);
      if (!animation.interpolate || steps.length < 2) return;
      const nextStep = steps[(cursor.index + 1) % steps.length];
      if (nextStep.frameIndex === step.frameIndex) return;
      const nextFrame = frames[nextStep.frameIndex];
      if (!nextFrame) return;
      ctx.globalAlpha = interpolationAlpha(step, cursor.elapsedMs);
      ctx.drawImage(nextFrame, 0, 0);
      ctx.globalAlpha = 1;
    },
    [animation.interpolate, frames, steps],
  );

  // Reset when the texture/animation changes.
  useEffect(() => {
    const cursor: AnimationCursor = { index: 0, elapsedMs: 0 };
    cursorRef.current = cursor;
    shownIndexRef.current = 0;
    setShownIndex(0);
    setPlaying(steps.length > 1);
    drawFrame(cursor);
  }, [path, steps, drawFrame]);

  // rAF playback loop: renders imperatively and only updates React state when
  // the visible step changes, so long animations stay cheap.
  useEffect(() => {
    if (!playing || steps.length <= 1) return;
    let handle = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      const delta = Math.min(250, Math.max(0, now - last));
      last = now;
      const next = advanceCursor(steps, cursorRef.current, delta * speed);
      cursorRef.current = next;
      drawFrame(next);
      if (next.index !== shownIndexRef.current) {
        shownIndexRef.current = next.index;
        setShownIndex(next.index);
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, speed, steps, drawFrame]);

  const jump = (delta: number): void => {
    const next = cursorForStep(steps, cursorRef.current.index + delta);
    cursorRef.current = next;
    shownIndexRef.current = next.index;
    setShownIndex(next.index);
    drawFrame(next);
  };

  const togglePlaying = (): void => {
    if (steps.length <= 1) return;
    setPlaying((value) => !value);
  };

  const zoom = fitZoomPercent(
    plan.frameWidth,
    plan.frameHeight,
    Math.max(1, stageSize.width - 40),
    Math.max(1, stageSize.height - 40),
  );
  const displayWidth = Math.max(1, Math.round((plan.frameWidth * zoom) / 100));
  const displayHeight = Math.max(1, Math.round((plan.frameHeight * zoom) / 100));

  const current = steps[Math.min(shownIndex, Math.max(0, steps.length - 1))];
  const uniformTicks = steps.every((step) => step.ticks === steps[0]?.ticks);

  if (frames.length === 0) {
    return (
      <div className="lh-preview-mode">
        <div className="lh-empty-note">没有可播放的动画帧</div>
      </div>
    );
  }

  return (
    <div className="lh-preview-mode">
      <div className="lh-preview-controls">
        <button className="lh-btn sm" onClick={togglePlaying} disabled={steps.length <= 1}>
          {playing && steps.length > 1 ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <button className="lh-btn sm" onClick={() => jump(-1)} disabled={steps.length <= 1}>
          上一帧
        </button>
        <button className="lh-btn sm" onClick={() => jump(1)} disabled={steps.length <= 1}>
          下一帧
        </button>
        <div className="lh-seg" title="播放倍速">
          {SPEEDS.map((value) => (
            <button key={value} className={speed === value ? 'active' : ''} onClick={() => setSpeed(value)}>
              {value}×
            </button>
          ))}
        </div>
        <span className="lh-preview-frame-count">
          帧 {Math.min(shownIndex + 1, steps.length)} / {steps.length}
        </span>
        {current && <span className="lh-hint">贴图 #{current.frameIndex + 1}</span>}
      </div>
      <div ref={stageRef} className="lh-preview-stage lh-preview-checker">
        <div className="lh-preview-single">
          <canvas
            ref={canvasRef}
            width={plan.frameWidth}
            height={plan.frameHeight}
            className="lh-preview-canvas"
            style={{ width: displayWidth, height: displayHeight }}
          />
        </div>
      </div>
      <div className="lh-preview-meta">
        <span className="lh-preview-path" title={path}>
          {path}
        </span>
        <span>
          {plan.frameWidth}×{plan.frameHeight}
        </span>
        <span>
          {frames.length} 帧{uniformTicks ? ` · 每帧 ${animation.frametime} tick` : ' · 可变帧时长'}
        </span>
        {current && (
          <span>
            {current.ticks} tick · {current.durationMs} ms
          </span>
        )}
        <span>{`总时长 ${(totalMs / 1000).toFixed(2)}s`}</span>
        <span className={animation.interpolate ? 'lh-preview-warn' : 'lh-hint'}>
          插值 {animation.interpolate ? '开（alpha 交叉淡化近似）' : '关'}
        </span>
      </div>
    </div>
  );
}
