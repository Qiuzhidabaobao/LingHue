import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PlayerCatalog,
  PlayerImportFailure,
  PlayerImportResult,
  PlayerPackInfo,
  PlayerWorkspaceState,
} from '@shared/player';

function pack(id: string, name = `Pack ${id}`): PlayerPackInfo {
  return {
    id,
    name,
    description: '',
    sourcePath: `E:/packs/${id}.zip`,
    sourceName: `${id}.zip`,
    sourceKind: 'archive',
    importedAt: '2026-01-01T00:00:00.000Z',
    fileCount: 2,
    bytes: 100,
    declaredFormats: [46],
  };
}

function workspace(overrides: Partial<PlayerWorkspaceState> = {}): PlayerWorkspaceState {
  return {
    workspacePath: 'E:/player-workspace',
    packs: [],
    selections: {},
    mixedPackIds: [],
    mixedPackNames: [],
    defaultPackName: '材料混搭',
    selectedFileCount: 0,
    ...overrides,
  };
}

function catalog(overrides: Partial<PlayerCatalog> = {}): PlayerCatalog {
  return {
    groups: [],
    totalFiles: 0,
    selectedGroupCount: 0,
    selectedFileCount: 0,
    ...overrides,
  };
}

function importResult(
  imported: PlayerPackInfo[],
  failures: PlayerImportFailure[] = [],
  state: PlayerWorkspaceState = workspace({ packs: imported }),
): PlayerImportResult {
  return { state, imported, failures };
}

function createMockApi() {
  return {
    player: {
      state: vi.fn(),
      catalog: vi.fn(),
      importPacks: vi.fn(),
      setSelections: vi.fn(),
      removePack: vi.fn(),
      clear: vi.fn(),
    },
    dialog: {
      openPlayerPacks: vi.fn(),
    },
  };
}

type MockApi = ReturnType<typeof createMockApi>;

