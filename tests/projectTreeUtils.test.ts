import { describe, expect, it } from 'vitest';
import type { ProjectOverlayInfo } from '@shared/types';
import {
  collectTextureEntries,
  collectVisibleFilePaths,
  fileNameOf,
  findOverlayForPath,
  galleryPageCount,
  groupTextureEntries,
  hasMoreGalleryItems,
  isTexturePath,
  overlayBadgeText,
  overlayTooltip,
  shortenGroupLabel,
  sliceGalleryPage,
} from '@renderer/components/projectTreeUtils';

const overlays: ProjectOverlayInfo[] = [
  { directory: '1.21.2', minFormat: 57, maxFormat: 57 },
  { directory: '1.20.6', minFormat: 48, maxFormat: 48, description: '旧版兼容' },
  { directory: '1.21.4', minFormat: null, maxFormat: null },
];

describe('path helpers', () => {
  it('detects png textures and extracts display names', () => {
    expect(isTexturePath('assets/minecraft/textures/block/stone.png')).toBe(true);
    expect(isTexturePath('assets/minecraft/textures/block/STONE.PNG')).toBe(true);
    expect(isTexturePath('assets/minecraft/models/block/stone.json')).toBe(false);
    expect(fileNameOf('1.21.2/assets/minecraft/textures/block/stone.png')).toBe('stone.png');
    expect(fileNameOf('stone.png')).toBe('stone.png');
  });

  it('filters non-textures, maps bedrock paths and sorts entries', () => {
    const bedrock = new Map([['assets/minecraft/textures/block/b.png', 'textures/blocks/b.png']]);
    const entries = collectTextureEntries(
      [
        { path: 'assets/minecraft/textures/block/b.png' },
        { path: 'assets/minecraft/textures/block/a.png' },
        { path: 'assets/minecraft/models/block/a.json' },
      ],
      bedrock,
    );
    expect(entries.map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/block/a.png',
      'assets/minecraft/textures/block/b.png',
    ]);
    expect(entries[1]?.displayPath).toBe('textures/blocks/b.png');
  });
});

describe('gallery grouping', () => {
  it('groups by directory, shortens labels and keeps group order stable', () => {
    const groups = groupTextureEntries([
      { path: 'assets/minecraft/textures/item/a.png', displayPath: 'assets/minecraft/textures/item/a.png' },
      { path: 'assets/minecraft/textures/block/stone.png', displayPath: 'assets/minecraft/textures/block/stone.png' },
      { path: 'assets/minecraft/textures/block/dirt.png', displayPath: 'assets/minecraft/textures/block/dirt.png' },
    ]);
    expect(groups.map((group) => group.label)).toEqual(['textures/block', 'textures/item']);
    expect(groups[0]?.items).toHaveLength(2);
    expect(groups[0]?.overlay).toBeNull();
  });

  it('shortens long and overlay-prefixed directories', () => {
    expect(shortenGroupLabel('')).toBe('(pack 根目录)');
    expect(shortenGroupLabel('assets/minecraft/textures/block')).toBe('textures/block');
    expect(shortenGroupLabel('1.21.2/assets/minecraft/textures/block')).toBe('1.21.2/textures/block');
    expect(shortenGroupLabel('assets/minecraft/textures/block/very/long/custom/nested/folder')).toBe(
      '…/nested/folder',
    );
  });

  it('marks only the overlay directory groups as overlays', () => {
    const groups = groupTextureEntries(
      [
        { path: 'assets/minecraft/textures/block/stone.png', displayPath: 'assets/minecraft/textures/block/stone.png' },
        { path: '1.21.2/assets/minecraft/textures/block/stone.png', displayPath: '1.21.2/assets/minecraft/textures/block/stone.png' },
      ],
      overlays,
    );
    expect(groups[0]?.dir).toBe('1.21.2/assets/minecraft/textures/block');
    expect(groups[0]?.overlay?.directory).toBe('1.21.2');
    expect(groups[1]?.overlay).toBeNull();
  });
});

