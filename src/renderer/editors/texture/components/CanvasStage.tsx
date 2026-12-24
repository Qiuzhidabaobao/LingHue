import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  BrushMask,
  BrushSize,
  Point,
  Rect,
  RgbaImage,
  SelectionMask,
  SymmetryMode,
} from '../core/types';
import { compareGeometry, type CompareGeometry } from '../core/compare';
import {
  brushOffset,
  ellipsePreviewPoints,
  linePreviewPoints,
  normalizeBrushSize,
  readPixel,
  rectPreviewPoints,
  rgbaToHex,
  wrapPixel,
} from '../core/pixels';
import {
  isShapeTool,
  shapeBounds,
  shapeModifiersFrom,
  type ShapeKind,
  type ShapeModifiers,
} from '../core/shapes';
import {
  buildSelection,
  isSelectionTool,
  selectionContains,
  selectionBoundarySegments,
  type SelectionKind,
  type SelectionMode,
} from '../core/selection';
import { brushBoundarySegments } from '../core/brush';
import { activeBrushMask } from '../state/brushStore';
import { useBrushStore } from '../state/brushStore';
import { GradientPanel } from './GradientPanel';
import { redrawComposite, type TextureDoc } from '../model/document';
import { useTextureEditorStore } from '../state/editorStore';
import { pasteTextureFromFile, pasteTextureFromPath } from '../state/paste';
import { implantModelTexturesIntoCurrent } from '../../model/modelTextureActions';
import {
  ASSET_DRAG_MIME,
  acceptDrop,
  droppedFiles,
  hasOsFileDrag,
  readAssetDrag,
} from '../../../utils/assetTransfer';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';

const FRAME_GAP = 18;
/** Screen pixels per rotate / scale drag step (independent of canvas zoom). */
const TRANSFORM_DRAG_STEP_PX = 10;
const ROTATE_STEP_DEG = 15;
const ROTATE_FINE_STEP_DEG = 1;
const SCALE_STEP = 0.1;
const SCALE_FINE_STEP = 0.01;
const SCALE_MIN = 0.1;
const SCALE_MAX = 16;

/** Horizontal drag → quantised angle (default 15°, Shift 1°). */
function rotateAngleForDrag(dx: number, fine: boolean): number {
  const step = fine ? ROTATE_FINE_STEP_DEG : ROTATE_STEP_DEG;
  const angle = Math.round(dx / TRANSFORM_DRAG_STEP_PX) * step;
  return Math.max(-360, Math.min(360, angle));
}

/**
 * Dominant drag axis → quantised scale factor (default 0.1, Shift 0.01).
 * Dragging right / up enlarges, left / down shrinks.
 */
function scaleFactorForDrag(dx: number, dy: number, fine: boolean): number {
  const step = fine ? SCALE_FINE_STEP : SCALE_STEP;
  const distance = Math.abs(dx) >= Math.abs(dy) ? dx : -dy;
  const factor = 1 + Math.round(distance / TRANSFORM_DRAG_STEP_PX) * step;
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, Math.round(factor * 1000) / 1000));
}

/** Tools whose stamp is the (possibly shaped) brush and therefore get the cursor. */
const BRUSH_CURSOR_TOOLS: ReadonlySet<string> = new Set([
  'pencil',
  'eraser',
  'line',
  'rect',
  'ellipse',
]);

interface BrushCursorArt {
  size: number;
  /** Offscreen 1:1 white silhouette; drawn scaled without smoothing. */
  canvas: HTMLCanvasElement;
  /** Cell-edge outline in mask coordinates. */
  segments: Array<[number, number, number, number]>;
}

function strokeDrawingOutline(ctx: CanvasRenderingContext2D): void {
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.78)';
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.98)';
  ctx.stroke();
}

const PIXEL_EDGES = [
  [0, -1, 0, 0, 1, 0],
  [1, 0, 1, 0, 1, 1],
  [0, 1, 1, 1, 0, 1],
  [-1, 0, 0, 1, 0, 0],
] as const;

function strokeShapeOutline(
  ctx: CanvasRenderingContext2D,
  points: readonly Point[],
  width: number,
  originX: number,
  originY: number,
  scale: number,
): void {
  const occupied = new Set(points.map(({ x, y }) => y * width + x));
  ctx.beginPath();
  for (const { x, y } of points) {
    for (const [dx, dy, x0, y0, x1, y1] of PIXEL_EDGES) {
      const neighborX = x + dx;
      if (neighborX >= 0 && neighborX < width && occupied.has((y + dy) * width + neighborX)) continue;
      ctx.moveTo(originX + (x + x0) * scale, originY + (y + y0) * scale);
      ctx.lineTo(originX + (x + x1) * scale, originY + (y + y1) * scale);
    }
  }
  strokeDrawingOutline(ctx);
}

/** Cached by alpha array: a custom brush edit creates a fresh definition/alpha. */
const brushCursorArtCache = new WeakMap<Uint8Array, BrushCursorArt>();

/** Selection outlines are O(canvas pixels); cache them per immutable mask. */
const selectionSegmentsCache = new WeakMap<
  SelectionMask,
  Array<[number, number, number, number]>
>();

