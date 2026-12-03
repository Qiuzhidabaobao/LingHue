import { useEffect, useRef, useState } from 'react';
import { isPowerOfTwo } from '../../utils/image';
import type { LoadedTexture } from '../../utils/texture';
import { useElementSize } from './useElementSize';
import { fitZoomPercent, stepZoom, ZOOM_MAX, ZOOM_MIN } from './previewMath';
import { useReferenceTexture } from './usePreviewAssets';
import type { ComparePresentation, TextureModeProps } from './previewTypes';

interface SpriteCanvasProps {
  texture: LoadedTexture;
  className: string;
  displayWidth?: number;
  displayHeight?: number;
}

function SpriteCanvas({ texture, className, displayWidth, displayHeight }: SpriteCanvasProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(texture.canvas, 0, 0, canvas.width, canvas.height);
  }, [texture]);

  const style =
    displayWidth !== undefined && displayHeight !== undefined
      ? { width: displayWidth, height: displayHeight }
      : undefined;

  return (
    <canvas
      ref={canvasRef}
      width={texture.width}
      height={texture.height}
      className={className}
      style={style}
    />
  );
}

const PRESENTATIONS: Array<{ value: ComparePresentation; label: string }> = [
  { value: 'side-by-side', label: '并排' },
  { value: 'overlay', label: '叠加' },
  { value: 'blink', label: '闪烁' },
];

/**
 * Single texture preview (§4.6): checkerboard background, nearest-neighbour
 * zoom (100%–1600%), dimensions/POT warning and an optional vanilla comparison.
 */
