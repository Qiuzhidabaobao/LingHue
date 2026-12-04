import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Point, Rect, RgbaImage } from '../core/types';
import { linePreviewPoints, rectPreviewPoints } from '../core/pixels';
import { redrawComposite, type TextureDoc } from '../model/document';
import { useTextureEditorStore } from '../state/editorStore';
import { useUiStore } from '../../../store/uiStore';

const FRAME_GAP = 18;
const MAGNIFIER_CELLS = 11;

interface StageLayout {
  originX: number;
  originY: number;
  scale: number;
  mainW: number;
  mainH: number;
  frameY: number;
  frameHeight: number;
  docWidth: number;
  /** 3×3 continuous preview; only the centre tile is interactive. */
  tile: boolean;
  tileW: number;
  tileH: number;
}

interface Geometry {
  scale: number;
  mainW: number;
  mainH: number;
  side: boolean;
  refW: number;
  refH: number;
  refSource: Rect | null;
  totalW: number;
  totalH: number;
}

interface RefCanvasCache {
  image: RgbaImage;
  canvas: HTMLCanvasElement;
}

type Interaction =
  | { type: 'paint'; mode: 'paint' | 'erase'; last: Point }
  | { type: 'line'; from: Point; to: Point; mode: 'paint' | 'erase' }
  | { type: 'rect'; from: Point; to: Point; filled: boolean }
  | { type: 'move'; from: Point }
  | { type: 'pan'; startClient: Point; origin: Point };

interface Preview {
  kind: 'line' | 'rect';
  from: Point;
  to: Point;
  filled: boolean;
}

/** Which slice of the reference sheet matches the current animation frame. */
function referenceSource(doc: TextureDoc, reference: RgbaImage, frameIndex: number): Rect {
  const frameHeight = doc.frameHeight;
  if (reference.height === doc.height) {
    return { x: 0, y: frameIndex * frameHeight, w: reference.width, h: frameHeight };
  }
  if (reference.height === frameHeight) {
    return { x: 0, y: 0, w: reference.width, h: frameHeight };
  }
  if (frameHeight > 0 && reference.height % frameHeight === 0) {
    const count = Math.max(1, Math.round(reference.height / frameHeight));
    const index = Math.min(frameIndex, count - 1);
    return { x: 0, y: index * frameHeight, w: reference.width, h: frameHeight };
  }
  return { x: 0, y: 0, w: reference.width, h: reference.height };
}

function geometryFor(
  doc: TextureDoc,
  reference: RgbaImage | null,
  mode: string,
  scale: number,
  frameIndex: number,
  tilePreview = false,
): Geometry {
  const factor = tilePreview ? 3 : 1;
  const mainW = Math.max(1, doc.width * scale * factor);
  const mainH = Math.max(1, doc.frameHeight * scale * factor);
  const side = !tilePreview && mode === 'side-by-side' && Boolean(reference);
  const source = reference ? referenceSource(doc, reference, frameIndex) : null;
  const refW = source ? source.w * scale : 0;
  const refH = source ? source.h * scale : 0;
  return {
    scale,
    mainW,
    mainH,
    side,
    refW,
    refH,
    refSource: source,
    totalW: mainW + (side ? FRAME_GAP + refW : 0),
    totalH: Math.max(mainH, side ? refH : 0),
  };
}

