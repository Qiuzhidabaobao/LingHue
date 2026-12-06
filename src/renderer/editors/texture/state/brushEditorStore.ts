import { create } from 'zustand';
import { bresenham, clampRect } from '../core/pixels';
import type { Point } from '../core/types';
import {
  BRUSH_MIN_SIZE,
  DEFAULT_BRUSH_SIZE,
  createEmptyBrushAlpha,
  isBrushAlphaEmpty,
  normalizeBrushSize,
  resampleBrushAlpha,
  type BrushDefinition,
} from '../core/brush';
import { useBrushStore } from './brushStore';

/**
 * Draft state for the 画笔 workspace area. Kept outside React so switching
 * tabs (the editor unmounts) never loses an unfinished brush.
 */

export interface BrushDraft {
  /** Custom brush id when editing an existing brush, `null` for a new one. */
  id: string | null;
  name: string;
  /** Square native size; `alpha.length === size * size`. */
  size: number;
  alpha: Uint8Array;
}

export type BrushSaveResult =
  | { ok: true; brush: BrushDefinition }
  | { ok: false; error: string };

export interface BrushEditorState {
  draft: BrushDraft | null;
  /** Bumped on every pixel/size/name change so canvases can repaint. */
  revision: number;
  dirty: boolean;

  /** Starts a blank square draft (the canvas area named 画笔). */
  openNew(size?: number): void;
  /** Loads a saved brush; built-ins are cloned into a new draft. */
  openExisting(id: string): void;
  close(): void;
  setPixel(x: number, y: number, on: boolean): void;
  paintLine(from: Point, to: Point, on: boolean): void;
  /** 4-connected fill of the draft mask with `on`. */
  fillAt(x: number, y: number, on: boolean): void;
  clearMask(): void;
  resize(size: number): void;
  setName(name: string): void;
  /** Writes the draft into the library (create or update). */
  save(): BrushSaveResult;
}

let brushCounter = 0;

function nextDraftName(): string {
  brushCounter += 1;
  const taken = new Set(useBrushStore.getState().brushes.map((brush) => brush.name));
  let index = brushCounter;
  while (taken.has(`画笔 ${index}`)) index += 1;
  return `画笔 ${index}`;
}

function cloneDraft(draft: BrushDraft): BrushDraft {
  return { ...draft, alpha: new Uint8Array(draft.alpha) };
}

function validDraft(draft: BrushDraft): boolean {
  return draft.size >= BRUSH_MIN_SIZE && draft.alpha.length === draft.size * draft.size;
}

