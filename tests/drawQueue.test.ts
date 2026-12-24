import { describe, expect, it } from 'vitest';
import type { FileEntry, ProgressState } from '@shared/types';
import {
  DEFAULT_COMPARE_FOLDER,
  KNOWN_COMPARE_FOLDERS,
  buildDrawQueue,
  buildDrawQueueBoardItems,
  computeQueueProgress,
  countDrawQueueBoardItems,
  displayQueueState,
  filterDrawQueueBoardItems,
  isQueueItemCompleted,
  isQueueItemInFolder,
  listCompareFolders,
  normalizeCompareFolder,
  normalizeDrawQueue,
  normalizeDirectoryPrefix,
} from '../src/shared/drawQueue';

function file(path: string, hash = `h:${path}`): FileEntry {
  return { path, size: 1, hash };
}

const BLOCK_A = 'assets/minecraft/textures/block/a.png';
const BLOCK_B = 'assets/minecraft/textures/block/b.png';
const BLOCK_C = 'assets/minecraft/textures/block/c.png';
const MCMETA = 'assets/minecraft/textures/block/a.png.mcmeta';
const ITEM_D = 'assets/minecraft/textures/item/d.png';
const MODEL_A = 'assets/minecraft/models/block/a.json';
const BLOCKSTATE_A = 'assets/minecraft/blockstates/a.json';
const LANG_EN = 'assets/minecraft/lang/en_us.json';

const referenceFiles: FileEntry[] = [
  file(BLOCK_A),
  file(BLOCK_B),
  file(MCMETA),
  file(MODEL_A),
  file(BLOCKSTATE_A),
  file(LANG_EN),
];

const projectFiles: FileEntry[] = [file(BLOCK_A), file(ITEM_D), file(MODEL_A)];

describe('compare folder helpers', () => {
  it('normalizes reference folders to a category prefix', () => {
    expect(normalizeCompareFolder(undefined)).toBe(DEFAULT_COMPARE_FOLDER);
    expect(normalizeCompareFolder('  ')).toBe(DEFAULT_COMPARE_FOLDER);
    expect(normalizeCompareFolder('textures')).toBe('textures');
    expect(normalizeCompareFolder('assets/minecraft/textures/block')).toBe('textures/block');
    expect(normalizeCompareFolder('Textures\\Block\\')).toBe('textures/block');
  });

  it('lists existing folders with the known categories first', () => {
    const folders = listCompareFolders(referenceFiles);
    expect(folders.slice(0, 4)).toEqual(['textures', 'models', 'blockstates', 'lang']);
    expect(folders).toContain('textures/block');
    expect(folders).toContain('models/block');
    // The default folder is always offered, even for an empty pack.
    expect(listCompareFolders([])).toEqual([...KNOWN_COMPARE_FOLDERS]);
  });

  it('accepts PNG textures and rejects animation metadata', () => {
    expect(isQueueItemInFolder(BLOCK_A, 'textures')).toBe(true);
    expect(isQueueItemInFolder(BLOCK_A, 'textures/block')).toBe(true);
    expect(isQueueItemInFolder(BLOCK_A, 'textures/item')).toBe(false);
    expect(isQueueItemInFolder(MCMETA, 'textures')).toBe(false);
    expect(isQueueItemInFolder(MODEL_A, 'models')).toBe(true);
    expect(isQueueItemInFolder(LANG_EN, 'lang')).toBe(true);
  });
});

describe('normalizeDrawQueue', () => {
  it('returns undefined for missing / invalid values', () => {
    expect(normalizeDrawQueue(undefined)).toBeUndefined();
    expect(normalizeDrawQueue(null)).toBeUndefined();
    expect(normalizeDrawQueue([])).toBeUndefined();
    expect(normalizeDrawQueue('textures')).toBeUndefined();
  });

  it('normalizes items, index, folder, visibility and source', () => {
    const queue = normalizeDrawQueue({
      items: [BLOCK_A, BLOCK_A, 'assets\\minecraft\\textures\\block\\b.png', 42, ''],
      index: 99,
      createdAt: '2026-12-05T00:00:00.000Z',
      compareFolder: 'Textures/Block',
      visibleInTree: false,
      source: {
        kind: 'reference',
        referencePath: 'C:/vanilla.jar',
        referenceImportedAt: '2026-12-01T00:00:00.000Z',
        folder: 'assets/minecraft/textures',
        scope: 'directory',
        directory: 'textures/block',
      },
    });
    expect(queue).toBeDefined();
    expect(queue!.items).toEqual([BLOCK_A, BLOCK_B]);
    expect(queue!.index).toBe(1);
    expect(queue!.compareFolder).toBe('textures/block');
    expect(queue!.visibleInTree).toBe(false);
    expect(queue!.source).toMatchObject({
      kind: 'reference',
      referencePath: 'C:/vanilla.jar',
      folder: 'textures',
      scope: 'directory',
      directory: 'textures/block',
    });
  });

  it('defaults visibility, index and source for partial objects', () => {
    const queue = normalizeDrawQueue({ items: [BLOCK_A], index: -5 })!;
    expect(queue.index).toBe(0);
    expect(queue.visibleInTree).toBe(true);
    expect(queue.compareFolder).toBe(DEFAULT_COMPARE_FOLDER);
    expect(queue.source).toEqual({ kind: 'project', folder: DEFAULT_COMPARE_FOLDER, scope: 'all' });
    expect(Number.isNaN(Date.parse(queue.createdAt))).toBe(false);
  });
});

