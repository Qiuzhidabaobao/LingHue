import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TREE_WIDTH,
  LAYOUT_STORAGE_KEY,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  TREE_WIDTH_MAX,
  TREE_WIDTH_MIN,
  clampSidebarWidth,
  clampTreeWidth,
  useLayoutStore,
} from '../src/renderer/store/layoutStore';

type LayoutModule = typeof import('../src/renderer/store/layoutStore');

interface FakeStorage {
  data: Map<string, string>;
  writes: string[];
}

/** Installs a minimal localStorage shim (the vitest environment is plain node). */
function installFakeStorage(seed?: string): FakeStorage {
  const data = new Map<string, string>();
  if (seed !== undefined) data.set(LAYOUT_STORAGE_KEY, seed);
  const writes: string[] = [];
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key);
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
  });
  return { data, writes };
}

/**
 * Re-imports the store module so its "read localStorage at init" path runs
 * against the freshly installed storage shim.
 */
async function loadLayoutModule(seed?: string): Promise<{
  module: LayoutModule;
  storage: FakeStorage;
}> {
  vi.resetModules();
  const storage = installFakeStorage(seed);
  const module = await import('../src/renderer/store/layoutStore');
  return { module, storage };
}

beforeEach(() => {
  useLayoutStore.getState().resetLayout();
});