let mockApi: MockApi;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function loadStores() {
  // Non-literal specifiers keep the DOM-dependent renderer graph out of the main tsconfig program.
  const [player, ui] = await Promise.all([
    import('../src/renderer/store/playerStore' as string),
    import('../src/renderer/store/uiStore' as string),
  ]);
  return { store: player.usePlayerStore, ui: ui.useUiStore };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  mockApi = createMockApi();
  vi.stubGlobal('window', {
    api: mockApi,
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('player store bootstrap', () => {
  it('loads the workspace and catalog once and guards duplicate bootstraps', async () => {
    const { store, ui } = await loadStores();
    const state = workspace({
      packs: [pack('a')],
      selections: { 'textures/block/stone': 'a' },
      selectedFileCount: 3,
    });
    const refreshed = catalog({ totalFiles: 5 });
    const pendingState = deferred<PlayerWorkspaceState>();
    const pendingCatalog = deferred<PlayerCatalog>();
    mockApi.player.state.mockReturnValue(pendingState.promise);
    mockApi.player.catalog.mockReturnValue(pendingCatalog.promise);

    const first = store.getState().bootstrap();
    const second = store.getState().bootstrap();
    expect(store.getState().loading).toBe(true);
    expect(mockApi.player.state).toHaveBeenCalledTimes(1);
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(1);

    pendingState.resolve(state);
    pendingCatalog.resolve(refreshed);
    await Promise.all([first, second]);
    expect(store.getState()).toMatchObject({
      state,
      catalog: refreshed,
      loaded: true,
      loading: false,
      error: null,
    });

    await store.getState().bootstrap();
    expect(mockApi.player.state).toHaveBeenCalledTimes(1);
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(1);
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('marks the workspace loaded, reports the error and notifies when bootstrap fails', async () => {
    mockApi.player.state.mockRejectedValue(
      new Error("Error invoking remote method 'player:state': Error: workspace unavailable"),
    );
    mockApi.player.catalog.mockResolvedValue(catalog());
    const { store, ui } = await loadStores();

    await expect(store.getState().bootstrap()).resolves.toBeUndefined();
    expect(store.getState()).toMatchObject({
      state: null,
      catalog: null,
      loaded: true,
      loading: false,
      error: 'workspace unavailable',
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '读取玩家工作区失败',
      detail: 'workspace unavailable',
    });

    await store.getState().bootstrap();
    expect(mockApi.player.state).toHaveBeenCalledTimes(1);
  });
});

describe('player store importPaths', () => {
  it('imports packs, applies the returned state and refreshed catalog and notifies success', async () => {
    const { store, ui } = await loadStores();
    const imported = pack('a', 'Alpha');
    const nextState = workspace({ packs: [imported], selectedFileCount: 2 });
    const refreshed = catalog({ totalFiles: 4 });
    const pending = deferred<PlayerImportResult>();
    mockApi.player.importPacks.mockReturnValue(pending.promise);
    mockApi.player.catalog.mockResolvedValue(refreshed);

    const run = store.getState().importPaths(['E:/downloads/a.zip']);
    expect(store.getState().importing).toBe(true);
    expect(mockApi.player.importPacks).toHaveBeenCalledWith({
      sourcePaths: ['E:/downloads/a.zip'],
    });

    pending.resolve(importResult([imported], [], nextState));
    await run;
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      importing: false,
      error: null,
    });
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(1);
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'success',
      text: '已导入 1 个材质包',
      detail: 'Alpha',
    });
  });

  it('applies successful imports and warns when some sources fail', async () => {
    const imported = pack('a', 'Alpha');
    const nextState = workspace({ packs: [imported] });
    const refreshed = catalog({ totalFiles: 2 });
    mockApi.player.importPacks.mockResolvedValue(
      importResult(
        [imported],
        [
          { sourcePath: 'E:/bad.zip', message: '压缩包损坏' },
          { sourcePath: 'E:/blank.zip', message: '   ' },
        ],
        nextState,
      ),
    );
    mockApi.player.catalog.mockResolvedValue(refreshed);
    const { store, ui } = await loadStores();

    await store.getState().importPaths(['E:/a.zip', 'E:/bad.zip', 'E:/blank.zip']);
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      importing: false,
      error: null,
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'warning',
      text: '已导入 1 个，2 个失败',
      detail: '压缩包损坏；E:/blank.zip',
    });
  });

  it('keeps the existing workspace and reports every failure when nothing was imported', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({
      packs: [pack('existing')],
      selections: { 'textures/block/stone': 'existing' },
      selectedFileCount: 7,
    });
    store.setState({ state: existing, catalog: catalog({ totalFiles: 7 }) });
    const refreshed = catalog({ totalFiles: 7 });
    mockApi.player.importPacks.mockResolvedValue(
      importResult(
        [],
        [
          { sourcePath: 'E:/bad.zip', message: '压缩包损坏' },
          { sourcePath: 'E:/old.zip', message: '格式不受支持' },
        ],
        existing,
      ),
    );
    mockApi.player.catalog.mockResolvedValue(refreshed);

    await store.getState().importPaths(['E:/bad.zip', 'E:/old.zip']);
    expect(store.getState()).toMatchObject({
      state: existing,
      catalog: refreshed,
      importing: false,
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '导入材质包失败',
      detail: '压缩包损坏；格式不受支持',
    });
  });

  it('reports a thrown import failure without replacing the workspace', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({ packs: [pack('existing')] });
    store.setState({ state: existing });
    mockApi.player.importPacks.mockRejectedValue(
      new Error("Error invoking remote method 'player:importPacks': Error: disk full"),
    );

    await expect(store.getState().importPaths(['E:/a.zip'])).resolves.toBeUndefined();
    expect(store.getState()).toMatchObject({
      state: existing,
      catalog: null,
      importing: false,
      error: 'disk full',
    });
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '导入材质包失败',
      detail: 'disk full',
    });
  });

  it('ignores empty path lists and overlapping imports', async () => {
    const { store, ui } = await loadStores();
    await store.getState().importPaths([]);
    expect(mockApi.player.importPacks).not.toHaveBeenCalled();

    const pending = deferred<PlayerImportResult>();
    mockApi.player.importPacks.mockReturnValue(pending.promise);
    mockApi.player.catalog.mockResolvedValue(catalog());
    const first = store.getState().importPaths(['E:/a.zip']);
    await store.getState().importPaths(['E:/b.zip']);
    expect(mockApi.player.importPacks).toHaveBeenCalledTimes(1);
    expect(mockApi.player.importPacks).toHaveBeenCalledWith({ sourcePaths: ['E:/a.zip'] });

    pending.resolve(importResult([pack('a')]));
    await first;
    expect(store.getState().importing).toBe(false);
    expect(ui.getState().notifications).toHaveLength(1);
  });
});

