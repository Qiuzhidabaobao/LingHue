import { useEffect, useRef, useState } from 'react';
import type { LoadedTexture } from '../../utils/texture';
import { useElementSize } from './useElementSize';
import { fitZoomPercent } from './previewMath';
import { useReferenceTexture } from './usePreviewAssets';
import type { TileModeProps } from './previewTypes';

const TILE_OPTIONS = [2, 4, 8, 16] as const;
const TILE_MIN_ZOOM = 10;

interface TiledCanvasProps {
  texture: LoadedTexture;
  tiles: number;
  className: string;
  displayWidth?: number;
  displayHeight?: number;
}

function TiledCanvas({ texture, tiles, className, displayWidth, displayHeight }: TiledCanvasProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.max(1, texture.width * tiles);
    const height = Math.max(1, texture.height * tiles);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, width, height);
    for (let row = 0; row < tiles; row++) {
      for (let column = 0; column < tiles; column++) {
        ctx.drawImage(texture.canvas, column * texture.width, row * texture.height);
      }
    }
  }, [texture, tiles]);

  const style =
    displayWidth !== undefined && displayHeight !== undefined
      ? { width: displayWidth, height: displayHeight }
      : undefined;

  return <canvas ref={canvasRef} className={className} style={style} />;
}

/**
 * Tiling preview (§4.6): repeats the texture N×N so seams are visible by eye.
 * No algorithmic seam detection — the hint explains what to look for.
 */
export function TileMode({ texture, path, referenceAvailable }: TileModeProps): React.ReactElement {
  const [tiles, setTiles] = useState<number>(4);
  const [compare, setCompare] = useState(false);
  const [stageRef, stageSize] = useElementSize();
  const reference = useReferenceTexture(path, compare, referenceAvailable);

  useEffect(() => {
    if (!referenceAvailable) setCompare(false);
  }, [referenceAvailable]);

  const referenceReady = reference.status === 'ready' && reference.texture !== null;
  const referencePlaceholder =
    reference.status === 'missing' ? '原版包中没有该路径的贴图' : '原版读取中…';

  const currentWidth = Math.max(1, texture.width * tiles);
  const currentHeight = Math.max(1, texture.height * tiles);
  const referenceWidth = reference.texture ? Math.max(1, reference.texture.width * tiles) : 0;
  const referenceHeight = reference.texture ? Math.max(1, reference.texture.height * tiles) : 0;
  const availableWidth = Math.max(1, stageSize.width - 40);
  const availableHeight = Math.max(1, stageSize.height - 40);
  const zoom = compare
    ? fitZoomPercent(
        Math.max(currentWidth, referenceWidth),
        Math.max(currentHeight, referenceHeight),
        Math.max(1, (stageSize.width - 56) / 2),
        availableHeight,
        TILE_MIN_ZOOM,
      )
    : fitZoomPercent(currentWidth, currentHeight, availableWidth, availableHeight, TILE_MIN_ZOOM);

  const displayWidth = Math.max(1, Math.round((currentWidth * zoom) / 100));
  const displayHeight = Math.max(1, Math.round((currentHeight * zoom) / 100));
  const referenceDisplayWidth = Math.max(1, Math.round((referenceWidth * zoom) / 100));
  const referenceDisplayHeight = Math.max(1, Math.round((referenceHeight * zoom) / 100));

  return (
    <div className="lh-preview-mode">
      <div className="lh-preview-controls">
        <span className="lh-hint">平铺</span>
        <div className="lh-chip-row">
          {TILE_OPTIONS.map((option) => (
            <span
              key={option}
              className={`lh-chip ${tiles === option ? 'active' : ''}`}
              onClick={() => setTiles(option)}
            >
              {option}×{option}
            </span>
          ))}
        </div>
        {referenceAvailable && (
          <label className="lh-check-row">
            <input type="checkbox" checked={compare} onChange={(event) => setCompare(event.target.checked)} />
            对比原版
          </label>
        )}
      </div>
      <div ref={stageRef} className="lh-preview-stage lh-preview-stage-tile">
        {compare ? (
          <div className="lh-preview-compare-grid">
            <div className="lh-preview-compare-cell">
              <span className="lh-preview-cell-label">当前</span>
              <TiledCanvas
                texture={texture}
                tiles={tiles}
                className="lh-preview-tile-canvas"
                displayWidth={displayWidth}
                displayHeight={displayHeight}
              />
              <span className="lh-hint">
                {texture.width}×{texture.height} · {tiles}×{tiles}
              </span>
            </div>
            <div className="lh-preview-compare-cell">
              <span className="lh-preview-cell-label">原版</span>
              {referenceReady && reference.texture ? (
                <>
                  <TiledCanvas
                    texture={reference.texture}
                    tiles={tiles}
                    className="lh-preview-tile-canvas"
                    displayWidth={referenceDisplayWidth}
                    displayHeight={referenceDisplayHeight}
                  />
                  <span className="lh-hint">
                    {reference.texture.width}×{reference.texture.height} · {tiles}×{tiles}
                  </span>
                </>
              ) : (
                <div className="lh-preview-compare-missing">
                  {referencePlaceholder}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="lh-preview-single">
            <TiledCanvas
              texture={texture}
              tiles={tiles}
              className="lh-preview-tile-canvas"
              displayWidth={displayWidth}
              displayHeight={displayHeight}
            />
          </div>
        )}
      </div>
      <div className="lh-preview-meta">
        <span className="lh-preview-path" title={path}>
          {path}
        </span>
        <span>
          {texture.width}×{texture.height}
        </span>
        <span>
          平铺 {tiles}×{tiles}
        </span>
        <span className="lh-hint">检查接缝：出现明显直线说明首尾像素不连续</span>
      </div>
    </div>
  );
}
