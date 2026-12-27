import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packZip } from '@main/utils/zip';
import type { ZipEntry } from '@main/utils/zip';
import { PlayerWorkspaceService } from '@main/services/playerWorkspace';
import type { PlayerImportProgress, PlayerImportResult } from '@shared/player';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-player-import-progress-'));
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

const encoder = new TextEncoder();

const STONE_A = new Uint8Array([0x41, 0x01, 0x02, 0x03]);
const SHARED_A = new Uint8Array([0x53, 0x0a, 0x0b]);
const STONE_B = new Uint8Array([0x42, 0x11, 0x12, 0x13]);
const SWORD_B = new Uint8Array([0x57, 0x14, 0x15]);

function jsonEntry(entryPath: string, value: unknown): ZipEntry {
  return { path: entryPath, data: encoder.encode(JSON.stringify(value)) };
}

function metaEntry(packFormat: number, description: string): ZipEntry {
  return jsonEntry('pack.mcmeta', { pack: { pack_format: packFormat, description } });
}

function packAEntries(): ZipEntry[] {
  return [
    metaEntry(46, 'Pack A'),
    { path: 'assets/minecraft/textures/block/stone.png', data: STONE_A },
    { path: 'assets/minecraft/textures/block/shared.png', data: SHARED_A },
    { path: 'assets/minecraft/textures/block/dirt.png', data: new Uint8Array([0x44, 0x0c]) },
    jsonEntry('assets/minecraft/blockstates/stone.json', {
      variants: { '': { model: 'minecraft:block/stone' } },
    }),
    jsonEntry('assets/minecraft/models/block/stone.json', {
      parent: 'minecraft:block/cube_all',
      textures: { all: 'block/shared' },
    }),
  ];
}

function packBEntries(): ZipEntry[] {
  return [
    metaEntry(15, 'Pack B'),
    { path: 'assets/minecraft/textures/block/stone.png', data: STONE_B },
    { path: 'assets/minecraft/textures/item/diamond_sword.png', data: SWORD_B },
    jsonEntry('assets/minecraft/models/item/diamond_sword.json', {
      parent: 'minecraft:item/generated',
      textures: { layer0: 'minecraft:item/diamond_sword' },
    }),
    jsonEntry('assets/minecraft/items/diamond_sword.json', {
      model: { type: 'minecraft:model', model: 'minecraft:item/diamond_sword' },
    }),
  ];
}

async function writePackFiles(root: string, entries: readonly ZipEntry[]): Promise<void> {
  for (const entry of entries) {
    const target = path.join(root, ...entry.path.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, entry.data);
  }
}

interface Fixtures {
  zipA: string;
  folderB: string;
}

async function createFixtures(): Promise<Fixtures> {
  const sources = path.join(tempRoot, 'sources');
  await fs.mkdir(sources, { recursive: true });
  const folderB = path.join(sources, 'PackB');
  await writePackFiles(folderB, packBEntries());
  const zipA = path.join(sources, 'PackA.zip');
  await fs.writeFile(zipA, packZip(packAEntries()));
  return { zipA, folderB };
}

function createService(name: string): PlayerWorkspaceService {
  return new PlayerWorkspaceService(path.join(tempRoot, name));
}

function comparable(result: PlayerImportResult): unknown {
  const strip = (pack: PlayerImportResult['imported'][number]) => ({
    name: pack.name,
    description: pack.description,
    sourcePath: pack.sourcePath,
    sourceName: pack.sourceName,
    sourceKind: pack.sourceKind,
    fileCount: pack.fileCount,
    bytes: pack.bytes,
    declaredFormats: pack.declaredFormats,
  });
  return {
    imported: result.imported.map(strip),
    failures: result.failures,
    packs: result.state.packs.map(strip),
    selections: result.state.selections,
    mixedPackNames: result.state.mixedPackNames,
    defaultPackName: result.state.defaultPackName,
    selectedFileCount: result.state.selectedFileCount,
  };
}

function assertMonotonicWithinSource(events: readonly PlayerImportProgress[]): void {
  for (let position = 1; position < events.length; position += 1) {
    const previous = events[position - 1]!;
    const current = events[position]!;
    if (previous.index !== current.index) continue;
    expect(current.percent).toBeGreaterThanOrEqual(previous.percent);
  }
}

