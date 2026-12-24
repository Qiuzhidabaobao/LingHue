import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseModelJson, parseModelText, serializeModel, type JavaModel } from '../src/shared/model/modelFormat';
import { flattenPreviewModels, type PreviewAssetIndex } from '../src/renderer/editors/preview/previewModelChoices';
import {
  itemElements, resolveModelAsset, textureModelTarget, writableModelPath,
} from '../src/renderer/editors/model/textureToModel';

const material = 'assets/minecraft/textures/block/stone.png';
const modelPath = 'assets/minecraft/models/block/stone.json';
const cube = { parent: 'block/cube_all', textures: { all: 'block/stone' } };
function pack(...files: string[]) {
  return {
    filePath: 'C:/test', workMode: 'java' as const, packFormat: 42,
    packMeta: { pack: { pack_format: 42 }, overlays: { entries: [{ directory: 'future', formats: 42 }] } },
    reference: null, files: files.map(path => ({ path, hash: 'abc', size: 40 })),
  };
}
function index(files: string[], models: [string, JavaModel][] = []): PreviewAssetIndex {
  return {
    paths: new Map(files.map(path => [path.replace(/^future\//, ''), path])),
    models: flattenPreviewModels(new Map(models)), states: new Map(),
  };
}

describe('PNG to editable Java model', () => {
  it('opens the most relevant local JSON without a chooser and honors an explicit preview selection', () => {
    const alternate = 'assets/minecraft/models/block/a.json';
    const files = [material, alternate, modelPath];
    const assets = index(files, [[alternate, cube], [modelPath, cube]]);
    expect(textureModelTarget(pack(...files), material, assets)).toEqual({ path: modelPath });
    expect(textureModelTarget(pack(...files), material, assets, alternate)).toEqual({ path: alternate });
  });

  it('loads a reference model as detached editable geometry, leaving the index untouched', () => {
    const assets = index([material], [[modelPath, cube]]);
    const target = textureModelTarget(pack(material), material, assets);
    expect(target.draft?.path).toBe(modelPath);
    if (!target.draft) throw new Error('Expected a temporary model');
    expect(target.source).toBe('reference');
    expect(target.model.elements?.[0].faces.up?.texture).toBe('#all');
    target.model.elements![0].to[1] = 5;
    expect(assets.models.get(modelPath)?.elements[0].to[1]).toBe(16);
    expect(parseModelText(serializeModel(target.model)).elements?.[0].to[1]).toBe(5);
  });

  it('prefers a specifically selected reference over another project model', () => {
    const alternate = 'assets/minecraft/models/block/other.json';
    const files = [material, alternate];
    const assets = index(files, [[alternate, cube], [modelPath, cube]]);
    expect(textureModelTarget(pack(...files), material, assets).path).toBe(alternate);
    expect(textureModelTarget(pack(...files), material, assets, modelPath).draft?.path).toBe(modelPath);
  });

  it('picks only the matching half of a multipart reference', () => {
    const upper = 'assets/minecraft/models/block/upper.json';
    const assets = index([material], [[modelPath, cube], [upper, { ...cube, textures:{ all:'block/oak' } }]]);
    assets.states.set('assets/minecraft/blockstates/test.json', { variants: {
      'half=lower': { model:'block/upper' }, 'half=upper': { model:'block/stone' },
    } });
    expect(textureModelTarget(pack(material), material, assets).draft?.path).toBe(modelPath);
  });

  it.each([
    ['stairs', 2], ['slab', 1], ['oak_door_top', 2], ['sapling', 2], ['opaque', 1],
  ] as const)('infers %s from the PNG name in a declared custom overlay', (name, count) => {
    const path = 'future/assets/mod/textures/block/' + name + '.png';
    const target = textureModelTarget(pack(path), path, index([path]));
    if (!target.draft) throw new Error('Expected geometry');
    expect(target.path).toBe('future/assets/mod/models/block/' + name + '.json');
    expect(target.draft.label).toContain('原版包不可用');
    expect(target.model.elements).toHaveLength(count);
    expect(Object.values(target.model.textures!)).toContain('mod:block/' + name);
    if (name === 'oak_door_top') expect(target.model.elements![1].to[1]).toBe(32);
    expect(parseModelText(serializeModel(target.model)).elements).toHaveLength(count);
  });

  it('does not open unrelated or broken models and never proposes an occupied target', () => {
    const files = [material, modelPath, modelPath.replace('.json', '_from_texture.json')];
    const target = textureModelTarget(pack(...files), material, index(files));
    expect(target.path).toBe(modelPath.replace('.json', '_from_texture_2.json'));
  });

  it('resolves matching overlay, base paths and model references consistently', () => {
    const overlay = 'future/' + material;
    const info = pack(material, modelPath, overlay, 'future/' + modelPath);
    expect(resolveModelAsset(info, material, modelPath, overlay)).toBe(overlay);
    expect(resolveModelAsset(info, material, 'future/' + modelPath, material)).toBe(material);
    expect(resolveModelAsset(info, modelPath, 'future/' + modelPath)).toBe('future/' + modelPath);
    expect(writableModelPath(info, 'future/' + modelPath)).toBe(true);
    for (const prefix of ['undeclared/', '.linghue/', 'future/../', 'future/./', 'C:/']) {
      expect(writableModelPath(info, prefix + modelPath)).toBe(false);
    }
    expect(writableModelPath(info, 'assets/../models/x.json')).toBe(false);
  });

  it('recognizes an existing item/generated parent and otherwise creates a thin item', () => {
    const path = 'assets/mod/textures/item/axe.png';
    const model = 'assets/mod/models/item/axe.json';
    const files = [path, model];
    const item = parseModelJson({ parent: 'item/generated', textures:{layer0:'mod:item/axe'} });
    expect(textureModelTarget(pack(...files), path, index(files, [[model, item]]))).toEqual({ path:model });
    const vanilla = ['assets/minecraft/models/item/generated.json', { parent:'builtin/generated' }] as [string,JavaModel];
    expect(textureModelTarget(pack(...files), path, index(files, [[model, item], vanilla]))).toEqual({ path:model });
    const target = textureModelTarget(pack(path), path, index([path]));
    if (!target.draft) throw new Error('Expected geometry');
    expect(target.source).toBe('item');
    expect(target.model.textures?.layer0).toBe('mod:item/axe');
    expect(target.model.elements?.[0].from[2]).toBe(7.5);
  });

  it('extrudes only opaque pixels, combines adjacent runs and retains front and back UVs', () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (const i of [1,2,5,6,9]) rgba[i*4+3] = 255;
    const parts = itemElements({ width:4, height:4, rgba });
    expect(parts).toHaveLength(2);
    expect(parts[0].from).toEqual([4,8,7.5]);
    expect(parts[0].to).toEqual([12,16,8.5]);
    expect(parts[0].faces.south?.uv).toEqual([4,0,12,8]);
    expect(parts[0].faces.north?.uv).toEqual([12,0,4,8]);
    expect(itemElements({ width:1, height:1, rgba:new Uint8ClampedArray(4) })).toHaveLength(1);
  });

  it('blocks partial indexes, undeclared overlays, unsupported roots and Bedrock Java conversion', () => {
    const info = pack(material);
    const assets = index([material]);
    expect(() => textureModelTarget({ ...info, partialIndex:true }, material, assets)).toThrow(/索引/);
    expect(() => textureModelTarget({ ...info, workMode:'bedrock' }, material, assets)).toThrow(/Java/);
    for (const path of ['other/' + material, 'pack.png', '.linghue/' + material]) {
      expect(() => textureModelTarget(pack(path), path, assets)).toThrow(/PNG/);
    }
  });
});

// Import the real Zustand session without bringing browser types into the main-process TS build.
const bridge = vi.hoisted(() => ({
  readFile: vi.fn(), writeFile: vi.fn(), notify: vi.fn(), confirm: vi.fn(),
  listReference: vi.fn(), readReference: vi.fn(),
  state: { info: {} as ReturnType<typeof pack>, activePath: '', updateUiState: vi.fn(), setProgress: vi.fn(), refresh: vi.fn() },
}));
vi.mock('../src/renderer/api', () => ({
  api: {
    project: { readFile: bridge.readFile, writeFile: bridge.writeFile },
    reference: { listFiles: bridge.listReference, readFile: bridge.readReference },
  }, toBytes: (bytes: Uint8Array) => bytes,
}));
vi.mock('../src/renderer/store/projectStore', () => ({
  useProjectStore: { getState: () => bridge.state, subscribe: vi.fn() },
}));
vi.mock('../src/renderer/store/uiStore', () => ({
  useUiStore: { getState: () => ({ notify: bridge.notify, setStatus: vi.fn() }) },
}));
const { useModelSession } = await import('../src/renderer/editors/model/session' as string);
afterEach(() => {
  useModelSession.getState().reset();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('real model session creation safeguards', () => {
  async function open() {
    vi.stubGlobal('window', { confirm:bridge.confirm });
    bridge.state.info = pack(material);
    bridge.state.activePath = modelPath;
    const target = textureModelTarget(bridge.state.info, material, index([material]));
    await useModelSession.getState().load(target.path, { fromTexture: target });
    return useModelSession.getState();
  }
  it('loads and edits without a disk read or write, cancels safely and creates exclusively on confirmation', async () => {
    const session = await open();
    expect(session.model.elements).toHaveLength(1);
    expect(session.dirty).toBe(false);
    expect(bridge.readFile).not.toHaveBeenCalled();
    session.mutateModel((model:JavaModel) => { model.elements![0].to[0] = 7; });
    await session.load(modelPath);
    expect(useModelSession.getState().dirty).toBe(true);
    bridge.confirm.mockReturnValue(false);
    expect(await session.save()).toBe(false);
    expect(bridge.writeFile).not.toHaveBeenCalled();
    bridge.confirm.mockReturnValue(true);
    expect(await session.save()).toBe(true);
    expect(bridge.confirm.mock.calls[1][0]).toContain(modelPath);
    expect(bridge.writeFile).toHaveBeenCalledOnce();
    const [path, bytes, guard] = bridge.writeFile.mock.calls[0];
    expect(path).toBe(modelPath);
    expect(parseModelText(new TextDecoder().decode(bytes)).elements![0].to[0]).toBe(7);
    expect(guard).toEqual({ projectPath:'C:/test', original:null });
    expect(useModelSession.getState().textureDraft).toBeNull();
  });

  it('stops when a file appears externally or a different project becomes current', async () => {
    const session = await open();
    bridge.state.info = pack(material, modelPath);
    expect(await session.save()).toBe(false);
    bridge.state.info = { ...pack(material), filePath:'C:/other' };
    expect(await session.save()).toBe(false);
    expect(bridge.writeFile).not.toHaveBeenCalled();
    expect(useModelSession.getState().textureDraft).not.toBeNull();
  });

  it('keeps edits and the create-only guard when disk reports a concurrent write', async () => {
    const session = await open();
    session.mutateModel((model:JavaModel) => { model.elements![0].to[1] = 3; });
    bridge.confirm.mockReturnValue(true);
    bridge.writeFile.mockRejectedValueOnce(new Error('EEXIST'));
    expect(await session.save()).toBe(false);
    expect(useModelSession.getState().dirty).toBe(true);
    expect(useModelSession.getState().textureDraft).not.toBeNull();
    expect(bridge.writeFile.mock.calls[0][2].original).toBeNull();
  });
});

const { prepareTextureModel } = await import('../src/renderer/editors/model/textureToModelRuntime' as string);

describe('preview index to model editor integration', () => {
  it('uses the effective overlay and protects the saved document after JSON edits', async () => {
    const png = 'future/' + material;
    const path = 'future/' + modelPath;
    const info = pack(png, modelPath, path);
    const original = JSON.stringify(cube);
    bridge.readFile.mockResolvedValue(new TextEncoder().encode(original));
    bridge.state.info = info;
    bridge.state.activePath = path;
    const target = await prepareTextureModel(info, png);
    expect(target).toEqual({ path });
    expect(bridge.readFile).toHaveBeenCalledWith(path);
    expect(bridge.readFile).not.toHaveBeenCalledWith(modelPath);
    const session = useModelSession.getState();
    await session.load(path);
    expect(session.applyJson(JSON.stringify({ ...cube, ambientocclusion:false }))).toBe(true);
    expect(await session.save()).toBe(true);
    expect(bridge.writeFile.mock.calls[0][2]).toEqual({ projectPath: info.filePath, original });
  });

  it('loads a vanilla model, retaining its display metadata without writing the PNG or the reference pack', async () => {
    const info = { ...pack(material), reference: { sourcePath: 'vanilla', importedAt: 'today', readable: true } };
    bridge.listReference.mockResolvedValue(pack(modelPath).files);
    const raw = { ...cube, gui_light:'front', overrides:[{ predicate:{ custom_model_data:1 }, model:'block/foo' }] };
    bridge.readReference.mockResolvedValue(new TextEncoder().encode(JSON.stringify(raw)));
    const target = await prepareTextureModel(info, material);
    expect(target.draft?.path).toBe(modelPath);
    expect(target.model.elements).toHaveLength(1);
    expect(target.model.gui_light).toBe('front');
    expect(target.model.extra.overrides).toEqual(raw.overrides);
    expect(bridge.writeFile).not.toHaveBeenCalled();
  });

  it('uses the actual alpha mask of the source image and releases the bitmap', async () => {
    const path = 'assets/tools/textures/item/wand.png';
    bridge.readFile.mockResolvedValue(new Uint8Array(2));
    const rgba = new Uint8ClampedArray(2 * 2 * 4);
    rgba[3] = rgba[15] = 255;
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width:2, height:2, close }));
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({ drawImage:vi.fn(), getImageData:()=>({data:rgba}) }),
    }) });
    const target = await prepareTextureModel(pack(path), path);
    expect(target.model.elements).toHaveLength(2);
    expect(target.path).toBe('assets/tools/models/item/wand.json');
    expect(target.draft.label).toContain('透明轮廓');
    expect(close).toHaveBeenCalledOnce();
    expect(bridge.writeFile).not.toHaveBeenCalled();
  });
});

describe('consistent inherited geometry in the model session', () => {
  it.each([true, false])('uses reference parents before name-based templates (reference %s)', async hasReference => {
    const path = 'assets/minecraft/models/block/stone_slab.json';
    const child = { parent:'example:missing_template', textures:{all:'block/stone'} };
    const reference = { elements:[{ from:[0,0,0], to:[16,6,16], faces:{up:{texture:'#all'}} }] };
    bridge.state.info = pack(material, path);
    bridge.state.activePath = path;
    bridge.readFile.mockImplementation(async (name:string) => {
      if (name !== path) throw new Error('not in project');
      return new TextEncoder().encode(JSON.stringify(child));
    });
    bridge.readReference.mockImplementation(async () => {
      if (!hasReference) throw new Error('unavailable');
      return new TextEncoder().encode(JSON.stringify(reference));
    });
    vi.useFakeTimers();
    try {
      await useModelSession.getState().load(path);
      await vi.advanceTimersByTimeAsync(200);
      const state = useModelSession.getState();
      expect(state.previewElements[0]?.to[1]).toBe(hasReference ? 6 : 8);
      expect(state.previewElements[0]?.faces.up.texture).toBe('#all');
      expect(state.model.elements).toBeUndefined();
      expect(bridge.writeFile).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
