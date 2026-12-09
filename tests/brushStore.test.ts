import { beforeEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_BRUSHES,
  DEFAULT_BRUSH_ID,
  parseBrushLibrary,
  serializeBrushLibrary,
} from '../src/renderer/editors/texture/core/brush';
import { useBrushStore } from '../src/renderer/editors/texture/state/brushStore';
import { useBrushEditorStore } from '../src/renderer/editors/texture/state/brushEditorStore';

function alphaOf(size: number, fill = 0): Uint8Array {
  return new Uint8Array(size * size).fill(fill);
}

beforeEach(() => {
  useBrushStore.getState().resetLibrary();
  useBrushEditorStore.getState().close();
});

describe('brush library store', () => {
  it('starts with the built-in set and the square default', () => {
    const state = useBrushStore.getState();
    expect(state.brushes.map((brush) => brush.id)).toEqual(
      BUILTIN_BRUSHES.map((brush) => brush.id),
    );
    expect(state.activeBrushId).toBe(DEFAULT_BRUSH_ID);
    expect(state.brushes.every((brush) => brush.builtin)).toBe(true);
  });

  it('adds a custom brush, selects it, and can rename / delete it', () => {
    const store = useBrushStore.getState();
    const alpha = alphaOf(4, 255);
    const added = store.addBrush(alpha, '测试画笔');
    expect(added).not.toBeNull();
    if (!added) return;
    expect(added.builtin).toBe(false);
    expect(added.size).toBe(4);
    expect(useBrushStore.getState().activeBrushId).toBe(added.id);
    expect(useBrushStore.getState().brushes).toHaveLength(BUILTIN_BRUSHES.length + 1);

    expect(store.updateBrush(added.id, { name: '改名画笔' })).toBe(true);
    expect(useBrushStore.getState().brushes.find((b) => b.id === added.id)?.name).toBe('改名画笔');
    // Built-in brushes are read-only.
    expect(store.updateBrush(DEFAULT_BRUSH_ID, { name: '不许改' })).toBe(false);
    expect(store.removeBrush(DEFAULT_BRUSH_ID)).toBe(false);

    expect(store.removeBrush(added.id)).toBe(true);
    expect(useBrushStore.getState().brushes).toHaveLength(BUILTIN_BRUSHES.length);
    expect(useBrushStore.getState().activeBrushId).toBe(DEFAULT_BRUSH_ID);
  });

  it('rejects non-square or empty pixels', () => {
    const store = useBrushStore.getState();
    expect(store.addBrush(new Uint8Array(7), '坏画笔')).toBeNull();
    expect(store.addBrush(new Uint8Array(0), '空画笔')).toBeNull();
  });

  it('exports custom brushes and re-imports them with unique names', () => {
    const store = useBrushStore.getState();
    const added = store.addBrush(alphaOf(4, 255), '导入测试');
    expect(added).not.toBeNull();
    const exported = store.exportLibrary();
    const parsed = parseBrushLibrary(exported);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.brushes.map((brush) => brush.name)).toEqual(['导入测试']);

    const result = store.importLibrary(exported);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.added).toBe(1);
    const names = useBrushStore.getState().brushes.map((brush) => brush.name);
    expect(names.filter((name) => name.startsWith('导入测试'))).toHaveLength(2);
    expect(new Set(names).size).toBe(names.length);
  });

  it('falls back to the active brush when there is no custom brush to export', () => {
    const store = useBrushStore.getState();
    const parsed = parseBrushLibrary(store.exportLibrary());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.brushes).toHaveLength(1);
    expect(parsed.brushes[0].name).toBe('方形');
  });

  it('reports readable errors for invalid import payloads', () => {
    const store = useBrushStore.getState();
    expect(store.importLibrary('{not json').ok).toBe(false);
    expect(store.importLibrary(JSON.stringify({ format: 'nope', version: 1, brushes: [] })).ok).toBe(
      false,
    );
    const bad = serializeBrushLibrary([
      { id: 'x', name: '空画笔', size: 4, alpha: new Uint8Array(16), builtin: false },
    ]);
    expect(store.importLibrary(bad).ok).toBe(false);
  });
});

describe('brush editor draft store', () => {
  it('starts blank, draws, resizes, and saves into the library', () => {
    const editor = useBrushEditorStore.getState();
    editor.openNew(16);
    let draft = useBrushEditorStore.getState().draft;
    expect(draft?.size).toBe(16);
    expect(draft?.alpha.length).toBe(256);
    expect(useBrushEditorStore.getState().save().ok).toBe(false); // empty

    editor.setPixel(1, 2, true);
    editor.paintLine({ x: 1, y: 2 }, { x: 5, y: 2 }, true);
    draft = useBrushEditorStore.getState().draft;
    expect(draft?.alpha[2 * 16 + 5]).toBe(255);
    expect(useBrushEditorStore.getState().dirty).toBe(true);

    editor.resize(8);
    draft = useBrushEditorStore.getState().draft;
    expect(draft?.size).toBe(8);
    expect(draft?.alpha.length).toBe(64);

    editor.setName('编辑器画笔');
    const result = useBrushEditorStore.getState().save();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.brush.name).toBe('编辑器画笔');
    expect(useBrushStore.getState().activeBrushId).toBe(result.brush.id);
    expect(useBrushEditorStore.getState().draft?.id).toBe(result.brush.id);
    expect(useBrushEditorStore.getState().dirty).toBe(false);
  });

  it('keeps the same library entry when saving an existing brush twice', () => {
    const editor = useBrushEditorStore.getState();
    editor.openNew(8);
    editor.setPixel(0, 0, true);
    const first = useBrushEditorStore.getState().save();
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const before = useBrushStore.getState().brushes.length;
    expect(useBrushEditorStore.getState().save().ok).toBe(true);
    expect(useBrushStore.getState().brushes).toHaveLength(before);
  });

  it('clones a built-in brush into an editable draft', () => {
    useBrushEditorStore.getState().openExisting(DEFAULT_BRUSH_ID);
    const draft = useBrushEditorStore.getState().draft;
    expect(draft?.id).toBeNull();
    expect(draft?.name).toContain('副本');
    expect(draft?.alpha).toEqual(BUILTIN_BRUSHES[0].alpha);
  });

  it('saves visible brush layers with their opacity and preserves the texture-independent draft', () => {
    const editor = useBrushEditorStore.getState();
    editor.openNew(4);
    editor.setPixel(0, 0, true);
    editor.addLayer();
    editor.setPixel(1, 0, true);
    editor.setLayerOpacity(0.5);
    editor.selectLayer(0);
    editor.toggleLayer(0);
    const result = editor.save();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.brush.alpha.slice(0, 2)]).toEqual([0, 128]);
    expect(useBrushEditorStore.getState().layers).toHaveLength(2);
    editor.resize(8);
    expect(useBrushEditorStore.getState().layers.map((layer) => layer.alpha.length)).toEqual([64, 64]);
  });

  it('fills and clears the draft mask', () => {
    const editor = useBrushEditorStore.getState();
    editor.openNew(4);
    editor.fillAt(0, 0, true);
    expect(useBrushEditorStore.getState().draft?.alpha.every((value) => value === 255)).toBe(true);
    editor.fillAt(0, 0, false);
    expect(useBrushEditorStore.getState().draft?.alpha.some((value) => value === 255)).toBe(false);
    editor.setPixel(1, 1, true);
    editor.clearMask();
    expect(useBrushEditorStore.getState().draft?.alpha.every((value) => value === 0)).toBe(true);
  });
});