export function TextureMode({ texture, path, referenceAvailable, compareMode }: TextureModeProps): React.ReactElement {
  const [stageRef, stageSize] = useElementSize();
  const [zoom, setZoom] = useState<number | null>(null);
  const [compare, setCompare] = useState(false);
  const [presentation, setPresentation] = useState<ComparePresentation>(compareMode);
  const reference = useReferenceTexture(path, compare, referenceAvailable);

  useEffect(() => setPresentation(compareMode), [compareMode]);
  useEffect(() => {
    if (!referenceAvailable) setCompare(false);
  }, [referenceAvailable]);

  const fitSingle = fitZoomPercent(
    texture.width,
    texture.height,
    Math.max(1, stageSize.width - 40),
    Math.max(1, stageSize.height - 40),
  );
  const fitCompare = fitZoomPercent(
    Math.max(texture.width, reference.texture?.width ?? 0),
    Math.max(texture.height, reference.texture?.height ?? 0),
    Math.max(1, (stageSize.width - 56) / 2),
    Math.max(1, stageSize.height - 40),
  );
  const fit = compare && presentation === 'side-by-side' ? fitCompare : fitSingle;
  const effectiveZoom = zoom ?? fit;

  const fitRef = useRef(fit);
  fitRef.current = fit;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      setZoom((prev) => stepZoom(prev ?? fitRef.current, event.deltaY < 0 ? 1 : -1));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [stageRef]);

  const displayWidth = Math.max(1, Math.round((texture.width * effectiveZoom) / 100));
  const displayHeight = Math.max(1, Math.round((texture.height * effectiveZoom) / 100));
  const referenceDisplayWidth = reference.texture
    ? Math.max(1, Math.round((reference.texture.width * effectiveZoom) / 100))
    : displayWidth;
  const referenceDisplayHeight = reference.texture
    ? Math.max(1, Math.round((reference.texture.height * effectiveZoom) / 100))
    : displayHeight;

  const [blinkReference, setBlinkReference] = useState(true);
  useEffect(() => {
    if (!compare || presentation !== 'blink' || reference.status !== 'ready') {
      setBlinkReference(true);
      return;
    }
    const timer = window.setInterval(() => setBlinkReference((value) => !value), 700);
    return () => window.clearInterval(timer);
  }, [compare, presentation, reference.status]);

  const nonPowerOfTwo = !isPowerOfTwo(texture.width) || !isPowerOfTwo(texture.height);
  const referenceReady = reference.status === 'ready' && reference.texture !== null;
  const referencePlaceholder =
    reference.status === 'missing' ? '原版包中没有该路径的贴图' : '原版读取中…';

  const renderCompare = (): React.ReactElement => {
    if (!compare) {
      return (
        <div className="lh-preview-single">
          <SpriteCanvas
            texture={texture}
            className="lh-preview-canvas"
            displayWidth={displayWidth}
            displayHeight={displayHeight}
          />
        </div>
      );
    }

    if (presentation === 'side-by-side') {
      return (
        <div className="lh-preview-compare-grid">
          <div className="lh-preview-compare-cell">
            <span className="lh-preview-cell-label">当前</span>
            <SpriteCanvas
              texture={texture}
              className="lh-preview-canvas"
              displayWidth={displayWidth}
              displayHeight={displayHeight}
            />
            <span className="lh-hint">
              {texture.width}×{texture.height}
            </span>
          </div>
          <div className="lh-preview-compare-cell">
            <span className="lh-preview-cell-label">原版</span>
            {referenceReady && reference.texture ? (
              <>
                <SpriteCanvas
                  texture={reference.texture}
                  className="lh-preview-canvas"
                  displayWidth={referenceDisplayWidth}
                  displayHeight={referenceDisplayHeight}
                />
                <span className="lh-hint">
                  {reference.texture.width}×{reference.texture.height}
                </span>
              </>
            ) : (
              <div className="lh-preview-compare-missing">
                {referencePlaceholder}
              </div>
            )}
          </div>
        </div>
      );
    }

    return (
      <div
        className="lh-preview-overlay"
        style={{ width: displayWidth, height: displayHeight }}
        title={presentation === 'blink' ? '闪烁对比：当前 / 原版' : '半透明叠加：当前 + 原版'}
      >
        <SpriteCanvas
          texture={texture}
          className={`lh-preview-layer ${
            presentation === 'blink' && blinkReference && referenceReady ? 'is-hidden' : ''
          }`}
        />
        {referenceReady && reference.texture && (
          <SpriteCanvas
            texture={reference.texture}
            className={`lh-preview-layer lh-preview-layer-reference ${
              presentation === 'blink' && !blinkReference ? 'is-hidden' : ''
            } ${presentation === 'overlay' ? 'is-overlay' : ''}`}
          />
        )}
        {!referenceReady && (
          <span className="lh-preview-overlay-note">
            {referencePlaceholder}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="lh-preview-mode">
      <div className="lh-preview-controls">
        <label className="lh-preview-zoom">
          <span className="lh-hint">缩放</span>
          <input
            type="range"
            min={ZOOM_MIN}
            max={ZOOM_MAX}
            step={10}
            value={effectiveZoom}
            onChange={(event) => setZoom(Number(event.target.value))}
            title="100%–1600%，也可在画布上滚动滚轮"
          />
          <span className="lh-preview-zoom-value">{effectiveZoom}%</span>
        </label>
        <button
          className={`lh-btn sm ${zoom === null ? 'active' : ''}`}
          onClick={() => setZoom(null)}
          title="按面板尺寸自适应缩放"
        >
          适应
        </button>
        <button className="lh-btn sm" onClick={() => setZoom(100)}>
          100%
        </button>
        {referenceAvailable && (
          <label className="lh-check-row">
            <input type="checkbox" checked={compare} onChange={(event) => setCompare(event.target.checked)} />
            对比原版
          </label>
        )}
        {compare && (
          <div className="lh-seg">
            {PRESENTATIONS.map((item) => (
              <button
                key={item.value}
                className={presentation === item.value ? 'active' : ''}
                onClick={() => setPresentation(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div ref={stageRef} className={`lh-preview-stage lh-preview-checker ${compare ? 'is-compare' : ''}`}>
        {renderCompare()}
      </div>
      <div className="lh-preview-meta">
        <span className="lh-preview-path" title={path}>
          {path}
        </span>
        <span>
          {texture.width}×{texture.height}
        </span>
        <span>{effectiveZoom}%</span>
        {nonPowerOfTwo && (
          <span className="lh-preview-warn" title="Minecraft 会把非 2 的幂尺寸补齐/缩放，游戏内可能出现模糊">
            ⚠ 尺寸非 2 的幂
          </span>
        )}
        <span className="lh-hint">滚轮缩放</span>
      </div>
    </div>
  );
}