/** Boundary segments for a selection, memoised until the mask object changes. */
function cachedSelectionSegments(
  selection: SelectionMask,
): Array<[number, number, number, number]> {
  const cached = selectionSegmentsCache.get(selection);
  if (cached) return cached;
  const segments = selectionBoundarySegments(selection);
  selectionSegmentsCache.set(selection, segments);
  return segments;
}

/** Offscreen silhouette + outline segments for the on-canvas brush cursor. */
function brushCursorArt(mask: BrushMask): BrushCursorArt {
  const cached = brushCursorArtCache.get(mask.alpha);
  if (cached && cached.size === mask.size) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, mask.size);
  canvas.height = Math.max(1, mask.size);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    for (let y = 0; y < mask.size; y++) {
      for (let x = 0; x < mask.size; x++) {
        if (mask.alpha[y * mask.size + x] > 0) ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  const art: BrushCursorArt = {
    size: mask.size,
    canvas,
    segments: brushBoundarySegments(mask),
  };
  brushCursorArtCache.set(mask.alpha, art);
  return art;
}

interface StageLayout {
  originX: number;
  originY: number;
  scale: number;
  mainW: number;
  mainH: number;
  frameY: number;
  frameHeight: number;
  docWidth: number;
  /** 3×3 continuous preview. Pencil and eraser extend across all nine tiles. */
  tile: boolean;
  tileW: number;
  tileH: number;
  /** Side-by-side reference panel (also the picker hit area). */
  ref: {
    x: number;
    y: number;
    w: number;
    h: number;
    /** Screen pixels per reference pixel (zoom × compareScale). */
    scale: number;
    source: Rect;
  } | null;
}

interface RefCanvasCache {
  image: RgbaImage;
  canvas: HTMLCanvasElement;
}

/** A rectangle / ellipse drag: the anchor plus the latest pointer position. */
interface ShapeInteraction {
  type: ShapeKind;
  /** Frame-local drag anchor; Alt makes it the shape centre. */
  anchor: Point;
  /** Latest frame-local pointer position (raw, before modifiers). */
  point: Point;
  filled: boolean;
}

/**
 * Marquees share one interaction: rect / ellipse use anchor+point while the
 * lasso accumulates every visited frame-local point.
 */
interface SelectionInteraction {
  type: 'selection';
  kind: SelectionKind;
  anchor: Point;
  point: Point;
  points: Point[];
  mode: SelectionMode;
}

interface SelectionPreviewState {
  kind: SelectionKind;
  anchor: Point;
  point: Point;
  points: Point[];
}

type Interaction =
  | { type: 'paint'; mode: 'paint' | 'erase'; last: Point }
  | { type: 'line'; from: Point; to: Point; mode: 'paint' | 'erase' }
  | ShapeInteraction
  | SelectionInteraction
  | { type: 'move'; from: Point }
  | { type: 'rotate'; startClient: Point; last: number }
  | { type: 'scale'; startClient: Point; last: number }
  | { type: 'gradient'; from: Point; to: Point }
  | { type: 'pan'; startClient: Point; origin: Point };

interface Preview {
  kind: 'line' | ShapeKind;
  from: Point;
  to: Point;
  filled: boolean;
}

type ShapePreviewFn = (
  width: number,
  from: Point,
  to: Point,
  size: BrushSize,
  filled: boolean,
  area: Rect,
  symmetry: SymmetryMode,
  brush?: BrushMask | null,
  clip?: SelectionMask | null,
) => Point[];

/**
 * Preview rasterisers keyed by shape kind. Extension point: a new shape tool
 * only needs an entry here (plus a paint function in the editor store); the
 * Alt/Shift tracking and the commit path below are generic.
 */
const SHAPE_PREVIEWS: Record<ShapeKind, ShapePreviewFn> = {
  rect: rectPreviewPoints,
  ellipse: ellipsePreviewPoints,
};

/** Preview corners for a shape drag under the current modifier state. */
function shapePreview(interaction: ShapeInteraction, modifiers: ShapeModifiers): Preview {
  const bounds = shapeBounds(interaction.anchor, interaction.point, modifiers);
  return { kind: interaction.type, from: bounds.from, to: bounds.to, filled: interaction.filled };
}

/** Selection kind for a rail tool id (`null` for every non-selection tool). */
function selectionKindFor(tool: string): SelectionKind | null {
  if (tool === 'selectRect') return 'rect';
  if (tool === 'selectEllipse') return 'ellipse';
  if (tool === 'selectLasso') return 'lasso';
  return null;
}

/** Shift = add, Alt = subtract, otherwise replace (same as most pixel editors). */
function selectionModeFrom(event: { altKey: boolean; shiftKey: boolean }): SelectionMode {
  if (event.altKey) return 'subtract';
  if (event.shiftKey) return 'add';
  return 'replace';
}

/** True when a drag carries something the canvas can paste. */
function acceptsTextureDrop(transfer: DataTransfer | null): boolean {
  if (!transfer) return false;
  if (hasOsFileDrag(transfer)) return true;
  try {
    return Array.from(transfer.types ?? []).includes(ASSET_DRAG_MIME);
  } catch {
    return false;
  }
}

/** Geometry for the editable texture plus its optional vanilla counterpart. */
function stageGeometry(
  doc: TextureDoc,
  reference: RgbaImage | null,
  compareEnabled: boolean,
  mode: string,
  zoom: number,
  compareScale: number,
  frameIndex: number,
  tilePreview: boolean,
): CompareGeometry {
  return compareGeometry({
    docWidth: doc.width,
    docHeight: doc.height,
    frameHeight: doc.frameHeight,
    frameIndex,
    referenceWidth: reference?.width ?? 0,
    referenceHeight: reference?.height ?? 0,
    zoom,
    compareScale,
    compareEnabled,
    sideBySide: mode === 'side-by-side',
    tilePreview,
    gap: FRAME_GAP,
  });
}

export function CanvasStage({
  showReference = true, preserveViewportOnResize = false,
}: { showReference?: boolean; preserveViewportOnResize?: boolean } = {}): React.ReactElement {
  const doc = useTextureEditorStore((s) => s.doc);
  const canvasTick = useTextureEditorStore((s) => s.canvasTick);
  const revision = useTextureEditorStore((s) => s.revision);
  const fitRequest = useTextureEditorStore((s) => s.fitRequest);
  const reference = useTextureEditorStore((s) => s.reference);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const compareEnabled = useTextureEditorStore((s) => s.compareEnabled) && showReference;
  const compareMode = useTextureEditorStore((s) => s.compareMode);
  const compareScale = useTextureEditorStore((s) => s.compareScale);
  const compareOpacity = useTextureEditorStore((s) => s.compareOpacity);
  const blinkMs = useTextureEditorStore((s) => s.blinkMs);
  const zoom = useTextureEditorStore((s) => s.zoom);
  const pan = useTextureEditorStore((s) => s.pan);
  const grid = useTextureEditorStore((s) => s.grid);
  const tilePreview = useTextureEditorStore((s) => s.tilePreview);
  const wrap = useTextureEditorStore((s) => s.wrap);
  const showSeams = useTextureEditorStore((s) => s.showSeams);
  useTextureEditorStore((s) => s.onionOpacity);
  const symmetry = useTextureEditorStore((s) => s.symmetry);
  const brushSize = useTextureEditorStore((s) => s.brushSize);
  const activeBrushId = useBrushStore((s) => s.activeBrushId);
  const tool = useUiStore((s) => s.activeTool);
  // Referenced only so React re-renders when view / pixels / structure change.
  void canvasTick;
  void revision;
  void compareEnabled;
  void compareScale;
  void compareOpacity;
  void blinkMs;
  void zoom;
  void pan;
  void grid;
  void tilePreview;
  void symmetry;
  // Brush-size / shape changes must repaint the on-canvas cursor even without
  // a pointer move.
  void brushSize;
  void activeBrushId;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef({ w: 0, h: 0 });
  const layoutRef = useRef<StageLayout | null>(null);
  const interactionRef = useRef<Interaction | null>(null);
  const previewRef = useRef<Preview | null>(null);
  const selectionPreviewRef = useRef<SelectionPreviewState | null>(null);
  const checkerRef = useRef<CanvasPattern | null>(null);
  const refCanvasRef = useRef<RefCanvasCache | null>(null);
  const rafRef = useRef(0);
  const drawRef = useRef<() => void>(() => undefined);
  const coordsRef = useRef({ at: 0, text: '' });
  /** Frame-local hover pixel, used for the square brush cursor. */
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  /** Live Alt/Shift state while a shape drag is in progress. */
  const shapeModifiersRef = useRef<ShapeModifiers>({ center: false, regular: false });
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [dropActive, setDropActive] = useState(false);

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

  const fittedRequest = useRef<number | null>(null);

  // Fit the frame (and the reference panel, when open) in the viewport on
  // load, resize, reference change or explicit request.
  useEffect(() => {
    if (stage.w < 20 || stage.h < 20) return;
    const state = useTextureEditorStore.getState();
    const current = state.doc;
    if (!current) return;
    const ui = useUiStore.getState();
    const view = ui.textureReturnView;
    const project = useProjectStore.getState();
    if (ui.activeEditor === 'texture' && view?.texturePath === current.path
      && view.projectPath === project.info?.filePath && current.path === project.activePath) {
      if (compareEnabled && project.info?.reference?.readable
        && (referenceState === 'idle' || referenceState === 'loading')) return;
      state.setZoom(view.zoom);
      state.setPan(view.pan);
      state.setSelection(view.selection);
      ui.setTextureReturnView(null);
      return;
    }
    if (state.manualViewport || (preserveViewportOnResize && fittedRequest.current === fitRequest)) return;
    fittedRequest.current = fitRequest;
    const geometry = stageGeometry(
      current,
      state.reference,
      state.compareEnabled && showReference,
      state.compareMode,
      1,
      state.compareScale,
      current.frameIndex,
      state.tilePreview,
    );
    const gap = geometry.side ? FRAME_GAP : 0;
    const imageWidth = Math.max(1, geometry.totalW - gap);
    const scaleW = (stage.w - 36 - gap) / imageWidth;
    const scaleH = (stage.h - 36) / Math.max(1, geometry.totalH);
    const scale = Math.max(0.25, Math.min(64, Math.min(scaleW, scaleH)));
    useTextureEditorStore.setState({ zoom: scale, pan: { x: 0, y: 0 } });
  }, [
    stage.w,
    stage.h,
    fitRequest,
    showReference,
    preserveViewportOnResize,
    referenceState,
    doc?.path,
    doc?.width,
    doc?.height,
    doc?.frameHeight,
    reference,
    compareEnabled,
    compareMode,
    compareScale,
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
      const geometry = stageGeometry(
        current,
        state.reference,
        state.compareEnabled && showReference,
        state.compareMode,
        nextScale,
        state.compareScale,
        current.frameIndex,
        state.tilePreview,
      );
      const panX = event.clientX - rect.left - localX * nextScale - (rect.width - geometry.totalW) / 2;
      const panY = event.clientY - rect.top - localY * nextScale - (rect.height - geometry.totalH) / 2;
      state.setZoom(nextScale);
      state.setPan({ x: panX, y: panY });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [showReference]);

  const requestDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      drawRef.current();
    });
  }, []);

  // Alt/Shift can be pressed or released without moving the pointer, so a
  // window-level key listener keeps the shape preview in sync (Shift → square
  // / circle, Alt → centre). Pointer events also carry the modifier state
  // (see handlePointerMove), which recovers from a missed key event, e.g.
  // after a focus change.
  useEffect(() => {
    const syncShapeModifiers = (event: KeyboardEvent): void => {
      const interaction = interactionRef.current;
      if (!interaction || (interaction.type !== 'rect' && interaction.type !== 'ellipse')) return;
      // Keep a bare Alt press from opening the native menu mid-drag.
      if (event.key === 'Alt') event.preventDefault();
      const modifiers = shapeModifiersFrom(event);
      const previous = shapeModifiersRef.current;
      if (previous.center === modifiers.center && previous.regular === modifiers.regular) return;
      shapeModifiersRef.current = modifiers;
      previewRef.current = shapePreview(interaction, modifiers);
      requestDraw();
    };
    window.addEventListener('keydown', syncShapeModifiers);
    window.addEventListener('keyup', syncShapeModifiers);
    return () => {
      window.removeEventListener('keydown', syncShapeModifiers);
      window.removeEventListener('keyup', syncShapeModifiers);
    };
  }, [requestDraw]);

  const updateCoords = useCallback((x: number | null, y: number | null) => {
    const reset = x === null || y === null;
    const text = reset ? '—' : `${x}, ${y}`;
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
      const canWrap = layout.tile && (tool === 'pencil' || tool === 'eraser' || tool === 'picker');
      const marginX = canWrap && wrap.x ? layout.docWidth : 0;
      const marginY = canWrap && wrap.y ? layout.frameHeight : 0;
      const inside = localX >= -marginX && localY >= -marginY &&
        localX < layout.docWidth + marginX && localY < layout.frameHeight + marginY;
      if (!inside) {
        hoverRef.current = null;
        updateCoords(null, null);
        requestDraw();
        return null;
      }
      hoverRef.current = { x: localX, y: localY };
      const x = wrapPixel(localX, 0, layout.docWidth);
      const y = wrapPixel(localY, 0, layout.frameHeight);
      updateCoords(x, y);
      requestDraw();
      if (tool === 'picker' || (event.altKey && !interactionRef.current)) return { x, y: layout.frameY + y };
      return { x: localX, y: layout.frameY + localY } as Point;
    },
    [requestDraw, updateCoords, tool, wrap],
  );

  /**
   * Frame-local point for drags that may leave the canvas (marquees). Unlike
   * {@link refreshCursor} it never returns null: coordinates outside the frame
   * are kept and clipped when the selection is committed.
   */
  const framePointAt = useCallback((event: ReactPointerEvent<HTMLCanvasElement>): Point | null => {
    const canvas = canvasRef.current;
    const layout = layoutRef.current;
    if (!canvas || !layout) return null;
    const rect = canvas.getBoundingClientRect();
    const offsetX = layout.tile ? layout.tileW : 0;
    const offsetY = layout.tile ? layout.tileH : 0;
    const localX = Math.floor((event.clientX - rect.left - layout.originX - offsetX) / layout.scale);
    const localY = Math.floor((event.clientY - rect.top - layout.originY - offsetY) / layout.scale);
    return { x: localX, y: layout.frameY + localY };
  }, []);

  /**
   * Picks a colour from the side-by-side reference panel. Returns true when
   * the click landed inside the reference rect (even for transparent pixels).
   */  const pickReferenceColor = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>): boolean => {
      const canvas = canvasRef.current;
      const layout = layoutRef.current;
      if (!canvas || !layout?.ref) return false;
      const state = useTextureEditorStore.getState();
      if (!showReference || !state.compareEnabled || state.compareMode !== 'side-by-side') return false;
      const referenceImage = state.reference;
      if (!referenceImage) return false;
      const rect = canvas.getBoundingClientRect();
      const localX = event.clientX - rect.left - layout.ref.x;
      const localY = event.clientY - rect.top - layout.ref.y;
      if (localX < 0 || localY < 0 || localX >= layout.ref.w || localY >= layout.ref.h) {
        return false;
      }
      const source = layout.ref.source;
      const scale = Math.max(1e-6, layout.ref.scale);
      const col = source.x + Math.min(source.w - 1, Math.max(0, Math.floor(localX / scale)));
      const row = source.y + Math.min(source.h - 1, Math.max(0, Math.floor(localY / scale)));
      const pixel = readPixel(referenceImage, col, row);
      if (!pixel || pixel[3] < 8) return true;
      state.useColor(rgbaToHex(pixel[0], pixel[1], pixel[2]));
      return true;
    },
    [showReference],
  );

  const cancelInteraction = useCallback(() => {
    const interaction = interactionRef.current;
    interactionRef.current = null;
    previewRef.current = null;
    selectionPreviewRef.current = null;
    shapeModifiersRef.current = { center: false, regular: false };
    if (interaction) {
      const state = useTextureEditorStore.getState();
      if (interaction.type === 'paint') state.endStroke(interaction.mode === 'erase' ? '橡皮' : '铅笔');
      if (interaction.type === 'move') state.moveEnd();
      if (interaction.type === 'rotate') state.transformEnd('旋转图层');
      if (interaction.type === 'scale') state.transformEnd('缩放图层');
      if (interaction.type === 'gradient') state.gradientCancel();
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
    if (event.button !== 0 && !(event.button === 2 && (tool === 'rect' || tool === 'ellipse'))) {
      return;
    }
    // Alt is the colour picker for every tool except the shape tools (where it
    // centres the shape) and the selection tools (where it subtracts from the
    // selection): Alt+dragging must not sample a colour and abort the drag.
    if (tool === 'picker' || (event.altKey && !isShapeTool(tool) && !isSelectionTool(tool))) {
      // The reference panel is only pickable in side-by-side mode; clicks on
      // the editable canvas keep sampling the current composite.
      if (pickReferenceColor(event)) return;
      if (!point) return;
      state.pickAt(point.x, point.y);
      return;
    }
    if (!point) return;
    if (current.animation?.playing) state.togglePlayback();
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    const selectionKind = selectionKindFor(tool);
    if (selectionKind) {
      const mode = selectionModeFrom(event);
      if (mode === 'replace' && state.selection && selectionContains(state.selection, point.x, point.y)) {
        state.moveBegin();
        interactionRef.current = { type: 'move', from: point };
        return;
      }
      const interaction: SelectionInteraction = {
        type: 'selection',
        kind: selectionKind,
        anchor: point,
        point,
        points: [point],
        mode,
      };
      interactionRef.current = interaction;
      selectionPreviewRef.current = {
        kind: selectionKind,
        anchor: point,
        point,
        points: interaction.points,
      };
      requestDraw();
      return;
    }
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
      case 'gradient':
        state.gradientBegin();
        interactionRef.current = { type: 'gradient', from: point, to: point };
        break;
      case 'line':
        interactionRef.current = { type: 'line', from: point, to: point, mode: 'paint' };
        previewRef.current = { kind: 'line', from: point, to: point, filled: false };
        requestDraw();
        break;
      case 'rect':
      case 'ellipse': {
        const modifiers = shapeModifiersFrom(event);
        shapeModifiersRef.current = modifiers;
        const interaction: ShapeInteraction = {
          type: tool,
          anchor: point,
          point,
          filled: event.button === 2,
        };
        interactionRef.current = interaction;
        previewRef.current = shapePreview(interaction, modifiers);
        requestDraw();
        break;
      }
      case 'move':
        state.moveBegin();
        interactionRef.current = { type: 'move', from: point };
        break;
      case 'rotate':
        state.transformBegin();
        interactionRef.current = {
          type: 'rotate',
          startClient: { x: event.clientX, y: event.clientY },
          last: 0,
        };
        break;
      case 'scale':
        state.transformBegin();
        interactionRef.current = {
          type: 'scale',
          startClient: { x: event.clientX, y: event.clientY },
          last: 1,
        };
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
    // Transforms are mapped from the raw drag delta, so the pointer may leave
    // the frame while the button is held.
    if (interaction.type === 'rotate') {
      const angle = rotateAngleForDrag(event.clientX - interaction.startClient.x, event.shiftKey);
      if (angle === interaction.last) return;
      interaction.last = angle;
      useTextureEditorStore.getState().transformRotateTo(angle);
      return;
    }
    if (interaction.type === 'scale') {
      const factor = scaleFactorForDrag(
        event.clientX - interaction.startClient.x,
        event.clientY - interaction.startClient.y,
        event.shiftKey,
      );
      if (factor === interaction.last) return;
      interaction.last = factor;
      useTextureEditorStore.getState().transformScaleTo(factor);
      return;
    }
    if (interaction.type === 'selection') {
      const local = framePointAt(event) ?? interaction.point;
      interaction.point = local;
      if (interaction.kind === 'lasso') {
        const last = interaction.points[interaction.points.length - 1];
        if (!last || last.x !== local.x || last.y !== local.y) interaction.points.push(local);
      }
      selectionPreviewRef.current = {
        kind: interaction.kind,
        anchor: interaction.anchor,
        point: local,
        points: interaction.points,
      };
      requestDraw();
      return;
    }
    if (interaction.type === 'gradient') {
      interaction.to = framePointAt(event) ?? interaction.to;
      requestDraw();
      return;
    }
    if (interaction.type === 'move') {
      const position = framePointAt(event);
      if (position) useTextureEditorStore.getState().moveTo(position.x - interaction.from.x, position.y - interaction.from.y);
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
        interaction.to = point;
        previewRef.current = { kind: 'line', from: interaction.from, to: point, filled: false };
        requestDraw();
        break;
      case 'rect':
      case 'ellipse': {
        interaction.point = point;
        // Pointer events carry the live modifier state as well, so a lost key
        // event cannot leave the preview stuck on a stale modifier.
        const modifiers = shapeModifiersFrom(event);
        shapeModifiersRef.current = modifiers;
        previewRef.current = shapePreview(interaction, modifiers);
        requestDraw();
        break;
      }
      default:
        break;
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const interaction = interactionRef.current;
    interactionRef.current = null;
    previewRef.current = null;
    selectionPreviewRef.current = null;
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
        case 'ellipse': {
          // Commit with the modifier state of the release event: the last
          // preview and the painted pixels both come from shapeBounds().
          const modifiers = shapeModifiersFrom(event);
          const bounds = shapeBounds(interaction.anchor, point ?? interaction.point, modifiers);
          if (interaction.type === 'rect') {
            state.strokeRectEnd(bounds.from, bounds.to, interaction.filled);
          } else {
            state.strokeEllipseEnd(bounds.from, bounds.to, interaction.filled);
          }
          break;
        }
        case 'move':
          state.moveEnd();
          break;
        case 'selection': {
          const end = framePointAt(event) ?? interaction.point;
          interaction.point = end;
          // Modifier state at release wins, matching the shape tools.
          const mode = selectionModeFrom(event);
          let empty = false;
          if (interaction.kind === 'lasso') {
            const last = interaction.points[interaction.points.length - 1];
            if (!last || last.x !== end.x || last.y !== end.y) interaction.points.push(end);
            empty = interaction.points.length < 2;
          } else {
            empty = interaction.anchor.x === end.x && interaction.anchor.y === end.y;
          }
          if (empty) {
            // A plain click (no drag) clears the selection in replace mode.
            if (mode === 'replace') state.clearSelection();
            break;
          }
          const doc = state.doc;
          if (!doc) break;
          const points =
            interaction.kind === 'lasso'
              ? interaction.points
              : [interaction.anchor, end];
          state.setSelection(
            buildSelection(
              doc.width,
              doc.height,
              interaction.kind,
              points,
              mode,
              state.selection,
            ),
          );
          break;
        }
        case 'gradient': {
          const end = framePointAt(event) ?? interaction.to;
          const length = Math.hypot(end.x - interaction.from.x, end.y - interaction.from.y);
          if (length < 1) {
            // A click fills the selection (or frame) along the panel angle.
            state.gradientToAngle();
          } else {
            state.gradientTo(interaction.from, end);
          }
          state.gradientEnd();
          break;
        }
        case 'rotate':
          state.transformRotateTo(
            rotateAngleForDrag(event.clientX - interaction.startClient.x, event.shiftKey),
          );
          state.transformEnd('旋转图层');
          break;
        case 'scale':
          state.transformScaleTo(
            scaleFactorForDrag(
              event.clientX - interaction.startClient.x,
              event.clientY - interaction.startClient.y,
              event.shiftKey,
            ),
          );
          state.transformEnd('缩放图层');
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
    // Hide the brush cursor even during a captured drag: the pointer is no
    // longer over the editable canvas (e.g. it moved onto the compare panel).
    hoverRef.current = null;
    if (!interactionRef.current) updateCoords(null, null);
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
        accumulated = Math.min(1000, accumulated - duration);
        if (step === sequence.length - 1 && useTextureEditorStore.getState().playOnce) {
          useTextureEditorStore.getState().togglePlayback();
          return;
        }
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
  ]);

  // ---- reference blink ----------------------------------------------------
  useEffect(() => {
    if (!compareEnabled || compareMode !== 'blink' || !reference) return;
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
  }, [compareEnabled, compareMode, reference, requestDraw]);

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

    const geometry = stageGeometry(
      current,
      state.reference,
      state.compareEnabled && showReference,
      state.compareMode,
      state.zoom,
      state.compareScale,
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
    const refX = originX + geometry.mainW + FRAME_GAP;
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
      ref:
        geometry.side && geometry.refSource
          ? {
              x: refX,
              y: originY,
              w: geometry.refW,
              h: geometry.refH,
              scale: geometry.refScale,
              source: geometry.refSource,
            }
          : null,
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
    // is repeated 3×3; strokes remain in continuous coordinates until rasterised.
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
    if (state.onionOpacity && current.animation && !current.animation.playing) {
      const count = Math.floor(current.height / current.frameHeight);
      const indices = [current.frameIndex - 1, current.frameIndex + 1].filter(i => i >= 0 && i < count);
      // Composite translucent neighbours over the artwork, including opaque sprites.
      ctx.globalAlpha = state.onionOpacity;
      for (const index of indices) {
        for (let y = 0; y < (state.tilePreview ? 3 : 1); y++) {
          for (let x = 0; x < (state.tilePreview ? 3 : 1); x++) {
            ctx.drawImage(current.composite, 0, index * current.frameHeight, current.width, current.frameHeight,
              originX + x * tileW, originY + y * tileH, tileW, tileH);
          }
        }
      }
    }
    ctx.restore();

    // Reference texture (§4.5). Only drawn when the comparison is explicitly
    // enabled; a closed comparison must not influence the fit geometry.
    if (geometry.compare && geometry.refSource && state.reference) {
      const source = geometry.refSource;
      const refCanvas = getReferenceCanvas(state.reference);
      if (geometry.side) {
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
          geometry.mainW,
          geometry.mainH,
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
            geometry.mainW,
            geometry.mainH,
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

    // Selection marquee: the live drag outline plus the committed mask's
    // boundary ("marching ants" style dashed outline). Both are clipped to the
    // editable frame and mapped from sheet pixels to screen pixels.
    const toScreenX = (x: number): number => editX + x * scale;
    const toScreenY = (y: number): number => editY + (y - frameY) * scale;
    const selectionPreview = selectionPreviewRef.current;
    if (selectionPreview) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(editX, editY, tileW, tileH);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      if (selectionPreview.kind === 'lasso') {
        const points = selectionPreview.points;
        const limit = Math.min(points.length, 40000);
        for (let i = 0; i < limit; i++) {
          const x = toScreenX(points[i].x + 0.5);
          const y = toScreenY(points[i].y + 0.5);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      } else {
        const ax = selectionPreview.anchor.x;
        const ay = selectionPreview.anchor.y;
        const bx = selectionPreview.point.x;
        const by = selectionPreview.point.y;
        if (selectionPreview.kind === 'rect') {
          const left = Math.min(ax, bx);
          const top = Math.min(ay, by);
          const right = Math.max(ax, bx) + 1;
          const bottom = Math.max(ay, by) + 1;
          ctx.rect(toScreenX(left), toScreenY(top), (right - left) * scale, (bottom - top) * scale);
        } else {
          const left = Math.min(ax, bx);
          const top = Math.min(ay, by);
          const w = Math.abs(bx - ax) + 1;
          const h = Math.abs(by - ay) + 1;
          ctx.ellipse(
            toScreenX(left) + (w * scale) / 2,
            toScreenY(top) + (h * scale) / 2,
            (w * scale) / 2,
            (h * scale) / 2,
            0,
            0,
            Math.PI * 2,
          );
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    if (state.selection) {
      const segments = cachedSelectionSegments(state.selection);
      if (segments.length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(editX, editY, tileW, tileH);
        ctx.clip();
        ctx.beginPath();
        const limit = Math.min(segments.length, 80000);
        for (let i = 0; i < limit; i++) {
          const [x0, y0, x1, y1] = segments[i];
          ctx.moveTo(toScreenX(x0), toScreenY(y0));
          ctx.lineTo(toScreenX(x1), toScreenY(y1));
        }
        // Dark underlay + dashed white line stays readable on any texture.
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(0,0,0,0.88)';
        ctx.stroke();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.stroke();
        ctx.restore();
      }
    }

    // Line / shape preview (rasterised pixels, clipped to the frame). Shape
    // previews are dispatched through SHAPE_PREVIEWS so a new shape tool only
    // adds an entry there and reuses the modifier / commit logic.
    const preview = previewRef.current;
    const brushMask = activeBrushMask(state.brushSize);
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
              brushMask,
              state.selection,
            )
          : SHAPE_PREVIEWS[preview.kind](
              current.width,
              preview.from,
              preview.to,
              state.brushSize,
              preview.filled,
              area,
              state.symmetry,
              brushMask,
              state.selection,
            );
      ctx.save();
      const limit = Math.min(points.length, 80000);
      if (preview.kind === 'line') {
        ctx.fillStyle = 'rgba(108,192,125,0.62)';
        for (let i = 0; i < limit; i++) {
          const point = points[i];
          ctx.fillRect(editX + point.x * scale, editY + (point.y - frameY) * scale, scale, scale);
        }
      } else {
        ctx.beginPath();
        ctx.rect(editX, editY, tileW, tileH);
        ctx.clip();
        strokeShapeOutline(ctx, points.slice(0, limit), current.width, editX, editY - frameY * scale, scale);
      }
      ctx.restore();
    }

    // Gradient drag: a dashed axis from the start colour to the end colour.
    const gradientDrag = interactionRef.current;
    if (gradientDrag && gradientDrag.type === 'gradient') {
      const fromX = toScreenX(gradientDrag.from.x + 0.5);
      const fromY = toScreenY(gradientDrag.from.y + 0.5);
      const toX = toScreenX(gradientDrag.to.x + 0.5);
      const toY = toScreenY(gradientDrag.to.y + 0.5);
      ctx.save();
      ctx.beginPath();
      ctx.rect(editX, editY, tileW, tileH);
      ctx.clip();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.beginPath();
      ctx.moveTo(fromX, fromY);
      ctx.lineTo(toX, toY);
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.stroke();
      ctx.setLineDash([]);
      for (const [cx, cy] of [
        [fromX, fromY],
        [toX, toY],
      ] as const) {
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.stroke();
      }
      ctx.restore();
    }

    // Canvas border + centre marker for the continuous view.
    if (state.tilePreview) {
      ctx.strokeStyle = state.showSeams ? '#ffb347' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = state.showSeams ? 2 : 1;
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
      ctx.strokeStyle = state.showSeams ? '#ffb347' : 'rgba(108,192,125,0.95)';
      ctx.lineWidth = 2;
      ctx.strokeRect(editX + 1, editY + 1, tileW - 2, tileH - 2);
    } else {
      ctx.strokeStyle = 'rgba(57,65,84,0.9)';
      ctx.lineWidth = 1;
      ctx.strokeRect(originX + 0.5, originY + 0.5, geometry.mainW - 1, geometry.mainH - 1);
    }

    // Brush cursor: the exact footprint of the next stamp, including shaped
    // brushes. Drawn on the canvas (never a CSS cursor): a faint silhouette
    // plus a black+white double outline so the contour stays readable on light
    // and dark textures. Clipped to the editable frame and suppressed over the
    // comparison panel (hover is null there).
    const hover = hoverRef.current;
    if (hover && !spaceHeld && (!preview || preview.kind === 'line') && BRUSH_CURSOR_TOOLS.has(tool)) {
      const edge = normalizeBrushSize(state.brushSize);
      const offset = brushOffset(edge);
      const cursorX = editX + (hover.x + offset) * scale;
      const cursorY = editY + (hover.y + offset) * scale;
      const art = brushCursorArt(brushMask);
      ctx.save();
      ctx.beginPath();
      const continuous = state.tilePreview && (tool === 'pencil' || tool === 'eraser');
      const wx = continuous && state.wrap.x ? tileW : 0;
      const wy = continuous && state.wrap.y ? tileH : 0;
      ctx.rect(editX - wx, editY - wy, tileW + 2 * wx, tileH + 2 * wy);
      ctx.clip();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = 0.18;
      ctx.drawImage(
        art.canvas,
        0,
        0,
        art.size,
        art.size,
        cursorX,
        cursorY,
        Math.max(1, edge * scale),
        Math.max(1, edge * scale),
      );
      ctx.globalAlpha = 1;
      ctx.beginPath();
      const segmentLimit = Math.min(art.segments.length, 20000);
      for (let i = 0; i < segmentLimit; i++) {
        const [x0, y0, x1, y1] = art.segments[i];
        ctx.moveTo(cursorX + x0 * scale, cursorY + y0 * scale);
        ctx.lineTo(cursorX + x1 * scale, cursorY + y1 * scale);
      }
      strokeDrawingOutline(ctx);
      ctx.restore();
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
      : tool === 'rotate'
        ? 'ew-resize'
        : tool === 'scale'
          ? 'nwse-resize'
          : tool === 'picker'
            ? 'copy'
            : 'crosshair';

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!acceptsTextureDrop(event.dataTransfer)) return;
    // Preventing the default is what allows the drop and stops the browser /
    // Electron from treating the file as a navigation.
    event.preventDefault();
    event.stopPropagation();
    acceptDrop(event.dataTransfer);
    setDropActive(true);
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDropActive(false);
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    const transfer = event.dataTransfer;
    const notify = useUiStore.getState().notify;
    const asset = readAssetDrag(transfer);
    if (asset) {
      if (asset.kind === 'model') {
        // 模型拖到贴图区：把模型自带贴图植入当前模型，并切到模型编辑器。
        void implantModelTexturesIntoCurrent(asset.path);
        return;
      }
      void (async () => {
        const result = await pasteTextureFromPath(asset.path);
        if (!result.ok) {
          notify('warning', '粘贴贴图失败', result.error);
          return;
        }
        notify(
          'success',
          '已粘贴到新图层',
          result.clipped ? '已按左上角粘贴，超出部分被裁剪' : asset.path,
        );
      })();
      return;
    }
    const file = droppedFiles(transfer).find((item) => /\.png$/i.test(item.name));
    if (!file) return;
    void (async () => {
      const result = await pasteTextureFromFile(file);
      if (!result.ok) {
        notify('warning', '粘贴贴图失败', result.error);
        return;
      }
      notify(
        'success',
        '已粘贴到新图层',
        result.clipped ? '已按左上角粘贴，超出部分被裁剪' : file.name,
      );
    })();
  };

  return (
    <div
      ref={containerRef}
      className={`lh-tex-stage ${dropActive ? 'lh-tex-stage-drop' : ''}`}
      tabIndex={0}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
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
      {tilePreview && <div className="lh-tex-stage-badge lh-tex-stage-badge-tile" role="group" aria-label="连续贴图"
        style={{ pointerEvents: 'auto', display: 'flex', gap: 6, alignItems: 'center', maxWidth: '95%', flexWrap: 'wrap' }}>
        <span title="铅笔和橡皮可跨边，其余工具限中间格">连续贴图 3×3</span>
        {(['x', 'y'] as const).map(axis => <label key={axis}>
          <input type="checkbox" checked={wrap[axis]} onChange={e =>
            useTextureEditorStore.setState({ wrap: { ...wrap, [axis]: e.target.checked } })} />
          {axis === 'x' ? '横向循环' : '纵向循环'}
        </label>)}
        <label><input type="checkbox" checked={showSeams}
          onChange={e => useTextureEditorStore.setState({ showSeams: e.target.checked })} />接缝高亮</label>
      </div>}
      <GradientPanel />
    </div>
  );
}