afterEach(() => {
  useLayoutStore.getState().resetLayout();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('clampTreeWidth / clampSidebarWidth', () => {
  it('keeps widths inside the allowed range untouched', () => {
    expect(clampTreeWidth(300)).toBe(300);
    expect(clampTreeWidth(TREE_WIDTH_MIN)).toBe(TREE_WIDTH_MIN);
    expect(clampTreeWidth(TREE_WIDTH_MAX)).toBe(TREE_WIDTH_MAX);
    expect(clampSidebarWidth(400)).toBe(400);
    expect(clampSidebarWidth(SIDEBAR_WIDTH_MIN)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(SIDEBAR_WIDTH_MAX)).toBe(SIDEBAR_WIDTH_MAX);
  });

  it('clamps widths beyond the bounds', () => {
    expect(clampTreeWidth(0)).toBe(TREE_WIDTH_MIN);
    expect(clampTreeWidth(9_999)).toBe(TREE_WIDTH_MAX);
    expect(clampSidebarWidth(0)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(9_999)).toBe(SIDEBAR_WIDTH_MAX);
  });

  it('falls back to the design defaults for NaN / infinity', () => {
    expect(clampTreeWidth(Number.NaN)).toBe(DEFAULT_TREE_WIDTH);
    expect(clampTreeWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_TREE_WIDTH);
    expect(clampTreeWidth(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_TREE_WIDTH);
    expect(clampSidebarWidth(Number.NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });
});

describe('useLayoutStore', () => {
  it('starts from the design defaults', () => {
    const state = useLayoutStore.getState();
    expect(state.treeWidth).toBe(DEFAULT_TREE_WIDTH);
    expect(state.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('applies setter values immediately and clamps them', () => {
    useLayoutStore.getState().setTreeWidth(320);
    useLayoutStore.getState().setSidebarWidth(420);
    expect(useLayoutStore.getState().treeWidth).toBe(320);
    expect(useLayoutStore.getState().sidebarWidth).toBe(420);

    useLayoutStore.getState().setTreeWidth(9_999);
    useLayoutStore.getState().setSidebarWidth(1);
    expect(useLayoutStore.getState().treeWidth).toBe(TREE_WIDTH_MAX);
    expect(useLayoutStore.getState().sidebarWidth).toBe(SIDEBAR_WIDTH_MIN);

    useLayoutStore.getState().setTreeWidth(Number.NaN);
    expect(useLayoutStore.getState().treeWidth).toBe(DEFAULT_TREE_WIDTH);
  });

  it('resetLayout restores both defaults', () => {
    useLayoutStore.getState().setTreeWidth(420);
    useLayoutStore.getState().setSidebarWidth(520);
    useLayoutStore.getState().resetLayout();
    expect(useLayoutStore.getState().treeWidth).toBe(DEFAULT_TREE_WIDTH);
    expect(useLayoutStore.getState().sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('does not throw when localStorage is unavailable', () => {
    // The node test environment normally has no localStorage at all; stub it
    // away explicitly so this test also holds on runtimes that provide one.
    vi.stubGlobal('localStorage', undefined);
    expect(() => {
      useLayoutStore.getState().setTreeWidth(300);
      useLayoutStore.getState().setSidebarWidth(500);
      useLayoutStore.getState().resetLayout();
    }).not.toThrow();
  });
});

describe('layoutStore persistence', () => {
  it('uses the namespaced versioned storage key', () => {
    expect(LAYOUT_STORAGE_KEY).toBe('linghue.layout.v1');
  });

  it('debounces writes to 150ms and restores the stored widths on reload', async () => {
    const { module, storage } = await loadLayoutModule();
    vi.useFakeTimers();

    module.useLayoutStore.getState().setTreeWidth(321);
    module.useLayoutStore.getState().setSidebarWidth(410);
    // Both setters coalesce into one queued write.
    expect(storage.writes).toHaveLength(0);

    vi.advanceTimersByTime(149);
    expect(storage.writes).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(storage.writes).toHaveLength(1);
    expect(JSON.parse(storage.data.get(LAYOUT_STORAGE_KEY) ?? 'null')).toEqual({
      treeWidth: 321,
      sidebarWidth: 410,
    });

    vi.useRealTimers();
    const reloaded = await loadLayoutModule(storage.data.get(LAYOUT_STORAGE_KEY));
    expect(reloaded.module.useLayoutStore.getState().treeWidth).toBe(321);
    expect(reloaded.module.useLayoutStore.getState().sidebarWidth).toBe(410);
  });

  it('resetLayout writes defaults immediately and drops a queued drag write', async () => {
    const { module, storage } = await loadLayoutModule();
    vi.useFakeTimers();

    module.useLayoutStore.getState().setTreeWidth(400);
    vi.advanceTimersByTime(50);
    expect(storage.writes).toHaveLength(0);

    module.useLayoutStore.getState().resetLayout();
    expect(JSON.parse(storage.data.get(LAYOUT_STORAGE_KEY) ?? 'null')).toEqual({
      treeWidth: DEFAULT_TREE_WIDTH,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    });

    // The cancelled timer must not resurrect the dragged width.
    vi.advanceTimersByTime(200);
    expect(storage.writes).toHaveLength(1);
    expect(JSON.parse(storage.data.get(LAYOUT_STORAGE_KEY) ?? 'null')).toEqual({
      treeWidth: DEFAULT_TREE_WIDTH,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    });
  });

  it('clamps stored widths that are outside the allowed range', async () => {
    const { module } = await loadLayoutModule(
      JSON.stringify({ treeWidth: 9_999, sidebarWidth: -100 }),
    );
    expect(module.useLayoutStore.getState().treeWidth).toBe(TREE_WIDTH_MAX);
    expect(module.useLayoutStore.getState().sidebarWidth).toBe(SIDEBAR_WIDTH_MIN);
  });

  it('falls back to defaults for missing / non-numeric fields', async () => {
    const { module } = await loadLayoutModule(
      JSON.stringify({ treeWidth: 'wide', sidebarWidth: null }),
    );
    expect(module.useLayoutStore.getState().treeWidth).toBe(DEFAULT_TREE_WIDTH);
    expect(module.useLayoutStore.getState().sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('falls back to defaults when the stored payload is corrupt', async () => {
    const corrupt = await loadLayoutModule('{not-json');
    expect(corrupt.module.useLayoutStore.getState().treeWidth).toBe(DEFAULT_TREE_WIDTH);
    expect(corrupt.module.useLayoutStore.getState().sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);

    const wrongShape = await loadLayoutModule('[1,2,3]');
    expect(wrongShape.module.useLayoutStore.getState().treeWidth).toBe(DEFAULT_TREE_WIDTH);
    expect(wrongShape.module.useLayoutStore.getState().sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });
});
