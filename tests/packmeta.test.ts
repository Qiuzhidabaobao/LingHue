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
import { mapExportPath } from '@shared/export/pathMap';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';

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
