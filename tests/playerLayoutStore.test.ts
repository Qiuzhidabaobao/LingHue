import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PLAYER_DETAIL_WIDTH,
  DEFAULT_PLAYER_PACK_WIDTH,
  PLAYER_DETAIL_WIDTH_MAX,
  PLAYER_DETAIL_WIDTH_MIN,
  PLAYER_LAYOUT_STORAGE_KEY,
  PLAYER_PACK_WIDTH_MAX,
  PLAYER_PACK_WIDTH_MIN,
  clampPlayerDetailWidth,
  clampPlayerPackWidth,
  usePlayerLayoutStore,
} from '../src/renderer/store/playerLayoutStore';

type PlayerLayoutModule = typeof import('../src/renderer/store/playerLayoutStore');

interface FakeStorage {
  data: Map<string, string>;
  writes: string[];
}

/** Installs a minimal localStorage shim (the vitest environment is plain node). */
function installFakeStorage(seed?: string): FakeStorage {
  const data = new Map<string, string>();
  if (seed !== undefined) data.set(PLAYER_LAYOUT_STORAGE_KEY, seed);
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
async function loadPlayerLayoutModule(seed?: string): Promise<{
  module: PlayerLayoutModule;
  storage: FakeStorage;
}> {
  vi.resetModules();
  const storage = installFakeStorage(seed);
  const module = await import('../src/renderer/store/playerLayoutStore');
  return { module, storage };
}

beforeEach(() => {
  usePlayerLayoutStore.getState().resetLayout();
});

afterEach(() => {
  usePlayerLayoutStore.getState().resetLayout();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('clampPlayerPackWidth / clampPlayerDetailWidth', () => {
  it('keeps widths inside the allowed range untouched', () => {
    expect(clampPlayerPackWidth(300)).toBe(300);
    expect(clampPlayerPackWidth(PLAYER_PACK_WIDTH_MIN)).toBe(PLAYER_PACK_WIDTH_MIN);
    expect(clampPlayerPackWidth(PLAYER_PACK_WIDTH_MAX)).toBe(PLAYER_PACK_WIDTH_MAX);
    expect(clampPlayerDetailWidth(400)).toBe(400);
    expect(clampPlayerDetailWidth(PLAYER_DETAIL_WIDTH_MIN)).toBe(PLAYER_DETAIL_WIDTH_MIN);
    expect(clampPlayerDetailWidth(PLAYER_DETAIL_WIDTH_MAX)).toBe(PLAYER_DETAIL_WIDTH_MAX);
  });

  it('clamps widths beyond the bounds', () => {
    expect(clampPlayerPackWidth(0)).toBe(PLAYER_PACK_WIDTH_MIN);
    expect(clampPlayerPackWidth(9_999)).toBe(PLAYER_PACK_WIDTH_MAX);
    expect(clampPlayerDetailWidth(0)).toBe(PLAYER_DETAIL_WIDTH_MIN);
    expect(clampPlayerDetailWidth(9_999)).toBe(PLAYER_DETAIL_WIDTH_MAX);
  });

  it('falls back to the player defaults for NaN / infinity', () => {
    expect(clampPlayerPackWidth(Number.NaN)).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(clampPlayerPackWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(clampPlayerPackWidth(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(clampPlayerDetailWidth(Number.NaN)).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
    expect(clampPlayerDetailWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
    expect(clampPlayerDetailWidth(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
  });
});

describe('usePlayerLayoutStore', () => {
  it('starts from the player defaults', () => {
    const state = usePlayerLayoutStore.getState();
    expect(state.packWidth).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(state.detailWidth).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
  });

  it('applies setter values immediately and clamps them', () => {
    usePlayerLayoutStore.getState().setPackWidth(320);
    usePlayerLayoutStore.getState().setDetailWidth(420);
    expect(usePlayerLayoutStore.getState().packWidth).toBe(320);
    expect(usePlayerLayoutStore.getState().detailWidth).toBe(420);

    usePlayerLayoutStore.getState().setPackWidth(9_999);
    usePlayerLayoutStore.getState().setDetailWidth(1);
    expect(usePlayerLayoutStore.getState().packWidth).toBe(PLAYER_PACK_WIDTH_MAX);
    expect(usePlayerLayoutStore.getState().detailWidth).toBe(PLAYER_DETAIL_WIDTH_MIN);

    usePlayerLayoutStore.getState().setPackWidth(Number.NaN);
    expect(usePlayerLayoutStore.getState().packWidth).toBe(DEFAULT_PLAYER_PACK_WIDTH);
  });

  it('resetLayout restores both player defaults', () => {
    usePlayerLayoutStore.getState().setPackWidth(420);
    usePlayerLayoutStore.getState().setDetailWidth(520);
    usePlayerLayoutStore.getState().resetLayout();
    expect(usePlayerLayoutStore.getState().packWidth).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(usePlayerLayoutStore.getState().detailWidth).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
  });

  it('does not throw when localStorage is unavailable', () => {
    // The node test environment normally has no localStorage at all; stub it
    // away explicitly so this test also holds on runtimes that provide one.
    vi.stubGlobal('localStorage', undefined);
    expect(() => {
      usePlayerLayoutStore.getState().setPackWidth(300);
      usePlayerLayoutStore.getState().setDetailWidth(500);
      usePlayerLayoutStore.getState().resetLayout();
    }).not.toThrow();
  });
});

describe('playerLayoutStore persistence', () => {
  it('uses its own namespaced versioned storage key', () => {
    expect(PLAYER_LAYOUT_STORAGE_KEY).toBe('linghue.player-layout.v1');
    expect(PLAYER_LAYOUT_STORAGE_KEY).not.toBe('linghue.layout.v1');
  });

  it('debounces writes to 150ms and restores the stored widths on reload', async () => {
    const { module, storage } = await loadPlayerLayoutModule();
    vi.useFakeTimers();

    module.usePlayerLayoutStore.getState().setPackWidth(321);
    module.usePlayerLayoutStore.getState().setDetailWidth(410);
    // Both setters coalesce into one queued write.
    expect(storage.writes).toHaveLength(0);

    vi.advanceTimersByTime(149);
    expect(storage.writes).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(storage.writes).toHaveLength(1);
    expect(storage.writes[0]).toBe(PLAYER_LAYOUT_STORAGE_KEY);
    expect(JSON.parse(storage.data.get(PLAYER_LAYOUT_STORAGE_KEY) ?? 'null')).toEqual({
      packWidth: 321,
      detailWidth: 410,
    });

    vi.useRealTimers();
    const reloaded = await loadPlayerLayoutModule(storage.data.get(PLAYER_LAYOUT_STORAGE_KEY));
    expect(reloaded.module.usePlayerLayoutStore.getState().packWidth).toBe(321);
    expect(reloaded.module.usePlayerLayoutStore.getState().detailWidth).toBe(410);
  });

  it('resetLayout writes defaults immediately and drops a queued drag write', async () => {
    const { module, storage } = await loadPlayerLayoutModule();
    vi.useFakeTimers();

    module.usePlayerLayoutStore.getState().setPackWidth(400);
    vi.advanceTimersByTime(50);
    expect(storage.writes).toHaveLength(0);

    module.usePlayerLayoutStore.getState().resetLayout();
    expect(JSON.parse(storage.data.get(PLAYER_LAYOUT_STORAGE_KEY) ?? 'null')).toEqual({
      packWidth: DEFAULT_PLAYER_PACK_WIDTH,
      detailWidth: DEFAULT_PLAYER_DETAIL_WIDTH,
    });

    // The cancelled timer must not resurrect the dragged width.
    vi.advanceTimersByTime(200);
    expect(storage.writes).toHaveLength(1);
    expect(JSON.parse(storage.data.get(PLAYER_LAYOUT_STORAGE_KEY) ?? 'null')).toEqual({
      packWidth: DEFAULT_PLAYER_PACK_WIDTH,
      detailWidth: DEFAULT_PLAYER_DETAIL_WIDTH,
    });
  });

  it('clamps stored widths that are outside the allowed range', async () => {
    const { module } = await loadPlayerLayoutModule(
      JSON.stringify({ packWidth: 9_999, detailWidth: -100 }),
    );
    expect(module.usePlayerLayoutStore.getState().packWidth).toBe(PLAYER_PACK_WIDTH_MAX);
    expect(module.usePlayerLayoutStore.getState().detailWidth).toBe(PLAYER_DETAIL_WIDTH_MIN);
  });

  it('falls back to player defaults for missing / non-numeric fields', async () => {
    const { module } = await loadPlayerLayoutModule(
      JSON.stringify({ packWidth: 'wide', detailWidth: null }),
    );
    expect(module.usePlayerLayoutStore.getState().packWidth).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(module.usePlayerLayoutStore.getState().detailWidth).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
  });

  it('falls back to player defaults when the stored payload is corrupt', async () => {
    const corrupt = await loadPlayerLayoutModule('{not-json');
    expect(corrupt.module.usePlayerLayoutStore.getState().packWidth).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(corrupt.module.usePlayerLayoutStore.getState().detailWidth).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);

    const wrongShape = await loadPlayerLayoutModule('[1,2,3]');
    expect(wrongShape.module.usePlayerLayoutStore.getState().packWidth).toBe(DEFAULT_PLAYER_PACK_WIDTH);
    expect(wrongShape.module.usePlayerLayoutStore.getState().detailWidth).toBe(DEFAULT_PLAYER_DETAIL_WIDTH);
  });
});
