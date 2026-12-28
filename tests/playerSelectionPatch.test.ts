import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PlayerCatalog,
  PlayerCatalogCandidate,
  PlayerCatalogFile,
  PlayerCatalogGroup,
  PlayerPackInfo,
  PlayerWorkspaceState,
} from '@shared/player';

const PACK_A = 'pack-a';
const PACK_B = 'pack-b';

function pack(id: string, name: string): PlayerPackInfo {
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

function catalogFile(groupKey: string, packId: string, index: number): PlayerCatalogFile {
  const path = `assets/minecraft/textures/block/${groupKey}_${index}.png`;
  return {
    path,
    size: 16,
    hash: `${packId}:${groupKey}:${index}`,
    label: groupKey,
    search: `${groupKey} ${packId}`,
    id: `minecraft:${groupKey}`,
    group: groupKey,
    category: 'block',
    display: true,
    kind: 'texture',
  };
}

function candidate(groupKey: string, packId: string, fileCount: number): PlayerCatalogCandidate {
  const packName = packId === PACK_A ? 'Alpha' : 'Beta';
  const files = Array.from({ length: fileCount }, (_, index) =>
    catalogFile(groupKey, packId, index),
  );
  return {
    packId,
    packName,
    files,
    coverPath: files[0]?.path ?? null,
  };
}

function group(
  groupKey: string,
  selectedPackId: string | null,
  candidates: PlayerCatalogCandidate[],
): PlayerCatalogGroup {
  return {
    group: groupKey,
    id: `minecraft:${groupKey}`,
    label: groupKey,
    category: 'block',
    candidates,
    selectedPackId,
  };
}

function workspace(overrides: Partial<PlayerWorkspaceState> = {}): PlayerWorkspaceState {
  return {
    workspacePath: 'E:/player-workspace',
    packs: [pack(PACK_A, 'Alpha'), pack(PACK_B, 'Beta')],
    selections: {},
    mixedPackIds: [],
    mixedPackNames: [],
    defaultPackName: '材料混搭',
    selectedFileCount: 0,
    ...overrides,
  };
}

function catalogWith(groups: PlayerCatalogGroup[], overrides: Partial<PlayerCatalog> = {}): PlayerCatalog {
  let selectedGroupCount = 0;
  let selectedFileCount = 0;
  for (const item of groups) {
    if (item.selectedPackId === null) continue;
    const match = item.candidates.find((entry) => entry.packId === item.selectedPackId);
    if (!match) continue;
    selectedGroupCount += 1;
    selectedFileCount += match.files.length;
  }
  const totalFiles = groups.reduce(
    (total, item) => total + item.candidates.reduce((sum, entry) => sum + entry.files.length, 0),
    0,
  );
  return { groups, totalFiles, selectedGroupCount, selectedFileCount, ...overrides };
}

/** g1-g3 span both packs (the patch targets); g4 stays unpatched as a control. */
function fourGroups(): PlayerCatalogGroup[] {
  return [
    group('g1', PACK_A, [candidate('g1', PACK_A, 2), candidate('g1', PACK_B, 3)]),
    group('g2', PACK_B, [candidate('g2', PACK_A, 1), candidate('g2', PACK_B, 2)]),
    group('g3', null, [candidate('g3', PACK_A, 1), candidate('g3', PACK_B, 1)]),
    group('g4', PACK_B, [candidate('g4', PACK_A, 1), candidate('g4', PACK_B, 4)]),
  ];
}

type SelectionEntry = [string, string | null];

function selectionsOf(catalog: PlayerCatalog | null): SelectionEntry[] {
  return (catalog?.groups ?? []).map((item): SelectionEntry => [
    item.group,
    item.selectedPackId,
  ]);
}

type PlayerStoreSnapshot = {
  state: PlayerWorkspaceState | null;
  catalog: PlayerCatalog | null;
  busy: boolean;
  importing: boolean;
  error: string | null;
};

interface PlayerStoreHandle {
  getState(): PlayerStoreSnapshot & {
    applySelectionPatch(patch: Record<string, string | string[] | null>): Promise<void>;
  };
  setState(patch: Partial<PlayerStoreSnapshot>): void;
}

interface UiStoreHandle {
  getState(): {
    notifications: Array<{ kind: string; text: string; detail?: string }>;
  };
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
  return {
    store: player.usePlayerStore as PlayerStoreHandle,
    ui: ui.useUiStore as UiStoreHandle,
  };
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

describe('player store applySelectionPatch', () => {
  it('applies a multi-key patch to the cached catalog without refetching it', async () => {
    const { store, ui } = await loadStores();
    const previous = workspace({
      selections: { g1: PACK_A, g2: PACK_B, g4: PACK_B },
      selectedFileCount: 99,
    });
    // Stale counts prove the cached catalog is recomputed instead of trusted.
    const cached = catalogWith(fourGroups(), { selectedGroupCount: 0, selectedFileCount: 99 });
    store.setState({ state: previous, catalog: cached, error: 'previous error' });
    const nextState = workspace({
      selections: { g1: PACK_B, g3: PACK_A, g4: PACK_B },
      // The state count is authoritative for the patched catalog.
      selectedFileCount: 7,
    });
    mockApi.player.setSelections.mockResolvedValue(nextState);

    await store.getState().applySelectionPatch({ g1: PACK_B, g2: null, g3: PACK_A });

    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ g1: PACK_B, g2: null, g3: PACK_A });
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(store.getState().state).toBe(nextState);
    expect(selectionsOf(store.getState().catalog)).toEqual([
      ['g1', PACK_B],
      ['g2', null],
      ['g3', PACK_A],
      ['g4', PACK_B],
    ]);
    expect(store.getState().catalog?.groups.find((item) => item.group === 'g4')?.selectedPackId).toBe(PACK_B);
    expect(store.getState().catalog).toMatchObject({
      totalFiles: cached.totalFiles,
      selectedGroupCount: 3,
      selectedFileCount: nextState.selectedFileCount,
    });
    expect(store.getState().catalog?.selectedFileCount).toBe(7);
    expect(store.getState().busy).toBe(false);
    expect(store.getState().error).toBeNull();
    expect(selectionsOf(cached)).toEqual([
      ['g1', PACK_A],
      ['g2', PACK_B],
      ['g3', null],
      ['g4', PACK_B],
    ]);
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('clears a group with null, selects existing candidates and maps unknown pack ids to null', async () => {
    const { store, ui } = await loadStores();
    const cached = catalogWith([
      group('g1', PACK_A, [candidate('g1', PACK_A, 1), candidate('g1', PACK_B, 2)]),
      group('g2', null, [candidate('g2', PACK_A, 2), candidate('g2', PACK_B, 1)]),
      group('g3', PACK_B, [candidate('g3', PACK_A, 3), candidate('g3', PACK_B, 1)]),
      group('g4', PACK_A, [candidate('g4', PACK_A, 1), candidate('g4', PACK_B, 1)]),
    ]);
    store.setState({
      state: workspace({
        selections: { g1: PACK_A, g3: PACK_B, g4: PACK_A },
        selectedFileCount: cached.selectedFileCount,
      }),
      catalog: cached,
    });

    const afterClear = workspace({
      selections: { g3: PACK_B, g4: PACK_A },
      selectedFileCount: 2,
    });
    mockApi.player.setSelections.mockResolvedValueOnce(afterClear);

    await store.getState().applySelectionPatch({ g1: null });
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ g1: null });
    expect(selectionsOf(store.getState().catalog)).toEqual([
      ['g1', null],
      ['g2', null],
      ['g3', PACK_B],
      ['g4', PACK_A],
    ]);
    expect(store.getState().catalog).toMatchObject({ selectedGroupCount: 2, selectedFileCount: 2 });
    expect(store.getState().catalog?.selectedFileCount).toBe(afterClear.selectedFileCount);
    expect(store.getState().state).toBe(afterClear);

    const afterSelect = workspace({
      selections: { g2: PACK_B, g3: PACK_B, g4: PACK_A },
      selectedFileCount: 3,
    });
    mockApi.player.setSelections.mockResolvedValueOnce(afterSelect);

    await store.getState().applySelectionPatch({ g2: PACK_B });
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ g2: PACK_B });
    expect(selectionsOf(store.getState().catalog)).toEqual([
      ['g1', null],
      ['g2', PACK_B],
      ['g3', PACK_B],
      ['g4', PACK_A],
    ]);
    expect(store.getState().catalog).toMatchObject({ selectedGroupCount: 3, selectedFileCount: 3 });
    expect(store.getState().catalog?.selectedFileCount).toBe(afterSelect.selectedFileCount);
    expect(store.getState().state).toBe(afterSelect);

    const afterInvalid = workspace({
      selections: { g2: PACK_B, g4: PACK_A },
      selectedFileCount: 2,
    });
    mockApi.player.setSelections.mockResolvedValueOnce(afterInvalid);

    await store.getState().applySelectionPatch({ g3: 'pack-missing' });
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ g3: 'pack-missing' });
    expect(selectionsOf(store.getState().catalog)).toEqual([
      ['g1', null],
      ['g2', PACK_B],
      ['g3', null],
      ['g4', PACK_A],
    ]);
    expect(store.getState().catalog).toMatchObject({ selectedGroupCount: 2, selectedFileCount: 2 });
    expect(store.getState().catalog?.selectedFileCount).toBe(afterInvalid.selectedFileCount);
    expect(store.getState().state).toBe(afterInvalid);
    expect(
      store.getState().catalog?.groups.find((item) => item.group === 'g3')?.candidates.map((entry) => entry.packId),
    ).toEqual([PACK_A, PACK_B]);

    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(3);
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('fetches and stores the catalog when no cached catalog exists', async () => {
    const { store, ui } = await loadStores();
    const nextState = workspace({
      selections: { g1: PACK_B, g2: PACK_B, g4: PACK_B },
      selectedFileCount: 9,
    });
    const fetchedGroups = fourGroups();
    fetchedGroups[0] = { ...fetchedGroups[0], selectedPackId: PACK_B };
    const fetched = catalogWith(fetchedGroups);
    store.setState({
      state: workspace({ selections: { g1: PACK_A, g2: PACK_B, g4: PACK_B }, selectedFileCount: 1 }),
      catalog: null,
      error: 'old error',
    });
    mockApi.player.setSelections.mockResolvedValue(nextState);
    mockApi.player.catalog.mockResolvedValue(fetched);

    await store.getState().applySelectionPatch({ g1: PACK_B });

    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ g1: PACK_B });
    expect(mockApi.player.catalog).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections.mock.invocationCallOrder[0]).toBeLessThan(
      mockApi.player.catalog.mock.invocationCallOrder[0],
    );
    expect(store.getState().state).toBe(nextState);
    expect(store.getState().catalog).toBe(fetched);
    expect(store.getState().busy).toBe(false);
    expect(store.getState().error).toBeNull();
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('ignores an empty patch without touching the API or the store', async () => {
    const { store, ui } = await loadStores();
    const existingState = workspace({ selectedFileCount: 2 });
    const existingCatalog = catalogWith(fourGroups());
    store.setState({ state: existingState, catalog: existingCatalog, error: 'keep me' });
    const before = store.getState();

    await store.getState().applySelectionPatch({});

    expect(mockApi.player.setSelections).not.toHaveBeenCalled();
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(store.getState()).toBe(before);
    expect(store.getState()).toMatchObject({
      state: existingState,
      catalog: existingCatalog,
      busy: false,
      error: 'keep me',
    });
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('ignores a patch while the store is already busy', async () => {
    const { store, ui } = await loadStores();
    const existingState = workspace({ selectedFileCount: 2 });
    const existingCatalog = catalogWith(fourGroups());
    store.setState({ state: existingState, catalog: existingCatalog, busy: true });
    const before = store.getState();

    await store.getState().applySelectionPatch({ g1: PACK_B });

    expect(mockApi.player.setSelections).not.toHaveBeenCalled();
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(store.getState()).toBe(before);
    expect(store.getState().busy).toBe(true);
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('keeps the previous state and catalog and notifies with a cleaned error when the patch fails', async () => {
    const { store, ui } = await loadStores();
    const existingState = workspace({
      selections: { g1: PACK_A },
      selectedFileCount: 2,
    });
    const existingCatalog = catalogWith(fourGroups());
    store.setState({ state: existingState, catalog: existingCatalog, error: null });
    mockApi.player.setSelections.mockRejectedValue(
      new Error("Error invoking remote method 'player:setSelections': Error: disk is read-only"),
    );

    await expect(
      store.getState().applySelectionPatch({ g1: PACK_B, g2: null }),
    ).resolves.toBeUndefined();

    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ g1: PACK_B, g2: null });
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(store.getState().state).toBe(existingState);
    expect(store.getState().catalog).toBe(existingCatalog);
    expect(store.getState().busy).toBe(false);
    expect(store.getState().error).toBe('disk is read-only');
    expect(store.getState().error).not.toContain('Error invoking remote method');
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '更新混搭选择失败',
      detail: 'disk is read-only',
    });
  });

  it('saves rapid choices in order and combines queued updates by group', async () => {
    const { store, ui } = await loadStores();
    const initial = workspace({ selections: { g1: PACK_A, g2: PACK_B, g4: PACK_B }, selectedFileCount: 5 });
    const cached = catalogWith(fourGroups());
    store.setState({ state: initial, catalog: cached });
    const pending = deferred<PlayerWorkspaceState>();
    const queued = deferred<PlayerWorkspaceState>();
    mockApi.player.setSelections.mockReturnValueOnce(pending.promise).mockReturnValueOnce(queued.promise);
    const firstState = workspace({
      selections: { g1: PACK_B, g3: PACK_A, g4: PACK_B },
      selectedFileCount: 6,
    });
    const lastState = workspace({
      selections: { g1: PACK_B, g3: PACK_B },
      selectedFileCount: 5,
    });

    const first = store.getState().applySelectionPatch({ g1: PACK_B, g2: null, g3: PACK_A });
    expect(store.getState().busy).toBe(true);
    expect(store.getState().catalog?.groups[2]?.selectedPackIds).toEqual([PACK_A]);
    const second = store.getState().applySelectionPatch({ g3: [PACK_A, PACK_B] });
    expect(store.getState().catalog?.duplicateGroupCount).toBe(1);
    const third = store.getState().applySelectionPatch({ g4: null, g3: PACK_B });
    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(1);
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ g1: PACK_B, g2: null, g3: PACK_A });
    expect(store.getState().busy).toBe(true);
    expect(store.getState().state).toBe(initial);
    expect(store.getState().catalog?.duplicateGroupCount).toBe(0);
    expect(store.getState().catalog?.groups[2]?.selectedPackId).toBe(PACK_B);

    pending.resolve(firstState);
    await pending.promise;
    expect(store.getState().busy).toBe(true);
    expect(store.getState().catalog?.groups[2]?.selectedPackId).toBe(PACK_B);
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ g4: null, g3: PACK_B });
    queued.resolve(lastState);
    await Promise.all([first, second, third]);

    expect(mockApi.player.setSelections).toHaveBeenCalledTimes(2);
    expect(mockApi.player.catalog).not.toHaveBeenCalled();
    expect(store.getState().state).toBe(lastState);
    expect(selectionsOf(store.getState().catalog)).toEqual([
      ['g1', PACK_B],
      ['g2', null],
      ['g3', PACK_B],
      ['g4', null],
    ]);
    expect(store.getState().catalog).toMatchObject({
      selectedGroupCount: 2,
      selectedFileCount: lastState.selectedFileCount,
    });
    expect(store.getState().busy).toBe(false);
    expect(store.getState().error).toBeNull();
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('retains an immediate second click deselecting the same item', async () => {
    const { store } = await loadStores();
    store.setState({ state: workspace(), catalog: catalogWith([group('g', null, [candidate('g', PACK_A, 1)])]) });
    mockApi.player.setSelections
      .mockResolvedValueOnce(workspace({ selections: { g: PACK_A }, selectedFileCount: 1 }))
      .mockResolvedValueOnce(workspace());
    const submit = store.getState().applySelectionPatch;
    const first = submit({ g: PACK_A });
    expect(store.getState().catalog?.selectedGroupCount).toBe(1);
    const second = submit({ g: null });
    expect(store.getState().catalog?.selectedGroupCount).toBe(0);
    await Promise.all([first, second]);
    expect(mockApi.player.setSelections.mock.calls).toEqual([[{ g: PACK_A }], [{ g: null }]]);
    expect(store.getState().catalog?.groups[0]?.selectedPackId).toBeNull();
  });

  it.each([PACK_A, PACK_B])('resolves a duplicate through the dropdown using %s', async (packId) => {
    const { store } = await loadStores();
    const { PlayerDuplicateSelect } = await import('../src/renderer/components/player/PlayerDuplicateSelect' as string);
    const conflict = { ...fourGroups()[0]!, selectedPackIds: [PACK_A, PACK_B] };
    store.setState({
      state: workspace({ selections: { g1: PACK_A }, duplicateSelections: { g1: [PACK_B] } }),
      catalog: catalogWith([conflict], { duplicateGroupCount: 1 }),
    });
    mockApi.player.setSelections.mockResolvedValueOnce(workspace({ selections: { g1: packId } }));
    const choose = vi.fn((key: string, id: string) => store.getState().applySelectionPatch({ [key]: id }));
    const select = PlayerDuplicateSelect({
      group: conflict,
      disabled: false,
      onChoose: choose,
    });
    expect(select.props.value).toBe('');
    select.props.onChange({ target: { value: packId } });
    expect(choose).toHaveBeenCalledWith('g1', packId);
    await choose.mock.results[0]!.value;
    expect(mockApi.player.setSelections).toHaveBeenCalledWith({ g1: packId });
    expect(store.getState().catalog?.groups[0]?.selectedPackIds).toEqual([packId]);
    expect(store.getState().catalog?.duplicateGroupCount).toBe(0);
  });

  it('rolls back a failed preview without losing a later queued click', async () => {
    const { store, ui } = await loadStores();
    store.setState({ state: workspace(), catalog: catalogWith(fourGroups()) });
    mockApi.player.setSelections
      .mockRejectedValueOnce(new Error('save failed'))
      .mockResolvedValueOnce(workspace({ selections: { g1: PACK_A, g2: PACK_B, g3: PACK_A, g4: PACK_B } }));
    const submit = store.getState().applySelectionPatch;
    await Promise.all([submit({ g1: null }), submit({ g3: PACK_A })]);
    expect(store.getState().catalog?.groups[0]?.selectedPackId).toBe(PACK_A);
    expect(store.getState().catalog?.groups[2]?.selectedPackId).toBe(PACK_A);
    expect(mockApi.player.setSelections).toHaveBeenLastCalledWith({ g3: PACK_A });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(store.getState().busy).toBe(false);
  });

  it('does not submit clicks while new packs are being imported', async () => {
    const { store } = await loadStores();
    store.setState({ importing: true, catalog: catalogWith(fourGroups()) });
    await store.getState().applySelectionPatch({ g1: null });
    expect(mockApi.player.setSelections).not.toHaveBeenCalled();
    expect(store.getState().catalog?.groups[0]?.selectedPackId).toBe(PACK_A);
  });
});
