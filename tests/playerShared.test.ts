import { describe, expect, it } from 'vitest';
import {
  buildPlayerCatalog,
  buildPlayerPackMeta,
  defaultPlayerCompatibleVersionIds,
  hasDuplicateSelection,
  joinPlayerPackNames,
  normalizePlayerPackName,
  playerZipFileName,
  selectedPackIdsOf,
} from '@shared/player';
import type { PlayerCatalogPackInput, PlayerPackFile } from '@shared/player';
import { BUILTIN_JAVA_VERSIONS } from '@shared/data/versions';
import type { JavaVersionEntry } from '@shared/types';

function version(id: string): JavaVersionEntry {
  const found = BUILTIN_JAVA_VERSIONS.find((entry) => entry.id === id);
  if (!found) throw new Error(`未找到版本：${id}`);
  return found;
}

describe('normalizePlayerPackName / playerZipFileName', () => {
  it('trims and strips a single trailing .zip', () => {
    expect(normalizePlayerPackName('  PackA  ')).toBe('PackA');
    expect(normalizePlayerPackName('PackA.zip')).toBe('PackA');
    expect(normalizePlayerPackName('  PackA.ZIP  ')).toBe('PackA');
    expect(normalizePlayerPackName('我的混搭.zip')).toBe('我的混搭');
    expect(normalizePlayerPackName('Pack.zip.name')).toBe('Pack.zip.name');
  });

  it.each(['', '   ', '.zip', '\t\n'])('rejects an empty name %j', (value) => {
    expect(() => normalizePlayerPackName(value)).toThrow('材质包名称不能为空');
  });

  it.each([
    'bad:name',
    'bad/name',
    'bad\\name',
    'bad*name',
    'bad?name',
    'bad"name',
    'bad<name',
    'bad>name',
    'bad|name',
    'bad\u0001name',
  ])('rejects illegal filename characters in %j', (value) => {
    expect(() => normalizePlayerPackName(value)).toThrow('材质包名称不能包含');
  });

  it.each(['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', 'CON.txt', 'aux.json'])(
    'rejects Windows reserved device name %s',
    (value) => {
      expect(() => normalizePlayerPackName(value)).toThrow('Windows 保留设备名');
    },
  );

  it('rejects names ending with a dot, overlong names, and non-string values', () => {
    expect(() => normalizePlayerPackName('Pack.')).toThrow();
    expect(() => normalizePlayerPackName('a'.repeat(201))).toThrow('不能超过');
    expect(normalizePlayerPackName('a'.repeat(200))).toBe('a'.repeat(200));
    expect(() => normalizePlayerPackName(42 as unknown as string)).toThrow('材质包名称必须是字符串');
    expect(() => normalizePlayerPackName(null as unknown as string)).toThrow('材质包名称必须是字符串');
  });

  it('appends .zip exactly once', () => {
    expect(playerZipFileName('PackA')).toBe('PackA.zip');
    expect(playerZipFileName('PackA.zip')).toBe('PackA.zip');
    expect(playerZipFileName('PackA.ZIP')).toBe('PackA.zip');
    expect(playerZipFileName('  PackA.zip  ')).toBe('PackA.zip');
    expect(() => playerZipFileName('bad:name')).toThrow();
  });

  it('joins non-empty trimmed names with +', () => {
    expect(joinPlayerPackNames(['PackA', 'PackB'])).toBe('PackA+PackB');
    expect(joinPlayerPackNames([' PackA ', '', '   ', 'PackB'])).toBe('PackA+PackB');
    expect(joinPlayerPackNames([])).toBe('');
  });
});

describe('buildPlayerPackMeta', () => {
  it('writes only the description and a legacy compatibility range for 1.20.1..1.21.4', () => {
    const meta = buildPlayerPackMeta('PackA+PackB', [version('1.20.1'), version('1.21.4')]);
    expect(meta).toEqual({
      pack: { description: 'PackA+PackB', pack_format: 15, supported_formats: [15, 46] },
    });
    expect(meta).not.toHaveProperty('overlays');
    expect(meta.pack).not.toHaveProperty('version');
    expect(meta.pack).not.toHaveProperty('game_version');
  });

  it('writes min_format/max_format without pack_format for modern-only versions', () => {
    const meta = buildPlayerPackMeta('Modern', [version('1.21.9')]);
    expect(meta).toEqual({
      pack: { description: 'Modern', min_format: 69, max_format: 69 },
    });
    expect(meta.pack).not.toHaveProperty('pack_format');
    expect(meta.pack).not.toHaveProperty('version');
    expect(meta.pack).not.toHaveProperty('game_version');
    expect(meta).not.toHaveProperty('overlays');
  });

  it('never adds a pack version or game_version for any selection', () => {
    const combinations = [['1.20.1'], ['1.21.4'], ['1.21.9'], ['1.21.11'], ['1.20.1', '1.21.4', '1.21.9']];
    for (const ids of combinations) {
      const meta = buildPlayerPackMeta('Pack', ids.map(version));
      expect(meta.pack.description).toBe('Pack');
      expect(meta.pack).not.toHaveProperty('version');
      expect(meta.pack).not.toHaveProperty('game_version');
      expect(meta).not.toHaveProperty('overlays');
    }
  });

  it('normalizes the description and rejects empty versions or illegal names', () => {
    expect(buildPlayerPackMeta(' Pack.zip ', [version('1.20.1')]).pack.description).toBe('Pack');
    expect(() => buildPlayerPackMeta('Pack', [])).toThrow('至少需要选择一个目标版本');
    expect(() => buildPlayerPackMeta('bad:name', [version('1.20.1')])).toThrow('材质包名称不能包含');
    expect(() => buildPlayerPackMeta('CON', [version('1.20.1')])).toThrow('Windows 保留设备名');
  });
});

