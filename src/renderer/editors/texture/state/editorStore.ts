import { create } from 'zustand';
import type { ProjectSettings, TextureCompareSettings } from '@shared/types';
import type { BlendMode, BrushSize, RgbaImage, SymmetryMode } from '../core/types';
import {
  BRUSH_SIZE_PRESETS,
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
  shiftBandInto,
  shiftPixelsInto,
  writeRegion,
} from '../core/pixels';
import { normalizeCompareScale } from '../core/compare';
import type { Rect } from '../core/types';
import { HistoryStack, type HistoryStateSnapshot } from '../core/history';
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
import { useUiStore } from '../../../store/uiStore';

export type CompareMode = 'side-by-side' | 'overlay' | 'blink';
export type LoadState = 'idle' | 'loading' | 'ready' | 'error';
export type ReferenceState = 'idle' | 'loading' | 'ready' | 'unavailable';
export type EditorTool =
  | 'pencil'
  | 'eraser'
  | 'fill'
  | 'picker'
  | 'line'
  | 'rect'
  | 'ellipse'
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

  brushSize: BrushSize;
  color: string;
  symmetry: SymmetryMode;
  grid: boolean;
  /** 3×3 tiled preview; the centre tile is the editable canvas. */
  tilePreview: boolean;
  zoom: number;
  pan: { x: number; y: number };
  fitRequest: number;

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

  resizeCanvas(targetSize: number): void;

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
  comparePendingPath = null;
  comparePendingPatch = {};
  const info = useProjectStore.getState().info;
  if (!info) return;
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
  if (comparePendingPath && comparePendingPath !== doc.path) flushCompareSettings();
  comparePendingPath = doc.path;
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

