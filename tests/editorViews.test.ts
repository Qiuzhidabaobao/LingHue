import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorViews, modelSelection, textureSelection } from '@renderer/editors/editorViews';
import { encodeSource, fingerprint } from '@renderer/editors/texture/core/sources';
import { importFrames } from '@renderer/editors/texture/core/frameTools';
import { createImage } from '@renderer/editors/texture/core/pixels';

const png = 'assets/pack/textures/block/tile.png';
const modelPath = 'assets/pack/models/block/tile.json';
const a = 'E:/one', b = 'E:/two';

describe('editor view cache', () => {
  it('round-trips preferences and cameras separately by project, bounds the cache and coalesces writes', () => {
    let raw = '';
    const storage = { getItem: () => raw, setItem: vi.fn((_key, value) => { raw = value; }) };
    const views = new EditorViews(() => storage, 3);
    views.set(a, 'evicted', { snap: false });
    views.set(a, '', { snap: false, modelTool: 'resize' });
    views.set(a, modelPath, { camera: { position: [2, 1, 2], target: [1, 0, 1] } });
    views.set(a, modelPath, { model: { count: 1, element: 0, faces: ['up'], hidden: [], selected: [0] } });
    views.set(b, modelPath, { camera: { position: [0, 0, 0], target: [0, 0, 0] } });
    expect(storage.setItem).not.toHaveBeenCalled();
    views.flush();
    views.flush();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const restart = new EditorViews(() => storage);
    expect(restart.get(a, '')).toEqual({ snap: false, modelTool: 'resize' });
    expect(restart.get(a, 'evicted')).toEqual({});
    expect(restart.get(a, modelPath).camera?.position).toEqual([2, 1, 2]);
    expect(restart.get(a, modelPath).model?.faces).toEqual(['up']);
    expect(restart.get(b, modelPath)).toEqual({});
  });

  it('ignores invalid storage and keeps working when storage is disabled', () => {
    const views = new EditorViews(() => ({ getItem: () => '{', setItem: () => { throw Error('disabled'); } }));
    expect(views.get('demo')).toEqual({});
    views.set('demo', '', { snap: false });
    expect(() => views.flush()).not.toThrow();
    expect(views.get('demo').snap).toBe(false);
  });

  it('drops stale layer and element indices and rejects a viewport for a differently sized file', () => {
    const view = { width: 2, height: 6, frameHeight: 2, frame: 8, active: 'c', layers: ['b', 'c'] };
    const doc = { width: 2, height: 6, frameHeight: 2, activeLayerId: 'a', layers: [{ id: 'a' }, { id: 'b' }] };
    expect(textureSelection(view, doc)).toMatchObject({ active: 'a', layers: ['b', 'a'], frame: 2 });
    expect(textureSelection(view, { ...doc, width: 3 })).toBeUndefined();
    const state = { count: 3, element: 1, faces: ['up'], hidden: [2, 3, -1], selected: [1, 1, 0, 5] };
    expect(modelSelection(state, 3)).toMatchObject({ element: 1, hiddenElements: [2], selectedElements: [1, 0] });
    expect(modelSelection(state, 2)).toMatchObject({ element: 0, hiddenElements: [], selectedElements: [] });
  });
});