describe('player store importDialog', () => {
  it('imports the packs chosen by the archive picker', async () => {
    const { store, ui } = await loadStores();
    const imported = pack('a', 'Alpha');
    const nextState = workspace({ packs: [imported] });
    mockApi.dialog.openPlayerPacks.mockResolvedValue(['E:/picked/a.zip']);
    mockApi.player.importPacks.mockResolvedValue(importResult([imported], [], nextState));
    mockApi.player.catalog.mockResolvedValue(catalog({ totalFiles: 2 }));

    await store.getState().importDialog('archive');
    expect(mockApi.dialog.openPlayerPacks).toHaveBeenCalledWith('archive');
    expect(mockApi.player.importPacks).toHaveBeenCalledWith({
      sourcePaths: ['E:/picked/a.zip'],
    });
    expect(store.getState()).toMatchObject({ state: nextState, importing: false });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'success',
      text: '已导入 1 个材质包',
    });
  });

  it('does nothing when the dialog is cancelled', async () => {
    const { store, ui } = await loadStores();
    mockApi.dialog.openPlayerPacks.mockResolvedValue([]);

    await store.getState().importDialog('folder');
    expect(mockApi.dialog.openPlayerPacks).toHaveBeenCalledWith('folder');
    expect(mockApi.player.importPacks).not.toHaveBeenCalled();
    expect(store.getState().importing).toBe(false);
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('notifies without throwing when the dialog fails', async () => {
    const { store, ui } = await loadStores();
    mockApi.dialog.openPlayerPacks.mockRejectedValue(
      new Error("Error invoking remote method 'dialog:openPlayerPacks': Error: picker crashed"),
    );

    await expect(store.getState().importDialog('folder')).resolves.toBeUndefined();
    expect(mockApi.player.importPacks).not.toHaveBeenCalled();
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '导入材质包失败',
      detail: 'picker crashed',
    });
  });
});

describe('player store selectCandidate', () => {
  const groupKey = 'textures/block/stone';

  it('stores the selected pack, clears it with null, refreshes the catalog and clears the error', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({ selections: { [groupKey]: 'pack-old' } });
    const nextState = workspace({ selections: { [groupKey]: 'pack-a' } });
    const refreshed = catalog({ selectedGroupCount: 1 });
    store.setState({ state: existing, catalog: catalog(), error: 'previous error' });
    mockApi.player.setSelections.mockResolvedValue(nextState);
    mockApi.player.catalog.mockResolvedValue(refreshed);

    await store.getState().selectCandidate(groupKey, 'pack-a');
    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ [groupKey]: 'pack-a' });
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      busy: false,
      error: null,
    });

    const clearedState = workspace({ selections: {} });
    mockApi.player.setSelections.mockResolvedValue(clearedState);
    await store.getState().selectCandidate(groupKey, null);
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ [groupKey]: null });
    expect(store.getState()).toMatchObject({
      state: clearedState,
      busy: false,
      error: null,
    });
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(2);
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('preserves the previous selections and notifies when selection fails', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({ selections: { [groupKey]: 'pack-old' } });
    store.setState({ state: existing });
    mockApi.player.setSelections.mockRejectedValue(
      new Error("Error invoking remote method 'player:setSelections': Error: unknown group"),
    );

    await expect(store.getState().selectCandidate(groupKey, 'pack-b')).resolves.toBeUndefined();
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ [groupKey]: 'pack-b' });
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      state: existing,
      busy: false,
      error: 'unknown group',
    });
    expect(store.getState().state?.selections).toEqual({ [groupKey]: 'pack-old' });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '更新混搭选择失败',
      detail: 'unknown group',
    });
  });

  it('ignores overlapping selection changes', async () => {
    const { store } = await loadStores();
    const nextState = workspace({ selections: { [groupKey]: 'pack-a' } });
    const pending = deferred<PlayerWorkspaceState>();
    mockApi.player.setSelections.mockReturnValue(pending.promise);
    mockApi.player.catalog.mockResolvedValue(catalog());

    const first = store.getState().selectCandidate(groupKey, 'pack-a');
    expect(store.getState().busy).toBe(true);
    await store.getState().selectCandidate(groupKey, 'pack-b');
    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ [groupKey]: 'pack-a' });

    pending.resolve(nextState);
    await first;
    expect(store.getState()).toMatchObject({ state: nextState, busy: false });
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(1);
  });
});