describe('defaultPlayerCompatibleVersionIds', () => {
  const custom: JavaVersionEntry[] = [
    { id: 'old-15', label: 'old-15', packFormat: 15, langFormat: 'json', order: 1 },
    { id: 'new-15', label: 'new-15', packFormat: 15, langFormat: 'json', order: 2 },
    { id: 'new-46', label: 'new-46', packFormat: 46, langFormat: 'json', order: 3 },
  ];

  it('picks the newest version for each declared format, ascending', () => {
    expect(defaultPlayerCompatibleVersionIds([15, 46], BUILTIN_JAVA_VERSIONS)).toEqual(['1.20.1', '1.21.4']);
    expect(defaultPlayerCompatibleVersionIds(new Set([46]), BUILTIN_JAVA_VERSIONS)).toEqual(['1.21.4']);
    expect(defaultPlayerCompatibleVersionIds([46, 15], custom)).toEqual(['new-15', 'new-46']);
    expect(defaultPlayerCompatibleVersionIds([15, 15], custom)).toEqual(['new-15']);
  });

  it('falls back to the newest known version when no format matches', () => {
    expect(defaultPlayerCompatibleVersionIds([9999], custom)).toEqual(['new-46']);
    expect(defaultPlayerCompatibleVersionIds([], custom)).toEqual(['new-46']);
    expect(defaultPlayerCompatibleVersionIds([9999], BUILTIN_JAVA_VERSIONS)).toEqual([
      BUILTIN_JAVA_VERSIONS[BUILTIN_JAVA_VERSIONS.length - 1]!.id,
    ]);
    expect(defaultPlayerCompatibleVersionIds([15, 46], [])).toEqual([]);
  });
});

function packFile(filePath: string, size: number, seed: string): PlayerPackFile {
  return { path: filePath, size, hash: seed.repeat(64).slice(0, 64) };
}

function catalogPackX(): PlayerCatalogPackInput {
  return {
    info: { id: 'pack-x', name: 'Pack X' },
    files: [
      packFile('assets/minecraft/textures/block/stone.png', 10, 'a'),
      packFile('assets/minecraft/textures/block/stone.png.mcmeta', 1, 'b'),
      packFile('assets/minecraft/blockstates/stone.json', 2, 'c'),
      packFile('assets/minecraft/textures/block/shared.png', 3, 'd'),
      packFile('assets/minecraft/textures/item/diamond_sword.png', 4, 'e'),
      packFile('assets/minecraft/models/item/diamond_sword.json', 5, 'f'),
      packFile('assets/minecraft/items/diamond_sword.json', 6, '1'),
      packFile('assets/minecraft/lang/en_us.json', 7, '2'),
      packFile('assets/minecraft/sounds/foo.ogg', 8, '3'),
    ],
  };
}

function catalogPackY(): PlayerCatalogPackInput {
  return {
    info: { id: 'pack-y', name: 'Pack Y' },
    files: [
      packFile('assets/minecraft/textures/block/stone.png', 20, '4'),
      packFile('assets/minecraft/textures/block/dirt.png', 30, '5'),
    ],
  };
}

