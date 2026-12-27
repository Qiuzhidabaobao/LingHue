import { describe, expect, it } from 'vitest';
import type { PlayerCatalogGroup } from '@shared/player';
import {
  isBlockGroup,
  isSelectedDuplicate,
  isSelectedDuplicateVersion,
  selectedDuplicates,
} from '../src/renderer/utils/playerDuplicates';

function group(
  key: string,
  packIds: readonly string[],
  selectedPackIds: readonly string[] = [],
): PlayerCatalogGroup {
  return {
    group: key,
    id: key,
    label: key,
    category: '建筑方块',
    candidates: packIds.map((packId) => ({
      packId,
      packName: `材质包 ${packId}`,
      files: [],
      coverPath: null,
    })),
    selectedPackId: selectedPackIds[0] ?? null,
    selectedPackIds: [...selectedPackIds],
  };
}

describe('isSelectedDuplicate', () => {
  it('is true only when the player selected multiple versions of the same content', () => {
    const conflict = group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a', 'pack-b']);
    expect(isSelectedDuplicate(conflict)).toBe(true);
    expect(isSelectedDuplicate(group('minecraft:block:stone', ['pack-a', 'pack-b', 'pack-c'], ['pack-c', 'pack-a']))).toBe(true);
  });

  it('is false for a single selection even when other packs contain the same content', () => {
    expect(isSelectedDuplicate(group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a']))).toBe(false);
    expect(isSelectedDuplicate(group('minecraft:block:stone', ['pack-a', 'pack-b']))).toBe(false);
    expect(isSelectedDuplicate(group('minecraft:block:stone', ['pack-a'], ['pack-a']))).toBe(false);
    expect(isSelectedDuplicate(group('minecraft:block:stone', []))).toBe(false);
    expect(isSelectedDuplicate(group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a', 'pack-a']))).toBe(false);
  });
});

describe('isSelectedDuplicateVersion', () => {
  it('is true only for a selected version inside an unresolved conflict', () => {
    const conflict = group('minecraft:block:stone', ['pack-a', 'pack-b', 'pack-c'], ['pack-a', 'pack-b']);
    expect(isSelectedDuplicateVersion(conflict, 'pack-a')).toBe(true);
    expect(isSelectedDuplicateVersion(conflict, 'pack-b')).toBe(true);
    expect(isSelectedDuplicateVersion(conflict, 'pack-c')).toBe(false);
  });

  it('is false for single selections, unselected groups and non-conflicts', () => {
    expect(isSelectedDuplicateVersion(group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a']), 'pack-a')).toBe(false);
    expect(isSelectedDuplicateVersion(group('minecraft:block:stone', ['pack-a', 'pack-b']), 'pack-a')).toBe(false);
    expect(isSelectedDuplicateVersion(group('minecraft:block:stone', ['pack-a'], ['pack-a']), 'pack-a')).toBe(false);
  });
});

describe('isBlockGroup', () => {
  it('recognises the block group kind and nothing else', () => {
    expect(isBlockGroup(group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a', 'pack-b']))).toBe(true);
    expect(isBlockGroup(group('minecraft:item:stone', ['pack-a', 'pack-b'], ['pack-a', 'pack-b']))).toBe(false);
    expect(isBlockGroup(group('minecraft:particle:flame', ['pack-a', 'pack-b'], ['pack-a', 'pack-b']))).toBe(false);
  });
});

describe('selectedDuplicates', () => {
  it('includes only groups with multiple selected versions', () => {
    const single = group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a']);
    const unselected = group('minecraft:block:dirt', ['pack-a', 'pack-b']);
    const conflict = group('minecraft:block:oak_planks', ['pack-a', 'pack-b'], ['pack-b', 'pack-a']);
    const result = selectedDuplicates([single, unselected, conflict]);
    expect(result.blocks).toEqual([conflict]);
    expect(result.others).toEqual([]);
  });

  it('includes conflicts regardless of which source is primary and keeps catalog order', () => {
    const stone = group('minecraft:block:stone', ['pack-b', 'pack-a'], ['pack-a', 'pack-b']);
    const sword = group('minecraft:item:diamond_sword', ['pack-a', 'pack-c'], ['pack-c', 'pack-a']);
    const planks = group('minecraft:block:oak_planks', ['pack-a', 'pack-b'], ['pack-b', 'pack-a']);
    const flame = group('minecraft:particle:flame', ['pack-a', 'pack-b'], ['pack-a', 'pack-b']);
    const result = selectedDuplicates([stone, sword, planks, flame]);
    expect(result.blocks).toEqual([stone, planks]);
    expect(result.others).toEqual([sword, flame]);
    expect(result.blocks.map((entry) => entry.selectedPackIds)).toEqual([
      ['pack-a', 'pack-b'],
      ['pack-b', 'pack-a'],
    ]);
  });

  it('returns empty lists for an empty catalog and for single selections', () => {
    expect(selectedDuplicates([])).toEqual({ blocks: [], others: [] });
    expect(
      selectedDuplicates([
        group('minecraft:block:stone', ['pack-a', 'pack-b'], ['pack-a']),
        group('minecraft:item:apple', ['pack-a'], ['pack-a']),
      ]),
    ).toEqual({ blocks: [], others: [] });
  });
});
