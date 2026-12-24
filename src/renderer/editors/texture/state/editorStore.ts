import { create } from 'zustand';
import type { GradientFillSettings, ProjectSettings, TextureCompareSettings } from '@shared/types';
import type {
  BlendMode,
  BrushMask,
  BrushSize,
  RgbaImage,
  SelectionMask,
  SymmetryMode,
} from '../core/types';
import {
  blitImageOver,
  createImage,
  diffBounds,
  extractPaletteFromImage,
  fillWithSymmetry,
  copyRegion,
  insertBand,
  nearestResample,
  normalizeBrushSize,
  paintEllipse,
  paintLine,
  paintPoint,
  paintRect,
  removeBand,
  rgbaToHex,
  rotateFrameRegion,
  scaleFrameRegion,
  moveFramePixelsInto,
  writeRegion,
} from '../core/pixels';
import {
  createSelection,
  invertSelection as invertSelectionMask,
  isSelectionEmpty,
  moveSelection,
  selectionBounds,
} from '../core/selection';
import {
  applyLinearGradient,
  gradientVectorBetween,
  gradientVectorForArea,
  hexToRgba,
  normalizeGradientAngle,
  type GradientVector,
} from '../core/gradient';
import { normalizeCompareScale } from '../core/compare';
import type { Rect } from '../core/types';
import { HistoryStack, type HistoryStateSnapshot } from '../core/history';
import { activeBrushMask, useBrushStore } from './brushStore';
import { editorViews, textureSelection } from '../../editorViews';
import {
  addPaletteColor as addPaletteEntry,
  normalizePalette,
  normalizeHex,
  parsePaletteText,
  pushRecentColor,
  removePaletteColor as removePaletteEntry,
  serializePalette,
} from '../core/palette';
import {
  animationFromMcmeta,
  computeFrameLayout,
  defaultEditorAnimation,
  deleteFrameSequence,
  frameCountOf,
  insertFrameSequence,
  normalizeSequence,
  sequentialOrder,
  setFrameDurationInSequence,
  type AnimationState,
} from '../core/animation';
import {
  activeFrameBounds,
  activeLayer,
  captureDoc,
  createEmptyLayer,
  createLayer,
  docFrameCount,
  docSnapshotBytes,
  invalidateComposite,
  markCompositeRect,
  markLayerPixels,
  redrawComposite,
  replaceLayerImage,
  restoreDoc,
  setDocumentSize,
  type DocSnapshot,
  type EditorLayer,
  type TextureDoc,
} from '../model/document';
import { useProjectStore } from '../../../store/projectStore';
import { ACTIVE_TOOLS, useUiStore } from '../../../store/uiStore';

export type CompareMode = 'side-by-side' | 'overlay' | 'blink';
export type LoadState = 'idle' | 'loading' | 'ready' | 'error';
export type ReferenceState = 'idle' | 'loading' | 'ready' | 'unavailable';
export type EditorTool =
  | 'pencil'
  | 'eraser'
  | 'fill'
  | 'gradient'
  | 'picker'
  | 'line'
  | 'rect'
  | 'ellipse'
  | 'selectRect'
  | 'selectEllipse'
  | 'selectLasso'
  | 'move'
  | 'rotate'
  | 'scale';

/** Layer-row click modifiers: Shift extends a range, Ctrl/Meta toggles one row. */
export interface LayerSelectModifiers {
  shift?: boolean;
  ctrl?: boolean;
}

export interface TextureEditorState {
  doc: TextureDoc | null;
  loadState: LoadState;
  error: string | null;
  revision: number;
  canvasTick: number;
  historyInfo: HistoryStateSnapshot;
  /**
   * Multi-layer selection. `doc.activeLayerId` is always the primary (last
   * clicked) layer and single-layer operations keep targeting it.
   */
  selectedLayerIds: string[];
  /**
   * Active selection mask (document sized). Painting / filling is clipped to
   * it; `null` means the whole canvas is editable.
   */
  selection: SelectionMask | null;

  brushSize: BrushSize;
  /** Linear gradient fill colours + angle (persisted in project settings). */
  gradient: GradientFillSettings;
  color: string;
  symmetry: SymmetryMode;
  grid: boolean;
  /** A stroke can span any enabled neighbour without leaving its frame. */
  tilePreview: boolean;
  wrap: { x: boolean; y: boolean };
  showSeams: boolean;
  onionOpacity: number;
  playOnce: boolean;
  zoom: number;
  pan: { x: number; y: number };
  fitRequest: number;
  /** User zoom/pan wins over delayed reference decodes and remounts. */
  manualViewport: boolean;

  /** Vanilla comparison is opt-in and defaults to off. */
  compareEnabled: boolean;
  compareMode: CompareMode;
  /** Side-by-side reference size relative to the editable texture (0.25..4). */
  compareScale: number;
  compareOpacity: number;
  blinkMs: number;
  reference: RgbaImage | null;
  referenceState: ReferenceState;

  palette: string[];
  extractedPalettes: ReadonlyMap<string, string[]>;
  recent: string[];

  adoptDocument(doc: TextureDoc): void;
  beginLoad(path: string): void;
  failLoad(message: string): void;
  clearDocument(): void;
  markSaved(): void;

  undo(): void;
  redo(): void;

  setBrushSize(size: BrushSize): void;
  nudgeBrush(direction: 1 | -1): void;
  setGradient(patch: Partial<GradientFillSettings>): void;
  /** Snapshots the active layer for a gradient drag / click. */
  gradientBegin(): void;
  /** Re-rasterises the gradient from the drag endpoints (live preview). */
  gradientTo(from: { x: number; y: number }, to: { x: number; y: number }): void;
  /** Fills the selection (or current frame) using the panel angle. */
  gradientToAngle(): void;
  /** Commits the gradient drag as one undo entry. */
  gradientEnd(): void;
  /** Aborts a gradient drag, restoring the pre-drag pixels. */
  gradientCancel(): void;
  /** One-shot angle fill, used by the panel button. */
  gradientByAngle(): void;
  setSelection(selection: SelectionMask | null): void;
  clearSelection(): void;
  /** Selects the whole active animation frame. */
  selectAll(): void;
  /** Inverts the current selection (no selection selects everything). */
  invertSelection(): void;
  setColor(hex: string): void;
  useColor(hex: string): void;
  setSymmetry(mode: SymmetryMode): void;
  setGrid(value: boolean): void;
  setTilePreview(value: boolean): void;
  setZoom(zoom: number): void;
  setPan(pan: { x: number; y: number }): void;
  requestFit(): void;

  beginStroke(layerIds?: string[]): void;
  paintAt(x: number, y: number, mode: 'paint' | 'erase'): void;
  paintSegment(from: { x: number; y: number }, to: { x: number; y: number }, mode: 'paint' | 'erase'): void;
  strokeLineEnd(from: { x: number; y: number }, to: { x: number; y: number }, mode: 'paint' | 'erase'): void;
  strokeRectEnd(from: { x: number; y: number }, to: { x: number; y: number }, filled: boolean): void;
  strokeEllipseEnd(from: { x: number; y: number }, to: { x: number; y: number }, filled: boolean): void;
  fillAt(x: number, y: number): void;
  moveBegin(): void;
  moveTo(dx: number, dy: number): void;
  moveEnd(): void;
  /** Snapshots the selected layers for a rotate / scale drag (one undo step). */
  transformBegin(): void;
  /** Rotates every selected layer's current frame band around the frame centre. */
  transformRotateTo(angleDegrees: number): void;
  /** Scales every selected layer's current frame band around the frame centre. */
  transformScaleTo(factor: number): void;
  /** Commits the drag as a single history entry. */
  transformEnd(label: string): void;
  pickAt(x: number, y: number): void;
  endStroke(label: string): void;