describe('buildDrawQueue', () => {
  it('defaults to PNG textures from the reference pack', () => {
    const project = [file(BLOCK_A), file(MODEL_A)];
    const result = buildDrawQueue({ projectFiles: project, referenceFiles });
    expect(result.usedReference).toBe(true);
    expect(result.items).toEqual([BLOCK_A, BLOCK_B]);
  });

  it('unions project-only files so custom assets can be queued', () => {
    const result = buildDrawQueue({
      projectFiles: [...projectFiles, file(ITEM_D)],
      referenceFiles,
      compareFolder: 'textures',
    });
    expect(result.items).toContain(ITEM_D);
  });

  it('todo scope includes unfinished existing and modified files', () => {
    const progress: Record<string, { state: ProgressState }> = {
      [BLOCK_B]: { state: 'modified' },
    };
    expect(buildDrawQueue({ projectFiles, referenceFiles, progress, scope: 'todo' }).items).toEqual([BLOCK_A, BLOCK_B, ITEM_D]);
    const withMissingInProject = projectFiles.filter((entry) => entry.path !== BLOCK_A);
    expect(
      buildDrawQueue({ projectFiles: withMissingInProject, referenceFiles, progress, scope: 'todo' }).items,
    ).toEqual([BLOCK_A, BLOCK_B, ITEM_D]);
  });

  it('directory scope matches a normalized path prefix', () => {
    expect(
      buildDrawQueue({
        projectFiles,
        referenceFiles,
        scope: 'directory',
        directory: 'textures/block',
      }).items,
    ).toEqual([BLOCK_A, BLOCK_B]);
    expect(
      buildDrawQueue({ projectFiles, referenceFiles, scope: 'directory', directory: 'textures/item' }).items,
    ).toEqual([ITEM_D]);
    expect(normalizeDirectoryPrefix('textures/block')).toBe('assets/minecraft/textures/block/');
  });

  it('custom scope honours the checked set', () => {
    expect(
      buildDrawQueue({
        projectFiles,
        referenceFiles,
        scope: 'custom',
        customSelected: [BLOCK_B, 'missing.png'],
      }).items,
    ).toEqual([BLOCK_B]);
  });

  it('other comparison folders include their editable assets', () => {
    expect(
      buildDrawQueue({ projectFiles, referenceFiles, compareFolder: 'models' }).items,
    ).toEqual([MODEL_A]);
    expect(
      buildDrawQueue({ projectFiles, referenceFiles, compareFolder: 'blockstates' }).items,
    ).toEqual([BLOCKSTATE_A]);
    expect(buildDrawQueue({ projectFiles, referenceFiles, compareFolder: 'lang' }).items).toEqual([LANG_EN]);
  });

  it('falls back to project files when no reference pack is imported', () => {
    const result = buildDrawQueue({ projectFiles, referenceFiles: [] });
    expect(result.usedReference).toBe(false);
    expect(result.items).toEqual([BLOCK_A, ITEM_D]);
  });

  it('replaces the previous queue instead of appending', () => {
    const first = buildDrawQueue({ projectFiles, referenceFiles }).items;
    const second = buildDrawQueue({
      projectFiles,
      referenceFiles,
      scope: 'custom',
      customSelected: [BLOCK_B],
    }).items;
    expect(first).not.toEqual(second);
    expect(second).toEqual([BLOCK_B]);
  });
});

describe('queue progress', () => {
  const items = [BLOCK_A, BLOCK_B, ITEM_D];
  const progress: Record<string, { state: ProgressState }> = {
    [BLOCK_B]: { state: 'modified' },
  };

  it('counts coverage separately from explicit completion', () => {
    const summary = computeQueueProgress(items, projectFiles, progress);
    // BLOCK_A + ITEM_D exist in the project, BLOCK_B is marked.
    expect(summary).toEqual({ covered: 2, coverage: 67, completed: 0, total: 3, percent: 0 });
  });

  it('reports 0% for an empty queue', () => {
    expect(computeQueueProgress([], projectFiles, progress)).toEqual({ covered: 0, coverage: 0, completed: 0, total: 0, percent: 0 });
  });

  it('rounds the percentage', () => {
    const project = [file(BLOCK_A)];
    expect(computeQueueProgress(items, project, {[BLOCK_A]: {state:"finished"},[BLOCK_B]:{state:"vanilla"}}).percent).toBe(67);
    expect(isQueueItemCompleted(BLOCK_A, progress, project)).toBe(false);
    expect(isQueueItemCompleted(BLOCK_C, progress, project)).toBe(false);
  });

  it('builds board rows with project/reference flags and filters them', () => {
    const rows = buildDrawQueueBoardItems(items, [file(BLOCK_A)], [file(BLOCK_B), file(ITEM_D)], progress);
    expect(rows.map((row) => [row.path, row.inProject, row.inReference, row.state])).toEqual([
      [BLOCK_A, true, false, 'todo'],
      [BLOCK_B, false, true, 'modified'],
      [ITEM_D, false, true, 'todo'],
    ]);
    expect(filterDrawQueueBoardItems(rows, 'modified').map((row) => row.path)).toEqual([BLOCK_B]);
    expect(filterDrawQueueBoardItems(rows, 'all', 'item').map((row) => row.path)).toEqual([ITEM_D]);
  });
});