describe('overlay matching', () => {
  it('matches exact roots, nested paths and normalises separators', () => {
    expect(findOverlayForPath('1.21.2', overlays)?.directory).toBe('1.21.2');
    expect(findOverlayForPath('1.21.2/assets/minecraft/textures/block/stone.png', overlays)?.directory).toBe('1.21.2');
    expect(findOverlayForPath('1.21.2/assets', overlays)?.directory).toBe('1.21.2');
    expect(findOverlayForPath('1.21.20/assets/x.png', overlays)).toBeNull();
    expect(findOverlayForPath('assets/minecraft/textures/block/stone.png', overlays)).toBeNull();
    expect(findOverlayForPath('1.20.6\\assets\\x.png', overlays)?.directory).toBe('1.20.6');
    expect(findOverlayForPath('1.21.2/', overlays)?.directory).toBe('1.21.2');
    expect(findOverlayForPath('1.21.2', undefined)).toBeNull();
    expect(findOverlayForPath('1.21.2', [])).toBeNull();
    expect(findOverlayForPath('1.21.2', [{ directory: '/1.21.2/', minFormat: 1, maxFormat: 2 }])?.directory).toBe(
      '/1.21.2/',
    );
  });

  it('formats the gold overlay badge and tooltip', () => {
    expect(overlayBadgeText({ minFormat: 16, maxFormat: 1024 })).toBe('覆盖 16–1024');
    expect(overlayBadgeText({ minFormat: null, maxFormat: null })).toBe('覆盖');
    expect(overlayBadgeText({ minFormat: 16, maxFormat: null })).toBe('覆盖');
    const tooltip = overlayTooltip(overlays[1]!);
    expect(tooltip).toContain('Minecraft 版本覆盖目录（pack.mcmeta overlays）');
    expect(tooltip).toContain('旧版兼容');
    expect(tooltip).toContain('pack_format 48–48');
    expect(overlayTooltip(overlays[2]!)).toBe('Minecraft 版本覆盖目录（pack.mcmeta overlays）');
  });
});

describe('gallery pagination', () => {
  const items = Array.from({ length: 500 }, (_, index) => index);

  it('slices 240 tiles per page and reports more pages', () => {
    expect(sliceGalleryPage(items, 1)).toHaveLength(240);
    expect(sliceGalleryPage(items, 2)).toHaveLength(480);
    expect(sliceGalleryPage(items, 3)).toHaveLength(500);
    expect(sliceGalleryPage(items, 0)).toHaveLength(240);
    expect(hasMoreGalleryItems(items, 1)).toBe(true);
    expect(hasMoreGalleryItems(items, 2)).toBe(true);
    expect(hasMoreGalleryItems(items, 3)).toBe(false);
    expect(galleryPageCount(500)).toBe(3);
    expect(galleryPageCount(0)).toBe(1);
  });
});

describe('collectVisibleFilePaths — Shift 连选的可见顺序', () => {
  const tree = {
    dir: true,
    path: '',
    children: [
      {
        dir: true,
        path: 'assets',
        children: [
          {
            dir: true,
            path: 'assets/minecraft',
            children: [
              { dir: false, path: 'assets/minecraft/a.png', children: [] },
              { dir: false, path: 'assets/minecraft/b.png', children: [] },
            ],
          },
        ],
      },
      { dir: false, path: 'root.json', children: [] },
      {
        dir: true,
        path: 'empty',
        children: [{ dir: false, path: 'empty/c.json', children: [] }],
      },
    ],
  };

  it('walks expanded folders depth-first and skips collapsed ones', () => {
    expect(
      collectVisibleFilePaths(tree, new Set(['assets', 'assets/minecraft'])),
    ).toEqual(['assets/minecraft/a.png', 'assets/minecraft/b.png', 'root.json']);
    expect(collectVisibleFilePaths(tree, new Set(['assets']))).toEqual(['root.json']);
    expect(collectVisibleFilePaths(tree, new Set())).toEqual(['root.json']);
  });

  it('includes expanded empty folders and their files in render order', () => {
    expect(
      collectVisibleFilePaths(tree, new Set(['assets', 'assets/minecraft', 'empty'])),
    ).toEqual([
      'assets/minecraft/a.png',
      'assets/minecraft/b.png',
      'root.json',
      'empty/c.json',
    ]);
  });
});