  /**
   * Pastes an image into a new layer above the active one, anchored at the
   * top-left of the current frame (source-over, clipped). The layer and its
   * pixels form a single undo step. Returns false (and leaves the document
   * untouched) when the image is empty or fully transparent.
   */
  pasteImage(image: RgbaImage, label?: string): boolean;

  addLayer(): void;
  duplicateLayer(): void;
  deleteLayer(): void;
  renameLayer(id: string, name: string): void;
  moveLayer(id: string, direction: 1 | -1): void;
  setLayerVisible(id: string, visible: boolean): void;
  previewLayerOpacity(id: string, opacity: number): void;
  commitLayerOpacity(id: string, before: number): void;
  setLayerOpacity(id: string, opacity: number): void;
  setLayerBlend(id: string, blend: BlendMode): void;
  /**
   * Selects one layer. Without modifiers it replaces the selection; Shift
   * extends from the primary layer; Ctrl/Meta toggles the clicked layer.
   * `doc.activeLayerId` follows the last clicked layer.
   */
  selectLayer(id: string, modifiers?: LayerSelectModifiers): void;

  resizeCanvas(targetWidth: number, targetFrameHeight?: number): void;

  editFrames(label: string, edit: (source: DocSnapshot) => DocSnapshot): void;
  addFrame(): void;
  deleteFrame(): void;
  selectFrame(index: number): void;
  stepFrame(delta: number): void;
  togglePlayback(): void;
  advancePlaybackFrame(physical: number): void;
  setFrametime(ticks: number): void;
  setFrameDuration(physicalFrame: number, ticks: number): void;
  setInterpolate(value: boolean): void;
  resetFrameOrder(): void;
  createAnimation(): void;
  applyAnimationMeta(text: string): { ok: boolean; error?: string };

  setCompareEnabled(value: boolean): void;
  setCompareMode(mode: CompareMode): void;
  setCompareScale(value: number): void;
  setCompareOpacity(value: number): void;
  setBlinkMs(value: number): void;
  setReference(image: RgbaImage | null): void;
  setReferenceState(state: ReferenceState): void;

  setPalette(palette: string[]): void;
  addPaletteColor(hex: string): void;
  removePaletteColor(hex: string): void;
  extractPalette(): void;
  importPalette(text: string): number;
  exportPaletteText(): string;
  clearPalette(): void;
  copyPaletteToClipboard(): Promise<boolean>;
  importPaletteFromClipboard(): Promise<boolean>;
}

const history = new HistoryStack(80, 192 * 1024 * 1024);
let moveSelectionStart: SelectionMask | null = null;
let strokeCapture: Map<string, Uint8ClampedArray> | null = null;

function historyInfo(): HistoryStateSnapshot {
  return history.snapshot();
}

/** Persists editor preferences into the project settings (best effort). */
function persistSettings(patch: Partial<ProjectSettings>): void {
  void (async () => {
    const project = useProjectStore.getState();
    const info = project.info;
    if (!info) return;
    try {
      await project.updateConfig({ settings: { ...info.config.settings, ...patch } });
    } catch (err) {
      console.warn('[texture] 保存项目设置失败', err);
    }
  })();
}

/**
 * Reference files are read-only: their comparison preferences stay in memory
 * and are never written back to the project settings.
 */
function isReadOnlyReferencePath(path: string): boolean {
  const project = useProjectStore.getState();
  if (project.activeSource === 'reference') return true;
  if (project.info?.files.some((file) => file.path === path)) return false;
  return project.referenceFiles.some((file) => file.path === path);
}

/** Debounced comparison-preference writer (slider drags must not spam disk). */
let comparePendingPath: string | null = null;
let comparePendingRoot: string | null = null;
let comparePendingPatch: Partial<TextureCompareSettings> = {};
let compareSaveTimer: ReturnType<typeof setTimeout> | null = null;

function flushCompareSettings(): void {
  if (compareSaveTimer) {
    clearTimeout(compareSaveTimer);
    compareSaveTimer = null;
  }
  const path = comparePendingPath;
  if (!path) return;
  const patch = comparePendingPatch;
  const root = comparePendingRoot;
  comparePendingRoot = null;
  comparePendingPath = null;
  comparePendingPatch = {};
  const info = useProjectStore.getState().info;
  if (!info || root !== info.filePath) return;
  const current = info.config.settings.compareByPath ?? {};
  persistSettings({
    compareByPath: { ...current, [path]: { ...(current[path] ?? {}), ...patch } },
  });
}

/** Writes one comparison preference for the active texture path (debounced). */
function persistCompareEntry(patch: Partial<TextureCompareSettings>): void {
  const doc = useTextureEditorStore.getState().doc;
  const project = useProjectStore.getState();
  if (!doc || !project.info || isReadOnlyReferencePath(doc.path)) return;
  // Switching textures flushes the previous entry immediately so its settings
  // are never lost while the next texture is being edited.
  if (comparePendingPath && (comparePendingPath !== doc.path || comparePendingRoot !== project.info.filePath)) {
    flushCompareSettings();
  }
  comparePendingPath = doc.path;
  comparePendingRoot = project.info.filePath;
  comparePendingPatch = { ...comparePendingPatch, ...patch };
  if (compareSaveTimer) clearTimeout(compareSaveTimer);
  compareSaveTimer = setTimeout(flushCompareSettings, 250);
}

function note(message: string, detail?: string): void {
  useUiStore.getState().notify('warning', message, detail);
}

/** Marks the document dirty and notifies React subscribers. */
function touch(state: { full?: boolean } = {}): void {
  const current = useTextureEditorStore.getState();
  const doc = current.doc;
  if (doc) {
    doc.dirty = true;
    if (state.full) invalidateComposite(doc);
  }
  useTextureEditorStore.setState((prev) => ({
    revision: prev.revision + 1,
    canvasTick: prev.canvasTick + 1,
    historyInfo: historyInfo(),
  }));
}

function bumpCanvas(): void {
  useTextureEditorStore.setState((prev) => ({ canvasTick: prev.canvasTick + 1 }));
}

function ensureActiveLayer(doc: TextureDoc): void {
  if (!doc.layers.some((layer) => layer.id === doc.activeLayerId)) {
    doc.activeLayerId = doc.layers[0]?.id ?? '';
  }
}

/**
 * Drops selection entries for deleted layers and keeps the primary layer in
 * the selection. The result is never empty while the document has layers.
 */
function reconcileSelection(doc: TextureDoc, selected: readonly string[]): string[] {
  const valid = new Set(doc.layers.map((layer) => layer.id));
  const ids: string[] = [];
  for (const id of selected) {
    if (valid.has(id) && !ids.includes(id)) ids.push(id);
  }
  ensureActiveLayer(doc);
  // A structural undo / redo may restore a layer that was not selected before
  // the command; in that case the restored primary becomes the sole selection.
  if (ids.length === 0 || !ids.includes(doc.activeLayerId)) {
    return doc.activeLayerId ? [doc.activeLayerId] : [];
  }
  return ids;
}

/** Selected layers for a transform command (falls back to the primary layer). */
function commandLayerIds(doc: TextureDoc, selected: readonly string[]): string[] {
  return reconcileSelection(doc, selected);
}

/**
 * Re-rasterises the current frame band of every captured layer from its
 * pre-drag snapshot, so rotate / scale previews never accumulate rounding and
 * frames outside the band stay untouched.
 */
