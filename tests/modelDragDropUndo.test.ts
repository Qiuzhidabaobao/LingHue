// Store-level regression tests for model drag & drop / Ctrl+V merge semantics.
//
// These are not pure helpers: they import the real session (undo stack) and the
// real drop actions with a stubbed preload bridge, so they can assert the two
// acceptance-critical properties directly:
//   1. a merge / implant is exactly one undo entry and is fully undone;
//   2. it only dirties the document — it never writes the model to disk.

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { JavaModel } from '@shared/model/modelFormat';

const TARGET = 'assets/pack/models/block/target.json';
const SOURCE = 'assets/pack/models/block/source.json';
const INHERITED = 'assets/pack/models/block/inherited.json';

const targetModel: JavaModel = {
  textures: { all: 'block/stone', top: 'block/oak_planks' },
  elements: [
    {
      from: [0, 0, 0],
      to: [16, 16, 16],
      faces: { north: { texture: '#all' }, up: { texture: '#top' } },
    },
  ],
};

const sourceModel: JavaModel = {
  textures: { all: 'block/dirt', side: 'block/cobblestone' },
  elements: [
    {
      from: [0, 0, 0],
      to: [16, 8, 16],
      faces: { north: { texture: '#all' }, east: { texture: '#side' } },
    },
  ],
};

const inheritedModel: JavaModel = {
  parent: 'block/cube_all',
  textures: { all: 'block/stone' },
};

const projectFiles = new Map<string, string>([
  [TARGET, JSON.stringify(targetModel)],
  [SOURCE, JSON.stringify(sourceModel)],
  [INHERITED, JSON.stringify(inheritedModel)],
]);

const writes: string[] = [];
const reads: string[] = [];

type ActionsModule = {
  mergeModelAssetIntoCurrent(sourcePath: string): Promise<boolean>;
  implantModelTexturesIntoCurrent(sourcePath: string): Promise<boolean>;
};

// The renderer module graph is DOM-dependent, so keep it out of the main
// project's type graph (same pattern as tests/elementGroups.test.ts): widen the
// specifier to `string` and import dynamically at runtime.
let actions: ActionsModule;
let sessionMod: any;
let projectMod: any;
let uiMod: any;

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    api: {
      project: {
        readFile: async (path: string) => {
          reads.push(path);
          const text = projectFiles.get(path);
          if (text === undefined) throw new Error(`missing project file: ${path}`);
          return new TextEncoder().encode(text);
        },
        writeFile: async (path: string) => {
          writes.push(path);
        },
        updateConfig: async (patch: unknown) => patch,
        setProgress: async () => {},
        info: async () => null,
      },
      reference: {
        readFile: async (path: string) => {
          throw new Error(`missing reference file: ${path}`);
        },
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  actions = (await import(
    '@renderer/editors/model/modelTextureActions' as string
  )) as ActionsModule;
  sessionMod = await import('@renderer/editors/model/session' as string);
  projectMod = await import('@renderer/store/projectStore' as string);
  uiMod = await import('@renderer/store/uiStore' as string);
});

beforeEach(() => {
  writes.length = 0;
  reads.length = 0;
  const { useProjectStore } = projectMod;
  useProjectStore.setState({
    info: {
      filePath: 'E:/fake-project',
      packFormat: 34,
      structure: 'pack-folder',
      supportedFormats: null,
      overlays: [],
      packMeta: {},
      config: {},
      files: [...projectFiles.keys()].map((path) => ({ path, size: 1, hash: path })),
      directories: [],
      reference: null,
      snapshotCount: 0,
      dirty: false,
    } as never,
    activePath: TARGET,
    activeSource: 'project',
  });
  const { useModelSession } = sessionMod;
  useModelSession.getState().reset();
  useModelSession.setState({
    path: TARGET,
    kind: 'model',
    namespace: 'pack',
    model: structuredClone(targetModel),
    rawJson: structuredClone(targetModel),
    sourceText: JSON.stringify(targetModel),
    dirty: false,
    selectedElement: -1,
    undoDepth: 0,
    redoDepth: 0,
  });
});

