import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HSPLIT_BAR_HEIGHT,
  clampSplitSize,
  clearSplitSize,
  readSplitSize,
  writeSplitSize,
} from '../src/renderer/utils/splitPrefs';

interface FakeStorage {
  data: Map<string, string>;
  writes: string[];
}

/** Minimal localStorage shim (the vitest environment is plain node). */
function installFakeStorage(): FakeStorage {
  const data = new Map<string, string>();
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('clampSplitSize', () => {
  it('keeps a size that leaves both panes usable', () => {
    expect(clampSplitSize(300, 800, 120, 120)).toBe(300);
  });

  it('never goes below the upper pane minimum', () => {
    expect(clampSplitSize(20, 800, 120, 120)).toBe(120);
    expect(clampSplitSize(Number.NaN, 800, 120, 120)).toBe(120);
  });

  it('leaves the lower pane its minimum plus the divider height', () => {
    expect(clampSplitSize(900, 800, 120, 160)).toBe(800 - 160 - HSPLIT_BAR_HEIGHT);
  });

  it('only clamps from below while the container height is unknown', () => {
    expect(clampSplitSize(900, 0, 120, 160)).toBe(900);
    expect(clampSplitSize(10, 0, 120, 160)).toBe(120);
  });

  it('rounds fractional drag positions', () => {
    expect(clampSplitSize(300.6, 800, 120, 120)).toBe(301);
  });
});

describe('splitPrefs persistence', () => {
  it('round-trips a finite positive height', () => {
    installFakeStorage();
    writeSplitSize('model.textureLibrary', 328.4);
    expect(readSplitSize('model.textureLibrary')).toBe(328);
  });

  it('ignores invalid / non-positive writes and reads', () => {
    const storage = installFakeStorage();
    writeSplitSize('x', Number.NaN);
    writeSplitSize('x', 0);
    writeSplitSize('x', -12);
    expect(storage.writes).toHaveLength(0);
    expect(readSplitSize('x')).toBeNull();

    storage.data.set('linghue.split.x', 'not-a-number');
    expect(readSplitSize('x')).toBeNull();
  });

  it('clears a stored height', () => {
    installFakeStorage();
    writeSplitSize('x', 240);
    expect(readSplitSize('x')).toBe(240);
    clearSplitSize('x');
    expect(readSplitSize('x')).toBeNull();
  });

  it('does not throw when localStorage is unavailable', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => {
      writeSplitSize('x', 300);
      expect(readSplitSize('x')).toBeNull();
      clearSplitSize('x');
    }).not.toThrow();
  });
});