function endStrokeInternal(label: string): void {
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
  if (patches.length === 0) return;
  const apply = (which: 'before' | 'after'): void => {
    for (const patch of patches) {
      const layer = doc.layers.find((item) => item.id === patch.layerId);
      if (!layer) continue;
      writeRegion(layer.image, patch.rect, which === 'before' ? patch.before : patch.after);
      markLayerPixels(layer, patch.rect);
      markCompositeRect(doc, patch.rect);
    }
    doc.dirty = true;
  };
  const bytes = patches.reduce(
    (sum, patch) => sum + patch.before.byteLength + patch.after.byteLength,
    0,
  );
  history.push({
    label,
    bytes,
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

  brushSize: 1,
  color: '#6cc07d',
  symmetry: 'off',
  grid: false,
  tilePreview: false,
  zoom: 1,
  pan: { x: 0, y: 0 },
  fitRequest: 0,

  compareEnabled: false,
  compareMode: 'side-by-side',
  compareScale: 1,
  compareOpacity: 0.5,
  blinkMs: 500,
  reference: null,
  referenceState: 'idle',

  palette: [],
  recent: [],

  adoptDocument(doc) {
    flushCompareSettings();
    history.clear();
    strokeCapture = null;
    const settings = useProjectStore.getState().info?.config.settings;
    const compareEntry = doc.path ? settings?.compareByPath?.[doc.path] : undefined;
    set((prev) => ({
      doc,
      loadState: 'ready',
      error: null,
      revision: prev.revision + 1,
      canvasTick: prev.canvasTick + 1,
      historyInfo: historyInfo(),
      selectedLayerIds: [doc.activeLayerId],
      grid: settings?.grid ?? prev.grid,
      brushSize: normalizeBrushSize(settings?.brushSize ?? prev.brushSize),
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
      palette: settings?.palette ?? prev.palette,
      recent: settings?.recentColors ?? prev.recent,
      zoom: 1,
      pan: { x: 0, y: 0 },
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
    const presets: number[] = [...BRUSH_SIZE_PRESETS];
    const current = get().brushSize;
    const index = presets.indexOf(current);
    const next =
      index >= 0
        ? presets[(index + direction + presets.length) % presets.length]
        : current + direction;
    get().setBrushSize(next);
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
    set({ tilePreview: value, fitRequest: useTextureEditorStore.getState().fitRequest + 1 });
  },

  setZoom(zoom) {
    const clamped = Math.max(0.25, Math.min(64, Number.isFinite(zoom) ? zoom : 1));
    set({ zoom: clamped });
  },

  setPan(pan) {
    set({ pan });
  },

  requestFit() {
    set((prev) => ({ fitRequest: prev.fitRequest + 1 }));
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
      area: activeFrameBounds(doc),
      size: state.brushSize,
      color: hexRgba(state.color),
      mode,
      symmetry: state.symmetry,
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
      area: activeFrameBounds(doc),
      size: state.brushSize,
      color: hexRgba(state.color),
      mode,
      symmetry: state.symmetry,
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
    set({ selectedLayerIds: ids });
    state.beginStroke(ids);
  },

  moveTo(dx, dy) {
    const doc = get().doc;
    const capture = strokeCapture;
    if (!doc || !capture) return;
    if (dx === 0 && dy === 0) return;
    const bandY = doc.animation ? doc.frameIndex * doc.frameHeight : 0;
    const bandHeight = doc.animation ? doc.frameHeight : doc.height;
    for (const [id, source] of capture) {
      const layer = doc.layers.find((item) => item.id === id);
      if (!layer) continue;
      if (doc.animation) {
        shiftBandInto(source, layer.image.data, layer.image.width, bandY, bandHeight, dx, dy);
      } else {
        shiftPixelsInto(source, layer.image.data, layer.image.width, layer.image.height, dx, dy);
      }
      markLayerPixels(layer, {
        x: 0,
        y: bandY,
        w: layer.image.width,
        h: bandHeight,
      });
    }
    markCompositeRect(doc, { x: 0, y: bandY, w: doc.width, h: bandHeight });
    doc.dirty = true;
    bumpCanvas();
  },

  moveEnd() {
    endStrokeInternal('移动图层');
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

  resizeCanvas(targetSize) {
    const doc = get().doc;
    if (!doc) return;
    const size = Math.max(1, Math.round(targetSize));
    if (size === doc.width) return;
    const before = captureDoc(doc);
    const factor = size / doc.width;
    const nextHeight = Math.max(1, Math.round(doc.height * factor));
    const nextFrameHeight = Math.max(1, Math.round(doc.frameHeight * factor));
    for (const layer of doc.layers) {
      replaceLayerImage(layer, nearestResample(layer.image, size, nextHeight));
    }
    setDocumentSize(doc, size, nextHeight, nextFrameHeight);
    if (doc.animation) {
      const count = frameCountOf(doc.height, doc.frameHeight);
      const sequence = normalizeSequence(
        doc.animation.order,
        doc.animation.times,
        count,
        doc.animation.frametime,
      );
      doc.animation = { ...doc.animation, order: sequence.order, times: sequence.times };
    }
    const after = captureDoc(doc);
    pushStructural(`缩放到 ${size}px`, before, after);
    useUiStore.getState().notify('success', '画布已重采样', `最近邻 · ${size}×${nextHeight}`);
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
    doc.height += frameHeight;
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
    doc.height -= frameHeight;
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
      doc.height += frameHeight;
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
    useUiStore
      .getState()
      .notify('success', '已创建动画', `${count} 帧；保存贴图时会同步写入 .mcmeta`);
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
    return { ok: true };
  },

  setCompareEnabled(value) {
    set({ compareEnabled: value });
    persistCompareEntry({ enabled: value });
  },

  setCompareMode(mode) {
    set({ compareMode: mode });
    persistCompareEntry({ mode });
  },

  setCompareScale(value) {
    const next = normalizeCompareScale(value);
    set({ compareScale: next });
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
    if (!doc) return;
    redrawComposite(doc);
    const image: RgbaImage = {
      width: doc.width,
      height: doc.height,
      data: doc.compositeCtx.getImageData(0, 0, doc.width, doc.height).data,
    };
    const colors = extractPaletteFromImage(image, 32);
    if (colors.length === 0) {
      note('当前贴图没有可提取的颜色');
      return;
    }
    set({ palette: colors });
    persistSettings({ palette: colors });
    useUiStore.getState().notify('success', '已提取色板', `${colors.length} 种颜色`);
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