export function CanvasStage(): React.ReactElement {
  const doc = useTextureEditorStore((s) => s.doc);
  const canvasTick = useTextureEditorStore((s) => s.canvasTick);
  const revision = useTextureEditorStore((s) => s.revision);
  const fitRequest = useTextureEditorStore((s) => s.fitRequest);
  const reference = useTextureEditorStore((s) => s.reference);
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const magnifier = useTextureEditorStore((s) => s.magnifier);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const pan = useTextureEditorStore((s) => s.pan);
  const grid = useTextureEditorStore((s) => s.grid);
  const tilePreview = useTextureEditorStore((s) => s.tilePreview);
  const symmetry = useTextureEditorStore((s) => s.symmetry);
  const tool = useUiStore((s) => s.activeTool);
  // Referenced only so React re-renders when view / pixels / structure change.
  void canvasTick;
  void revision;
  void compareOpacity;
  void blinkMs;
  void zoom;
  void pan;
  void grid;
  void tilePreview;
  void symmetry;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const magnifierRef = useRef<HTMLCanvasElement>(null);
  const magnifierLabelRef = useRef<HTMLSpanElement>(null);
  const sizeRef = useRef({ w: 0, h: 0 });
  const layoutRef = useRef<StageLayout | null>(null);
  const cursorRef = useRef<{ x: number; y: number; inside: boolean }>({ x: 0, y: 0, inside: false });
  const interactionRef = useRef<Interaction | null>(null);
  const previewRef = useRef<Preview | null>(null);
  const checkerRef = useRef<CanvasPattern | null>(null);
  const refCanvasRef = useRef<RefCanvasCache | null>(null);
  const rafRef = useRef(0);
  const drawRef = useRef<() => void>(() => undefined);
  const coordsRef = useRef({ at: 0, text: '' });
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [hovering, setHovering] = useState(false);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      sizeRef.current = { w, h };
      setStage((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Fit the frame in the viewport on load, resize, reference change or explicit request.
  useEffect(() => {
    if (stage.w < 20 || stage.h < 20) return;
    const state = useTextureEditorStore.getState();
    const current = state.doc;
    if (!current) return;
    const geometry = geometryFor(current, state.reference, state.compareMode, 1, current.frameIndex, state.tilePreview);
    const gap = geometry.side ? FRAME_GAP : 0;
    const imageWidth = Math.max(1, geometry.totalW - gap);
    const scaleW = (stage.w - 36 - gap) / imageWidth;
    const scaleH = (stage.h - 36) / Math.max(1, geometry.totalH);
    const scale = Math.max(0.25, Math.min(64, Math.min(scaleW, scaleH)));
    state.setZoom(scale);
    state.setPan({ x: 0, y: 0 });
  }, [
    stage.w,
    stage.h,
    fitRequest,
    doc?.path,
    doc?.width,
    doc?.height,
    doc?.frameHeight,
    reference,
    compareMode,
    tilePreview,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const state = useTextureEditorStore.getState();
      const current = state.doc;
      const layout = layoutRef.current;
      if (!current || !layout) return;
      const rect = canvas.getBoundingClientRect();
      const oldScale = state.zoom;
      const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
      const nextScale = Math.max(0.25, Math.min(64, oldScale * factor));
      if (Math.abs(nextScale - oldScale) < 1e-4) return;
      const localX = (event.clientX - rect.left - layout.originX) / oldScale;
      const localY = (event.clientY - rect.top - layout.originY) / oldScale;
      const geometry = geometryFor(current, state.reference, state.compareMode, nextScale, current.frameIndex, state.tilePreview);
      const panX = event.clientX - rect.left - localX * nextScale - (rect.width - geometry.totalW) / 2;
      const panY = event.clientY - rect.top - localY * nextScale - (rect.height - geometry.totalH) / 2;
      state.setZoom(nextScale);
      state.setPan({ x: panX, y: panY });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const requestDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      drawRef.current();
    });
  }, []);

  const updateCoords = useCallback((x: number | null, y: number | null) => {
    const reset = x === null || y === null;
    const text = reset ? '—' : `${x}, ${y}`;
    if (magnifierLabelRef.current) magnifierLabelRef.current.textContent = text;
    if (text === coordsRef.current.text) return;
    const now = performance.now();
    if (!reset && now - coordsRef.current.at < 35) return;
    coordsRef.current = { at: now, text };
    useUiStore.getState().setStatus({ coords: text });
  }, []);

  const refreshCursor = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      const layout = layoutRef.current;
      if (!canvas || !layout) return null;
      const rect = canvas.getBoundingClientRect();
      const offsetX = layout.tile ? layout.tileW : 0;
      const offsetY = layout.tile ? layout.tileH : 0;
      const localX = Math.floor((event.clientX - rect.left - layout.originX - offsetX) / layout.scale);
      const localY = Math.floor((event.clientY - rect.top - layout.originY - offsetY) / layout.scale);
      const inside = localX >= 0 && localY >= 0 && localX < layout.docWidth && localY < layout.frameHeight;
      if (!inside) {
        cursorRef.current = { x: 0, y: 0, inside: false };
        setHovering(false);
        updateCoords(null, null);
        requestDraw();
        return null;
      }
      cursorRef.current = { x: localX, y: layout.frameY + localY, inside: true };
      setHovering(true);
      updateCoords(localX, localY);
      requestDraw();
      return { x: localX, y: layout.frameY + localY } as Point;
    },
    [requestDraw, updateCoords],
  );

  const cancelInteraction = useCallback(() => {
    const interaction = interactionRef.current;
    interactionRef.current = null;
    previewRef.current = null;
    if (interaction) {
      const state = useTextureEditorStore.getState();
      if (interaction.type === 'paint') state.endStroke(interaction.mode === 'erase' ? '橡皮' : '铅笔');
      if (interaction.type === 'move') state.moveEnd();
    }
    requestDraw();
  }, [requestDraw]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    containerRef.current?.focus();
    const state = useTextureEditorStore.getState();
    const current = state.doc;
    if (!current) return;
    const point = refreshCursor(event);
    if (event.button === 1 || spaceHeld) {
      event.preventDefault();
      interactionRef.current = {
        type: 'pan',
        startClient: { x: event.clientX, y: event.clientY },
        origin: { ...state.pan },
      };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (!point) return;
    if (event.button !== 0 && !(event.button === 2 && tool === 'rect')) return;
    if (event.altKey || tool === 'picker') {
      state.pickAt(point.x, point.y);
      return;
    }
    if (current.animation?.playing) state.togglePlayback();
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    switch (tool) {
      case 'pencil':
      case 'eraser': {
        const mode = tool === 'eraser' ? 'erase' : 'paint';
        state.beginStroke();
        state.paintAt(point.x, point.y, mode);
        interactionRef.current = { type: 'paint', mode, last: point };
        break;
      }
      case 'fill':
        state.fillAt(point.x, point.y);
        break;
      case 'line':
        interactionRef.current = { type: 'line', from: point, to: point, mode: 'paint' };
        previewRef.current = { kind: 'line', from: point, to: point, filled: false };
        requestDraw();
        break;
      case 'rect': {
        const filled = event.button === 2 || state.rectFilled;
        interactionRef.current = { type: 'rect', from: point, to: point, filled };
        previewRef.current = { kind: 'rect', from: point, to: point, filled };
        requestDraw();
        break;
      }
      case 'move':
        state.moveBegin();
        interactionRef.current = { type: 'move', from: point };
        break;
      default:
        break;
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const point = refreshCursor(event);
    const interaction = interactionRef.current;
    if (!interaction) return;
    if (interaction.type === 'pan') {
      useTextureEditorStore.getState().setPan({
        x: interaction.origin.x + (event.clientX - interaction.startClient.x),
        y: interaction.origin.y + (event.clientY - interaction.startClient.y),
      });
      return;
    }
    if (!point) return;
    const state = useTextureEditorStore.getState();
    switch (interaction.type) {
      case 'paint':
        state.paintSegment(interaction.last, point, interaction.mode);
        interaction.last = point;
        break;
      case 'line':
      case 'rect':
        interaction.to = point;
        previewRef.current = {
          kind: interaction.type,
          from: interaction.from,
          to: point,
          filled: interaction.type === 'rect' ? interaction.filled : false,
        };
        requestDraw();
        break;
      case 'move':
        state.moveTo(point.x - interaction.from.x, point.y - interaction.from.y);
        break;
      default:
        break;
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const interaction = interactionRef.current;
    interactionRef.current = null;
    previewRef.current = null;
    const state = useTextureEditorStore.getState();
    if (interaction && interaction.type !== 'pan') {
      const point = refreshCursor(event);
      switch (interaction.type) {
        case 'paint':
          state.endStroke(interaction.mode === 'erase' ? '橡皮' : '铅笔');
          if (interaction.mode === 'paint') state.useColor(state.color);
          break;
        case 'line':
          state.strokeLineEnd(interaction.from, point ?? interaction.to, interaction.mode);
          break;
        case 'rect':
          state.strokeRectEnd(interaction.from, point ?? interaction.to, interaction.filled);
          break;
        case 'move':
          state.moveEnd();
          break;
        default:
          break;
      }
    }
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    requestDraw();
  };

  const handlePointerLeave = (): void => {
    if (interactionRef.current) return;
    cursorRef.current = { x: 0, y: 0, inside: false };
    setHovering(false);
    updateCoords(null, null);
    requestDraw();
  };

  // ---- playback -----------------------------------------------------------
  const animation = doc?.animation ?? null;

  useEffect(() => {
    if (!doc?.animation?.playing) return;
    const sequence = doc.animation.order.slice();
    const times = doc.animation.times.slice();
    const defaultTime = doc.animation.frametime;
    let raf = 0;
    let last = performance.now();
    let accumulated = 0;
    let step = Math.max(0, sequence.indexOf(doc.frameIndex));
    const tick = (now: number): void => {
      accumulated += now - last;
      last = now;
      const duration = Math.max(1, times[step] ?? defaultTime) * 50;
      if (accumulated >= duration && sequence.length > 0) {
        accumulated = 0;
        step = (step + 1) % sequence.length;
        useTextureEditorStore.getState().advancePlaybackFrame(sequence[step]);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    doc?.path,
    animation?.playing,
    animation?.frametime,
    animation?.order,
    animation?.times,
    doc?.frameIndex,
  ]);

  // ---- reference blink ----------------------------------------------------
  useEffect(() => {
    if (compareMode !== 'blink' || !reference) return;
    let raf = 0;
    let lastPhase = -1;
    const loop = (): void => {
      const phase =
        Math.floor(performance.now() / Math.max(80, useTextureEditorStore.getState().blinkMs)) % 2;
      if (phase !== lastPhase) {
        lastPhase = phase;
        requestDraw();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [compareMode, reference, requestDraw]);

  const getReferenceCanvas = (image: RgbaImage): HTMLCanvasElement => {
    const cached = refCanvasRef.current;
    if (cached && cached.image === image) return cached.canvas;
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imageData = ctx.createImageData(image.width, image.height);
      imageData.data.set(image.data);
      ctx.putImageData(imageData, 0, 0);
    }
    refCanvasRef.current = { image, canvas };
    return canvas;
  };

  const draw = (): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = sizeRef.current;
    if (view.w < 2 || view.h < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const backingW = Math.max(1, Math.round(view.w * dpr));
    const backingH = Math.max(1, Math.round(view.h * dpr));
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
      checkerRef.current = null;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, view.w, view.h);

    const state = useTextureEditorStore.getState();
    const current = state.doc;
    if (!current) {
      layoutRef.current = null;
      return;
    }
    redrawComposite(current);

    const geometry = geometryFor(
      current,
      state.reference,
      state.compareMode,
      state.zoom,
      current.frameIndex,
      state.tilePreview,
    );
    const originX = Math.round((view.w - geometry.totalW) / 2 + state.pan.x);
    const originY = Math.round((view.h - geometry.totalH) / 2 + state.pan.y);
    const frameY = current.frameIndex * current.frameHeight;
    const scale = geometry.scale;
    const tileW = Math.max(1, current.width * scale);
    const tileH = Math.max(1, current.frameHeight * scale);
    const editX = state.tilePreview ? originX + tileW : originX;
    const editY = state.tilePreview ? originY + tileH : originY;
    layoutRef.current = {
      originX,
      originY,
      scale,
      mainW: geometry.mainW,
      mainH: geometry.mainH,
      frameY,
      frameHeight: current.frameHeight,
      docWidth: current.width,
      tile: state.tilePreview,
      tileW,
      tileH,
    };

    if (!checkerRef.current) {
      const tile = document.createElement('canvas');
      tile.width = 16;
      tile.height = 16;
      const tileCtx = tile.getContext('2d');
      if (tileCtx) {
        tileCtx.fillStyle = '#191d26';
        tileCtx.fillRect(0, 0, 16, 16);
        tileCtx.fillStyle = '#222836';
        tileCtx.fillRect(0, 0, 8, 8);
        tileCtx.fillRect(8, 8, 8, 8);
        checkerRef.current = ctx.createPattern(tile, 'repeat');
      }
    }

    // Current texture (current animation frame). In continuous mode the image
    // is repeated 3×3; only the centre cell is mapped to editing coordinates.
    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, geometry.mainW, geometry.mainH);
    ctx.clip();
    if (checkerRef.current) {
      ctx.fillStyle = checkerRef.current;
      ctx.fillRect(originX, originY, geometry.mainW, geometry.mainH);
    }
    ctx.imageSmoothingEnabled = false;
    if (state.tilePreview) {
      for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) {
          ctx.drawImage(
            current.composite,
            0,
            frameY,
            current.width,
            current.frameHeight,
            originX + column * tileW,
            originY + row * tileH,
            tileW,
            tileH,
          );
        }
      }
    } else {
      ctx.drawImage(
        current.composite,
        0,
        frameY,
        current.width,
        current.frameHeight,
        originX,
        originY,
        geometry.mainW,
        geometry.mainH,
      );
    }
    ctx.restore();

    // Reference texture (§4.5); disabled in continuous mode so the repeated
    // pattern remains easy to read.
    if (!state.tilePreview && state.reference && geometry.refSource) {
      const source = geometry.refSource;
      const refCanvas = getReferenceCanvas(state.reference);
      if (state.compareMode === 'side-by-side') {
        const refX = originX + geometry.mainW + FRAME_GAP;
        ctx.save();
        ctx.beginPath();
        ctx.rect(refX, originY, geometry.refW, geometry.refH);
        ctx.clip();
        if (checkerRef.current) {
          ctx.fillStyle = checkerRef.current;
          ctx.fillRect(refX, originY, geometry.refW, geometry.refH);
        }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          refCanvas,
          source.x,
          source.y,
          source.w,
          source.h,
          refX,
          originY,
          geometry.refW,
          geometry.refH,
        );
        ctx.restore();
        ctx.strokeStyle = 'rgba(99,168,232,0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(refX + 0.5, originY + 0.5, geometry.refW - 1, geometry.refH - 1);
        ctx.fillStyle = 'rgba(99,168,232,0.9)';
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.fillText('原版', refX, originY - 6);
        ctx.fillStyle = 'rgba(166,174,189,0.9)';
        ctx.fillText('当前', originX, originY - 6);
      } else if (state.compareMode === 'overlay') {
        ctx.save();
        ctx.globalAlpha = state.compareOpacity;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          refCanvas,
          source.x,
          source.y,
          source.w,
          source.h,
          originX,
          originY,
          geometry.refW,
          geometry.refH,
        );
        ctx.restore();
      } else if (state.compareMode === 'blink') {
        const phase = Math.floor(performance.now() / Math.max(80, state.blinkMs)) % 2;
        if (phase === 1) {
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            refCanvas,
            source.x,
            source.y,
            source.w,
            source.h,
            originX,
            originY,
            geometry.refW,
            geometry.refH,
          );
        }
        ctx.fillStyle = 'rgba(226,180,85,0.9)';
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.fillText(phase === 1 ? '原版（闪烁）' : '当前（闪烁）', originX, originY - 6);
      }
    }

    // Pixel grid.
    if (state.grid && scale >= 4) {
      const firstX = Math.max(0, Math.floor((0 - editX) / scale));
      const lastX = Math.min(current.width, Math.ceil((view.w - editX) / scale));
      const firstY = Math.max(0, Math.floor((0 - editY) / scale));
      const lastY = Math.min(current.frameHeight, Math.ceil((view.h - editY) / scale));
      ctx.save();
      ctx.beginPath();
      ctx.rect(editX, editY, tileW, tileH);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = firstX; x <= lastX; x++) {
        const sx = editX + x * scale + 0.5;
        ctx.moveTo(sx, editY);
        ctx.lineTo(sx, editY + tileH);
      }
      for (let y = firstY; y <= lastY; y++) {
        const sy = editY + y * scale + 0.5;
        ctx.moveTo(editX, sy);
        ctx.lineTo(editX + tileW, sy);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath();
      for (let x = Math.ceil(firstX / 8) * 8; x <= lastX; x += 8) {
        const sx = editX + x * scale + 0.5;
        ctx.moveTo(sx, editY);
        ctx.lineTo(sx, editY + tileH);
      }
      for (let y = Math.ceil(firstY / 8) * 8; y <= lastY; y += 8) {
        const sy = editY + y * scale + 0.5;
        ctx.moveTo(editX, sy);
        ctx.lineTo(editX + tileW, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Symmetry guides.
    if (state.symmetry !== 'off') {
      ctx.save();
      ctx.strokeStyle = 'rgba(108,192,125,0.55)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (state.symmetry === 'horizontal' || state.symmetry === 'quad') {
        const cx = editX + tileW / 2;
        ctx.moveTo(cx, editY);
        ctx.lineTo(cx, editY + tileH);
      }
      if (state.symmetry === 'vertical' || state.symmetry === 'quad') {
        const cy = editY + tileH / 2;
        ctx.moveTo(editX, cy);
        ctx.lineTo(editX + tileW, cy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Line / rect preview (Bresenham pixels).
    const preview = previewRef.current;
    if (preview) {
      const area: Rect = { x: 0, y: frameY, w: current.width, h: current.frameHeight };
      const points =
        preview.kind === 'line'
          ? linePreviewPoints(
              current.width,
              preview.from,
              preview.to,
              state.brushSize,
              area,
              state.symmetry,
            )
          : rectPreviewPoints(
              current.width,
              preview.from,
              preview.to,
              state.brushSize,
              preview.filled,
              area,
              state.symmetry,
            );
      ctx.save();
      ctx.fillStyle = preview.filled ? 'rgba(108,192,125,0.26)' : 'rgba(108,192,125,0.62)';
      const limit = Math.min(points.length, 80000);
      for (let i = 0; i < limit; i++) {
        const point = points[i];
        ctx.fillRect(editX + point.x * scale, editY + (point.y - frameY) * scale, scale, scale);
      }
      ctx.restore();
    }

    // Canvas border + centre marker for the continuous view.
    if (state.tilePreview) {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      for (let row = 1; row < 3; row++) {
        ctx.beginPath();
        ctx.moveTo(originX, originY + row * tileH + 0.5);
        ctx.lineTo(originX + geometry.mainW, originY + row * tileH + 0.5);
        ctx.stroke();
      }
      for (let column = 1; column < 3; column++) {
        ctx.beginPath();
        ctx.moveTo(originX + column * tileW + 0.5, originY);
        ctx.lineTo(originX + column * tileW + 0.5, originY + geometry.mainH);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(108,192,125,0.95)';
      ctx.lineWidth = 2;
      ctx.strokeRect(editX + 1, editY + 1, tileW - 2, tileH - 2);
    } else {
      ctx.strokeStyle = 'rgba(57,65,84,0.9)';
      ctx.lineWidth = 1;
      ctx.strokeRect(originX + 0.5, originY + 0.5, geometry.mainW - 1, geometry.mainH - 1);
    }

    // Magnifier.
    const magnifierCanvas = magnifierRef.current;
    if (magnifierCanvas) {
      const magCtx = magnifierCanvas.getContext('2d');
      if (magCtx) {
        magCtx.setTransform(1, 0, 0, 1, 0, 0);
        magCtx.clearRect(0, 0, magnifierCanvas.width, magnifierCanvas.height);
        const cursor = cursorRef.current;
        if (state.magnifier && cursor.inside) {
          const size = magnifierCanvas.width;
          const cell = size / MAGNIFIER_CELLS;
          const half = Math.floor(MAGNIFIER_CELLS / 2);
          const sourceX = Math.max(0, Math.min(current.width - MAGNIFIER_CELLS, cursor.x - half));
          const sourceY = Math.max(
            frameY,
            Math.min(frameY + current.frameHeight - MAGNIFIER_CELLS, cursor.y - half),
          );
          magCtx.imageSmoothingEnabled = false;
          magCtx.fillStyle = '#0f1115';
          magCtx.fillRect(0, 0, size, size);
          magCtx.drawImage(
            current.composite,
            sourceX,
            sourceY,
            MAGNIFIER_CELLS,
            MAGNIFIER_CELLS,
            0,
            0,
            size,
            size,
          );
          magCtx.strokeStyle = 'rgba(255,255,255,0.1)';
          magCtx.lineWidth = 1;
          for (let i = 1; i < MAGNIFIER_CELLS; i++) {
            magCtx.beginPath();
            magCtx.moveTo(i * cell, 0);
            magCtx.lineTo(i * cell, size);
            magCtx.stroke();
            magCtx.beginPath();
            magCtx.moveTo(0, i * cell);
            magCtx.lineTo(size, i * cell);
            magCtx.stroke();
          }
          const centerX = (cursor.x - sourceX) * cell;
          const centerY = (cursor.y - sourceY) * cell;
          magCtx.strokeStyle = '#6cc07d';
          magCtx.lineWidth = 2;
          magCtx.strokeRect(centerX + 1, centerY + 1, cell - 2, cell - 2);
        }
      }
    }

    if (!cursorRef.current.inside && magnifierLabelRef.current) {
      magnifierLabelRef.current.textContent = '—';
    }
  };

  useEffect(() => {
    drawRef.current = draw;
    requestDraw();
  });

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const cursor = spaceHeld
    ? 'grab'
    : tool === 'move'
      ? 'move'
      : tool === 'picker'
        ? 'copy'
        : 'crosshair';

  return (
    <div
      ref={containerRef}
      className="lh-tex-stage"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.code === 'Space') {
          event.preventDefault();
          setSpaceHeld(true);
        } else if (event.key === 'Escape') {
          cancelInteraction();
        }
      }}
      onKeyUp={(event) => {
        if (event.code === 'Space') setSpaceHeld(false);
      }}
      onBlur={() => setSpaceHeld(false)}
    >
      <canvas
        ref={canvasRef}
        className="lh-tex-canvas"
        style={{ cursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onContextMenu={(event) => event.preventDefault()}
        onAuxClick={(event) => event.preventDefault()}
      />
      {doc?.animation ? (
        <div className="lh-tex-stage-badge">
          第 {doc.frameIndex + 1} /{' '}
          {Math.max(1, Math.round(doc.height / doc.frameHeight))} 帧
        </div>
      ) : null}
      {tilePreview ? <div className="lh-tex-stage-badge lh-tex-stage-badge-tile">连续贴图 3×3 · 中间方块可绘制</div> : null}
      <div className={`lh-tex-magnifier ${magnifier && hovering ? '' : 'hidden'}`}>
        <canvas ref={magnifierRef} width={264} height={264} />
        <span className="lh-mono" ref={magnifierLabelRef}>
          —
        </span>
      </div>
    </div>
  );
}