describe('board display states', () => {
  // One row per display class:
  // - BLOCK_A: unmarked but already in the project → done
  // - BLOCK_B: marked modified
  // - BLOCK_C: marked vanilla
  // - ITEM_D: unmarked and missing from the project → todo
  const progress: Record<string, { state: ProgressState }> = {
    [BLOCK_B]: { state: 'modified' },
    [BLOCK_C]: { state: 'vanilla' },
  };
  const project = [file(BLOCK_A)];
  const reference = [file(BLOCK_B), file(BLOCK_C), file(ITEM_D)];
  const rows = buildDrawQueueBoardItems(
    [BLOCK_A, BLOCK_B, BLOCK_C, ITEM_D],
    project,
    reference,
    progress,
  );

  it('classifies each row into exactly one of the four display states', () => {
    expect(rows.map(displayQueueState)).toEqual(['existing', 'modified', 'vanilla', 'todo']);
    expect(new Set(rows.map(displayQueueState)).size).toBe(4);
  });

  it('counts the four display states exclusively and sums to the queue length', () => {
    const counts = countDrawQueueBoardItems(rows);
    expect(counts).toEqual({ todo: 1, existing: 1, finished: 0, modified: 1, vanilla: 1 });
    const sum = counts.todo + counts.existing + counts.finished + counts.modified + counts.vanilla;
    expect(sum).toBe(rows.length);
    expect(sum).toBe(4);
  });

  it('does not count marked modified/vanilla rows as done when the file is in the project', () => {
    const markedOnly = buildDrawQueueBoardItems(
      [BLOCK_B, BLOCK_C],
      [file(BLOCK_B), file(BLOCK_C)],
      reference,
      progress,
    );
    // Both files exist in the project, but their explicit marks still win.
    expect(markedOnly.map((row) => row.completed)).toEqual([false,true]);
    expect(countDrawQueueBoardItems(markedOnly)).toEqual({
      todo: 0,
      existing: 0, finished: 0,
      modified: 1,
      vanilla: 1,
    });
  });

  it('includes all entries, including existing rows', () => {
    expect(filterDrawQueueBoardItems(rows, 'all').map((row) => row.path)).toEqual([
      BLOCK_A,
      BLOCK_B,
      BLOCK_C,
      ITEM_D,
    ]);
    expect(filterDrawQueueBoardItems(rows, 'existing').map((row) => row.path)).toEqual([BLOCK_A]);
    expect(filterDrawQueueBoardItems(rows, 'todo').map((row) => row.path)).toEqual([ITEM_D]);
    expect(filterDrawQueueBoardItems(rows, 'modified').map((row) => row.path)).toEqual([BLOCK_B]);
    expect(filterDrawQueueBoardItems(rows, 'vanilla').map((row) => row.path)).toEqual([BLOCK_C]);
  });

  it('stacks the search query with the display-state filter', () => {
    expect(filterDrawQueueBoardItems(rows, 'all', 'block').map((row) => row.path)).toEqual([
      BLOCK_A,
      BLOCK_B,
      BLOCK_C,
    ]);
    expect(filterDrawQueueBoardItems(rows, 'all', 'block/a').map(row=>row.path)).toEqual([BLOCK_A]);
    // The same query under `done` finds it.
    expect(filterDrawQueueBoardItems(rows, 'existing', 'block/a').map((row) => row.path)).toEqual([
      BLOCK_A,
    ]);
    // State + query must both match.
    expect(filterDrawQueueBoardItems(rows, 'todo', 'item').map((row) => row.path)).toEqual([
      ITEM_D,
    ]);
    expect(filterDrawQueueBoardItems(rows, 'todo', 'block')).toEqual([]);
    expect(filterDrawQueueBoardItems(rows, 'modified', 'item')).toEqual([]);
  });
});

it('includes native Bedrock paths, supports directory scope and handles deleted finished items', () => {
 const files = ['textures/blocks/stone.png','textures/items/axe.png'];
 expect(buildDrawQueue({projectFiles: files}).items).toEqual(files);
 expect(buildDrawQueue({projectFiles: files, scope:'directory', directory:'textures/items'}).items).toEqual([files[1]]);
 expect(computeQueueProgress(files, files, {})).toMatchObject({coverage:100, percent:0});
 expect(buildDrawQueue({scope:'todo',projectFiles:[files[0]],referenceFiles:files, progress:Object.fromEntries(files.map(f=>[f,{state:'finished' as const}]))}).items).toEqual([files[1]]);
});