// Import the DOM-dependent graph at runtime, like modelDragDropUndo.test.ts.
describe('real editor stores with a simulated preload bridge', () => {
  let loadSave: any, editor: any, ui: any, project: any, session: any, workspace: any;
  const bytes = new Uint8Array([1, 2, 3]);
  const image = (width: number, height: number) => createImage(width, height);
  const frames = importFrames([image(2,2), image(2,2), image(2,2)], [1, 1, 1], 'base');
  frames.layers.push({ ...frames.layers[0], id: 'overlay' });
  const layers = encodeSource(frames, { png: fingerprint(bytes), meta: null });
  const files = new Map([[png, bytes]]);
  const reads: string[] = [];
  let gate: Promise<void> | undefined;
  const confirm = vi.fn(() => false);
  const drafts = new Map<string, Uint8Array>();
  const open = (root: string, path: string) => project.setState({
    info: { filePath: root, workMode: 'java', files: [...files.keys()].map(path => ({ path })), config: { settings: {} } },
    activePath: path, activeSource: 'project',
  });
  beforeAll(async () => {
    const element = { from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: '#a' }, north: { texture: '#a' } } };
    files.set(modelPath, new TextEncoder().encode(JSON.stringify({ elements: [element, element] })));
    vi.stubGlobal('window', { api: { project: {
      updateConfig: async () => ({}),
      readFile: async (path: string) => {
        reads.push(path);
        if (!files.has(path)) throw Error('ENOENT');
        const data = files.get(path);
        if (path === png && gate) await gate;
        return data;
      },
      textureSource: async (root: string, _path: string, kind: string, data?: Uint8Array | null) => {
        if (kind === 'saved') return root === a ? layers : null;
        if (data === null) drafts.delete(root);
        else if (data) drafts.set(root, data);
        return drafts.get(root) ?? null;
      },
    } }, confirm });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 6, close() {} }));
    vi.stubGlobal('document', { createElement: () => ({
      width: 2, height: 6, getContext: () => ({ drawImage() {}, createImageData: image,
        getImageData: (_x: number, _y: number, w: number, h: number) => image(w, h), putImageData() {} }),
    }) });
    loadSave = await import('@renderer/editors/texture/state/loadSave' as string);
    editor = (await import('@renderer/editors/texture/state/editorStore' as string)).useTextureEditorStore;
    project = (await import('@renderer/store/projectStore' as string)).useProjectStore;
    ui = (await import('@renderer/store/uiStore' as string)).useUiStore;
    session = (await import('@renderer/editors/model/session' as string)).useModelSession;
    workspace = (await import('@renderer/editors/model/state/workspaceStore' as string)).useModelWorkspaceStore;
  });
  afterAll(() => {
    session?.getState().reset();
    vi.unstubAllGlobals();
  });

  it('coalesces duplicate opens and restores layer selection, frame, manual viewport and paint settings', async () => {
    open(a, png);
    await Promise.all([loadSave.loadTexture(png), loadSave.loadTexture(png)]);
    expect(reads.filter(path => path === png)).toHaveLength(1);
    const state = editor.getState();
    expect(state.loadState).toBe('ready');
    state.selectLayer('overlay', { ctrl: true });
    state.selectFrame(2);
    state.setZoom(12);
    state.setPan({ x: 7, y: -8 });
    state.setColor('#334455');
    ui.getState().setActiveTool('eraser');
    await loadSave.loadTexture(png);
    expect(editor.getState().doc).toBe(state.doc);
    open(b, png);
    await loadSave.loadTexture(png);
    expect(editor.getState().doc.frameIndex).toBe(0);
    expect(editor.getState().manualViewport).toBe(false);
    expect(ui.getState().activeTool).toBe('pencil');
    open(a, png);
    await loadSave.loadTexture(png);
    expect(editor.getState()).toMatchObject({ selectedLayerIds: ['base', 'overlay'], zoom: 12,
      pan: { x: 7, y: -8 }, manualViewport: true, color: '#334455' });
    expect(editor.getState().doc).toMatchObject({ frameIndex: 2, activeLayerId: 'overlay', dirty: false });
    expect(ui.getState().activeTool).toBe('eraser');
    editor.getState().requestFit();
    expect(editor.getState().manualViewport).toBe(false);
  });

  it('ignores a delayed PNG from another project and handles a file change during initial decode', async () => {
    let release!: () => void;
    gate = new Promise<void>(done => { release = done; });
    const before = reads.length;
    open(b, png);
    const delayed = loadSave.loadTexture(png);
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(before));
    gate = undefined;
    open(a, png);
    await loadSave.loadTexture(png);
    const current = editor.getState().doc;
    release();
    await delayed;
    expect(editor.getState().doc).toBe(current);
    const again = reads.length;
    gate = new Promise<void>(done => { release = done; });
    open(b, png);
    const first = loadSave.loadTexture(png);
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(again));
    const replacement = new Uint8Array([8, 9]);
    files.set(png, replacement);
    const watcher = loadSave.refreshExternalTexture(png, fingerprint(replacement), false);
    gate = undefined;
    release();
    await Promise.all([first, watcher]);
    expect(reads.slice(again).filter(path => path === png)).toHaveLength(2);
    files.set(png, bytes);
    open(a, png);
  });

  it('reloads only changed files and never silently overwrites an active draft', async () => {
    open(b, png);
    await loadSave.loadTexture(png);
    const original = editor.getState().doc;
    await loadSave.refreshExternalTexture(png, fingerprint(bytes), true);
    expect(editor.getState().doc).toBe(original);
    const changed = new Uint8Array([1, 2, 3, 4]);
    files.set(png, changed);
    await loadSave.refreshExternalTexture(png, fingerprint(changed), false);
    const updated = editor.getState().doc;
    expect(updated).not.toBe(original);
    drafts.set(b, layers);
    files.set(png, bytes);
    await loadSave.refreshExternalTexture(png, fingerprint(bytes), false);
    expect(editor.getState().doc).toBe(updated);
    editor.getState().clearDocument();
    await loadSave.loadTexture(png);
    expect(editor.getState().doc.dirty).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    const recovered = editor.getState().doc;
    drafts.delete(b);
    files.set(png, changed);
    await loadSave.refreshExternalTexture(png, fingerprint(changed), false);
    expect(editor.getState().doc).toBe(recovered);
    expect(recovered.layers).toHaveLength(2);
  });

  it('uses the trapdoor template for a missing vanilla parent and prefers a real parent when present', async () => {
    const door = 'assets/pack/models/block/trapdoor.json';
    const parent = 'assets/minecraft/models/block/template_orientable_trapdoor_bottom.json';
    files.set(door, new TextEncoder().encode(JSON.stringify({
      parent: 'minecraft:block/template_orientable_trapdoor_bottom', textures: { texture: 'pack:block/oak' },
    })));
    open(a, door);
    await session.getState().load(door);
    await vi.waitFor(() => expect(session.getState().previewElements).toHaveLength(1));
    expect(session.getState().previewElements[0]).toMatchObject({ from: [0, 0, 0], to: [16, 3, 16],
      faces: { north: { texture: '#texture' }, up: { texture: '#texture' } } });
    expect(session.getState().model.elements ?? []).toHaveLength(0);
    expect(session.getState().dirty).toBe(false);
    files.set(parent, files.get(modelPath)!);
    await session.getState().load(door, { force: true });
    await vi.waitFor(() => expect(session.getState().previewElements).toHaveLength(2));
    expect(session.getState().dirty).toBe(false);
  });

  it('separates identical model paths, element visibility and multi-face selection by project', async () => {
    open(a, modelPath);
    await session.getState().load(modelPath);
    session.getState().selectElement(1);
    session.getState().selectFace('up');
    session.getState().toggleFace('north');
    workspace.setState({ hiddenElements: [0], selectedElements: [0, 1] });
    await session.getState().load(modelPath);
    expect(reads.filter(path => path === modelPath)).toHaveLength(1);
    open(b, modelPath);
    await session.getState().load(modelPath);
    expect(session.getState().selectedElement).toBe(0);
    expect(workspace.getState().hiddenElements).toEqual([]);
    open(a, modelPath);
    await session.getState().load(modelPath);
    expect(session.getState()).toMatchObject({ selectedElement: 1, selectedFaces: ['up', 'north'], dirty: false });
    expect(workspace.getState()).toMatchObject({ hiddenElements: [0], selectedElements: [0, 1] });
  });

  it('keeps the texture return view and paired model when switching repeatedly, ignores stale requests', async () => {
    const { switchBoundModel } = await import('@renderer/editors/model/switchBoundModel' as string);
    const next = 'assets/pack/models/block/tile_open.json';
    files.set(next, files.get(modelPath)!);
    open(a, modelPath);
    await session.getState().load(modelPath);
    const first = { projectPath: a, modelPath, texturePath: png };
    const view = { ...first, zoom: 11, pan: { x: -3, y: 20 }, selection: image(2, 2) };
    ui.setState({ activeEditor: 'model', modelReturnTarget: first, textureReturnView: view });
    expect(await switchBoundModel(first, next)).toBe(true);
    expect(project.getState().activePath).toBe(next);
    expect(ui.getState().modelReturnTarget).toEqual({ ...first, modelPath: next });
    expect(ui.getState().textureReturnView).toEqual({ ...view, modelPath: next });
    await session.getState().load(next);
    expect(await switchBoundModel(first, modelPath)).toBe(false);
    const second = ui.getState().modelReturnTarget;
    expect(await switchBoundModel(second, modelPath)).toBe(true);
    expect(ui.getState().modelReturnTarget).toEqual(first);
    expect(ui.getState().textureReturnView).toEqual(view);
    project.getState().setActivePath(png);
    expect(ui.getState().textureReturnView).toEqual(view);
    await project.getState().flushUiState();
  });

  it('can cancel or confirm dropping a generated model without touching an existing file', async () => {
    const { discardTextureModel } = await import('@renderer/editors/model/switchBoundModel' as string);
    const binding = { projectPath: a, modelPath, texturePath: png };
    const draft = { path: modelPath, projectPath: a, texturePath: png, label: 'temporary' };
    open(a, modelPath);
    await session.getState().load(modelPath, { fromTexture: { draft, model: { parent: 'block/cube_all' } } });
    session.getState().mutateModel((model: { parent: string }) => { model.parent = 'block/cube'; });
    expect(session.getState().textureDraft).toBe(draft);
    ui.setState({ activeEditor: 'model', modelReturnTarget: binding });
    const original = files.get(modelPath);
    confirm.mockReturnValueOnce(false);
    expect(discardTextureModel()).toBe(false);
    expect(session.getState().dirty).toBe(true);
    expect(project.getState().activePath).toBe(modelPath);
    confirm.mockReturnValueOnce(true);
    expect(discardTextureModel()).toBe(true);
    expect(files.get(modelPath)).toBe(original);
    expect(ui.getState().modelReturnTarget).toBeNull();
    expect(ui.getState().activeEditor).toBe('texture');
    expect(project.getState().activePath).toBe(png);
    expect(session.getState().dirty).toBe(false);
    await project.getState().flushUiState();
  });

  it('allows navigation within a texture/model pair and protects a dirty draft when leaving it', async () => {
    const { canOpenTreePath } = await import('@renderer/editors/model/switchBoundModel' as string);
    open(a, modelPath);
    await session.getState().load(modelPath);
    session.setState({ dirty: true, textureDraft: { path: modelPath, projectPath: a, texturePath: png, label: 'temporary' } });
    confirm.mockClear();
    expect(canOpenTreePath(png, 'project')).toBe(true);
    expect(canOpenTreePath(modelPath, 'project')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(canOpenTreePath(png, 'reference')).toBe(false);
    expect(session.getState().dirty).toBe(true);
    confirm.mockReturnValueOnce(true);
    expect(canOpenTreePath('other.json', 'project')).toBe(true);
    expect(session.getState().dirty).toBe(false);
  });

  it('keeps custom brush ids across restarts so each project can reselect its brush', async () => {
    const prefs = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => prefs.get(key) ?? null,
      setItem: (key: string, value: string) => prefs.set(key, value),
    });
    const modulePath = '@renderer/editors/texture/state/brushStore';
    const before = (await import(modulePath as string)).useBrushStore;
    const custom = before.getState().addBrush(new Uint8Array(16).fill(255), 'Square');
    expect(custom).toBeTruthy();
    expect(before.getState().addBrush(new Uint8Array(4).fill(255), 'Invalid')).toBeNull();
    expect(before.getState().updateBrush(custom.id, { alpha: new Uint8Array(16) })).toBe(false);
    vi.resetModules();
    const after = (await import(modulePath as string)).useBrushStore;
    expect(after.getState().activeBrushId).toBe(custom.id);
    expect(after.getState().brushes.at(-1)).toMatchObject({ id: custom.id, name: custom.name });
  });
});
