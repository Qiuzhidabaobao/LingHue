import { describe, expect, it } from 'vitest';
import {
  VANILLA_ENTITY_MODEL_ALIASES,
  VANILLA_ENTITY_MODEL_MAX_CANDIDATES,
  VANILLA_ENTITY_MODEL_STEMS,
  VANILLA_ENTITY_MODEL_TEXTURE_SIZES,
  VANILLA_ENTITY_UNSUPPORTED_MODELS,
  vanillaEntityModelCandidates,
  vanillaEntityModelTextureSize,
} from '../src/shared/vanillaEntityModels';

const ENTITY_ROOT = 'assets/minecraft/textures/entity/';
const entity = (relativePath: string): string => ENTITY_ROOT + relativePath;
const candidates = vanillaEntityModelCandidates;

describe('vanillaEntityModelCandidates', () => {
  it('maps base textures and ignores auxiliary entities', () => {
    expect(candidates([entity('pig/pig.png')])).toEqual(['pig']);
    expect(candidates([entity('pig/pig_saddle.png')])).toEqual(['pig']);
    expect(candidates([entity('chicken.png')])).toEqual(['chicken']);
    expect(candidates([entity('horse/horse_white.png')])).toEqual(['horse_v3']);
    expect(candidates([entity('donkey.png')])).toEqual(['horse_v3']);
    expect(candidates([entity('zombified_piglin.png')])).toEqual(['zombie_pigman']);
    expect(candidates([entity('elder_guardian.png')])).toEqual(['guardian']);
    expect(candidates([entity('zombie_villager/zombie_villager.png')])).toEqual(['zombie_villager']);
    expect(candidates([entity('villager/profession/farmer.png')])).toEqual([]);
    expect(candidates([entity('enderman/enderman_eyes.png')])).toEqual([]);
    expect(candidates([entity('cow/cow_cold.png')])).toEqual(['cow']);
    expect(candidates([entity('wolf/wolf_tame.png')])).toEqual(['wolf']);
    expect(candidates([entity('unknown.png')])).toEqual([]);
    expect(candidates([entity('armor_stand.png')])).toEqual([]);
    expect(candidates([entity('arrow.png')])).toEqual([]);
  });

  it('keeps the constant tables consistent with every supported model and alias', () => {
    expect(new Set(VANILLA_ENTITY_MODEL_STEMS).size).toBe(VANILLA_ENTITY_MODEL_STEMS.length);
    expect(VANILLA_ENTITY_MODEL_MAX_CANDIDATES).toBe(3);
    expect(VANILLA_ENTITY_UNSUPPORTED_MODELS).toEqual(['giant', 'illusioner']);
    expect(VANILLA_ENTITY_MODEL_STEMS).toContain('villager');
    expect(VANILLA_ENTITY_MODEL_STEMS).toContain('zombie_villager');
    expect(VANILLA_ENTITY_MODEL_STEMS).toContain('horse_v3');
    expect(VANILLA_ENTITY_MODEL_STEMS).not.toContain('villager_v2');
    expect(VANILLA_ENTITY_MODEL_STEMS).not.toContain('zombie_villager_v2');
    expect(VANILLA_ENTITY_MODEL_ALIASES).toMatchObject({
      horse: 'horse_v3',
      donkey: 'horse_v3',
      mule: 'horse_v3',
      skeleton_horse: 'horse_v3',
      zombie_horse: 'horse_v3',
      zombified_piglin: 'zombie_pigman',
      wither: 'wither_boss',
      zoglin: 'hoglin',
      piglin_brute: 'piglin',
      elder_guardian: 'guardian',
      cave_spider: 'spider',
      killer_bunny: 'rabbit',
      trader_llama: 'llama',
      wandering_trader: 'villager',
    });
    for (const stem of VANILLA_ENTITY_MODEL_STEMS) {
      expect(candidates([entity(`${stem}.png`)]), stem).toEqual([stem]);
    }
    for (const [alias, target] of Object.entries(VANILLA_ENTITY_MODEL_ALIASES)) {
      expect(VANILLA_ENTITY_MODEL_STEMS).toContain(target);
      expect(candidates([entity(`${alias}.png`)]), alias).toEqual([target]);
    }
  });

  it('accepts namespaced, short, absolute and mixed-case paths', () => {
    expect(candidates([entity('pig/pig.png')])).toEqual(['pig']);
    expect(candidates(['textures/entity/pig/pig.png'])).toEqual(['pig']);
    expect(candidates(['/assets/minecraft/textures/entity/pig/pig.png'])).toEqual(['pig']);
    expect(candidates(['E:/packs/vanilla/assets/minecraft/textures/entity/cow/cow.png'])).toEqual(['cow']);
    expect(candidates(['E:\\packs\\vanilla\\assets\\minecraft\\textures\\entity\\pig\\pig.png'])).toEqual(['pig']);
    expect(candidates([entity('Enderman/Enderman.png')])).toEqual(['enderman']);
    expect(candidates([entity('PIG.png')])).toEqual(['pig']);
    expect(candidates([entity('pig/pig.png'), entity('pig/pig_saddle.png'), 'textures/entity/pig/pig.png'])).toEqual([
      'pig',
    ]);
    expect(candidates([entity('pig/pig.png'), 'assets/modid/textures/entity/cow/cow.png'])).toEqual(['pig']);
  });

  it('ignores foreign namespaces and non-entity files', () => {
    for (const path of [
      'assets/modid/textures/entity/pig/pig.png',
      'assets/other/textures/entity/pig/pig.png',
      'assets/minecraft/textures/block/pig.png',
      'assets/minecraft/textures/entity/pig/pig.jpg',
      'assets/minecraft/textures/entity/pig/pig.png.mcmeta',
      'assets/minecraft/textures/entity/pig/',
      'assets/minecraft/textures/entity/.png',
      'assets/minecraft/textures/entity/../pig/pig.png',
      'textures/block/pig.png',
      'textures/entity/pig/pig.json',
      '',
      '   ',
    ]) {
      expect(candidates([path]), path).toEqual([]);
    }
    expect(candidates([])).toEqual([]);
  });

  it('ignores overlay and auxiliary directories', () => {
    for (const relativePath of [
      'villager/profession/farmer.png',
      'villager/profession/pig.png',
      'villager/type/desert.png',
      'zombie_villager/profession/farmer.png',
      'zombie_villager/type/desert.png',
      'cat/type/calico.png',
      'cat/overlay/black.png',
      'wolf/overlays/wolf_tame.png',
      'enderman/eyes/enderman.png',
      'horse/markings/horse_white.png',
      'horse/markings/pig.png',
      'wolf/collar/wolf.png',
      'pig/armor/pig.png',
      'pig/layer/pig.png',
      'pig/layers/pig.png',
    ]) {
      expect(candidates([entity(relativePath)]), relativePath).toEqual([]);
    }
  });

  it('ignores overlay texture stems', () => {
    for (const relativePath of [
      'enderman/enderman_eyes.png',
      'phantom_eyes.png',
      'spider_eyes.png',
      'zombie/zombie_overlay.png',
      'horse/horse_outer_layer.png',
      'horse/horse_inner_layer.png',
      'horse/horse_markings_white.png',
      'wolf/wolf_collar.png',
      'cat/cat_collar.png',
      'creeper/creeper_armor.png',
      'sheep/sheep_wool_undercoat.png',
      'bogged/bogged_overlay.png',
      'creaking/creaking_eyes.png',
      'enderman/enderman_eyes2.png',
      'wolf/wolf_collar2.png',
      'pig/pig_armor2.png',
      'pig/overlay.png',
      'decor.png',
      'pig_decor.png',
    ]) {
      expect(candidates([entity(relativePath)]), relativePath).toEqual([]);
    }
  });

  it('strips known variant tokens and keeps full variants', () => {
    expect(candidates([entity('pig_saddle.png')])).toEqual(['pig']);
    expect(candidates([entity('wolf_tame.png')])).toEqual(['wolf']);
    expect(candidates([entity('bee_angry.png')])).toEqual(['bee']);
    expect(candidates([entity('bee_nectar.png')])).toEqual(['bee']);
    expect(candidates([entity('bee_angry_nectar.png')])).toEqual(['bee']);
    expect(candidates([entity('vex_charging.png')])).toEqual(['vex']);
    expect(candidates([entity('vex_charge.png')])).toEqual(['vex']);
    expect(candidates([entity('fox_sleep.png')])).toEqual(['fox']);
    expect(candidates([entity('rabbit_baby.png')])).toEqual(['rabbit']);
    expect(candidates([entity('cow_cold.png')])).toEqual(['cow']);
    expect(candidates([entity('cow_warm.png')])).toEqual(['cow']);
    expect(candidates([entity('cold_pig.png')])).toEqual(['pig']);
    expect(candidates([entity('warm_cow.png')])).toEqual(['cow']);
    expect(candidates([entity('cold_chicken.png')])).toEqual(['chicken']);
    expect(candidates([entity('temperate_chicken.png')])).toEqual(['chicken']);
    expect(candidates([entity('cold_pig_saddle.png')])).toEqual(['pig']);
    expect(candidates([entity('bee/bee_angry.png')])).toEqual(['bee']);
    expect(candidates([entity('bee/bee_angry_nectar.png')])).toEqual(['bee']);
    expect(candidates([entity('wolf/wolf_ashen_tame.png')])).toEqual(['wolf']);
    expect(candidates([entity('pig/pig_saddle.png')])).toEqual(['pig']);
    expect(candidates([entity('sheep/sheep_wool.png')])).toEqual(['sheep']);
  });

  it('does not strip arbitrary numeric suffixes', () => {
    expect(candidates([entity('pig2.png')])).toEqual([]);
    expect(candidates([entity('cow_123.png')])).toEqual([]);
    expect(candidates([entity('horse_v2.png')])).toEqual([]);
    expect(candidates([entity('zombie_villager2.png')])).toEqual([]);
    expect(candidates([entity('pig_unknown.png')])).toEqual([]);
    expect(candidates([entity('pig/pig2.png')])).toEqual(['pig']);
    expect(candidates([entity('pig/pig_unknown.png')])).toEqual(['pig']);
    expect(candidates([entity('zombie_villager/zombie_villager2.png')])).toEqual(['zombie_villager']);
  });

  it('resolves versioned villager stems to the non-versioned models', () => {
    expect(candidates([entity('villager_v2.png')])).toEqual(['villager']);
    expect(candidates([entity('villager/villager_v2.png')])).toEqual(['villager']);
    expect(candidates([entity('zombie_villager_v2.png')])).toEqual(['zombie_villager']);
    expect(candidates([entity('zombie_villager/zombie_villager_v2.png')])).toEqual(['zombie_villager']);
    expect(candidates([entity('wandering_trader.png')])).toEqual(['villager']);
    expect(candidates([entity('trader_llama.png')])).toEqual(['llama']);
  });

  it('falls back to the entity folder only with at most one folder', () => {
    expect(candidates([entity('horse/horse_white.png')])).toEqual(['horse_v3']);
    expect(candidates([entity('cat/black.png')])).toEqual(['cat']);
    expect(candidates([entity('axolotl/axolotl_blue.png')])).toEqual(['axolotl']);
    expect(candidates([entity('axolotl/axolotl_wild.png')])).toEqual(['axolotl']);
    expect(candidates([entity('pig/unknown_variant.png')])).toEqual(['pig']);
    expect(candidates([entity('custom/pig.png')])).toEqual(['pig']);
    expect(candidates([entity('custom/farmer.png')])).toEqual([]);
    expect(candidates([entity('nested/deeper/pig.png')])).toEqual(['pig']);
    expect(candidates([entity('nested/deeper/farmer.png')])).toEqual([]);
    expect(candidates([entity('nested/deeper/still/pig.png')])).toEqual(['pig']);
  });

  it('prefers direct stems, de-duplicates and caps candidates at three', () => {
    expect(candidates([entity('horse/horse_white.png'), entity('pig/pig.png')])).toEqual(['pig', 'horse_v3']);
    expect(
      candidates([
        entity('cat/black.png'),
        entity('cow/cow.png'),
        entity('axolotl/axolotl_blue.png'),
        entity('sheep/sheep.png'),
      ]),
    ).toEqual(['cow', 'sheep', 'cat']);
    expect(
      candidates([
        entity('pig/pig.png'),
        entity('pig/pig_saddle.png'),
        entity('pig/pig.png'),
        'textures/entity/pig/pig.png',
        entity('cow/cow_cold.png'),
      ]),
    ).toEqual(['pig', 'cow']);
    expect(
      candidates([
        entity('horse/horse_white.png'),
        entity('pig/pig.png'),
        entity('camel/camel_husk.png'),
        entity('cat/black.png'),
        entity('axolotl/axolotl_blue.png'),
      ]),
    ).toEqual(['pig', 'horse_v3', 'camel']);
  });

  it('keeps unsupported mobs and auxiliary textures out', () => {
    expect(
      candidates([
        entity('giant.png'),
        entity('giant/giant.png'),
        entity('illusioner.png'),
        entity('illager/illusioner.png'),
      ]),
    ).toEqual([]);
    expect(
      candidates([
        entity('armorstand/armorstand.png'),
        entity('boat/oak.png'),
        entity('chest/chest.png'),
        entity('bed/red.png'),
        entity('banner/banner_base.png'),
        entity('banner/creeper.png'),
        entity('banner/piglin.png'),
        entity('shield/shield_base.png'),
        entity('shield/creeper.png'),
        entity('shield/piglin.png'),
        entity('guardian_beam.png'),
        entity('illager/evoker_fangs.png'),
        entity('enderdragon/dragon_fireball.png'),
        entity('zombie/drowned_outer_layer.png'),
        entity('bee/bee_stinger.png'),
        entity('llama/spit.png'),
        entity('shulker/spark.png'),
        entity('breeze/breeze_wind.png'),
        entity('warden/warden_heart.png'),
        entity('warden/warden_bioluminescent_layer.png'),
        entity('warden/warden_pulsating_spots_1.png'),
      ]),
    ).toEqual([]);
  });

  it('covers Java texture names that differ from the Bedrock model files', () => {
    expect(candidates([entity('enderdragon/dragon.png')])).toEqual(['ender_dragon']);
    expect(candidates([entity('enderdragon/dragon_eyes.png')])).toEqual([]);
    expect(candidates([entity('bear/polarbear.png')])).toEqual(['polar_bear']);
    expect(candidates([entity('slime/magmacube.png')])).toEqual(['magma_cube']);
    expect(candidates([entity('cow/red_mooshroom.png')])).toEqual(['mooshroom']);
    expect(candidates([entity('cow/brown_mooshroom.png')])).toEqual(['mooshroom']);
    expect(candidates([entity('guardian_elder.png')])).toEqual(['guardian']);
    expect(candidates([entity('fish/tropical_a.png')])).toEqual(['tropical_fish']);
    expect(candidates([entity('fish/tropical_b.png')])).toEqual(['tropical_fish']);
    expect(candidates([entity('fish/tropical_a_pattern_1.png')])).toEqual([]);
    expect(candidates([entity('horse/horse_skeleton.png')])).toEqual(['horse_v3']);
    expect(candidates([entity('horse/horse_zombie.png')])).toEqual(['horse_v3']);
    expect(candidates([entity('skeleton/parched.png')])).toEqual(['parched']);
    expect(candidates([entity('ghast/happy_ghast.png')])).toEqual(['happy_ghast']);
    expect(candidates([entity('squid/glow_squid.png')])).toEqual(['glow_squid']);
    expect(candidates([entity('zombie/drowned.png')])).toEqual(['drowned']);
    expect(candidates([entity('spider/cave_spider.png')])).toEqual(['spider']);
    expect(candidates([entity('cow/temperate_cow.png')])).toEqual(['cow']);
    expect(candidates([entity('chicken/temperate_chicken.png')])).toEqual(['chicken']);
    expect(candidates([entity('strider/strider_cold.png')])).toEqual(['strider']);
    expect(candidates([entity('rabbit/caerbannog.png')])).toEqual(['rabbit']);
    expect(candidates([entity('turtle/big_sea_turtle.png')])).toEqual(['turtle']);
    expect(candidates([entity('llama/brown.png')])).toEqual(['llama']);
    expect(candidates([entity('villager/type/desert.png')])).toEqual([]);
    expect(candidates([entity('zombie_villager/profession/farmer.png')])).toEqual([]);
    expect(candidates([entity('wolf/wolf_armor_crackiness_high.png')])).toEqual([]);
    expect(candidates([entity('wither/wither_armor.png')])).toEqual([]);
    expect(candidates([entity('wither/wither_invulnerable.png')])).toEqual(['wither_boss']);
  });

  it('exposes the Java base texture sizes for images whose UV normalization is not the legacy Bedrock declaration', () => {
    expect(VANILLA_ENTITY_MODEL_TEXTURE_SIZES).toMatchObject({
      bat: { width: 32, height: 32 },
      fox: { width: 48, height: 32 },
      husk: { width: 64, height: 64 },
      magma_cube: { width: 64, height: 64 },
      sheep: { width: 64, height: 32 },
      zombie: { width: 64, height: 64 },
      zombie_pigman: { width: 64, height: 64 },
    });
    expect(vanillaEntityModelTextureSize('zombie')).toEqual({ width: 64, height: 64 });
    expect(vanillaEntityModelTextureSize('pig')).toBeNull();
    expect(vanillaEntityModelTextureSize('unknown')).toBeNull();
  });
});