describe('buildPlayerCatalog', () => {
  it('groups files into per-pack candidates and hides groups without displayable files', () => {
    const catalog = buildPlayerCatalog([catalogPackX(), catalogPackY()], {});
    expect(catalog.totalFiles).toBe(11);
    expect(catalog.groups.map((group) => group.group).sort()).toEqual([
      'minecraft:block:dirt',
      'minecraft:block:shared',
      'minecraft:block:stone',
      'minecraft:item:diamond_sword',
    ]);
    expect(catalog.groups.some((group) => group.group.includes('lang'))).toBe(false);
    expect(catalog.groups.some((group) => group.group.includes('sounds'))).toBe(false);

    const stone = catalog.groups.find((group) => group.group === 'minecraft:block:stone')!;
    expect(stone.candidates.map((candidate) => candidate.packId)).toEqual(['pack-x', 'pack-y']);
    expect(stone.candidates.map((candidate) => candidate.packName)).toEqual(['Pack X', 'Pack Y']);
    for (const candidate of stone.candidates) {
      expect(candidate.coverPath).toMatch(/\.png$/);
      expect(candidate.files.some((entry) => entry.path === candidate.coverPath)).toBe(true);
    }
    const packXStone = stone.candidates[0]!;
    expect(packXStone.files.map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/block/stone.png',
      'assets/minecraft/blockstates/stone.json',
      'assets/minecraft/textures/block/stone.png.mcmeta',
    ]);
    expect(packXStone.files.map((entry) => entry.display)).toEqual([true, true, false]);
    expect(packXStone.coverPath).toBe('assets/minecraft/textures/block/stone.png');
    const packYStone = stone.candidates[1]!;
    expect(packYStone.files.map((entry) => entry.path)).toEqual([
      'assets/minecraft/textures/block/stone.png',
    ]);
    expect(stone.selectedPackId).toBeNull();

    const sword = catalog.groups.find((group) => group.group === 'minecraft:item:diamond_sword')!;
    expect(sword.candidates).toHaveLength(1);
    expect(sword.candidates[0]!.packId).toBe('pack-x');
    expect(sword.candidates[0]!.files.map((entry) => [entry.path, entry.kind, entry.display])).toEqual([
      ['assets/minecraft/textures/item/diamond_sword.png', 'texture', true],
      ['assets/minecraft/items/diamond_sword.json', 'item', true],
      ['assets/minecraft/models/item/diamond_sword.json', 'model', true],
    ]);
    expect(sword.candidates[0]!.coverPath).toBe('assets/minecraft/textures/item/diamond_sword.png');

    const shared = catalog.groups.find((group) => group.group === 'minecraft:block:shared')!;
    expect(shared.candidates).toHaveLength(1);
    expect(shared.candidates[0]!.files[0]).toMatchObject({
      path: 'assets/minecraft/textures/block/shared.png',
      kind: 'texture',
      display: true,
    });
  });

  it('marks valid candidate selections and counts selected groups/files', () => {
    const catalog = buildPlayerCatalog([catalogPackX(), catalogPackY()], {
      'minecraft:block:stone': 'pack-y',
      'minecraft:block:shared': 'pack-x',
      'minecraft:item:diamond_sword': 'missing-pack',
      'minecraft:block:dirt': 'no-such-pack',
    });
    const byGroup = (name: string) => catalog.groups.find((group) => group.group === name)!;
    expect(byGroup('minecraft:block:stone').selectedPackId).toBe('pack-y');
    expect(byGroup('minecraft:block:shared').selectedPackId).toBe('pack-x');
    expect(byGroup('minecraft:item:diamond_sword').selectedPackId).toBeNull();
    expect(byGroup('minecraft:block:dirt').selectedPackId).toBeNull();
    expect(catalog.selectedGroupCount).toBe(2);
    expect(catalog.selectedFileCount).toBe(1 + 1);

    const packXStone = buildPlayerCatalog([catalogPackX(), catalogPackY()], {
      'minecraft:block:stone': 'pack-x',
    });
    expect(packXStone.selectedGroupCount).toBe(1);
    expect(packXStone.selectedFileCount).toBe(3);
  });

  it('exposes multiple selected versions as a duplicate conflict', () => {
    const conflict = buildPlayerCatalog(
      [catalogPackX(), catalogPackY()],
      { 'minecraft:block:stone': 'pack-y' },
      null,
      { 'minecraft:block:stone': ['pack-x', 'pack-y', 'missing-pack'] },
    );
    const stone = conflict.groups.find((group) => group.group === 'minecraft:block:stone')!;
    expect(stone.selectedPackId).toBe('pack-y');
    expect(stone.selectedPackIds).toEqual(['pack-y', 'pack-x']);
    expect(selectedPackIdsOf(stone)).toEqual(['pack-y', 'pack-x']);
    expect(hasDuplicateSelection(stone)).toBe(true);
    expect(conflict.duplicateGroupCount).toBe(1);
    expect(conflict.selectedGroupCount).toBe(1);

    const single = buildPlayerCatalog([catalogPackX(), catalogPackY()], {
      'minecraft:block:stone': 'pack-x',
    });
    const singleStone = single.groups.find((group) => group.group === 'minecraft:block:stone')!;
    expect(selectedPackIdsOf(singleStone)).toEqual(['pack-x']);
    expect(hasDuplicateSelection(singleStone)).toBe(false);
    expect(single.duplicateGroupCount).toBe(0);
  });
});