describe('player store removePack and clearWorkspace', () => {
  it('removes a pack, refreshes the catalog and keeps the state when removal fails', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({
      packs: [pack('a'), pack('b')],
      selections: { 'textures/block/stone': 'a' },
    });
    store.setState({ state: existing });
    const nextState = workspace({ packs: [pack('b')], selections: {} });
    const refreshed = catalog({ totalFiles: 1 });
    mockApi.player.removePack.mockResolvedValue(nextState);
    mockApi.player.catalog.mockResolvedValue(refreshed);

    await store.getState().removePack('a');
    expect(mockApi.player.removePack).toHaveBeenCalledWith('a');
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      busy: false,
      error: null,
    });
    expect(ui.getState().notifications).toHaveLength(0);

    mockApi.player.removePack.mockRejectedValue(
      new Error("Error invoking remote method 'player:removePack': Error: pack is in use"),
    );
    await expect(store.getState().removePack('b')).resolves.toBeUndefined();
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      busy: false,
      error: 'pack is in use',
    });
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(1);
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '移除材质包失败',
      detail: 'pack is in use',
    });
  });

  it('clears the workspace, notifies and survives failures', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({ packs: [pack('a')] });
    store.setState({ state: existing, error: 'old error' });
    const nextState = workspace();
    const refreshed = catalog();
    mockApi.player.clear.mockResolvedValue(nextState);
    mockApi.player.catalog.mockResolvedValue(refreshed);

    await store.getState().clearWorkspace();
    expect(mockApi.player.clear).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      busy: false,
      error: null,
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'info',
      text: '玩家工作区已清空',
    });

    const beforeFailure = store.getState().state;
    mockApi.player.clear.mockRejectedValue(
      new Error("Error invoking remote method 'player:clear': Error: files are locked"),
    );
    await expect(store.getState().clearWorkspace()).resolves.toBeUndefined();
    expect(store.getState()).toMatchObject({
      state: beforeFailure,
      busy: false,
      error: 'files are locked',
    });
    expect(ui.getState().notifications).toHaveLength(2);
    expect(ui.getState().notifications[1]).toMatchObject({
      kind: 'error',
      text: '清空玩家工作区失败',
      detail: 'files are locked',
    });
  });
});

describe('player store refresh', () => {
  it('retries after a failed bootstrap and clears the error on success', async () => {
    const { store, ui } = await loadStores();
    mockApi.player.state.mockRejectedValueOnce(
      new Error("Error invoking remote method 'player:state': Error: workspace unavailable"),
    );
    mockApi.player.catalog.mockResolvedValueOnce(catalog());

    await store.getState().bootstrap();
    expect(store.getState()).toMatchObject({ loaded: true, error: 'workspace unavailable' });

    const nextState = workspace({ packs: [pack('a')] });
    const refreshed = catalog({ totalFiles: 2 });
    mockApi.player.state.mockResolvedValue(nextState);
    mockApi.player.catalog.mockResolvedValue(refreshed);
    await store.getState().refresh();
    expect(mockApi.player.state).toHaveBeenCalledTimes(2);
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      state: nextState,
      catalog: refreshed,
      loaded: true,
      loading: false,
      error: null,
    });
    expect(ui.getState().notifications).toHaveLength(1);
  });

  it('reports refresh failures and keeps the last workspace', async () => {
    const { store, ui } = await loadStores();
    const existing = workspace({ packs: [pack('a')] });
    const existingCatalog = catalog({ totalFiles: 2 });
    store.setState({ state: existing, catalog: existingCatalog, loaded: true });
    mockApi.player.state.mockRejectedValue(
      new Error("Error invoking remote method 'player:state': Error: still offline"),
    );
    mockApi.player.catalog.mockResolvedValue(catalog());

    await expect(store.getState().refresh()).resolves.toBeUndefined();
    expect(store.getState()).toMatchObject({
      state: existing,
      catalog: existingCatalog,
      loaded: true,
      loading: false,
      error: 'still offline',
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '读取玩家工作区失败',
      detail: 'still offline',
    });
  });
});
