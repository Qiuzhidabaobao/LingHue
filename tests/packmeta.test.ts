import { describe, expect, it } from 'vitest';
import {
  canonicalAssetPath,
  createOverlayEntry,
  normalizeFormatRange,
  overlayDirectories,
  overlayFormatRange,
  packSupportedRange,
  parsePackMeta,
  splitOverlayPath,
  withOverlays,
  withSupportedFormats,
} from '@shared/packmeta';
import {
  blockstateNameFromPath,
  modelNameFromPath,
  texturePathToRef,
} from '@shared/model/modelFormat';
import { mapExportPath, transformJavaPath } from '@shared/export/pathMap';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';
import type { PathTransform, VersionData } from '@shared/types';

const sampleMeta = {
  pack: {
    description: '§a方块卡通',
    pack_format: 16,
    supported_formats: [16, 1024],
    min_format: 16,
    max_format: 1024,
    unknown_author_field: 'keep-me',
  },
  overlays: {
    entries: [
      { directory: '1.20.2', formats: [16, 1024], min_format: '16', max_format: '1024' },
      { directory: '1.21.2', formats: { min_inclusive: 37, max_inclusive: 1024 } },
    ],
    unknown_overlay_field: true,
  },
  extra_root: { a: 1 },
};

describe('pack.mcmeta / Minecraft 多版本兼容', () => {
  it('parses supported_formats and overlays, keeping unknown fields', () => {
    const meta = parsePackMeta(sampleMeta);
    expect(meta.pack.pack_format).toBe(16);
    expect(meta.pack.unknown_author_field).toBe('keep-me');
    expect(meta.extra_root).toEqual({ a: 1 });
    expect(overlayDirectories(meta)).toEqual(['1.20.2', '1.21.2']);
  });

  it('normalizes every `formats` shape', () => {
    expect(normalizeFormatRange(15)).toEqual({ min: 15, max: 15 });
    expect(normalizeFormatRange([16, 1024])).toEqual({ min: 16, max: 1024 });
    expect(normalizeFormatRange([16, 32, 48])).toEqual({ min: 16, max: 48 });
    expect(normalizeFormatRange({ min_inclusive: 37, max_inclusive: 99 })).toEqual({ min: 37, max: 99 });
    expect(normalizeFormatRange(null)).toBeNull();
  });

  it('reads overlay ranges from formats or min_format/max_format', () => {
    const meta = parsePackMeta(sampleMeta);
    expect(overlayFormatRange(meta.overlays!.entries![0]!)).toEqual({ min: 16, max: 1024 });
    expect(overlayFormatRange(meta.overlays!.entries![1]!)).toEqual({ min: 37, max: 1024 });
    expect(packSupportedRange(meta)).toEqual({ min: 16, max: 1024 });
  });

  it('reads [major, minor] min_format / max_format pairs from 1.21.9+', () => {
    const meta = parsePackMeta({ pack: { min_format: [69, 0], max_format: [84, 0] } });
    expect(packSupportedRange(meta)).toEqual({ min: 69, max: 84 });

    const overlayMeta = parsePackMeta({
      pack: {},
      overlays: { entries: [{ directory: '1.21.9', min_format: [69, 0], max_format: [75, 0] }] },
    });
    expect(overlayFormatRange(overlayMeta.overlays!.entries![0]!)).toEqual({ min: 69, max: 75 });
  });

  it('splits overlay paths into overlay directory + canonical asset path', () => {
    const dirs = ['1.20.2', '1.21.2'];
    expect(splitOverlayPath('1.21.2/assets/minecraft/textures/block/a.png', dirs)).toEqual({
      overlay: '1.21.2',
      inner: 'assets/minecraft/textures/block/a.png',
    });
    expect(splitOverlayPath('assets/minecraft/textures/block/a.png', dirs)).toEqual({
      overlay: null,
      inner: 'assets/minecraft/textures/block/a.png',
    });
    expect(canonicalAssetPath('1.20.2/assets/minecraft/models/block/x.json', dirs)).toBe(
      'assets/minecraft/models/block/x.json',
    );
    expect(canonicalAssetPath('pack.mcmeta', dirs)).toBe('pack.mcmeta');
  });

  it('recognizes models / blockstates / textures inside overlay folders', () => {
    expect(modelNameFromPath('1.21.2/assets/minecraft/models/block/stone.json')).toBe('block/stone');
    expect(blockstateNameFromPath('1.20.2/assets/minecraft/blockstates/stone.json')).toBe('stone');
    expect(texturePathToRef('1.21.2/assets/minecraft/textures/block/stone.png')).toBe('block/stone');
    expect(modelNameFromPath('assets/minecraft/models/block/stone.json')).toBe('block/stone');
  });

  it('writes supported_formats / overlays without losing the rest of the file', () => {
    const meta = parsePackMeta(sampleMeta);
    const withRange = withSupportedFormats(meta, { min: 18, max: 64 });
    expect(withRange.pack.supported_formats).toEqual([18, 64]);
    expect(withRange.pack.unknown_author_field).toBe('keep-me');
    expect(overlayDirectories(withRange)).toEqual(['1.20.2', '1.21.2']);

    const cleared = withSupportedFormats(meta, null);
    expect(cleared.pack.supported_formats).toBeUndefined();
    expect(cleared.pack.min_format).toBeUndefined();

    const withNewOverlay = withOverlays(withRange, [createOverlayEntry('1.22', { min: 90, max: 1024 })]);
    expect(overlayDirectories(withNewOverlay)).toEqual(['1.22']);
    expect(withNewOverlay.overlays?.unknown_overlay_field).toBe(true);

    const noOverlay = withOverlays(meta, []);
    expect(noOverlay.overlays).toBeUndefined();
  });

  it('exports overlay assets with their prefix for Java and drops them for Bedrock', () => {
    const java = mapExportPath('1.21.2/assets/minecraft/textures/block/a.png', {
      edition: 'java',
      versionId: '1.21.4',
      versions: BUILTIN_VERSION_DATA,
    });
    expect(java).toEqual({ path: '1.21.2/assets/minecraft/textures/block/a.png', dropped: false });

    // Older Java targets still get the 1.13 flattening inside the overlay.
    const legacy = mapExportPath('1.20.2/assets/minecraft/textures/block/a.png', {
      edition: 'java',
      versionId: '1.12.2',
      versions: BUILTIN_VERSION_DATA,
    });
    expect(legacy.path).toBe('1.20.2/assets/minecraft/textures/blocks/a.png');

    const bedrock = mapExportPath('1.21.2/assets/minecraft/textures/block/a.png', {
      edition: 'bedrock',
      versionId: '1.21.0',
      versions: BUILTIN_VERSION_DATA,
    });
    expect(bedrock.dropped).toBe(true);
    expect(bedrock.reason).toContain('overlay');
  });
});