describe('player import progress', () => {
  it('reports ordered ZIP and folder progress without changing import results', async () => {
    const fixtures = await createFixtures();
    const events: PlayerImportProgress[] = [];
    const service = createService('progress');
    const result = await service.importPacks(
      { sourcePaths: [fixtures.zipA, fixtures.folderB] },
      undefined,
      (progress) => {
        events.push(progress);
      },
    );

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.total === 2)).toBe(true);
    expect(new Set(events.map((event) => event.index))).toEqual(new Set([0, 1]));
    for (const event of events) {
      expect(event.percent).toBeGreaterThanOrEqual(0);
      expect(event.percent).toBeLessThanOrEqual(100);
      expect(event.index).toBeGreaterThanOrEqual(0);
      expect(event.index).toBeLessThan(event.total);
      expect(['PackA', 'PackB']).toContain(event.sourceName);
    }
    assertMonotonicWithinSource(events);

    const messages = events.map((event) => event.message);
    expect(messages).toContain('正在读取 PackA 材质包');
    expect(messages).toContain('正在读取 PackB 材质包');
    expect(messages).toContain('正在解包 PackA 材质包');
    expect(messages).toContain('正在复制 PackB 材质包');
    expect(messages).toContain('正在解析 PackA 材质包');
    expect(messages).toContain('正在解析 PackB 材质包');
    expect(messages).toContain('已解析 PackA 材质包');
    expect(messages).toContain('已解析 PackB 材质包');
    expect(messages).toContain('材质包导入完成');
    expect(events.filter((event) => event.message === '正在解析 PackA 材质包').length).toBeLessThan(8);
    expect(events[events.length - 1]!.percent).toBe(100);

    expect(result.failures).toEqual([]);
    expect(result.imported.map((pack) => pack.name)).toEqual(['PackA', 'PackB']);
    expect(result.imported.map((pack) => pack.sourceKind)).toEqual(['archive', 'folder']);
    expect(result.imported.map((pack) => pack.sourceName)).toEqual(['PackA.zip', 'PackB']);

    const baseline = await createService('baseline').importPacks({
      sourcePaths: [fixtures.zipA, fixtures.folderB],
    });
    expect(comparable(result)).toEqual(comparable(baseline));
  });

  it('reports progress for valid and failing sources in the same batch', async () => {
    const fixtures = await createFixtures();
    const missing = path.join(tempRoot, 'MissingPack');
    const bedrockFolder = path.join(tempRoot, 'BedrockPack');
    await writePackFiles(bedrockFolder, [
      jsonEntry('manifest.json', {
        format_version: 2,
        header: { name: 'Bedrock' },
        modules: [{ type: 'resources' }],
      }),
      { path: 'textures/block/stone.png', data: new Uint8Array([1, 2, 3]) },
    ]);
    const events: PlayerImportProgress[] = [];
    const service = createService('mixed');
    const result = await service.importPacks(
      { sourcePaths: [bedrockFolder, fixtures.zipA, missing] },
      undefined,
      (progress) => {
        events.push(progress);
      },
    );

    expect(result.imported.map((pack) => pack.name)).toEqual(['PackA']);
    expect(result.failures.map((failure) => failure.sourcePath)).toEqual([
      path.resolve(bedrockFolder),
      path.resolve(missing),
    ]);
    expect(result.failures[0]!.message).toContain('仅支持 Java');
    expect(result.failures[1]!.message).toContain('路径不存在');
    expect(result.state.packs.map((pack) => pack.name)).toEqual(['PackA']);

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.total === 3)).toBe(true);
    expect(new Set(events.map((event) => event.index))).toEqual(new Set([0, 1, 2]));
    assertMonotonicWithinSource(events);
    expect(events.some((event) => event.index === 0 && event.message === '无法导入 BedrockPack 材质包')).toBe(true);
    expect(events.some((event) => event.index === 1 && event.message === '正在解析 PackA 材质包')).toBe(true);
    expect(events.some((event) => event.index === 2 && event.message === '无法导入 MissingPack 材质包')).toBe(true);
    expect(events[events.length - 1]!.percent).toBe(100);
    expect(events[events.length - 1]!.message).toBe('材质包导入完成');
  });

  it('ignores exceptions thrown by the progress listener', async () => {
    const fixtures = await createFixtures();
    const service = createService('throwing');
    const result = await service.importPacks(
      { sourcePaths: [fixtures.zipA] },
      undefined,
      () => {
        throw new Error('progress listener failed');
      },
    );
    expect(result.failures).toEqual([]);
    expect(result.imported.map((pack) => pack.name)).toEqual(['PackA']);
  });
});
