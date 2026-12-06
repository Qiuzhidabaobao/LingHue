import { useEffect, useRef } from 'react';
import type { BrushDefinition } from '../core/brush';

/**
 * Small thumbnails for the brush picker / brush workspace. The mask is drawn
 * in near-black over a checkerboard so white background packs stay readable,
 * and the silhouette gets an accent outline.
 */
export function BrushThumb({
  brush,
  pixels = 34,
  className,
}: {
  brush: BrushDefinition;
  /** CSS pixel size of the square thumbnail. */
  pixels?: number;
  className?: string;
}): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const backing = Math.max(1, Math.round(pixels * dpr));
    if (canvas.width !== backing || canvas.height !== backing) {
      canvas.width = backing;
      canvas.height = backing;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, pixels, pixels);

    // Checkerboard background (6px cells) so transparency reads as empty.
    ctx.fillStyle = '#1a1f28';
    ctx.fillRect(0, 0, pixels, pixels);
    ctx.fillStyle = '#232b36';
    const cell = 6;
    for (let y = 0; y < pixels; y += cell) {
      for (let x = 0; x < pixels; x += cell) {
        if ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0) continue;
        ctx.fillRect(x, y, cell, cell);
      }
    }

    const size = brush.size;
    const scale = pixels / size;
    ctx.fillStyle = '#f2f5f4';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (brush.alpha[y * size + x] === 0) continue;
        ctx.fillRect(x * scale, y * scale, Math.max(0.6, scale), Math.max(0.6, scale));
      }
    }

    // Outer contour highlight: every filled cell edge shared with an empty one.
    const filled = (x: number, y: number): boolean => {
      if (x < 0 || y < 0 || x >= size || y >= size) return false;
      return brush.alpha[y * size + x] > 0;
    };
    ctx.beginPath();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!filled(x, y)) continue;
        if (!filled(x, y - 1)) {
          ctx.moveTo(x * scale, y * scale);
          ctx.lineTo((x + 1) * scale, y * scale);
        }
        if (!filled(x + 1, y)) {
          ctx.moveTo((x + 1) * scale, y * scale);
          ctx.lineTo((x + 1) * scale, (y + 1) * scale);
        }
        if (!filled(x, y + 1)) {
          ctx.moveTo(x * scale, (y + 1) * scale);
          ctx.lineTo((x + 1) * scale, (y + 1) * scale);
        }
        if (!filled(x - 1, y)) {
          ctx.moveTo(x * scale, y * scale);
          ctx.lineTo(x * scale, (y + 1) * scale);
        }
      }
    }
    ctx.strokeStyle = 'rgba(123,143,140,0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }, [brush, pixels]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ width: pixels, height: pixels }}
      aria-hidden="true"
    />
  );
}
