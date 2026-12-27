import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SoftwareModeState, SoftwareWorkMode } from '@shared/types';

function modeState(mode: SoftwareWorkMode, onboardingRequired: boolean): SoftwareModeState {
  return { mode, onboardingRequired };
}

function createMockApi() {
  return {
    home: {
      getSoftwareMode: vi.fn(),
      setSoftwareMode: vi.fn(),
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
  const [software, ui] = await Promise.all([
    import('../src/renderer/store/softwareModeStore' as string),
    import('../src/renderer/store/uiStore' as string),
  ]);
  return { store: software.useSoftwareModeStore, ui: ui.useUiStore };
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

describe('software mode store bootstrap', () => {
  it('loads the persisted mode once and guards duplicate bootstrap calls', async () => {
    const { store, ui } = await loadStores();
    const pending = deferred<SoftwareModeState>();
    mockApi.home.getSoftwareMode.mockReturnValue(pending.promise);

    const first = store.getState().bootstrap();
    const second = store.getState().bootstrap();
    expect(store.getState().loading).toBe(true);
    expect(mockApi.home.getSoftwareMode).toHaveBeenCalledTimes(1);

    pending.resolve(modeState('player', true));
    await Promise.all([first, second]);
    expect(store.getState()).toMatchObject({
      mode: 'player',
      onboardingRequired: true,
      loaded: true,
      loading: false,
      saving: false,
      error: null,
    });

    await store.getState().bootstrap();
    expect(mockApi.home.getSoftwareMode).toHaveBeenCalledTimes(1);
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('falls back to creator and still completes when reading fails', async () => {
    mockApi.home.getSoftwareMode.mockRejectedValue(
      new Error("Error invoking remote method 'home:getSoftwareMode': Error: dialog unavailable"),
    );
    const { store, ui } = await loadStores();

    await expect(store.getState().bootstrap()).resolves.toBeUndefined();
    expect(store.getState()).toMatchObject({
      mode: 'creator',
      onboardingRequired: false,
      loaded: true,
      loading: false,
      saving: false,
      error: 'dialog unavailable',
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '读取软件工作模式失败',
      detail: 'dialog unavailable',
    });

    // A failed bootstrap counts as loaded, so the read is never retried.
    await store.getState().bootstrap();
    expect(mockApi.home.getSoftwareMode).toHaveBeenCalledTimes(1);
  });
});

describe('software mode store setMode', () => {
  it('persists the mode, updates onboarding and blocks overlapping saves', async () => {
    const { store, ui } = await loadStores();
    store.setState({ mode: 'creator', onboardingRequired: true });
    const pending = deferred<SoftwareModeState>();
    mockApi.home.setSoftwareMode.mockReturnValue(pending.promise);

    const save = store.getState().setMode('player');
    expect(store.getState().saving).toBe(true);
    expect(mockApi.home.setSoftwareMode).toHaveBeenCalledTimes(1);
    expect(mockApi.home.setSoftwareMode).toHaveBeenCalledWith('player');

    const blocked = await store.getState().setMode('creator');
    expect(blocked).toBe(false);
    expect(mockApi.home.setSoftwareMode).toHaveBeenCalledTimes(1);

    pending.resolve(modeState('player', false));
    await expect(save).resolves.toBe(true);
    expect(store.getState()).toMatchObject({
      mode: 'player',
      onboardingRequired: false,
      saving: false,
      error: null,
    });
    expect(ui.getState().notifications).toHaveLength(0);
  });

  it('keeps the previous mode and notifies when saving fails', async () => {
    mockApi.home.setSoftwareMode.mockRejectedValue(
      new Error("Error invoking remote method 'home:setSoftwareMode': Error: settings read-only"),
    );
    const { store, ui } = await loadStores();
    store.setState({ mode: 'creator', onboardingRequired: true });

    await expect(store.getState().setMode('player')).resolves.toBe(false);
    expect(mockApi.home.setSoftwareMode).toHaveBeenCalledWith('player');
    expect(store.getState()).toMatchObject({
      mode: 'creator',
      onboardingRequired: true,
      saving: false,
      error: 'settings read-only',
    });
    expect(ui.getState().notifications).toHaveLength(1);
    expect(ui.getState().notifications[0]).toMatchObject({
      kind: 'error',
      text: '切换工作模式失败',
      detail: 'settings read-only',
    });
  });

  it('strips the Electron remote-method prefix from error messages', async () => {
    const { store } = await loadStores();
    const cases: Array<[string, string]> = [
      ["Error invoking remote method 'home:setSoftwareMode': Error: permission denied", 'permission denied'],
      ["Error invoking remote method 'home:setSoftwareMode': permission denied", 'permission denied'],
      [
        "Error invoking remote method 'outer': Error: Error invoking remote method 'inner': Error: nested failure",
        'nested failure',
      ],
    ];

    for (const [raw, expected] of cases) {
      mockApi.home.setSoftwareMode.mockRejectedValueOnce(new Error(raw));
      await expect(store.getState().setMode('player')).resolves.toBe(false);
      expect(store.getState().error).toBe(expected);
    }
  });
});
