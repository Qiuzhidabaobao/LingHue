/**
 * Maps Minecraft Java entity texture paths to the stems of the official Mojang
 * Bedrock sample entity models (`resource_pack/models/entity/<stem>.geo.json`).
 *
 * This module is shared by the main process and the renderer, so it must stay
 * free of Node.js, Electron and DOM imports.
 */

/** Model file stems that exist under `Mojang/bedrock-samples/resource_pack/models/entity/<stem>.geo.json`. */
export const VANILLA_ENTITY_MODEL_STEMS = [
  'allay',
  'armadillo',
  'axolotl',
  'bat',
  'bee',
  'blaze',
  'bogged',
  'breeze',
  'camel',
  'cat',
  'chicken',
  'cod',
  'copper_golem',
  'cow',
  'creaking',
  'creeper',
  'dolphin',
  'drowned',
  'ender_dragon',
  'enderman',
  'endermite',
  'evoker',
  'fox',
  'frog',
  'frostbite',
  'ghast',
  'glow_squid',
  'goat',
  'guardian',
  'happy_ghast',
  'hoglin',
  'horse_v3',
  'husk',
  'iron_golem',
  'llama',
  'magma_cube',
  'mooshroom',
  'nautilus',
  'ocelot',
  'panda',
  'parched',
  'parrot',
  'phantom',
  'pig',
  'piglin',
  'pillager',
  'polar_bear',
  'pufferfish',
  'rabbit',
  'ravager',
  'salmon',
  'sheep',
  'shulker',
  'silverfish',
  'skeleton',
  'slime',
  'sniffer',
  'snifflet',
  'snow_golem',
  'spider',
  'squid',
  'stray',
  'strider',
  'sulfur_cube',
  'tadpole',
  'tripod',
  'tropical_fish',
  'turtle',
  'vex',
  'villager',
  'vindicator',
  'warden',
  'witch',
  'wither_boss',
  'wither_skeleton',
  'wolf',
  'zombie',
  'zombie_pigman',
  'zombie_villager',
] as const;

export type VanillaEntityModelStem = (typeof VANILLA_ENTITY_MODEL_STEMS)[number];

/**
 * Java entity ids and texture stems that differ from the Bedrock model filename.
 * Besides the names from the app's contract this includes names Java actually
 * ships for the same mobs (`enderdragon/dragon.png`, `bear/polarbear.png`,
 * `cow/red_mooshroom.png`, `slime/magmacube.png`, ...).
 */
export const VANILLA_ENTITY_MODEL_ALIASES: Readonly<Record<string, VanillaEntityModelStem>> = {
  // Java entity ids and derived names from the app's contract.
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
  // Additional names Java ships for the same mobs: horse_skeleton/horse_zombie,
  // guardian_elder, versioned villagers, enderdragon/dragon, bear/polarbear,
  // cow/red_mooshroom|cow/brown_mooshroom, slime/magmacube, fish/tropical_a|b.
  horse_skeleton: 'horse_v3',
  horse_zombie: 'horse_v3',
  guardian_elder: 'guardian',
  villager_v2: 'villager',
  zombie_villager_v2: 'zombie_villager',
  dragon: 'ender_dragon',
  polarbear: 'polar_bear',
  red_mooshroom: 'mooshroom',
  brown_mooshroom: 'mooshroom',
  magmacube: 'magma_cube',
  tropical_a: 'tropical_fish',
  tropical_b: 'tropical_fish',
};

/** Java mobs that intentionally have no Bedrock model candidate. */
export const VANILLA_ENTITY_UNSUPPORTED_MODELS = ['giant', 'illusioner'] as const;

/**
 * Java base texture dimensions for models whose Bedrock samples declare a
 * different size. The UVs are authored for these Java base sizes (and packs
 * may scale them up), so the icon engine must normalize against them rather
 * than the Bedrock sample's legacy declaration.
 */
export const VANILLA_ENTITY_MODEL_TEXTURE_SIZES: Readonly<Record<string, { width: number; height: number }>> = {
  bat: { width: 32, height: 32 },
  fox: { width: 48, height: 32 },
  husk: { width: 64, height: 64 },
  magma_cube: { width: 64, height: 64 },
  sheep: { width: 64, height: 32 },
  zombie: { width: 64, height: 64 },
  zombie_pigman: { width: 64, height: 64 },
};

export function vanillaEntityModelTextureSize(
  stem: string,
): { width: number; height: number } | null {
  return VANILLA_ENTITY_MODEL_TEXTURE_SIZES[stem] ?? null;
}

/** Maximum number of model candidates returned for one lookup. */
export const VANILLA_ENTITY_MODEL_MAX_CANDIDATES = 3;

const MODEL_STEM_SET = new Set<string>(VANILLA_ENTITY_MODEL_STEMS);
const MODEL_ALIAS_MAP = new Map<string, string>(Object.entries(VANILLA_ENTITY_MODEL_ALIASES));
const UNSUPPORTED_MODEL_SET = new Set<string>(VANILLA_ENTITY_UNSUPPORTED_MODELS);

/** Temperature variants Java uses as prefixes (`cold_pig`, `warm_cow`, `temperate_chicken`). */
const VARIANT_PREFIXES = ['cold_', 'warm_', 'temperate_'] as const;

/** State / equipment suffixes that still carry the full entity texture. */
const VARIANT_SUFFIXES = [
  '_charging',
  '_saddle',
  '_tame',
  '_nectar',
  '_charge',
  '_angry',
  '_sleep',
  '_baby',
  '_cold',
  '_warm',
  '_temperate',
] as const;