describe('版本路径规则 — 低版本 down / 高版本 up / 范围 both', () => {
  const UP_PREFIX = 'assets/minecraft/textures/gui/sprites/';
  const upTransform: PathTransform = {
    id: 'test-up-rename',
    description: '测试用未来目录改名',
    minVersion: '1.21.9',
    direction: 'up',
    replacements: [{ type: 'prefix', from: UP_PREFIX, to: 'assets/minecraft/textures/gui/new_sprites/' }],
  };
  const rangeTransform: PathTransform = {
    id: 'test-range-rename',
    description: '仅在 1.21.4–1.21.8 生效',
    minVersion: '1.21.4',
    maxVersion: '1.21.8',
    direction: 'both',
    replacements: [{ type: 'prefix', from: 'assets/minecraft/textures/gui/range/', to: 'assets/minecraft/textures/gui/range_new/' }],
  };
  const versions: VersionData = {
    ...BUILTIN_VERSION_DATA,
    pathTransforms: [...BUILTIN_VERSION_DATA.pathTransforms, upTransform, rangeTransform],
  };

  it('up 规则只作用于 minVersion 及更高版本', () => {
    const path = `${UP_PREFIX}widget/button.png`;
    expect(transformJavaPath(path, '1.21.9', versions)).toBe(
      'assets/minecraft/textures/gui/new_sprites/widget/button.png',
    );
    expect(transformJavaPath(path, '26.3', versions)).toBe(
      'assets/minecraft/textures/gui/new_sprites/widget/button.png',
    );
    expect(transformJavaPath(path, '1.21.8', versions)).toBe(path);
    expect(transformJavaPath(path, '1.12.2', versions)).toBe(path);
  });

  it('down 规则仍然只作用于 maxVersion 及更低版本，不误伤高版本', () => {
    const texture = 'assets/minecraft/textures/block/stone.png';
    expect(transformJavaPath(texture, '1.12.2', versions)).toBe('assets/minecraft/textures/blocks/stone.png');
    expect(transformJavaPath(texture, '1.21.4', versions)).toBe(texture);
    expect(transformJavaPath(texture, '26.3', versions)).toBe(texture);
  });

  it('both 范围规则仅在区间内生效', () => {
    const path = 'assets/minecraft/textures/gui/range/x.png';
    expect(transformJavaPath(path, '1.21.4', versions)).toContain('/range_new/');
    expect(transformJavaPath(path, '1.21.8', versions)).toContain('/range_new/');
    expect(transformJavaPath(path, '1.21.3', versions)).toBe(path);
    expect(transformJavaPath(path, '1.21.9', versions)).toBe(path);
  });

  it('未列入版本表的未来 minVersion 不会泄漏到当前最新版本', () => {
    const futureRule: PathTransform = {
      id: 'test-future-only',
      description: '未来版本专用',
      minVersion: '99.0',
      direction: 'up',
      replacements: [{ type: 'prefix', from: 'assets/x/', to: 'assets/y/' }],
    };
    const futureVersions: VersionData = { ...versions, pathTransforms: [...versions.pathTransforms, futureRule] };
    expect(transformJavaPath('assets/x/a.png', '26.3', futureVersions)).toBe('assets/x/a.png');
    expect(transformJavaPath('assets/x/a.png', '99.1', futureVersions)).toBe('assets/y/a.png');
  });
});