describe('模型拖放 / Ctrl+V — 合并到当前模型', () => {
  it('合并全部 elements 与贴图槽，只产生一条撤销历史且不写盘', async () => {
    const before = structuredClone(useModelSessionModel());
    const ok = await actions.mergeModelAssetIntoCurrent(SOURCE);

    expect(ok).toBe(true);
    const merged = sessionMod.useModelSession.getState();
    expect(merged.model?.elements).toHaveLength(2);
    // 冲突槽位 all → all_2，克隆元素里的 #all 跟着改写；#side 同名同引用保持。
    expect(merged.model?.elements?.[1].faces.north?.texture).toBe('#all_2');
    expect(merged.model?.elements?.[1].faces.east?.texture).toBe('#side');
    expect(merged.model?.textures).toEqual({
      all: 'block/stone',
      top: 'block/oak_planks',
      all_2: 'block/dirt',
      side: 'block/cobblestone',
    });
    expect(merged.dirty).toBe(true);
    expect(merged.undoDepth).toBe(1);
    // 不调用 save()：模型文件没有被写盘。
    expect(writes).toEqual([]);

    sessionMod.useModelSession.getState().undo();
    expect(useModelSessionModel()).toEqual(before);
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(0);
  });

  it('同一源模型连续两次合并是两个独立的撤销步（historyKey 不合并）', async () => {
    const before = useModelSessionModel();

    await actions.mergeModelAssetIntoCurrent(SOURCE);
    await actions.mergeModelAssetIntoCurrent(SOURCE);
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(2);
    expect(sessionMod.useModelSession.getState().model?.elements).toHaveLength(3);

    sessionMod.useModelSession.getState().undo();
    sessionMod.useModelSession.getState().undo();
    expect(useModelSessionModel()).toEqual(before);
    expect(writes).toEqual([]);
  });

  it('空模型区 / 没有当前模型时只打开文件，不编辑、不写盘、不进入历史', async () => {
    sessionMod.useModelSession.getState().reset();
    projectMod.useProjectStore.setState({ activePath: INHERITED });

    expect(await actions.mergeModelAssetIntoCurrent(SOURCE)).toBe(true);
    expect(projectMod.useProjectStore.getState().activePath).toBe(SOURCE);
    expect(uiMod.useUiStore.getState().activeEditor).toBe('model');
    expect(sessionMod.useModelSession.getState().path).toBeNull();
    expect(sessionMod.useModelSession.getState().model).toBeNull();
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(0);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('源模型只有父模型 elements 时按现状提示且不修改', async () => {
    const before = useModelSessionModel();
    expect(await actions.mergeModelAssetIntoCurrent(INHERITED)).toBe(false);
    expect(useModelSessionModel()).toEqual(before);
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(0);
    expect(writes).toEqual([]);
  });

  it('拖入已在编辑器中的同一模型不产生任何修改', async () => {
    sessionMod.useModelSession.setState({ path: SOURCE, model: structuredClone(sourceModel) });
    projectMod.useProjectStore.setState({ activePath: SOURCE });
    const before = useModelSessionModel();

    expect(await actions.mergeModelAssetIntoCurrent(SOURCE)).toBe(true);
    expect(useModelSessionModel()).toEqual(before);
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(0);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });
});

describe('模型拖到贴图区 — 植入贴图槽', () => {
  it('只合并贴图槽、元素不变，一次撤销恢复贴图且不写盘', async () => {
    const before = structuredClone(useModelSessionModel());
    expect(await actions.implantModelTexturesIntoCurrent(SOURCE)).toBe(true);

    const implanted = sessionMod.useModelSession.getState();
    expect(implanted.model?.elements).toEqual(before?.elements);
    expect(implanted.model?.textures).toEqual({
      all: 'block/stone',
      top: 'block/oak_planks',
      all_2: 'block/dirt',
      side: 'block/cobblestone',
    });
    expect(implanted.dirty).toBe(true);
    expect(implanted.undoDepth).toBe(1);
    expect(projectMod.useProjectStore.getState().activePath).toBe(TARGET);
    expect(uiMod.useUiStore.getState().activeEditor).toBe('model');
    expect(writes).toEqual([]);

    sessionMod.useModelSession.getState().undo();
    expect(sessionMod.useModelSession.getState().model?.textures).toEqual(before?.textures);
    expect(sessionMod.useModelSession.getState().model?.elements).toEqual(before?.elements);
  });

  it('没有当前模型时只打开源模型，不产生历史', async () => {
    sessionMod.useModelSession.getState().reset();
    projectMod.useProjectStore.setState({ activePath: TARGET });

    expect(await actions.implantModelTexturesIntoCurrent(SOURCE)).toBe(true);
    expect(projectMod.useProjectStore.getState().activePath).toBe(SOURCE);
    expect(sessionMod.useModelSession.getState().path).toBeNull();
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(0);
    expect(writes).toEqual([]);
  });

  it('没有新的贴图槽位时不产生撤销历史', async () => {
    sessionMod.useModelSession.setState({
      model: {
        ...structuredClone(targetModel),
        textures: { all: 'block/dirt', side: 'block/cobblestone' },
      },
    });

    expect(await actions.implantModelTexturesIntoCurrent(SOURCE)).toBe(true);
    expect(sessionMod.useModelSession.getState().undoDepth).toBe(0);
    expect(writes).toEqual([]);
  });
});

/** Current in-memory model (a clone, so assertions cannot alias later grants). */
function useModelSessionModel(): JavaModel | null {
  const model = sessionMod.useModelSession.getState().model;
  return model ? structuredClone(model) : null;
}