export const useBrushEditorStore = create<BrushEditorState>((set, get) => ({
  draft: null,
  revision: 0,
  dirty: false,

  openNew(size = DEFAULT_BRUSH_SIZE) {
    const edge = normalizeBrushSize(size);
    set((prev) => ({
      draft: {
        id: null,
        name: nextDraftName(),
        size: edge,
        alpha: createEmptyBrushAlpha(edge),
      },
      revision: prev.revision + 1,
      dirty: false,
    }));
  },

  openExisting(id) {
    const brush = useBrushStore.getState().brushes.find((item) => item.id === id);
    if (!brush) return;
    const copy = brush.builtin
      ? {
          id: null,
          name: `${brush.name} 副本`,
          size: brush.size,
          alpha: new Uint8Array(brush.alpha),
        }
      : {
          id: brush.id,
          name: brush.name,
          size: brush.size,
          alpha: new Uint8Array(brush.alpha),
        };
    set((prev) => ({ draft: copy, revision: prev.revision + 1, dirty: false }));
  },

  close() {
    set((prev) => ({ draft: null, revision: prev.revision + 1, dirty: false }));
  },

  setPixel(x, y, on) {
    const draft = get().draft;
    if (!draft) return;
    const px = Math.trunc(x);
    const py = Math.trunc(y);
    if (px < 0 || py < 0 || px >= draft.size || py >= draft.size) return;
    const index = py * draft.size + px;
    const value = on ? 255 : 0;
    if (draft.alpha[index] === value) return;
    draft.alpha[index] = value;
    set((prev) => ({ revision: prev.revision + 1, dirty: true }));
  },

  paintLine(from, to, on) {
    for (const point of bresenham(from.x, from.y, to.x, to.y)) {
      get().setPixel(point.x, point.y, on);
    }
  },

  fillAt(x, y, on) {
    const draft = get().draft;
    if (!draft) return;
    const { size, alpha } = draft;
    const sx = Math.trunc(x);
    const sy = Math.trunc(y);
    if (sx < 0 || sy < 0 || sx >= size || sy >= size) return;
    const target = alpha[sy * size + sx];
    const replacement = on ? 255 : 0;
    if (target === replacement) return;
    const stack: number[] = [sy * size + sx];
    const visited = new Uint8Array(size * size);
    visited[sy * size + sx] = 1;
    while (stack.length > 0) {
      const index = stack.pop()!;
      if (alpha[index] !== target) continue;
      alpha[index] = replacement;
      const px = index % size;
      const py = (index - px) / size;
      const neighbours: Array<[number, number]> = [
        [px - 1, py],
        [px + 1, py],
        [px, py - 1],
        [px, py + 1],
      ];
      for (const [nx, ny] of neighbours) {
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const neighbour = ny * size + nx;
        if (visited[neighbour]) continue;
        visited[neighbour] = 1;
        if (alpha[neighbour] === target) stack.push(neighbour);
      }
    }
    set((prev) => ({ revision: prev.revision + 1, dirty: true }));
  },

  clearMask() {
    const draft = get().draft;
    if (!draft) return;
    draft.alpha.fill(0);
    set((prev) => ({ revision: prev.revision + 1, dirty: true }));
  },

  resize(size) {
    const draft = get().draft;
    if (!draft) return;
    const edge = normalizeBrushSize(size);
    if (edge === draft.size) return;
    const alpha = resampleBrushAlpha(draft.alpha, draft.size, edge);
    draft.size = edge;
    draft.alpha = alpha;
    set((prev) => ({ revision: prev.revision + 1, dirty: true }));
  },

  setName(name) {
    const draft = get().draft;
    if (!draft) return;
    draft.name = name;
    set((prev) => ({ revision: prev.revision + 1, dirty: true }));
  },

  save() {
    const draft = get().draft;
    if (!draft || !validDraft(draft)) return { ok: false, error: '画笔数据无效' };
    if (isBrushAlphaEmpty(draft.alpha)) return { ok: false, error: '画笔是空的，请先画一点内容' };
    const name = draft.name.trim() || '未命名画笔';
    const store = useBrushStore.getState();
    if (draft.id) {
      const updated = store.updateBrush(draft.id, {
        name,
        alpha: new Uint8Array(draft.alpha),
      });
      if (!updated) return { ok: false, error: '无法更新画笔' };
      store.setActiveBrush(draft.id);
      const brush = useBrushStore.getState().brushes.find((item) => item.id === draft.id);
      if (!brush) return { ok: false, error: '无法更新画笔' };
      set((prev) =>
        prev.draft
          ? {
              draft: { ...prev.draft, name: brush.name },
              revision: prev.revision + 1,
              dirty: false,
            }
          : { revision: prev.revision + 1 },
      );
      return { ok: true, brush };
    }
    const brush = store.addBrush(new Uint8Array(draft.alpha), name);
    if (!brush) return { ok: false, error: '无法创建画笔' };
    // The saved brush becomes the active one and its draft now edits that id.
    set({ draft: { ...cloneDraft(draft), id: brush.id, name: brush.name }, dirty: false });
    set((prev) => ({ revision: prev.revision + 1 }));
    return { ok: true, brush };
  },
}));

/** Square draft mask helpers used by the on-screen preview. */
export function draftCell(draft: BrushDraft | null, x: number, y: number): boolean {
  if (!draft) return false;
  const rect = clampRect({ x, y, w: 1, h: 1 }, draft.size, draft.size);
  if (!rect) return false;
  return draft.alpha[y * draft.size + x] > 0;
}
