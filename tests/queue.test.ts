import { describe, expect, it } from 'vitest';
import type { FileEntry, ProgressState } from '@shared/types';
import {
  buildQueue,
  countProgress,
  displayTexturePath,
  filterBoardFiles,
  groupPathsByDirectory,
  listTextureDirectories,
  normalizeDirectoryPrefix,
  progressStateOf,
} from '../src/renderer/queue/buildQueue';

function file(path: string): FileEntry {
  return { path, size: 1, hash: `h:${path}` };
}

const BLOCK_A = 'assets/minecraft/textures/block/a.png';
const BLOCK_B = 'assets/minecraft/textures/block/b.png';
const ITEM_A = 'assets/minecraft/textures/item/a.png';
const LANG = 'assets/minecraft/lang/zh_cn.json';
const MODEL = 'assets/minecraft/models/block/a.json';
const BLOCKSTATE = 'assets/minecraft/blockstates/a.json';
const MCMETA = 'assets/minecraft/textures/block/a.png.mcmeta';

const files: FileEntry[] = [
  file(ITEM_A),
  file(LANG),
  file(BLOCK_B),
  file(MODEL),
  file(BLOCKSTATE),
  file(BLOCK_A),
  file(MCMETA),
];

const progress: Record<string, { state: ProgressState }> = {
  [BLOCK_B]: { state: 'modified' },
  [ITEM_A]: { state: 'vanilla' },
};

describe('buildQueue (§4.5 绘制范围)', () => {
  it('all: only textures, sorted by path', () => {
    expect(buildQueue(files, progress, 'all')).toEqual([BLOCK_A, BLOCK_B, ITEM_A]);
  });

  it('todo: only unmarked (or explicitly todo) textures', () => {
    expect(buildQueue(files, progress, 'todo')).toEqual([BLOCK_A]);
    // Explicit todo is included; unmarked is todo by default.
    const withTodo = { ...progress, [BLOCK_A]: { state: 'todo' as const } };
    expect(buildQueue(files, withTodo, 'todo')).toEqual([BLOCK_A]);
  });

  it('directory: matches a path prefix and normalises relative prefixes', () => {
    expect(buildQueue(files, progress, 'directory', 'assets/minecraft/textures/block/')).toEqual([
      BLOCK_A,
      BLOCK_B,
    ]);
    expect(buildQueue(files, progress, 'directory', 'textures/block')).toEqual([BLOCK_A, BLOCK_B]);
    expect(buildQueue(files, progress, 'directory', 'assets\\minecraft\\textures\\block')).toEqual([
      BLOCK_A,
      BLOCK_B,
    ]);
    expect(buildQueue(files, progress, 'directory', 'assets/minecraft/textures/item/')).toEqual([ITEM_A]);
    expect(buildQueue(files, progress, 'directory', '')).toEqual([]);
    // Prefix matching is a directory boundary, so a partial segment never matches.
    expect(buildQueue(files, progress, 'directory', 'assets/minecraft/textures/blo')).toEqual([]);
  });

  it('custom: honours the checked set and keeps path order', () => {
    const selected = [ITEM_A, BLOCK_B, BLOCK_A, LANG];
    expect(buildQueue(files, progress, 'custom', '', selected)).toEqual([BLOCK_A, BLOCK_B, ITEM_A]);
    expect(buildQueue(files, progress, 'custom', '', new Set([BLOCK_B]))).toEqual([BLOCK_B]);
    expect(buildQueue(files, progress, 'custom', '', [])).toEqual([]);
  });

  it('is deterministic for file-tree ordering', () => {
    const paths = [
      'assets/minecraft/textures/block/z.png',
      'assets/minecraft/textures/block/A.png',
      'assets/minecraft/textures/block/a.png',
      'assets/minecraft/textures/block/10.png',
      'assets/minecraft/textures/block/2.png',
    ];
    expect(buildQueue(paths, {}, 'all')).toEqual([
      'assets/minecraft/textures/block/10.png',
      'assets/minecraft/textures/block/2.png',
      'assets/minecraft/textures/block/A.png',
      'assets/minecraft/textures/block/a.png',
      'assets/minecraft/textures/block/z.png',
    ]);
  });

  it('accepts bare path strings and removes duplicates', () => {
    expect(buildQueue([BLOCK_A, BLOCK_A, ITEM_A], {}, 'all')).toEqual([BLOCK_A, ITEM_A]);
  });
});

describe('progress / board helpers', () => {
  it('defaults unmarked paths to todo', () => {
    expect(progressStateOf(progress, BLOCK_A)).toBe('todo');
    expect(progressStateOf(progress, BLOCK_B)).toBe('modified');
  });

  it('counts only textures', () => {
    expect(countProgress(files, progress)).toEqual({ todo: 1, modified: 1, vanilla: 1, finished: 0 });
  });

  it('filters the board by state and search', () => {
    expect(filterBoardFiles(files, progress, 'todo').map((entry) => entry.path)).toEqual([BLOCK_A]);
    expect(filterBoardFiles(files, progress, 'modified').map((entry) => entry.path)).toEqual([BLOCK_B]);
    expect(filterBoardFiles(files, progress, 'all', 'item').map((entry) => entry.path)).toEqual([ITEM_A]);
    expect(filterBoardFiles(files, progress, 'all', 'block')).toEqual([
      file(BLOCK_A),
      file(BLOCK_B),
    ]);
  });

  it('strips the texture root for display', () => {
    expect(displayTexturePath(BLOCK_A)).toBe('block/a.png');
    expect(displayTexturePath('assets/mymod/textures/gui/x.png')).toBe('gui/x.png');
    expect(displayTexturePath('assets/minecraft/textures')).toBe('.');
    expect(displayTexturePath(LANG)).toBe(LANG);
  });

  it('groups paths by directory and filters by query', () => {
    const groups = groupPathsByDirectory([BLOCK_A, BLOCK_B, ITEM_A, LANG]);
    expect(groups.map((group) => group.directory)).toEqual([
      'assets/minecraft/textures/block',
      'assets/minecraft/textures/item',
    ]);
    expect(groups[0].paths).toEqual([BLOCK_A, BLOCK_B]);
    const filtered = groupPathsByDirectory([BLOCK_A, BLOCK_B, ITEM_A], 'b.png');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].paths).toEqual([BLOCK_B]);
  });

  it('lists directory suggestions with a trailing slash', () => {
    expect(listTextureDirectories([BLOCK_A, BLOCK_B, ITEM_A])).toEqual([
      'assets/minecraft/textures/block/',
      'assets/minecraft/textures/item/',
    ]);
    expect(normalizeDirectoryPrefix('textures/block')).toBe('assets/minecraft/textures/block/');
    expect(normalizeDirectoryPrefix('assets/minecraft/textures/block')).toBe(
      'assets/minecraft/textures/block/',
    );
    expect(normalizeDirectoryPrefix('  ')).toBe('');
  });
});