function applyBandTransform(
  doc: TextureDoc,
  capture: Map<string, Uint8ClampedArray>,
  transform: (source: RgbaImage, band: Rect) => RgbaImage,
): void {
  const band = activeFrameBounds(doc);
  for (const [id, data] of capture) {
    const layer = doc.layers.find((item) => item.id === id);
    if (!layer) continue;
    const source: RgbaImage = {
      width: layer.image.width,
      height: layer.image.height,
      data,
    };
    const next = transform(source, band);
    layer.image.data.set(next.data);
    markLayerPixels(layer, band);
  }
  markCompositeRect(doc, band);
  doc.dirty = true;
  bumpCanvas();
}

/** Free name for a pasted layer: 粘贴贴图, then 粘贴贴图 2, 粘贴贴图 3, … */
function uniquePasteLayerName(doc: TextureDoc): string {
  const base = '粘贴贴图';
  const taken = new Set(doc.layers.map((layer) => layer.name));
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base} ${index}`)) index += 1;
  return `${base} ${index}`;
}

function hexRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const value = Number.parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  if (!Number.isFinite(value)) return [0, 0, 0, 255];
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
}

/**
 * Shaped brush mask for the current size. The brush library always provides a
 * solid square default, so painting keeps its historical behaviour even before
 * the user picks a shaped brush.
 */
function paintBrushMask(size: BrushSize): BrushMask {
  return activeBrushMask(size);
}

/** Brush shape + selection clip shared by every rasterising command. */
function paintOptionsFor(state: TextureEditorState): { brush: BrushMask; clip: SelectionMask | null } {
  return { brush: paintBrushMask(state.brushSize), clip: state.selection };
}

const DEFAULT_GRADIENT: GradientFillSettings = {
  from: '#8fd6a4',
  to: '#123a2a',
  angle: 90,
};

/** Validates a stored gradient patch against the editor defaults. */
function normalizeGradientSettings(
  patch: Partial<GradientFillSettings> | undefined,
  fallback: GradientFillSettings,
): GradientFillSettings {
  const from = normalizeHex(patch?.from ?? '') ?? fallback.from;
  const to = normalizeHex(patch?.to ?? '') ?? fallback.to;
  const rawAngle = patch?.angle;
  return {
    from,
    to,
    angle: normalizeGradientAngle(
      typeof rawAngle === 'number' && Number.isFinite(rawAngle) ? rawAngle : fallback.angle,
    ),
  };
}

/** Restores one frame band from a pre-stroke capture (gradient preview). */
function restoreBandFromCapture(
  layer: EditorLayer,
  band: Rect,
  source: Uint8ClampedArray,
): void {
  const width = layer.image.width;
  const bytesPerRow = width * 4;
  const start = Math.max(0, band.y);
  const end = Math.min(layer.image.height, band.y + band.h);
  for (let row = start; row < end; row++) {
    const offset = row * bytesPerRow;
    layer.image.data.set(source.subarray(offset, offset + bytesPerRow), offset);
  }
  markLayerPixels(layer, { x: 0, y: start, w: width, h: Math.max(0, end - start) });
}

/**
 * Restores the captured band and rasterises one gradient vector into the
 * active layer, clipped to the selection and the active animation frame.
 */
function applyGradientVector(state: TextureEditorState, vector: GradientVector): Rect | null {
  const doc = state.doc;
  const capture = strokeCapture;
  if (!doc || !capture) return null;
  const layer = activeLayer(doc);
  if (!layer) return null;
  const before = capture.get(layer.id);
  if (!before) return null;
  const band = activeFrameBounds(doc);
  restoreBandFromCapture(layer, band, before);
  const rect = applyLinearGradient(layer.image, band, vector, state.selection);
  if (rect) {
    markLayerPixels(layer, rect);
    markCompositeRect(doc, rect);
    doc.dirty = true;
  }
  bumpCanvas();
  return rect;
}

function pushCommand(label: string, bytes: number, undo: () => void, redo: () => void): void {
  history.push({ label, bytes, undo, redo });
  touch();
}

/** Records a full-document before/after pair (structural changes, frame edits). */
function pushStructural(label: string, before: DocSnapshot, after: DocSnapshot): void {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc) return;
  const apply = (snapshot: DocSnapshot): void => {
    restoreDoc(doc, snapshot);
  };
  history.push({
    label,
    bytes: docSnapshotBytes(before) + docSnapshotBytes(after),
    undo: () => apply(before),
    redo: () => apply(after),
  });
  touch();
}

function applyStrokeRect(doc: TextureDoc, layer: EditorLayer, rect: Rect | null): void {
  if (!rect) return;
  markLayerPixels(layer, rect);
  markCompositeRect(doc, rect);
  doc.dirty = true;
}

function endStrokeInternal(label: string, selectionBefore?: SelectionMask): void {
  const state = useTextureEditorStore.getState();
  const doc = state.doc;
  const capture = strokeCapture;
  strokeCapture = null;
  if (!doc || !capture) return;
  const patches: Array<{
    layerId: string;
    rect: Rect;
    before: Uint8ClampedArray;
    after: Uint8ClampedArray;
  }> = [];
  for (const [id, beforeData] of capture) {
    const layer = doc.layers.find((item) => item.id === id);
    if (!layer) continue;
    const beforeImage: RgbaImage = {
      width: layer.image.width,
      height: layer.image.height,
      data: beforeData,
    };
    const rect = diffBounds(beforeImage, layer.image);
    if (!rect) continue;
    patches.push({
      layerId: id,
      rect,
      before: copyRegion(beforeImage, rect),
      after: copyRegion(layer.image, rect),
    });
  }
  const selectionAfter = state.selection;
  const selectionMoved = selectionBefore !== undefined && selectionBefore !== selectionAfter;
  if (patches.length === 0 && !selectionMoved) return;
  const apply = (which: 'before' | 'after'): void => {
    for (const patch of patches) {
      const layer = doc.layers.find((item) => item.id === patch.layerId);
      if (!layer) continue;
      writeRegion(layer.image, patch.rect, which === 'before' ? patch.before : patch.after);
      markLayerPixels(layer, patch.rect);
      markCompositeRect(doc, patch.rect);
    }
    if (selectionMoved) useTextureEditorStore.setState({ selection: which === 'before' ? selectionBefore : selectionAfter });
    if (patches.length) doc.dirty = true;
  };
  const bytes = patches.reduce(
    (sum, patch) => sum + patch.before.byteLength + patch.after.byteLength,
    0,
  );
  history.push({
    label,
    bytes: bytes + (selectionMoved ? selectionBefore.data.byteLength + (selectionAfter?.data.byteLength ?? 0) : 0),
    undo: () => apply('before'),
    redo: () => apply('after'),
  });
  useTextureEditorStore.setState((prev) => ({
    revision: prev.revision + 1,
    canvasTick: prev.canvasTick + 1,
    historyInfo: historyInfo(),
  }));
}

export const useTextureEditorStore = create<TextureEditorState>((set, get) => ({
  doc: null,
  loadState: 'idle',
  error: null,
  revision: 0,
  canvasTick: 0,
  historyInfo: historyInfo(),
  selectedLayerIds: [],
  selection: null,

  brushSize: 1,
  gradient: DEFAULT_GRADIENT,
  color: '#6cc07d',
  symmetry: 'off',
  grid: false,
  tilePreview: false,
  wrap: { x: true, y: true },
  showSeams: false,
  onionOpacity: 0,
  playOnce: false,
  zoom: 1,
  pan: { x: 0, y: 0 },
  fitRequest: 0,
  manualViewport: false,

  compareEnabled: false,
  compareMode: 'side-by-side',
  compareScale: 1,
  compareOpacity: 0.5,
  blinkMs: 500,
  reference: null,
  referenceState: 'idle',

  palette: [],
  extractedPalettes: new Map(),
  recent: [],

  adoptDocument(doc) {
    flushCompareSettings();
    history.clear();
    strokeCapture = null;
    const info = useProjectStore.getState().info;
    const settings = info?.config.settings;
    const root = info?.filePath;
    const paint = editorViews.get(root).paint;
    const view = textureSelection(editorViews.get(root, doc.path).texture, doc);
    if (view) {
      doc.activeLayerId = view.active;
      doc.frameIndex = view.frame;
    }
    if (doc.animation?.playing) doc.animation = { ...doc.animation, playing: false };
    const tool = ACTIVE_TOOLS.find(id => id === paint?.tool) ?? useUiStore.getInitialState().activeTool;
    if (tool !== useUiStore.getState().activeTool) useUiStore.setState({ activeTool: tool });
    const brushes = useBrushStore.getState();
    const brush = brushes.brushes.find(item => item.id === paint?.brush)
      ?? brushes.brushes.find(item => item.id === useBrushStore.getInitialState().activeBrushId) ?? brushes.brushes[0];
    if (brush && brush.id !== brushes.activeBrushId) useBrushStore.setState({ activeBrushId: brush.id });
    const compareEntry = doc.path ? settings?.compareByPath?.[doc.path] : undefined;
    set((prev) => ({
      doc,
      loadState: 'ready',
      playOnce: false,
      error: null,
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds: view?.layers ?? [doc.activeLayerId],
      selection: null,
      color: paint?.color ?? '#6cc07d',
      symmetry: paint?.symmetry ?? 'off',
      tilePreview: paint?.tilePreview ?? false,
      wrap: paint?.wrap ?? { x: true, y: true },
      showSeams: paint?.showSeams ?? false,
      onionOpacity: paint?.onionOpacity ?? 0,
      grid: settings?.grid ?? false,
      brushSize: normalizeBrushSize(settings?.brushSize ?? 1),
      gradient: normalizeGradientSettings(settings?.gradientFill, DEFAULT_GRADIENT),
      compareEnabled: compareEntry?.enabled ?? settings?.compareEnabled ?? false,
      compareMode: compareEntry?.mode ?? settings?.compareMode ?? 'side-by-side',
      compareScale: normalizeCompareScale(compareEntry?.scale ?? settings?.compareScale ?? 1),
      compareOpacity:
        compareEntry?.opacity !== undefined
          ? Math.max(0.05, Math.min(1, compareEntry.opacity))
          : 0.5,
      blinkMs:
        compareEntry?.blinkMs !== undefined
          ? Math.max(80, Math.min(2000, Math.round(compareEntry.blinkMs)))
          : 500,
      palette: settings?.palette ?? [],
      recent: settings?.recentColors ?? [],
      zoom: view?.zoom ?? 1,
      pan: view?.pan ?? { x: 0, y: 0 },
      manualViewport: view?.zoom !== undefined,
      fitRequest: prev.fitRequest + 1,
      reference: null,
      referenceState: 'idle',
    }));
  },

  beginLoad(_path) {
    flushCompareSettings();
    history.clear();
    strokeCapture = null;
    set((prev) => ({
      doc: null,
      loadState: 'loading',
      error: null,
      reference: null,
      referenceState: 'idle',
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds: [],
      selection: null,
    }));
  },

  failLoad(message) {
    history.clear();
    strokeCapture = null;
    set((prev) => ({
      doc: null,
      loadState: 'error',
      error: message,
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds: [],
      selection: null,
    }));
  },

  clearDocument() {
    flushCompareSettings();
    history.clear();
    strokeCapture = null;
    set((prev) => ({
      doc: null,
      loadState: 'idle',
      error: null,
      reference: null,
      referenceState: 'idle',
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds: [],
      selection: null,
    }));
  },

  markSaved() {
    const doc = get().doc;
    if (!doc) return;
    doc.dirty = false;
    set((prev) => ({ revision: prev.revision + 1 }));
  },

  undo() {
    const doc = get().doc;
    if (!doc) return;
    const command = history.undo();
    if (!command) return;
    doc.dirty = true;
    const selectedLayerIds = reconcileSelection(doc, get().selectedLayerIds);
    set((prev) => ({
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds,
    }));
  },

  redo() {
    const doc = get().doc;
    if (!doc) return;
    const command = history.redo();
    if (!command) return;
    doc.dirty = true;
    const selectedLayerIds = reconcileSelection(doc, get().selectedLayerIds);
    set((prev) => ({
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds,
    }));
  },

  setBrushSize(size) {
    const next = normalizeBrushSize(size);
    set({ brushSize: next });
    persistSettings({ brushSize: next });
  },

  nudgeBrush(direction) {
    // Step by one across the whole supported range (1..BRUSH_SIZE_MAX), so
    // `[` / `]` can reach every value instead of cycling a few presets.
    get().setBrushSize(normalizeBrushSize(get().brushSize + direction));
  },

  setGradient(patch) {
    const next = normalizeGradientSettings({ ...get().gradient, ...patch }, get().gradient);
    const current = get().gradient;
    if (next.from === current.from && next.to === current.to && next.angle === current.angle) return;
    set({ gradient: next });
    persistSettings({ gradientFill: next });
  },

  gradientBegin() {
    const state = get();
    const doc = state.doc;
    if (!doc || !activeLayer(doc)) return;
    state.beginStroke();
  },

  gradientTo(from, to) {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const endpoints = gradientVectorBetween(from, to);
    applyGradientVector(state, {
      ...endpoints,
      from: hexToRgba(state.gradient.from),
      to: hexToRgba(state.gradient.to),
    });
  },

  gradientToAngle() {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const target = (state.selection ? selectionBounds(state.selection) : null) ?? activeFrameBounds(doc);
    const axis = gradientVectorForArea(target, state.gradient.angle);
    applyGradientVector(state, {
      ...axis,
      from: hexToRgba(state.gradient.from),
      to: hexToRgba(state.gradient.to),
    });
  },

  gradientEnd() {
    endStrokeInternal('渐变填充');
  },

  gradientCancel() {
    const doc = get().doc;
    const capture = strokeCapture;
    strokeCapture = null;
    if (!doc || !capture) return;
    const band = activeFrameBounds(doc);
    for (const [id, before] of capture) {
      const layer = doc.layers.find((item) => item.id === id);
      if (!layer) continue;
      restoreBandFromCapture(layer, band, before);
    }
    markCompositeRect(doc, band);
    bumpCanvas();
  },

  gradientByAngle() {
    const state = get();
    if (!state.doc) return;
    state.gradientBegin();
    get().gradientToAngle();
    get().gradientEnd();
  },

  setSelection(selection) {
    const doc = get().doc;
    if (!doc) {
      if (get().selection) set({ selection: null });
      return;
    }
    const next = selection && !isSelectionEmpty(selection) ? selection : null;
    if (get().selection === next) return;
    // Selection is a view/edit constraint, not document content: never dirty.
    set((prev) => ({
      selection: next,
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
    }));
  },

  clearSelection() {
    if (!get().selection) return;
    set((prev) => ({
      selection: null,
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
    }));
  },

  selectAll() {
    const doc = get().doc;
    if (!doc) return;
    const area = activeFrameBounds(doc);
    const selection = createSelection(doc.width, doc.height);
    for (let y = area.y; y < area.y + area.h; y++) {
      selection.data.fill(255, y * doc.width + area.x, y * doc.width + area.x + area.w);
    }
    get().setSelection(selection);
  },

  invertSelection() {
    const doc = get().doc;
    if (!doc) return;
    const base = get().selection ?? createSelection(doc.width, doc.height);
    get().setSelection(invertSelectionMask(base));
  },

  setColor(hex) {
    const normalized = normalizeHex(hex);
    if (normalized) set({ color: normalized });
  },

  useColor(hex) {
    const normalized = normalizeHex(hex);
    if (!normalized) return;
    const recent = pushRecentColor(get().recent, normalized);
    set({ color: normalized, recent });
    persistSettings({ recentColors: recent });
  },

  setSymmetry(mode) {
    set({ symmetry: mode });
  },

  setGrid(value) {
    set({ grid: value });
    persistSettings({ grid: value });
  },

  setTilePreview(value) {
    set({ tilePreview: value, manualViewport: false, fitRequest: useTextureEditorStore.getState().fitRequest + 1 });
  },

  setZoom(zoom) {
    const clamped = Math.max(0.25, Math.min(64, Number.isFinite(zoom) ? zoom : 1));
    set({ zoom: clamped, manualViewport: true });
  },

  setPan(pan) {
    set({ pan, manualViewport: true });
  },

  requestFit() {
    set((prev) => ({ fitRequest: prev.fitRequest + 1, manualViewport: false }));
  },

  beginStroke(layerIds) {
    const doc = get().doc;
    if (!doc) return;
    const ids = layerIds ?? [doc.activeLayerId];
    const capture = new Map<string, Uint8ClampedArray>();
    for (const id of ids) {
      const layer = doc.layers.find((item) => item.id === id);
      if (layer) capture.set(id, new Uint8ClampedArray(layer.image.data));
    }
    strokeCapture = capture;
  },

  paintAt(x, y, mode) {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const layer = activeLayer(doc);
    if (!layer) return;
    const rect = paintPoint(layer.image, x, y, {
      wrap: state.tilePreview ? state.wrap : undefined,
      area: activeFrameBounds(doc),
      size: state.brushSize,
      color: hexRgba(state.color),
      mode,
      symmetry: state.symmetry,
      ...paintOptionsFor(state),
    });
    if (!rect) return;
    applyStrokeRect(doc, layer, rect);
    bumpCanvas();
  },

  paintSegment(from, to, mode) {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const layer = activeLayer(doc);
    if (!layer) return;
    const rect = paintLine(layer.image, from, to, {
      wrap: state.tilePreview ? state.wrap : undefined,
      area: activeFrameBounds(doc),
      size: state.brushSize,
      color: hexRgba(state.color),
      mode,
      symmetry: state.symmetry,
      ...paintOptionsFor(state),
    });
    if (!rect) return;
    applyStrokeRect(doc, layer, rect);
    bumpCanvas();
  },

  strokeLineEnd(from, to, mode) {
    const doc = get().doc;
    if (!doc) return;
    get().beginStroke();
    get().paintSegment(from, to, mode);
    endStrokeInternal(mode === 'erase' ? '橡皮' : '直线');
    if (mode === 'paint') get().useColor(get().color);
  },

  strokeRectEnd(from, to, filled) {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const layer = activeLayer(doc);
    if (!layer) return;
    state.beginStroke();
    const rect = paintRect(layer.image, from, to, {
      area: activeFrameBounds(doc),
      size: state.brushSize,
      color: hexRgba(state.color),
      mode: 'paint',
      symmetry: state.symmetry,
      filled,
      ...paintOptionsFor(state),
    });
    applyStrokeRect(doc, layer, rect);
    endStrokeInternal(filled ? '填充矩形' : '矩形');
    state.useColor(state.color);
  },

  strokeEllipseEnd(from, to, filled) {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const layer = activeLayer(doc);
    if (!layer) return;
    state.beginStroke();
    const rect = paintEllipse(layer.image, from, to, {
      area: activeFrameBounds(doc),
      size: state.brushSize,
      color: hexRgba(state.color),
      mode: 'paint',
      symmetry: state.symmetry,
      filled,
      ...paintOptionsFor(state),
    });
    applyStrokeRect(doc, layer, rect);
    endStrokeInternal(filled ? '填充圆形' : '圆形');
    state.useColor(state.color);
  },

  fillAt(x, y) {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const layer = activeLayer(doc);
    if (!layer) return;
    state.beginStroke();
    const rect = fillWithSymmetry(
      layer.image,
      x,
      y,
      hexRgba(state.color),
      activeFrameBounds(doc),
      state.symmetry,
      state.selection,
    );
    applyStrokeRect(doc, layer, rect);
    endStrokeInternal('填充');
    state.useColor(state.color);
  },

  moveBegin() {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const ids = commandLayerIds(doc, state.selectedLayerIds);
    moveSelectionStart = state.selection;
    set({ selectedLayerIds: ids });
    state.beginStroke(ids);
  },

  moveTo(dx, dy) {
    const { doc } = get();
    const capture = strokeCapture;
    if (!doc || !capture || capture.size === 0) return;
    const frame = activeFrameBounds(doc);
    const selection = moveSelectionStart;
    for (const [id, source] of capture) {
      const layer = doc.layers.find((item) => item.id === id);
      if (!layer) continue;
      moveFramePixelsInto(source, layer.image.data, frame, dx, dy, selection);
      markLayerPixels(layer, frame);
    }
    if (selection) {
      const moved = dx === 0 && dy === 0 ? selection : moveSelection(selection, frame, dx, dy);
      set({ selection: isSelectionEmpty(moved) ? null : moved });
    }
    markCompositeRect(doc, frame);
    if (dx !== 0 || dy !== 0) doc.dirty = true;
    bumpCanvas();
  },

  moveEnd() {
    const selection = moveSelectionStart;
    moveSelectionStart = null;
    endStrokeInternal(selection ? '移动选区' : '移动图层', selection ?? undefined);
  },

  transformBegin() {
    const state = get();
    const doc = state.doc;
    if (!doc) return;
    const ids = commandLayerIds(doc, state.selectedLayerIds);
    set({ selectedLayerIds: ids });
    state.beginStroke(ids);
  },

  transformRotateTo(angleDegrees) {
    const doc = get().doc;
    const capture = strokeCapture;
    if (!doc || !capture) return;
    applyBandTransform(doc, capture, (source, band) =>
      rotateFrameRegion(source, band, angleDegrees),
    );
  },

  transformScaleTo(factor) {
    const doc = get().doc;
    const capture = strokeCapture;
    if (!doc || !capture) return;
    applyBandTransform(doc, capture, (source, band) => scaleFrameRegion(source, band, factor));
  },

  transformEnd(label) {
    endStrokeInternal(label.trim() ? label.trim() : '变换图层');
  },

  pickAt(x, y) {
    const doc = get().doc;
    if (!doc) return;
    redrawComposite(doc);
    const pixel = doc.compositeCtx.getImageData(x, y, 1, 1).data;
    if (pixel[3] < 8) return;
    get().useColor(rgbaToHex(pixel[0], pixel[1], pixel[2]));
  },

  endStroke(label) {
    endStrokeInternal(label);
  },

  pasteImage(image, label) {
    const doc = get().doc;
    if (!doc || image.width <= 0 || image.height <= 0) return false;
    const area = activeFrameBounds(doc);
    // Pasting always creates a full-sheet layer so the drop never overwrites
    // existing artwork. Pixels are anchored at the frame's top-left and
    // clipped to its band, so animated sheets never leak into other frames.
    const layer = createEmptyLayer(doc, uniquePasteLayerName(doc));
    const rect = blitImageOver(layer.image, image, 0, area.y, area);
    if (!rect) return false; // empty / fully transparent: no layer, no history
    markLayerPixels(layer, rect);
    const index = doc.layers.findIndex((item) => item.id === doc.activeLayerId);
    const insertAt = index >= 0 ? index + 1 : doc.layers.length;
    const previousActive = doc.activeLayerId;
    doc.layers.splice(insertAt, 0, layer);
    doc.activeLayerId = layer.id;
    set({ selectedLayerIds: [layer.id] });
    invalidateComposite(doc);
    // The new layer and its pixels are a single history entry (same pattern
    // as duplicateLayer / deleteLayer), so one undo removes both.
    pushCommand(
      label?.trim() ? label.trim() : '粘贴贴图',
      layer.image.data.byteLength,
      () => {
        const at = doc.layers.findIndex((item) => item.id === layer.id);
        if (at >= 0) doc.layers.splice(at, 1);
        doc.activeLayerId = previousActive;
        ensureActiveLayer(doc);
        invalidateComposite(doc);
      },
      () => {
        if (!doc.layers.some((item) => item.id === layer.id)) {
          doc.layers.splice(Math.min(insertAt, doc.layers.length), 0, layer);
        }
        doc.activeLayerId = layer.id;
        invalidateComposite(doc);
      },
    );
    bumpCanvas();
    return true;
  },

  addLayer() {
    const doc = get().doc;
    if (!doc) return;
    const index = doc.layers.findIndex((layer) => layer.id === doc.activeLayerId);
    const insertAt = index >= 0 ? index + 1 : doc.layers.length;
    const layer = createEmptyLayer(doc, `图层 ${doc.layers.length + 1}`);
    const previousActive = doc.activeLayerId;
    doc.layers.splice(insertAt, 0, layer);
    doc.activeLayerId = layer.id;
    set({ selectedLayerIds: [layer.id] });
    invalidateComposite(doc);
    pushCommand(
      '新建图层',
      layer.image.data.byteLength,
      () => {
        const at = doc.layers.findIndex((item) => item.id === layer.id);
        if (at >= 0) doc.layers.splice(at, 1);
        doc.activeLayerId = previousActive;
        ensureActiveLayer(doc);
        invalidateComposite(doc);
      },
      () => {
        if (!doc.layers.some((item) => item.id === layer.id)) {
          doc.layers.splice(Math.min(insertAt, doc.layers.length), 0, layer);
        }
        doc.activeLayerId = layer.id;
        invalidateComposite(doc);
      },
    );
  },

  duplicateLayer() {
    const doc = get().doc;
    if (!doc) return;
    const source = activeLayer(doc);
    if (!source) return;
    const index = doc.layers.indexOf(source);
    const layer = createLayer(`${source.name} 副本`, {
      width: source.image.width,
      height: source.image.height,
      data: new Uint8ClampedArray(source.image.data),
    });
    layer.opacity = source.opacity;
    layer.blend = source.blend;
    layer.visible = source.visible;
    const insertAt = index + 1;
    const previousActive = doc.activeLayerId;
    doc.layers.splice(insertAt, 0, layer);
    doc.activeLayerId = layer.id;
    set({ selectedLayerIds: [layer.id] });
    invalidateComposite(doc);
    pushCommand(
      '复制图层',
      layer.image.data.byteLength,
      () => {
        const at = doc.layers.findIndex((item) => item.id === layer.id);
        if (at >= 0) doc.layers.splice(at, 1);
        doc.activeLayerId = previousActive;
        invalidateComposite(doc);
      },
      () => {
        if (!doc.layers.some((item) => item.id === layer.id)) {
          doc.layers.splice(Math.min(insertAt, doc.layers.length), 0, layer);
        }
        doc.activeLayerId = layer.id;
        invalidateComposite(doc);
      },
    );
  },

  deleteLayer() {
    const doc = get().doc;
    if (!doc) return;
    if (doc.layers.length <= 1) {
      note('至少保留一个图层');
      return;
    }
    const index = doc.layers.findIndex((layer) => layer.id === doc.activeLayerId);
    if (index < 0) return;
    const layer = doc.layers[index];
    const nextActive =
      doc.layers[index + 1]?.id ?? doc.layers[index - 1]?.id ?? doc.layers[0]?.id ?? '';
    doc.layers.splice(index, 1);
    doc.activeLayerId = nextActive;
    ensureActiveLayer(doc);
    set({ selectedLayerIds: [doc.activeLayerId] });
    invalidateComposite(doc);
    pushCommand(
      '删除图层',
      layer.image.data.byteLength,
      () => {
        if (!doc.layers.some((item) => item.id === layer.id)) {
          doc.layers.splice(Math.min(index, doc.layers.length), 0, layer);
        }
        doc.activeLayerId = layer.id;
        invalidateComposite(doc);
      },
      () => {
        const at = doc.layers.findIndex((item) => item.id === layer.id);
        if (at >= 0) doc.layers.splice(at, 1);
        doc.activeLayerId = nextActive;
        ensureActiveLayer(doc);
        invalidateComposite(doc);
      },
    );
  },

  renameLayer(id, name) {
    const doc = get().doc;
    if (!doc) return;
    const layer = doc.layers.find((item) => item.id === id);
    const trimmed = name.trim();
    if (!layer || !trimmed || trimmed === layer.name) return;
    const before = layer.name;
    layer.name = trimmed;
    pushCommand('重命名图层', 0, () => {
      const target = doc.layers.find((item) => item.id === id);
      if (target) target.name = before;
    }, () => {
      const target = doc.layers.find((item) => item.id === id);
      if (target) target.name = trimmed;
    });
  },

  moveLayer(id, direction) {
    const doc = get().doc;
    if (!doc) return;
    const index = doc.layers.findIndex((layer) => layer.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= doc.layers.length) return;
    const layer = doc.layers[index];
    doc.layers.splice(index, 1);
    doc.layers.splice(target, 0, layer);
    doc.activeLayerId = id;
    invalidateComposite(doc);
    pushCommand(
      direction > 0 ? '上移图层' : '下移图层',
      0,
      () => {
        const at = doc.layers.findIndex((item) => item.id === id);
        if (at < 0) return;
        const [item] = doc.layers.splice(at, 1);
        doc.layers.splice(index, 0, item);
        invalidateComposite(doc);
      },
      () => {
        const at = doc.layers.findIndex((item) => item.id === id);
        if (at < 0) return;
        const [item] = doc.layers.splice(at, 1);
        doc.layers.splice(target, 0, item);
        invalidateComposite(doc);
      },
    );
  },

  setLayerVisible(id, visible) {
    const doc = get().doc;
    const layer = doc?.layers.find((item) => item.id === id);
    if (!doc || !layer || layer.visible === visible) return;
    const before = layer.visible;
    layer.visible = visible;
    invalidateComposite(doc);
    pushCommand(
      '图层可见性',
      0,
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.visible = before;
        invalidateComposite(doc);
      },
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.visible = visible;
        invalidateComposite(doc);
      },
    );
  },

  previewLayerOpacity(id, opacity) {
    const doc = get().doc;
    const layer = doc?.layers.find((item) => item.id === id);
    if (!doc || !layer) return;
    const next = Math.max(0, Math.min(1, opacity));
    if (Math.abs(layer.opacity - next) < 0.001) return;
    layer.opacity = next;
    invalidateComposite(doc);
    touch();
  },

  commitLayerOpacity(id, before) {
    const doc = get().doc;
    const layer = doc?.layers.find((item) => item.id === id);
    if (!doc || !layer) return;
    const after = layer.opacity;
    if (Math.abs(before - after) < 0.001) return;
    pushCommand(
      '图层不透明度',
      0,
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.opacity = before;
        invalidateComposite(doc);
      },
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.opacity = after;
        invalidateComposite(doc);
      },
    );
  },

  setLayerOpacity(id, opacity) {
    const doc = get().doc;
    const layer = doc?.layers.find((item) => item.id === id);
    if (!doc || !layer) return;
    const next = Math.max(0, Math.min(1, opacity));
    if (Math.abs(layer.opacity - next) < 0.001) return;
    const before = layer.opacity;
    layer.opacity = next;
    invalidateComposite(doc);
    pushCommand(
      '图层不透明度',
      0,
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.opacity = before;
        invalidateComposite(doc);
      },
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.opacity = next;
        invalidateComposite(doc);
      },
    );
  },

  setLayerBlend(id, blend) {
    const doc = get().doc;
    const layer = doc?.layers.find((item) => item.id === id);
    if (!doc || !layer || layer.blend === blend) return;
    const before = layer.blend;
    layer.blend = blend;
    invalidateComposite(doc);
    pushCommand(
      '图层混合模式',
      0,
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.blend = before;
        invalidateComposite(doc);
      },
      () => {
        const target = doc.layers.find((item) => item.id === id);
        if (target) target.blend = blend;
        invalidateComposite(doc);
      },
    );
  },

  selectLayer(id, modifiers) {
    const doc = get().doc;
    if (!doc || !doc.layers.some((layer) => layer.id === id)) return;
    if (modifiers?.shift) {
      const from = doc.layers.findIndex((layer) => layer.id === doc.activeLayerId);
      const to = doc.layers.findIndex((layer) => layer.id === id);
      if (from >= 0 && to >= 0) {
        const start = Math.min(from, to);
        const end = Math.max(from, to);
        const selectedLayerIds = doc.layers.slice(start, end + 1).map((layer) => layer.id);
        doc.activeLayerId = id;
        set((prev) => ({
          revision: prev.revision + 1,
          selectedLayerIds,
        }));
        return;
      }
    }
    if (modifiers?.ctrl) {
      const current = reconcileSelection(doc, get().selectedLayerIds);
      if (current.includes(id)) {
        // The primary layer stays selected so single-layer controls keep a target.
        if (current.length <= 1) return;
        const selectedLayerIds = current.filter((item) => item !== id);
        if (doc.activeLayerId === id) {
          doc.activeLayerId = selectedLayerIds[selectedLayerIds.length - 1];
        }
        set((prev) => ({ revision: prev.revision + 1, selectedLayerIds }));
        return;
      }
      doc.activeLayerId = id;
      set((prev) => ({
        revision: prev.revision + 1,
        selectedLayerIds: [...current, id],
      }));
      return;
    }
    doc.activeLayerId = id;
    set((prev) => ({
      revision: prev.revision + 1,
      selectedLayerIds: [id],
    }));
  },

  resizeCanvas(targetWidth, targetFrameHeight) {
    const doc = get().doc;
    if (!doc) return;
    const size = Math.max(1, Math.round(targetWidth));
    const factor = size / doc.width;
    const nextFrameHeight = Math.max(1, Math.round(targetFrameHeight ?? doc.frameHeight * factor));
    const nextHeight = doc.animation ? frameCountOf(doc.height, doc.frameHeight) * nextFrameHeight : nextFrameHeight;
    if (!Number.isSafeInteger(size) || !Number.isSafeInteger(nextHeight) ||
        (size === doc.width && nextHeight === doc.height && nextFrameHeight === doc.frameHeight)) return;
    const before = captureDoc(doc);
    const resized = doc.layers.map((layer) => nearestResample(layer.image, size, nextHeight));
    doc.layers.forEach((layer, index) => replaceLayerImage(layer, resized[index]));
    setDocumentSize(doc, size, nextHeight, nextFrameHeight);
    // The mask is document-sized; a resize invalidates it.
    get().clearSelection();
    if (doc.animation) {
      const count = frameCountOf(doc.height, doc.frameHeight);
      const sequence = normalizeSequence(
        doc.animation.order,
        doc.animation.times,
        count,
        doc.animation.frametime,
      );
      doc.animation = { ...doc.animation, order: sequence.order, times: sequence.times,
        frameWidth: undefined, frameHeight: nextFrameHeight === size ? undefined : nextFrameHeight };
    }
    const after = captureDoc(doc);
    pushStructural(`缩放到 ${size}×${nextFrameHeight}px`, before, after);
    useUiStore.getState().notify('success', '画布已重采样', `最近邻 · ${size}×${nextHeight}`);
  },

  editFrames(label, edit) {
    const doc = get().doc;
    if (!doc) return;
    const before = captureDoc(doc);
    const after = edit(before);
    restoreDoc(doc, after);
    set({ selection: null, selectedLayerIds: [doc.activeLayerId] });
    pushStructural(label, before, after);
    if (before.width !== after.width || before.frameHeight !== after.frameHeight) get().requestFit();
  },

  addFrame() {
    const doc = get().doc;
    const animation = doc?.animation;
    if (!doc || !animation) return;
    if (docFrameCount(doc) >= 1024) {
      note('帧数超出上限');
      return;
    }
    const before = captureDoc(doc);
    const frameHeight = doc.frameHeight;
    const bandY = doc.frameIndex * frameHeight;
    for (const layer of doc.layers) {
      replaceLayerImage(layer, insertBand(layer.image, bandY, frameHeight));
    }
    setDocumentSize(doc, doc.width, doc.height + frameHeight, frameHeight);
    const sequence = insertFrameSequence(
      animation.order,
      animation.times,
      doc.frameIndex,
      animation.frametime,
    );
    doc.animation = { ...animation, order: sequence.order, times: sequence.times };
    doc.frameIndex = Math.min(sequence.newIndex, docFrameCount(doc) - 1);
    invalidateComposite(doc);
    const after = captureDoc(doc);
    pushStructural('新增动画帧', before, after);
    get().clearSelection();
  },

  deleteFrame() {
    const doc = get().doc;
    const animation = doc?.animation;
    if (!doc || !animation) return;
    const count = docFrameCount(doc);
    if (count <= 1) {
      note('至少保留一帧');
      return;
    }
    const before = captureDoc(doc);
    const frameHeight = doc.frameHeight;
    const removed = doc.frameIndex;
    for (const layer of doc.layers) {
      replaceLayerImage(layer, removeBand(layer.image, removed * frameHeight, frameHeight));
    }
    setDocumentSize(doc, doc.width, doc.height - frameHeight, frameHeight);
    const sequence = deleteFrameSequence(
      animation.order,
      animation.times,
      count - 1,
      removed,
      animation.frametime,
    );
    doc.animation = { ...animation, order: sequence.order, times: sequence.times };
    doc.frameIndex = Math.min(removed, docFrameCount(doc) - 1);
    invalidateComposite(doc);
    const after = captureDoc(doc);
    pushStructural('删除动画帧', before, after);
    get().clearSelection();
  },

  selectFrame(index) {
    const doc = get().doc;
    if (!doc || !doc.animation) return;
    const count = docFrameCount(doc);
    const next = Math.max(0, Math.min(count - 1, Math.round(index)));
    if (next === doc.frameIndex && !doc.animation.playing) return;
    doc.frameIndex = next;
    if (doc.animation.playing) doc.animation = { ...doc.animation, playing: false };
    set((prev) => ({ revision: prev.revision + 1, canvasTick: prev.canvasTick + 1 }));
    // The selection mask lives in sheet coordinates; switching frames would
    // leave it over a different band, so start clean.
    get().clearSelection();
  },

  stepFrame(delta) {
    get().selectFrame((get().doc?.frameIndex ?? 0) + delta);
  },

  togglePlayback() {
    const doc = get().doc;
    if (!doc?.animation) return;
    doc.animation = { ...doc.animation, playing: !doc.animation.playing };
    set((prev) => ({ revision: prev.revision + 1, canvasTick: prev.canvasTick + 1 }));
  },

  advancePlaybackFrame(physical) {
    const doc = get().doc;
    if (!doc?.animation?.playing) return;
    const index = Math.max(0, Math.min(docFrameCount(doc) - 1, physical));
    if (index === doc.frameIndex) return;
    doc.frameIndex = index;
    bumpCanvas();
  },

  setFrametime(ticks) {
    const doc = get().doc;
    const animation = doc?.animation;
    if (!doc || !animation) return;
    const value = Math.max(1, Math.min(200, Math.round(ticks || 1)));
    const uniform = animation.times.every((time) => time === animation.frametime);
    doc.animation = {
      ...animation,
      frametime: value,
      times: uniform ? animation.times.map(() => value) : animation.times,
    };
    touch();
  },

  setFrameDuration(physicalFrame, ticks) {
    const doc = get().doc;
    const animation = doc?.animation;
    if (!doc || !animation) return;
    const value = Math.max(1, Math.min(200, Math.round(ticks || 1)));
    doc.animation = {
      ...animation,
      times: setFrameDurationInSequence(animation.order, animation.times, physicalFrame, value),
    };
    touch();
  },

  setInterpolate(value) {
    const doc = get().doc;
    if (!doc?.animation) return;
    doc.animation = { ...doc.animation, interpolate: value };
    touch();
  },

  resetFrameOrder() {
    const doc = get().doc;
    if (!doc?.animation) return;
    const count = docFrameCount(doc);
    const sequence = normalizeSequence(
      sequentialOrder(count),
      [],
      count,
      doc.animation.frametime,
    );
    doc.animation = { ...doc.animation, order: sequence.order, times: sequence.times };
    touch();
  },

  createAnimation() {
    const doc = get().doc;
    if (!doc) return;
    if (doc.animation) {
      useUiStore.getState().notify('info', '当前贴图已有动画');
      return;
    }
    const before = captureDoc(doc);
    const layout = computeFrameLayout(doc.width, doc.height);
    const frameHeight = layout.frameHeight;
    if (layout.frameCount === 1) {
      for (const layer of doc.layers) {
        replaceLayerImage(layer, insertBand(layer.image, 0, frameHeight));
      }
      setDocumentSize(doc, doc.width, doc.height + frameHeight, frameHeight);
    }
    doc.frameHeight = frameHeight;
    const count = frameCountOf(doc.height, frameHeight);
    doc.animation = {
      ...defaultEditorAnimation(count),
      frameHeight: frameHeight !== doc.width ? frameHeight : undefined,
    };
    doc.frameIndex = 0;
    invalidateComposite(doc);
    const after = captureDoc(doc);
    pushStructural('创建动画', before, after);
    get().clearSelection();
    useUiStore
      .getState()
      .notify('success', '已创建动画', count + ' 帧，保存时同步更新' +
        (useProjectStore.getState().info?.workMode === 'bedrock' ? '基岩版 flipbook' : ' .mcmeta'));
  },

  applyAnimationMeta(text) {
    const doc = get().doc;
    if (!doc) return { ok: false, error: '当前没有打开贴图' };
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      return { ok: false, error: `JSON 解析失败：${(err as Error).message}` };
    }
    const parsed = animationFromMcmetaSafe(raw, doc.width, doc.height);
    if (!parsed) return { ok: false, error: 'JSON 中缺少 animation 字段' };
    if (parsed.frameHeight <= 0 || doc.height % parsed.frameHeight !== 0) {
      return { ok: false, error: `帧高度 ${parsed.frameHeight} 无法整除贴图高度 ${doc.height}` };
    }
    doc.frameHeight = parsed.frameHeight;
    doc.animation = { ...parsed.animation, playing: false };
    doc.frameIndex = Math.min(doc.frameIndex, docFrameCount(doc) - 1);
    useTextureEditorStore.setState((prev) => ({
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
    }));
    get().clearSelection();
    return { ok: true };
  },

  setCompareEnabled(value) {
    set({ compareEnabled: value, manualViewport: false });
    persistCompareEntry({ enabled: value });
  },

  setCompareMode(mode) {
    set({ compareMode: mode, manualViewport: false });
    persistCompareEntry({ mode });
  },

  setCompareScale(value) {
    const next = normalizeCompareScale(value);
    set({ compareScale: next, manualViewport: false });
    persistCompareEntry({ scale: next });
  },

  setCompareOpacity(value) {
    const next = Math.max(0.05, Math.min(1, Math.round(value * 100) / 100));
    set({ compareOpacity: next });
    persistCompareEntry({ opacity: next });
  },

  setBlinkMs(value) {
    const next = Math.max(80, Math.min(2000, Math.round(value)));
    set({ blinkMs: next });
    persistCompareEntry({ blinkMs: next });
  },

  setReference(image) {
    set({ reference: image });
  },

  setReferenceState(state) {
    set({ referenceState: state });
  },

  setPalette(palette) {
    const normalized = normalizePalette(palette);
    set({ palette: normalized });
    persistSettings({ palette: normalized });
  },

  addPaletteColor(hex) {
    const palette = addPaletteEntry(get().palette, hex);
    set({ palette });
    persistSettings({ palette });
  },

  removePaletteColor(hex) {
    const palette = removePaletteEntry(get().palette, hex);
    set({ palette });
    persistSettings({ palette });
  },

  extractPalette() {
    const doc = get().doc;
    const project = useProjectStore.getState();
    if (!doc || !project.info || project.activeSource !== 'project' || project.activePath !== doc.path) return;
    redrawComposite(doc);
    const image: RgbaImage = {
      width: doc.width,
      height: doc.height,
      data: doc.compositeCtx.getImageData(0, 0, doc.width, doc.height).data,
    };
    const colors = extractPaletteFromImage(image, 32);
    const key = JSON.stringify([project.info.filePath, doc.path]);
    const extractedPalettes = new Map(get().extractedPalettes);
    extractedPalettes.delete(key);
    extractedPalettes.set(key, colors);
    if (extractedPalettes.size > 128) extractedPalettes.delete(extractedPalettes.keys().next().value!);
    set({ extractedPalettes });
    if (colors.length === 0) {
      note('当前贴图没有可提取的颜色');
      return;
    }
    useUiStore.getState().notify('success', '已提取当前贴图色板', `${colors.length} 种颜色`);
  },

  importPalette(text) {
    const colors = parsePaletteText(text);
    if (colors.length === 0) {
      note('未能识别色板文本（支持每行一个 HEX 或 JSON 数组）');
      return 0;
    }
    set({ palette: colors });
    persistSettings({ palette: colors });
    useUiStore.getState().notify('success', '色板已导入', `${colors.length} 种颜色`);
    return colors.length;
  },

  exportPaletteText() {
    return serializePalette(get().palette);
  },

  clearPalette() {
    set({ palette: [] });
    persistSettings({ palette: [] });
  },

  async copyPaletteToClipboard() {
    const text = serializePalette(get().palette);
    if (!text) {
      note('色板为空');
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      useUiStore.getState().notify('success', '色板已复制到剪贴板', `${get().palette.length} 种颜色`);
      return true;
    } catch (err) {
      useUiStore
        .getState()
        .notify('error', '剪贴板写入失败', `${(err as Error).message}；可从下方文本框手动复制`);
      return false;
    }
  },

  async importPaletteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      return get().importPalette(text) > 0;
    } catch (err) {
      useUiStore
        .getState()
        .notify('error', '剪贴板读取失败', `${(err as Error).message}；可从下方文本框手动粘贴`);
      return false;
    }
  },
}));

// ---------------------------------------------------------------------------
// Small local helpers
// ---------------------------------------------------------------------------

function animationFromMcmetaSafe(
  raw: unknown,
  width: number,
  height: number,
): { animation: AnimationState; frameHeight: number } | null {
  return animationFromMcmeta(raw, width, height);
}
