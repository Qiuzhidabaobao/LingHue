import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  BUILTIN_VERSIONS,
  VersionService,
  compareVersionIds,
  mergeVersionData,
  parseRemoteVersionData,
} from '@main/services/versionService';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';

describe('version data (§4.2)', () => {
  it('orders versions numerically, including 26.x', () => {
    expect(compareVersionIds('1.21.9', '1.21.10')).toBeLessThan(0);
    expect(compareVersionIds('1.13', '1.12.2')).toBeGreaterThan(0);
    expect(compareVersionIds('26.3', '1.21.11')).toBeGreaterThan(0);
    expect(compareVersionIds('26.1', '26.2')).toBeLessThan(0);
  });

  it('parses a mcmeta-shaped release list', () => {
    const parsed = parseRemoteVersionData([
      { id: '26.3', type: 'release', resource_pack_version: 97 },
      { id: '1.21.11', type: 'release', resource_pack_version: 75 },
      { id: '26.4-pre-1', type: 'snapshot', resource_pack_version: 104 },
      { id: '1.21.10', type: 'release', resource_pack_version: 69 },
    ])!;
    expect(parsed.java?.map((v) => v.id)).toEqual(['1.21.10', '1.21.11', '26.3']);
    expect(parsed.java?.find((v) => v.id === '26.3')?.packFormat).toBe(97);
    expect(parsed.java?.find((v) => v.id === '1.21.10')?.langFormat).toBe('json');
    expect(parsed.java?.map((v) => v.order)).toEqual([1, 2, 3]);
  });

  it('parses our own version-data schema', () => {
    const parsed = parseRemoteVersionData({
      formatVersion: 1,
      source: 'test',
      java: [{ id: '99.1', label: '99.1', packFormat: 999, langFormat: 'json', order: 1 }],
      bedrock: [],
    })!;
    expect(parsed.java?.[0]?.packFormat).toBe(999);
  });

  it('returns null for unrecognizable payloads', () => {
    expect(parseRemoteVersionData({ hello: 'world' })).toBeNull();
    expect(parseRemoteVersionData(null)).toBeNull();
  });

  it('merges remote entries without dropping built-in older versions', () => {
    const remote = parseRemoteVersionData([
      { id: '1.21.11', type: 'release', resource_pack_version: 75 },
      { id: '26.3', type: 'release', resource_pack_version: 97 },
    ])!;
    const merged = mergeVersionData(BUILTIN_VERSION_DATA, remote, 'https://example.test/data.json');
    expect(merged.source).toBe('https://example.test/data.json');
    expect(merged.java.some((v) => v.id === '1.8')).toBe(true);
    expect(merged.java.some((v) => v.id === '26.3')).toBe(true);
    expect(merged.java.find((v) => v.id === '26.3')?.packFormat).toBe(97);
    expect(merged.java.map((v) => v.order)).toEqual(merged.java.map((_, index) => index + 1));
    expect(merged.pathTransforms.length).toBeGreaterThan(0);
  });

  it('falls back to the built-in table when the cache is empty', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-versions-'));
    const service = new VersionService(dir);
    const data = await service.load();
    expect(data.java.length).toBe(BUILTIN_VERSIONS.java.length);
    expect(data.source).toBe('builtin');
    expect(service.findJava('1.21.4')?.packFormat).toBe(46);
    expect(service.findJava('26.3')?.packFormat).toBe(97);
    expect(service.findBedrock('1.21.0')).toBeTruthy();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('validates the live community source when reachable', async () => {
    let raw: unknown;
    try {
      const response = await fetch(
        'https://raw.githubusercontent.com/misode/mcmeta/summary/versions/data.json',
        { signal: AbortSignal.timeout(8000) },
      );
      if (!response.ok) return;
      raw = await response.json();
    } catch {
      return; // offline: the built-in fallback is covered above
    }
    const parsed = parseRemoteVersionData(raw);
    expect(parsed).not.toBeNull();
    expect((parsed!.java ?? []).length).toBeGreaterThan(30);
  });
});
