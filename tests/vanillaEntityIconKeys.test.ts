import { describe, expect, it } from 'vitest';
import {
  VANILLA_ENTITY_MODEL_PREFIX,
  vanillaEntityIconCacheKey,
  vanillaEntityIconCandidates,
  vanillaEntityModelPath,
} from '../src/renderer/components/atlas/vanillaEntityIconKeys';

const entity = (relativePath: string): string => `assets/minecraft/textures/entity/${relativePath}`;

describe('vanilla entity icon keys', () => {
  it('maps only vanilla entity textures to official model candidates', () => {
    expect(vanillaEntityIconCandidates([entity('pig/pig.png')])).toEqual(['pig']);
    expect(vanillaEntityIconCandidates([entity('horse/horse_white.png')])).toEqual(['horse_v3']);
    expect(vanillaEntityIconCandidates([entity('enderman/enderman_eyes.png')])).toEqual([]);
    expect(vanillaEntityIconCandidates(['assets/minecraft/textures/block/stone.png'])).toEqual([]);
    expect(vanillaEntityIconCandidates(['assets/minecraft/textures/item/apple.png'])).toEqual([]);
    expect(vanillaEntityIconCandidates([])).toEqual([]);
  });

  it('builds virtual model paths ending in <model>.geo.json outside the asset tree', () => {
    const path = vanillaEntityModelPath('pig');
    expect(path).toBe(`${VANILLA_ENTITY_MODEL_PREFIX}pig.geo.json`);
    expect(path.endsWith('pig.geo.json')).toBe(true);
    expect(path).not.toContain('assets/');
    expect(path.startsWith(VANILLA_ENTITY_MODEL_PREFIX)).toBe(true);
  });

  it('separates vanilla cache keys by scope, identity, model name and version', () => {
    const base = vanillaEntityIconCacheKey('player', 'identity', 'pig', '1.21.0');
    expect(base).not.toBe(vanillaEntityIconCacheKey('creator', 'identity', 'pig', '1.21.0'));
    expect(base).not.toBe(vanillaEntityIconCacheKey('player', 'other', 'pig', '1.21.0'));
    expect(base).not.toBe(vanillaEntityIconCacheKey('player', 'identity', 'cow', '1.21.0'));
    expect(base).not.toBe(vanillaEntityIconCacheKey('player', 'identity', 'pig', '1.21.1'));
    expect(base).not.toBe(JSON.stringify(['player-atlas-entity', 'identity']));
    expect(base).not.toBe(JSON.stringify(['creator-atlas-entity', 'identity']));
  });
});
