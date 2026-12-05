// Data-driven rename table for exporting the modern (1.13+) Java asset layout to
// Java 1.12.2 and older.
//
// The 1.13 "flattening" changed three *different* namespaces of names and they
// must not be conflated:
//
//   * texture stems   `oak_planks`        → `planks_oak`
//                     `white_wool`        → `wool_colored_white`
//                     `white_terracotta`  → `hardened_clay_stained_white`
//   * blockstate files `grass_block`      → `grass`
//                      `oak_door`         → `wooden_door`
//                      (most blocks such as `oak_planks` / `white_wool` keep
//                      the same blockstate name in 1.12.2)
//   * model files      `white_carpet`     → `carpet_white`
//                      `oak_slab`         → `half_slab_oak`
//                      `grass_block`      → `grass_normal`
//
// Names and suffixes were verified against the official 1.12.2 client jar
// (`assets/minecraft/{blockstates,models/block,textures/blocks}`) and the
// 1.13/1.21 vanilla assets. Only the `minecraft` namespace is rewritten;
// custom namespaces and names that are not recognisably vanilla are returned
// unchanged.
//
// This module is a pure data/function module (no fs / DOM / Electron imports) so
// the main process, the renderer preview and the tests can share it.

export type LegacyTextureCategory = 'block' | 'item';

export interface LegacyNameResult {
  /** Name used by the legacy target (the input name when nothing is mapped). */
  name: string;
  /** A known legacy rename was applied. */
  changed: boolean;
  /**
   * The name looks like a modern vanilla resource (colour/wood/material family)
   * but no 1.12.2 equivalent is known. The exporter keeps the old name so the
   * file is not lost, and reports `legacy.unmapped-name`.
   */
  unmapped: boolean;
  /** True when the input explicitly used a non-minecraft namespace. */
  customNamespace?: boolean;
  /** Human-readable hint used by validation messages. */
  reason?: string;
}

// ---------------------------------------------------------------------------
// Shared vocabulary
// ---------------------------------------------------------------------------

const COLORS = [
  'white',
  'orange',
  'magenta',
  'light_blue',
  'yellow',
  'lime',
  'pink',
  'gray',
  'light_gray',
  'cyan',
  'purple',
  'blue',
  'brown',
  'green',
  'red',
  'black',
  // Already-legacy spelling, so exporting an old pack again is idempotent.
  'silver',
] as const;

/** 1.12.2 calls light gray "silver" in every asset name. */
const LEGACY_COLOR: Record<string, string> = { light_gray: 'silver' };

/** Explicit colour tokens: prevents `white_glazed_terracotta` being parsed as colour `white_glazed`. */
const COLOR_PATTERN = COLORS.join('|');

const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak'] as const;

/** All-bark "wood" blocks were added in 1.13; 1.12.2 only has logs. */
const WOOD_BLOCK_RE = /^(oak|spruce|birch|jungle|acacia|dark_oak)_wood$/;

/** 1.12.2 calls dark oak "big oak" in texture/model names. */
const LEGACY_WOOD: Record<string, string> = { dark_oak: 'big_oak' };

/** The dark oak sapling texture is the odd one out in 1.12.2. */
const LEGACY_SAPLING: Record<string, string> = { dark_oak: 'roofed_oak' };

/** Oak doors use the generic `door_wood` item texture. */
const LEGACY_DOOR_WOOD: Record<string, string> = { oak: 'wood' };

/** Materials that have slab / stairs variants in 1.12.2. */
const SLAB_STAIR_MATERIALS = new Set<string>([
  'oak',
  'spruce',
  'birch',
  'jungle',
  'acacia',
  'dark_oak',
  'stone',
  'stone_brick',
  'sandstone',
  'red_sandstone',
  'cobblestone',
  'brick',
  'nether_brick',
  'quartz',
  'purpur',
]);