const OVERLAY_DIRECTORIES = new Set([
  'profession',
  'type',
  'overlay',
  'overlays',
  'eyes',
  'markings',
  'collar',
  'armor',
  'equipment',
  'layer',
  'layers',
  // Auxiliary entity textures whose file names can collide with mob ids.
  'banner',
  'shield',
  'boat',
  'bed',
  'chest',
  'bell',
  'armorstand',
  'conduit',
  'end_crystal',
  'projectiles',
]);

/** `overlay.png`, `wolf_collar.png`, `drowned_outer_layer.png`, ... */
const OVERLAY_STEM_PATTERN =
  /(?:^|_)(?:eyes|overlay|overlays|outer_layer|inner_layer|layer|markings|collar|armor|wool_undercoat|decor|stinger|heart|pulsating_spots|bioluminescent|spark|spit|wind|head)(?:_|$)/;

/** Tokens are also rejected as plain substrings (`enderman_eyes2.png`). */
const OVERLAY_STEM_SUBSTRINGS = [
  '_eyes',
  '_overlay',
  '_outer_layer',
  '_inner_layer',
  '_markings',
  '_collar',
  '_armor',
  '_wool_undercoat',
  '_decor',
  '_stinger',
  '_heart',
  '_pulsating_spots',
  '_bioluminescent',
  '_crackiness',
  '_wind',
] as const;

function isOverlayStem(stem: string): boolean {
  if (OVERLAY_STEM_PATTERN.test(stem)) return true;
  return OVERLAY_STEM_SUBSTRINGS.some((token) => stem.includes(token));
}

function stripVariantToken(name: string): string {
  for (const prefix of VARIANT_PREFIXES) {
    if (name.startsWith(prefix) && name.length > prefix.length) return name.slice(prefix.length);
  }
  for (const suffix of VARIANT_SUFFIXES) {
    if (name.endsWith(suffix) && name.length > suffix.length) return name.slice(0, -suffix.length);
  }
  return name;
}

/** Resolves one Java stem to a supported Bedrock stem, or returns null. */
function resolveModelStem(stem: string): string | null {
  let current = stem;
  for (let depth = 0; depth < 12; depth += 1) {
    if (UNSUPPORTED_MODEL_SET.has(current)) return null;
    const alias = MODEL_ALIAS_MAP.get(current);
    if (alias !== undefined) return MODEL_STEM_SET.has(alias) ? alias : null;
    if (MODEL_STEM_SET.has(current)) return current;
    const stripped = stripVariantToken(current);
    if (stripped === current) return null;
    current = stripped;
  }
  return null;
}

/**
 * Returns the path below `textures/entity/`, lowercased, or null when the path
 * is not a vanilla Java entity texture. Both `assets/minecraft/...` and plain
 * `textures/entity/...` paths (plus absolute filesystem paths containing them)
 * are accepted; foreign namespaces and non-PNG files are rejected.
 */
function entityTextureParts(texturePath: string): string[] | null {
  if (typeof texturePath !== 'string') return null;
  const normalized = texturePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .toLowerCase();
  if (!normalized) return null;
  let relative: string;
  const namespaced = /(?:^|\/)assets\/([^/]+)\/textures\/entity\/(.+)$/.exec(normalized);
  if (namespaced) {
    if (namespaced[1] !== 'minecraft') return null;
    relative = namespaced[2];
  } else {
    const unnamespaced = /(?:^|\/)textures\/entity\/(.+)$/.exec(normalized);
    if (!unnamespaced) return null;
    relative = unnamespaced[1];
  }
  if (!relative.endsWith('.png')) return null;
  const parts = relative.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
  }
  if (parts[parts.length - 1].length <= 4) return null;
  return parts;
}

function hasOverlayDirectory(parts: readonly string[]): boolean {
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (OVERLAY_DIRECTORIES.has(parts[index])) return true;
  }
  return false;
}

function addCandidate(list: string[], candidate: string): void {
  if (!list.includes(candidate)) list.push(candidate);
}

/**
 * Maps the given Java entity texture paths to official Bedrock entity model
 * stems, best first. Direct stem/alias matches always outrank folder fallbacks;
 * results are unique and capped at `VANILLA_ENTITY_MODEL_MAX_CANDIDATES`.
 */
export function vanillaEntityModelCandidates(texturePaths: readonly string[]): string[] {
  const direct: string[] = [];
  const folderFallbacks: string[] = [];
  for (const texturePath of texturePaths) {
    const parts = entityTextureParts(texturePath);
    if (!parts) continue;
    const file = parts[parts.length - 1];
    const stem = file.slice(0, -'.png'.length);
    if (isOverlayStem(stem) || hasOverlayDirectory(parts)) continue;
    const directModel = resolveModelStem(stem);
    if (directModel !== null) {
      addCandidate(direct, directModel);
      continue;
    }
    // Only a folder immediately below `textures/entity/` may name a model;
    // deeper folders are overlays (`villager/profession/...`, `cat/type/...`).
    if (parts.length === 2) {
      const folderModel = resolveModelStem(parts[0]);
      if (folderModel !== null) addCandidate(folderFallbacks, folderModel);
    }
  }
  const candidates: string[] = [];
  for (const model of [...direct, ...folderFallbacks]) {
    addCandidate(candidates, model);
    if (candidates.length >= VANILLA_ENTITY_MODEL_MAX_CANDIDATES) break;
  }
  return candidates;
}