/** Slabs/stairs were renamed per material in 1.13; cobblestone stairs are `stone_stairs` in 1.12. */
function legacyStairMaterial(material: string): string {
  return material === 'cobblestone' ? 'stone' : material;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

interface ParsedResource {
  namespace: string;
  path: string;
  hadNamespace: boolean;
}

function splitResource(value: string): ParsedResource {
  const colon = value.indexOf(':');
  if (colon > 0) {
    return { namespace: value.slice(0, colon), path: value.slice(colon + 1), hadNamespace: true };
  }
  return { namespace: 'minecraft', path: value, hadNamespace: false };
}

function result(name: string, changed: boolean, unmapped = false, reason?: string): LegacyNameResult {
  const out: LegacyNameResult = { name, changed, unmapped };
  if (reason) out.reason = reason;
  return out;
}

function unchanged(name: string): LegacyNameResult {
  return result(name, false, false);
}

function unmapped(name: string, reason = '1.12.2 及更早版本没有对应资源'): LegacyNameResult {
  return result(name, false, true, reason);
}

function mapColor(color: string): string | null {
  if (!(COLORS as readonly string[]).includes(color)) return null;
  return LEGACY_COLOR[color] ?? color;
}

function mapWood(wood: string): string | null {
  if (!(WOODS as readonly string[]).includes(wood)) return null;
  return LEGACY_WOOD[wood] ?? wood;
}

function doorLegacyWood(wood: string): string {
  return LEGACY_DOOR_WOOD[wood] ?? wood;
}

/** Prefix of a 1.12.2 door model (`wooden_door_bottom`, `spruce_door_bottom`, `iron_door_bottom`). */
function doorLegacyPrefix(wood: string): string {
  if (wood === 'oak') return 'wooden';
  return wood;
}

function isWoodFamilySuffix(suffix: string): boolean {
  return [
    'planks',
    'log',
    'wood',
    'leaves',
    'sapling',
    'door',
    'trapdoor',
    'fence',
    'fence_gate',
    'button',
    'pressure_plate',
    'sign',
    'wall_sign',
  ].includes(suffix);
}

/**
 * True when a name looks like a modern vanilla family member that we failed to
 * map (new wood types/colours, stripped logs, deepslate variants, …). Used to
 * raise `legacy.unmapped-name` without flagging arbitrary custom names such as
 * `my_cool_texture`.
 */
function looksLikeUnmappedVanilla(name: string): boolean {
  if (name.startsWith('stripped_')) return true;

  const wood = /^([a-z_]+)_(planks|log|wood|leaves|sapling|door|trapdoor|fence|fence_gate|button|pressure_plate|sign|wall_sign)$/.exec(
    name,
  );
  if (wood && isWoodFamilySuffix(wood[2]!)) {
    const prefix = wood[1]!;
    // `stone_button` / weighted pressure plates are real 1.12.2 names too.
    const nonWoodButtonPlate =
      (wood[2] === 'button' || wood[2] === 'pressure_plate') &&
      (prefix === 'stone' || prefix === 'light_weighted' || prefix === 'heavy_weighted');
    // `iron_door` / `iron_trapdoor` are real 1.12 names handled elsewhere.
    if (!nonWoodButtonPlate && prefix !== 'iron' && mapWood(prefix) === null) return true;
  }

  const color = /^([a-z_]+?)_(wool|concrete|concrete_powder|glazed_terracotta|terracotta|carpet|stained_glass|stained_glass_pane|bed|banner|shulker_box|candle)$/.exec(
    name,
  );
  if (color) {
    const family = color[2]!;
    // Beds/banners/shulkers/candles were single blocks with a colour property
    // in 1.12.2, so per-colour file names have no counterpart.
    if (['bed', 'banner', 'shulker_box', 'candle'].includes(family)) return true;
    if (mapColor(color[1]!) === null) return true;
  }

  const material = /^([a-z_]+)_(stairs|slab|bricks|tiles)$/.exec(name);
  if (material && !SLAB_STAIR_MATERIALS.has(material[1]!)) {
    // Common vanilla blocks that already use the same name in 1.12.2 and that
    // would otherwise produce false warnings.
    if (!['brick', 'nether_brick', 'stone_brick'].includes(material[1]!)) return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Block / texture stem aliases (`oak_planks`→`planks_oak` style)
// ---------------------------------------------------------------------------

/**
 * Direct modern block name → legacy texture/material stem aliases. These are the
 * names the task describes as "one block corresponds to one block": the value is
 * the stem used by 1.12.2 textures and (often) the inspiration for model names.
 */
const BLOCK_ALIASES: Record<string, string> = {
  grass_block: 'grass',
  dirt_path: 'grass_path',
  note_block: 'noteblock',
  short_grass: 'tallgrass',
  dead_bush: 'deadbush',
  sugar_cane: 'reeds',
  lily_pad: 'waterlily',
  cobweb: 'web',
  terracotta: 'hardened_clay',
  bricks: 'brick',
  nether_bricks: 'nether_brick',
  stone_bricks: 'stonebrick',
  mossy_stone_bricks: 'stonebrick_mossy',
  cracked_stone_bricks: 'stonebrick_cracked',
  chiseled_stone_bricks: 'stonebrick_carved',
  cobblestone_stairs: 'stone_stairs',
  powered_rail: 'golden_rail',
  oak_door: 'door_wood',
  oak_trapdoor: 'trapdoor',
  oak_fence: 'fence',
  oak_fence_gate: 'fence_gate',
  oak_button: 'wooden_button',
  oak_pressure_plate: 'wooden_pressure_plate',
  oak_sign: 'sign',
  iron_door: 'door_iron',
};

function colorFamilyAlias(name: string): LegacyNameResult | null {
  const match = new RegExp(
    `^(${COLOR_PATTERN})_(wool|concrete|concrete_powder|terracotta|glazed_terracotta|carpet|stained_glass|stained_glass_pane)$`,
  ).exec(name);
  if (!match) return null;
  const [, color, family] = match;
  const legacyColor = mapColor(color);
  if (!legacyColor) return unmapped(name, `颜色 ${color} 在 1.12.2 中没有对应资源`);
  switch (family) {
    case 'wool':
      return result(`wool_colored_${legacyColor}`, true);
    case 'concrete':
      return result(`concrete_${legacyColor}`, true);
    case 'concrete_powder':
      return result(`concrete_powder_${legacyColor}`, true);
    case 'terracotta':
      return result(`hardened_clay_stained_${legacyColor}`, true);
    case 'glazed_terracotta':
      return result(`glazed_terracotta_${legacyColor}`, true);
    case 'carpet':
      return result(`carpet_${legacyColor}`, true);
    case 'stained_glass':
      return result(`glass_${legacyColor}`, true);
    case 'stained_glass_pane':
      return result(`glass_pane_top_${legacyColor}`, true);
    default:
      return null;
  }
}

function woodFamilyAlias(name: string): LegacyNameResult | null {
  const match = /^(oak|spruce|birch|jungle|acacia|dark_oak)_(planks|log|wood|leaves|sapling|door|trapdoor|fence|fence_gate|stairs|slab|button|pressure_plate|sign|wall_sign)$/.exec(
    name,
  );
  if (!match) return null;
  const [, wood, family] = match;
  const legacyWood = mapWood(wood)!;
  switch (family) {
    case 'planks':
      return result(`planks_${legacyWood}`, true);
    case 'log':
      return result(`log_${legacyWood}`, true);
    case 'wood':
      return result(`log_${legacyWood}`, true);
    case 'leaves':
      return result(`leaves_${legacyWood}`, true);
    case 'sapling':
      return result(`sapling_${LEGACY_SAPLING[wood] ?? legacyWood}`, true);
    case 'door':
      return result(`door_${doorLegacyWood(wood)}`, true);
    case 'trapdoor':
      return wood === 'oak' ? result('trapdoor', true) : unmapped(name, '1.12.2 只有橡木和铁活板门');
    case 'fence':
      return wood === 'oak' ? result('fence', true) : unchanged(name);
    case 'fence_gate':
      return wood === 'oak' ? result('fence_gate', true) : unchanged(name);
    case 'stairs':
    case 'slab':
      return unchanged(name);
    case 'button':
      return wood === 'oak' ? result('wooden_button', true) : unmapped(name, '1.12.2 只有木质和石质按钮');
    case 'pressure_plate':
      return wood === 'oak'
        ? result('wooden_pressure_plate', true)
        : unmapped(name, '1.12.2 只有木质和石质压力板');
    case 'sign':
      return wood === 'oak' ? result('sign', true) : unmapped(name, '1.12.2 只有橡木告示牌');
    case 'wall_sign':
      return wood === 'oak' ? result('wall_sign', true) : unmapped(name, '1.12.2 只有橡木告示牌');
    default:
      return null;
  }
}

function materialFamilyAlias(name: string): LegacyNameResult | null {
  const match = /^([a-z_]+)_(stairs|slab)$/.exec(name);
  if (!match) return null;
  const [, material] = match;
  if (!SLAB_STAIR_MATERIALS.has(material)) {
    return unmapped(name, `材质 ${material} 在 1.12.2 中没有对应台阶/楼梯`);
  }
  return unchanged(name);
}

/**
 * Legacy texture/material stem for a modern block/item name.
 *
 * Examples: `oak_planks`→`planks_oak`, `grass_block`→`grass`,
 * `white_wool`→`wool_colored_white`, `white_terracotta`→`hardened_clay_stained_white`.
 * Names outside the `minecraft` namespace are returned verbatim.
 */
export function legacyBlockName(name: string): LegacyNameResult {
  const parsed = splitResource(name.trim());
  if (parsed.namespace !== 'minecraft') {
    return { name, changed: false, unmapped: false, customNamespace: true };
  }
  const path = parsed.path;

  const direct = BLOCK_ALIASES[path];
  if (direct) return result(direct, direct !== path);

  const color = colorFamilyAlias(path);
  if (color) return color;

  const wood = woodFamilyAlias(path);
  if (wood) return wood;

  const material = materialFamilyAlias(path);
  if (material) return material;

  // Stained glass pane tops use the colour suffix in 1.12.2 (`glass_pane_top_white`).
  const paneTop = /^([a-z_]+)_stained_glass_pane_top$/.exec(path);
  if (paneTop) {
    const legacyColor = mapColor(paneTop[1]!);
    return legacyColor ? result(`glass_pane_top_${legacyColor}`, true) : unmapped(path);
  }

  if (looksLikeUnmappedVanilla(path)) {
    return unmapped(path);
  }
  return unchanged(path);
}

// ---------------------------------------------------------------------------
// Texture stems (including suffixed variants such as `_top` / `_side`)
// ---------------------------------------------------------------------------

/** Ordered longest-first so `_side_overlay` wins over `_side`. */
const TEXTURE_SUFFIXES = [
  '_side_overlay',
  '_pane_top',
  '_stairs_inner',
  '_stairs_outer',
  '_inner',
  '_outer',
  '_top',
  '_bottom',
  '_side',
  '_front',
  '_back',
  '_end',
  '_upper',
  '_lower',
  '_on',
  '_off',
  '_active',
  '_flat',
] as const;

const TEXTURE_OVERRIDES: Record<string, string> = {
  // The snowy grass side texture is not derivable from the block name.
  grass_block_snow: 'grass_side_snowed',
  // 1.17 renamed grass path to dirt path; already old for 1.12 targets.
  dirt_path_top: 'grass_path_top',
  dirt_path_side: 'grass_path_side',
};

function itemTextureName(stem: string): LegacyNameResult {
  const door = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_door$/.exec(stem);
  if (door) {
    const wood = door[1]!;
    return result(wood === 'iron' ? 'door_iron' : `door_${doorLegacyWood(wood)}`, true);
  }
  const trapdoor = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_trapdoor$/.exec(stem);
  if (trapdoor) {
    return trapdoor[1] === 'oak'
      ? result('trapdoor', true)
      : trapdoor[1] === 'iron'
        ? unchanged(stem)
        : unmapped(stem, '1.12.2 只有橡木和铁活板门');
  }
  const sign = /^(oak|spruce|birch|jungle|acacia|dark_oak)_sign$/.exec(stem);
  if (sign) return sign[1] === 'oak' ? result('sign', true) : unmapped(stem, '1.12.2 只有橡木告示牌');

  // `filled_map` is intentionally left to the version path transform, which has
  // mapped it to `map` since the previous export engine revision.
  const alias = legacyBlockName(stem);
  if (alias.changed) return alias;
  if (alias.unmapped && !stem.startsWith('filled_map')) return alias;
  return unchanged(stem);
}

/**
 * Legacy texture stem for a modern texture under `textures/block` or
 * `textures/item`. `.png` / `.mcmeta` are handled by the caller.
 */
export function legacyTextureName(category: LegacyTextureCategory, stem: string): LegacyNameResult {
  const parsed = splitResource(stem.trim());
  if (parsed.namespace !== 'minecraft') {
    return { name: stem, changed: false, unmapped: false, customNamespace: true };
  }
  const path = parsed.path;
  if (category === 'item') return itemTextureName(path);

  const override = TEXTURE_OVERRIDES[path];
  if (override) return result(override, true);

  const door = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_door_(top|bottom)$/.exec(path);
  if (door) {
    const [, wood, half] = door;
    const prefix = wood === 'iron' ? 'door_iron' : `door_${doorLegacyWood(wood)}`;
    return result(`${prefix}_${half === 'top' ? 'upper' : 'lower'}`, true);
  }

  const trapdoor = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_trapdoor$/.exec(path);
  if (trapdoor) {
    const wood = trapdoor[1]!;
    if (wood === 'oak') return result('trapdoor', true);
    if (wood === 'iron') return unchanged(path);
    return unmapped(path, '1.12.2 只有橡木和铁活板门');
  }

  const paneTop = /^([a-z_]+)_stained_glass_pane_top$/.exec(path);
  if (paneTop) {
    const legacyColor = mapColor(paneTop[1]!);
    return legacyColor ? result(`glass_pane_top_${legacyColor}`, true) : unmapped(path);
  }

  // Whole-stem family match first (`oak_planks`, `white_wool`, `oak_sapling`…).
  const alias = legacyBlockName(path);
  if (alias.changed) return alias;
  if (alias.unmapped) return alias;

  // Then suffixed variants (`oak_log_top`, `grass_block_side_overlay`…).
  for (const suffix of TEXTURE_SUFFIXES) {
    if (!path.endsWith(suffix)) continue;
    const base = path.slice(0, -suffix.length);
    const baseAlias = legacyBlockName(base);
    if (baseAlias.changed) return result(`${baseAlias.name}${suffix}`, true);
    if (baseAlias.unmapped) return unmapped(path, baseAlias.reason);
  }

  if (looksLikeUnmappedVanilla(path)) return unmapped(path);
  return unchanged(path);
}

// ---------------------------------------------------------------------------
// Blockstate file names
// ---------------------------------------------------------------------------

const BLOCKSTATE_RENAMES: Record<string, string> = {
  grass_block: 'grass',
  dirt_path: 'grass_path',
  note_block: 'noteblock',
  short_grass: 'tall_grass',
  sugar_cane: 'reeds',
  lily_pad: 'waterlily',
  cobweb: 'web',
  bricks: 'brick_block',
  nether_bricks: 'nether_brick',
  stone_bricks: 'stonebrick',
  mossy_stone_bricks: 'stonebrick_mossy',
  cracked_stone_bricks: 'stonebrick_cracked',
  chiseled_stone_bricks: 'stonebrick_carved',
  terracotta: 'hardened_clay',
  cobblestone_stairs: 'stone_stairs',
  oak_door: 'wooden_door',
  oak_trapdoor: 'trapdoor',
  oak_fence: 'fence',
  oak_fence_gate: 'fence_gate',
  oak_button: 'wooden_button',
  oak_pressure_plate: 'wooden_pressure_plate',
  powered_rail: 'golden_rail',
};

/**
 * 1.13+ blockstate/model names that cannot exist in 1.12.2 at all. Signs are
 * rendered by a block entity in 1.12.2 and have no blockstate/model asset.
 */
const BLOCKSTATE_UNSUPPORTED = new Set<string>(['oak_sign', 'oak_wall_sign']);
const BLOCKSTATE_SIGN_REASON = '1.12.2 的告示牌由方块实体渲染，没有 blockstate/model 资源';

/**
 * Actual 1.12.2 blockstate file name for a modern block name.
 * Most blocks keep their name (`oak_planks`, `white_wool`, `white_carpet`);
 * only blocks whose ID changed in 1.13 are renamed.
 */
export function legacyBlockstateName(stem: string): LegacyNameResult {
  const parsed = splitResource(stem.trim());
  if (parsed.namespace !== 'minecraft') {
    return { name: stem, changed: false, unmapped: false, customNamespace: true };
  }
  const path = parsed.path;
  if (BLOCKSTATE_UNSUPPORTED.has(path)) return unmapped(path, BLOCKSTATE_SIGN_REASON);
  if (WOOD_BLOCK_RE.test(path)) return unmapped(path, '1.12.2 没有“全树皮原木”方块');
  const direct = BLOCKSTATE_RENAMES[path];
  if (direct) return result(direct, direct !== path);

  // Coloured families: `light_gray_*` became `silver_*` across the board.
  const color = new RegExp(
    `^(${COLOR_PATTERN})_(wool|concrete|concrete_powder|glazed_terracotta|carpet|stained_glass|stained_glass_pane|terracotta)$`,
  ).exec(path);
  if (color) {
    const legacyColor = mapColor(color[1]!);
    if (!legacyColor) return unmapped(path, `颜色 ${color[1]} 在 1.12.2 中没有对应资源`);
    const next =
      color[2] === 'terracotta'
        ? `${legacyColor}_stained_hardened_clay`
        : `${legacyColor}_${color[2]}`;
    return result(next, next !== path);
  }

  const wood = /^(oak|spruce|birch|jungle|acacia|dark_oak)_(planks|log|leaves|sapling|stairs|slab|door|trapdoor|fence|fence_gate|button|pressure_plate|sign|wall_sign)$/.exec(
    path,
  );
  if (wood) {
    const [, kind, family] = wood;
    switch (family) {
      case 'planks':
      case 'log':
      case 'leaves':
      case 'sapling':
      case 'stairs':
      case 'slab':
        return unchanged(path);
      case 'door':
        return kind === 'oak' ? result('wooden_door', true) : unchanged(path);
      case 'trapdoor':
        return kind === 'oak' ? result('trapdoor', true) : unmapped(path, '1.12.2 只有橡木和铁活板门');
      case 'fence':
        return kind === 'oak' ? result('fence', true) : unchanged(path);
      case 'fence_gate':
        return kind === 'oak' ? result('fence_gate', true) : unchanged(path);
      case 'button':
        return kind === 'oak' ? result('wooden_button', true) : unmapped(path, '1.12.2 只有木质和石质按钮');
      case 'pressure_plate':
        return kind === 'oak'
          ? result('wooden_pressure_plate', true)
          : unmapped(path, '1.12.2 只有木质和石质压力板');
      case 'sign':
        return kind === 'oak' ? result('standing_sign', true) : unmapped(path, '1.12.2 只有橡木告示牌');
      case 'wall_sign':
        return kind === 'oak' ? result('wall_sign', true) : unmapped(path, '1.12.2 只有橡木告示牌');
      default:
        return unchanged(path);
    }
  }

  if (path === 'light_gray_wool' || path.startsWith('light_gray_')) {
    return result(`silver_${path.slice('light_gray_'.length)}`, true);
  }

  const material = /^([a-z_]+)_(stairs|slab)$/.exec(path);
  if (material) {
    if (!SLAB_STAIR_MATERIALS.has(material[1]!)) {
      return unmapped(path, `材质 ${material[1]} 在 1.12.2 中没有对应台阶/楼梯`);
    }
    return unchanged(path);
  }

  if (looksLikeUnmappedVanilla(path)) return unmapped(path);
  return unchanged(path);
}

// ---------------------------------------------------------------------------
// Model file names
// ---------------------------------------------------------------------------

const MODEL_RENAMES: Record<string, string> = {
  grass_block: 'grass_normal',
  grass_block_snow: 'grass_snowed',
  note_block: 'noteblock',
  short_grass: 'tall_grass',
  sugar_cane: 'reeds',
  lily_pad: 'waterlily',
  cobweb: 'web',
  bricks: 'brick',
  nether_bricks: 'nether_brick',
  stone_bricks: 'stonebrick_normal',
  mossy_stone_bricks: 'stonebrick_mossy',
  cracked_stone_bricks: 'stonebrick_cracked',
  chiseled_stone_bricks: 'stonebrick_chiseled',
  terracotta: 'hardened_clay',
  cobblestone_stairs: 'stone_stairs',
  oak_button: 'wooden_button',
  oak_button_pressed: 'wooden_button_pressed',
  oak_button_inventory: 'wooden_button_inventory',
  oak_pressure_plate: 'wooden_pressure_plate_up',
  oak_pressure_plate_down: 'wooden_pressure_plate_down',
  stone_pressure_plate: 'stone_pressure_plate_up',
  light_weighted_pressure_plate: 'light_pressure_plate_up',
  light_weighted_pressure_plate_down: 'light_pressure_plate_down',
  heavy_weighted_pressure_plate: 'heavy_pressure_plate_up',
  heavy_weighted_pressure_plate_down: 'heavy_pressure_plate_down',
  oak_fence_post: 'fence_post',
  oak_fence_side: 'fence_side',
  oak_fence_inventory: 'fence_inventory',
  oak_trapdoor_bottom: 'wooden_trapdoor_bottom',
  oak_trapdoor_top: 'wooden_trapdoor_top',
  oak_trapdoor_open: 'wooden_trapdoor_open',
  oak_door_bottom_left: 'wooden_door_bottom',
  oak_door_bottom_right: 'wooden_door_bottom_rh',
  oak_door_bottom_left_open: 'wooden_door_bottom_rh',
  oak_door_bottom_right_open: 'wooden_door_bottom',
  oak_door_top_left: 'wooden_door_top',
  oak_door_top_right: 'wooden_door_top_rh',
  oak_door_top_left_open: 'wooden_door_top_rh',
  oak_door_top_right_open: 'wooden_door_top',
};

/**
 * Model file names that cannot be converted one-to-one. They are kept as-is and
 * reported: signs are rendered by a block entity in 1.12.2 and rails were
 * completely re-modelled.
 */
const MODEL_UNSUPPORTED = new Set<string>([
  'oak_sign',
  'oak_wall_sign',
  'powered_rail',
  'powered_rail_on',
  'powered_rail_off',
  'powered_rail_raised_ne',
  'powered_rail_raised_sw',
]);

function fenceGateModelRename(stem: string): LegacyNameResult | null {
  const match = /^(oak|spruce|birch|jungle|acacia|dark_oak)_fence_gate(_open|_wall|_wall_open)?$/.exec(stem);
  if (!match) return null;
  const wood = match[1]!;
  switch (match[2] ?? '') {
    case '_open':
      return result(`${wood}_fence_gate_open`, true);
    case '_wall':
      return result(`${wood}_wall_gate_closed`, true);
    case '_wall_open':
      return result(`${wood}_wall_gate_open`, true);
    default:
      return result(`${wood}_fence_gate_closed`, true);
  }
}

function doorModelRename(stem: string): LegacyNameResult | null {
  // 1.19+ split the door into left/right hinge models which are selected by the
  // blockstate's `hinge` value.
  const split = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_door_(bottom|top)_(left|right)(_open)?$/.exec(stem);
  if (split) {
    const [, wood, half, hinge, open] = split;
    const prefix = `${doorLegacyPrefix(wood)}_door_${half}`;
    // 1.12.2 encodes the open door by swapping the hinge model and adding a y
    // rotation, which matches the modern blockstate's rotation values.
    const useRightHand = open ? hinge === 'left' : hinge === 'right';
    return result(useRightHand ? `${prefix}_rh` : prefix, true);
  }
  // 1.13–1.18 already used the flat 1.12-style door model names.
  const legacyStyle = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_door_(bottom|top)(_rh)?$/.exec(stem);
  if (legacyStyle) {
    const [, wood, half, rh] = legacyStyle;
    const prefix = `${doorLegacyPrefix(wood)}_door_${half}`;
    return result(rh ? `${prefix}_rh` : prefix, true);
  }
  return null;
}

function slabModelRename(stem: string): LegacyNameResult | null {
  const top = /^([a-z_]+)_slab_top$/.exec(stem);
  if (top) {
    if (!SLAB_STAIR_MATERIALS.has(top[1]!)) {
      return unmapped(stem, `材质 ${top[1]} 在 1.12.2 中没有对应台阶`);
    }
    return result(`upper_slab_${top[1]}`, true);
  }
  const bottom = /^([a-z_]+)_slab$/.exec(stem);
  if (bottom) {
    if (!SLAB_STAIR_MATERIALS.has(bottom[1]!)) {
      return unmapped(stem, `材质 ${bottom[1]} 在 1.12.2 中没有对应台阶`);
    }
    return result(`half_slab_${bottom[1]}`, true);
  }
  return null;
}

function stairsModelRename(stem: string): LegacyNameResult | null {
  const inner = /^([a-z_]+)_stairs_inner$/.exec(stem);
  if (inner) {
    if (!SLAB_STAIR_MATERIALS.has(inner[1]!)) {
      return unmapped(stem, `材质 ${inner[1]} 在 1.12.2 中没有对应楼梯`);
    }
    return result(`${legacyStairMaterial(inner[1]!)}_inner_stairs`, true);
  }
  const outer = /^([a-z_]+)_stairs_outer$/.exec(stem);
  if (outer) {
    if (!SLAB_STAIR_MATERIALS.has(outer[1]!)) {
      return unmapped(stem, `材质 ${outer[1]} 在 1.12.2 中没有对应楼梯`);
    }
    return result(`${legacyStairMaterial(outer[1]!)}_outer_stairs`, true);
  }
  return null;
}

function coloredModelRename(stem: string): LegacyNameResult | null {
  const color = new RegExp(
    `^(${COLOR_PATTERN})_(wool|concrete|concrete_powder|glazed_terracotta|stained_glass|stained_glass_pane|carpet|terracotta)(_.+)?$`,
  ).exec(stem);
  if (!color) return null;
  const [, rawColor, family, suffix = ''] = color;
  const legacyColor = mapColor(rawColor);
  if (!legacyColor) return unmapped(stem, `颜色 ${rawColor} 在 1.12.2 中没有对应资源`);
  switch (family) {
    case 'wool':
      return result(`${legacyColor}_wool${suffix}`, true);
    case 'concrete':
      return result(`${legacyColor}_concrete${suffix}`, true);
    case 'concrete_powder':
      return result(`${legacyColor}_concrete_powder${suffix}`, true);
    case 'glazed_terracotta':
      return result(`${legacyColor}_glazed_terracotta${suffix}`, true);
    case 'stained_glass':
      return result(`${legacyColor}_stained_glass${suffix}`, true);
    case 'stained_glass_pane':
      return result(`${legacyColor}_stained_glass_pane${suffix}`, true);
    case 'carpet':
      return result(`carpet_${legacyColor}${suffix}`, true);
    case 'terracotta':
      // Model files dropped the "stained" word and put the colour last:
      // white_terracotta → hardened_clay_white.
      return result(`hardened_clay_${legacyColor}${suffix}`, true);
    default:
      return null;
  }
}

/**
 * Actual 1.12.2 `models/block/<name>.json` name for a modern model stem.
 * Returns the original name with `unmapped: true` when the model cannot be
 * represented in 1.12.2.
 */
export function legacyModelFileName(stem: string): LegacyNameResult {
  const parsed = splitResource(stem.trim());
  if (parsed.namespace !== 'minecraft') {
    return { name: stem, changed: false, unmapped: false, customNamespace: true };
  }
  const path = parsed.path;
  const direct = MODEL_RENAMES[path];
  if (direct) return result(direct, direct !== path);
  if (MODEL_UNSUPPORTED.has(path)) {
    return unmapped(path, '该模型在 1.12.2 中没有等价结构（告示牌/铁轨模型）');
  }
  if (WOOD_BLOCK_RE.test(path)) return unmapped(path, '1.12.2 没有“全树皮原木”方块');

  const fenceGate = fenceGateModelRename(path);
  if (fenceGate) return fenceGate;

  const door = doorModelRename(path);
  if (door) return door;

  const slab = slabModelRename(path);
  if (slab) return slab;

  const stairs = stairsModelRename(path);
  if (stairs) return stairs;

  const colored = coloredModelRename(path);
  if (colored) return colored;

  // 1.12.2 only has the generic wooden button/pressure plate; other wood types
  // were added in 1.13.
  const woodenWidget = /^(oak|spruce|birch|jungle|acacia|dark_oak)_(button|button_pressed|button_inventory|pressure_plate|pressure_plate_down)$/.exec(
    path,
  );
  if (woodenWidget && woodenWidget[1] !== 'oak') {
    return unmapped(path, '1.12.2 只有木质和石质按钮/压力板');
  }

  // Plain plank/log/leaf models keep their modern file name in 1.12.2.
  const wood = /^(oak|spruce|birch|jungle|acacia|dark_oak)_(planks|log|leaves|sapling|stairs|fence_post|fence_side|fence_inventory)$/.exec(
    path,
  );
  if (wood) {
    if (path.endsWith('_trapdoor_bottom') || path.endsWith('_trapdoor_top') || path.endsWith('_trapdoor_open')) {
      return path.startsWith('oak_')
        ? result(path.replace(/^oak_/, 'wooden_'), true)
        : path.startsWith('iron_')
          ? unchanged(path)
          : unmapped(path, '1.12.2 只有橡木和铁活板门');
    }
    return unchanged(path);
  }

  const trapdoor = /^(oak|spruce|birch|jungle|acacia|dark_oak|iron)_trapdoor_(bottom|top|open)$/.exec(path);
  if (trapdoor) {
    const wood = trapdoor[1]!;
    return wood === 'oak'
      ? result(`wooden_trapdoor_${trapdoor[2]}`, true)
      : wood === 'iron'
        ? unchanged(path)
        : unmapped(path, '1.12.2 只有橡木和铁活板门');
  }

  if (looksLikeUnmappedVanilla(path)) return unmapped(path);
  return unchanged(path);
}

// ---------------------------------------------------------------------------
// Reference helpers (model JSON / blockstate JSON)
// ---------------------------------------------------------------------------

/**
 * Base parents that exist in 1.13+ but were renamed or replaced by 1.12.2.
 * Everything else that is a plain `block/cube_*`, `block/stairs`, `block/cross`,
 * `block/fence_*`, `item/generated`… parent is preserved verbatim.
 */
const BASE_PARENT_RENAMES: Record<string, string> = {
  slab: 'half_slab',
  slab_top: 'upper_slab',
  template_trapdoor_bottom: 'trapdoor_bottom',
  template_trapdoor_top: 'trapdoor_top',
  template_trapdoor_open: 'trapdoor_open',
  template_fence_gate: 'fence_gate_closed',
  template_fence_gate_open: 'fence_gate_open',
  template_fence_gate_wall: 'wall_gate_closed',
  template_fence_gate_wall_open: 'wall_gate_open',
  door_bottom_left: 'door_bottom',
  door_bottom_right: 'door_bottom_rh',
  door_bottom_left_open: 'door_bottom_rh',
  door_bottom_right_open: 'door_bottom',
  door_top_left: 'door_top',
  door_top_right: 'door_top_rh',
  door_top_left_open: 'door_top_rh',
  door_top_right_open: 'door_top',
};

function blockstateRef(stem: string): LegacyNameResult {
  const mapped = legacyModelFileName(stem);
  if (mapped.changed) return mapped;
  if (mapped.unmapped) return mapped;
  return unchanged(stem);
}

/**
 * Rewrites a blockstate `variants[*].model` / `multipart[*].apply.model` value.
 * 1.12.2 blockstate model references are flat (`oak_slab`, `carpet_white`,
 * `grass_normal`) instead of the modern `block/<name>` path.
 */
export function legacyBlockstateModelRef(ref: string): LegacyNameResult {
  const trimmed = ref.trim();
  if (!trimmed) return unchanged(ref);
  const parsed = splitResource(trimmed);
  if (parsed.namespace !== 'minecraft') {
    return { name: ref, changed: false, unmapped: false, customNamespace: true };
  }
  let stem = parsed.path;
  let folder = '';
  if (stem.startsWith('block/')) {
    folder = 'block/';
    stem = stem.slice('block/'.length);
  } else if (stem.startsWith('item/') || stem.startsWith('builtin/')) {
    // Item / builtin model references are shared by both versions.
    return unchanged(ref);
  }
  const mapped = blockstateRef(stem);
  const name = mapped.changed ? mapped.name : stem;
  const next = folder && mapped.unmapped ? `${folder}${name}` : name;
  const output: LegacyNameResult = {
    name: next,
    changed: next !== trimmed,
    unmapped: mapped.unmapped,
  };
  if (mapped.reason) output.reason = mapped.reason;
  return output;
}

/**
 * Rewrites a model `parent` value. Parent references keep the `block/` folder in
 * 1.12.2, while generic parents (`block/block`, `block/cube_all`,
 * `item/generated`, …) stay usable.
 */
export function legacyParentRef(ref: string): LegacyNameResult {
  const trimmed = ref.trim();
  if (!trimmed) return unchanged(ref);
  const parsed = splitResource(trimmed);
  if (parsed.namespace !== 'minecraft') {
    return { name: ref, changed: false, unmapped: false, customNamespace: true };
  }
  const stem = parsed.path;
  if (!stem.startsWith('block/')) {
    // `item/*`, `builtin/*` and already-flat legacy parents are untouched.
    return unchanged(ref);
  }
  const inner = stem.slice('block/'.length);
  const base = BASE_PARENT_RENAMES[inner];
  const prefix = parsed.hadNamespace ? `${parsed.namespace}:` : '';
  if (base) {
    const next = `${prefix}block/${base}`;
    return { name: next, changed: next !== trimmed, unmapped: false };
  }
  // 1.13+ template parents (e.g. `block/template_fence_gate`) have no 1.12.2
  // counterpart; keep the reference and report it instead of inventing a path.
  if (inner.startsWith('template_')) {
    return {
      name: ref,
      changed: false,
      unmapped: true,
      reason: `1.12.2 没有模板父模型 block/${inner}`,
    };
  }
  const mapped = legacyModelFileName(inner);
  const next = `${prefix}block/${mapped.changed ? mapped.name : inner}`;
  const output: LegacyNameResult = {
    name: next,
    changed: next !== trimmed,
    unmapped: mapped.unmapped,
  };
  if (mapped.reason) output.reason = mapped.reason;
  return output;
}

/**
 * Rewrites a model texture slot value such as `block/oak_planks` or
 * `minecraft:item/oak_door`. Values starting with `#` are slot aliases and must
 * be passed through untouched (the caller skips them).
 */
export function legacyTextureRef(ref: string): LegacyNameResult {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith('#')) return unchanged(ref);
  const parsed = splitResource(trimmed);
  if (parsed.namespace !== 'minecraft') {
    return { name: ref, changed: false, unmapped: false, customNamespace: true };
  }
  const match = /^(block|blocks|item|items)\/([A-Za-z0-9_./-]+)$/.exec(parsed.path);
  if (!match) return unchanged(ref);
  const folder = match[1]!;
  const stem = match[2]!;
  const category: LegacyTextureCategory = folder === 'block' || folder === 'blocks' ? 'block' : 'item';
  const mapped = legacyTextureName(category, stem);
  const legacyFolder = category === 'block' ? 'blocks' : 'items';
  const prefix = parsed.hadNamespace ? `${parsed.namespace}:` : '';
  const next = `${prefix}${legacyFolder}/${mapped.name}`;
  const output: LegacyNameResult = {
    name: next,
    changed: next !== trimmed,
    unmapped: mapped.unmapped,
  };
  if (mapped.reason) output.reason = mapped.reason;
  return output;
}

// ---------------------------------------------------------------------------
// Java asset path helper (used by pathMap)
// ---------------------------------------------------------------------------

export interface LegacyPathResult {
  path: string;
  changed: boolean;
  /** Modern name that could not be mapped (for `legacy.unmapped-name`). */
  unmappedName?: string;
  /** Reason shown in the warning. */
  reason?: string;
}

function pathResult(
  nextPath: string,
  canonical: string,
  mapped: LegacyNameResult,
  unmappedName: string,
): LegacyPathResult {
  const out: LegacyPathResult = { path: nextPath, changed: nextPath !== canonical };
  if (mapped.unmapped) {
    out.unmappedName = unmappedName;
    if (mapped.reason) out.reason = mapped.reason;
  }
  return out;
}

/**
 * Renames one Java asset path (`assets/minecraft/...`) for a 1.12.2 target:
 * texture files (including `.mcmeta`), blockstate files and block model files.
 * Folder renames (`textures/block` → `textures/blocks`) stay in `pathMap`.
 */
export function legacyJavaAssetPath(canonical: string): LegacyPathResult {
  const normalized = canonical.replace(/\\/g, '/');

  const texture = /^(assets\/minecraft\/textures\/(block|blocks|item|items)\/)(.+)$/.exec(normalized);
  if (texture) {
    const [, prefix, folder, rest] = texture;
    const mcmeta = rest.endsWith('.mcmeta');
    const withoutMeta = mcmeta ? rest.slice(0, -'.mcmeta'.length) : rest;
    if (!withoutMeta.endsWith('.png')) return { path: canonical, changed: false };
    const stem = withoutMeta.slice(0, -'.png'.length);
    const category: LegacyTextureCategory = folder === 'block' || folder === 'blocks' ? 'block' : 'item';
    const mapped = legacyTextureName(category, stem);
    if (!mapped.changed) return pathResult(canonical, canonical, mapped, stem);
    const next = `${prefix}${mapped.name}.png${mcmeta ? '.mcmeta' : ''}`;
    return pathResult(next, canonical, mapped, stem);
  }

  const blockstate = /^(assets\/minecraft\/blockstates\/)(.+)\.json$/.exec(normalized);
  if (blockstate) {
    const [, prefix, stem] = blockstate;
    const mapped = legacyBlockstateName(stem);
    if (!mapped.changed) return pathResult(canonical, canonical, mapped, stem);
    return pathResult(`${prefix}${mapped.name}.json`, canonical, mapped, stem);
  }

  const model = /^(assets\/minecraft\/models\/block\/)(.+)\.json$/.exec(normalized);
  if (model) {
    const [, prefix, stem] = model;
    const mapped = legacyModelFileName(stem);
    if (!mapped.changed) return pathResult(canonical, canonical, mapped, stem);
    return pathResult(`${prefix}${mapped.name}.json`, canonical, mapped, stem);
  }

  return { path: canonical, changed: false };
}
