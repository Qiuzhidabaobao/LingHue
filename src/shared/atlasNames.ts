import { vanillaEntityModelCandidates } from './vanillaEntityModels';

const entities: Record<string, string> = {
  cow:'牛', pig:'猪', chicken:'鸡', sheep:'羊', skeleton:'骷髅', zombie:'僵尸', creeper:'苦力怕', cat:'猫',
  bat:'蝙蝠', bee:'蜜蜂', panda:'熊猫', villager:'村民', witch:'女巫', enderman:'末影人', iron_golem:'铁傀儡',
  wolf:'狼', fox:'狐狸', guardian:'守卫者', shulker:'潜影贝', tropical_fish:'热带鱼', horse:'马',
};
const colors: Record<string, string> = {
  white:'白色', orange:'橙色', magenta:'品红色', light_blue:'淡蓝色', yellow:'黄色', lime:'黄绿色',
  pink:'粉色', gray:'灰色', light_gray:'淡灰色', cyan:'青色', purple:'紫色', blue:'蓝色', brown:'棕色',
  green:'绿色', red:'红色', black:'黑色',
};
const woods: Record<string, string> = {
  oak:'橡木', dark_oak:'深色橡木', spruce:'云杉木', birch:'白桦木', acacia:'金合欢木', jungle:'丛林木',
  cherry:'樱花木', mangrove:'红树木', pale_oak:'苍白橡木', bamboo:'竹',
};

const itemTemplates: Record<string, string> = {
  generated: '平面物品模型', handheld: '手持物品模型', handheld_rod: '手持竿模型', handheld_mace: '手持重锤模型',
  brush_brushing: '刷子（刷扫）', template_bundle_open: '打开的收纳袋模板',
  amethyst_bud: '紫晶芽', spawn_egg: '刷怪蛋', template_banner: '旗帜模板', template_bed: '床模板',
  template_chest: '箱子模板', template_music_disc: '唱片模板',
  template_shulker_box: '潜影盒模板', template_skull: '头颅模板', template_spawn_egg: '刷怪蛋模板',
};
const trimTypes: Record<string, string> = {
  amethyst: '紫水晶', copper: '铜', diamond: '钻石', emerald: '绿宝石', gold: '金', iron: '铁',
  lapis: '青金石', netherite: '下界合金', quartz: '石英', redstone: '红石', resin: '树脂',
};

export function itemVariantLabel(id: string, names: ReadonlyMap<string, string>): string | undefined {
  const template = id.replace(/_\d+$/, '');
  if (Object.hasOwn(itemTemplates, template)) return itemTemplates[template];
  const trim = /^(.+_(?:helmet|chestplate|leggings|boots))_([a-z]+)_trim$/.exec(id);
  if (trim && Object.hasOwn(trimTypes, trim[2])) {
    const name = names.get('item.minecraft.' + trim[1]);
    if (name) return name + '（' + trimTypes[trim[2]] + '纹饰）';
  }
  if (id.startsWith('template_bundle_open_')) return '打开的收纳袋模板';
  if (id.startsWith('spawn_egg_')) return '刷怪蛋';
  const base = id.replace(/^tooting_/, '').replace(/_(?:broken|brushing|blocking|in_hand|throwing|dyed|standby|markings|model|overlay|head|base|star|firework|arrow)\d*$/, '');
  if (base !== id) return names.get('item.minecraft.' + base);
}

/** Textures supplied by Java's special block renderers, absent from the particle-only JSON. */
export function blockEntityTexture(group: string): string | null {
  const match = /^minecraft:block:([a-z_]+)$/.exec(group);
  if (!match) return null;
  const id = match[1];
  const root = 'assets/minecraft/textures/entity/';
  if (id === 'bell') return root + 'bell/bell_body.png';
  const sign = /^([a-z_]+?)(?:_wall)?(_hanging)?_sign$/.exec(id);
  if (sign && Object.hasOwn(woods, sign[1])) {
    return root + 'signs/' + (sign[2] ? 'hanging/' : '') + sign[1] + '.png';
  }
  if (id === 'chest') return root + 'chest/normal.png';
  if (id === 'trapped_chest') return root + 'chest/trapped.png';
  if (id === 'ender_chest') return root + 'chest/ender.png';
  if (id === 'shulker_box') return root + 'shulker/shulker.png';
  if (id.endsWith('_bed') && Object.hasOwn(colors, id.slice(0, -4))) return root + 'bed/' + id.slice(0, -4) + '.png';
  if (id.endsWith('_shulker_box') && Object.hasOwn(colors, id.slice(0, -12))) {
    return root + 'shulker/shulker_' + id.slice(0, -12) + '.png';
  }
  return null;
}

export function entityTextureLabel(path: string, names?: ReadonlyMap<string, string>): string | undefined {
  const match = /(?:^|\/)assets\/minecraft\/textures\/entity\/(?:(.+)\/)?([^/]+)\.png(?:\.mcmeta)?$/i.exec(path);
  if (!match) return;
  const [, folder, stem] = match;
  const id = stem.replace(/_(left|right|double)$/, '');
  if (folder === 'chest') {
    if (id === 'christmas') return '圣诞箱子';
    const type = id === 'trapped' ? 'trapped_chest' : id === 'ender' ? 'ender_chest' : 'chest';
    return names?.get('block.minecraft.' + type) ?? (type === 'chest' ? '箱子' : id === 'trapped' ? '陷阱箱' : '末影箱');
  }
  if (folder === 'bed') return names?.get('block.minecraft.' + id + '_bed') ?? (colors[id] ?? id) + '床';
  if (folder && /^(chest_)?(boat|raft)$/.test(folder)) {
    const vessel = id === 'bamboo' ? 'raft' : 'boat';
    const cargo = folder.startsWith('chest_');
    return names?.get('item.minecraft.' + id + (cargo ? '_chest_' : '_') + vessel)
      ?? (woods[id] ?? id) + (cargo ? '运输' : '') + (vessel === 'raft' ? '筏' : '船');
  }
  if (folder === 'shulker' && stem.startsWith('shulker_')) {
    const color = stem.slice(8);
    if (colors[color]) return names?.get('block.minecraft.' + color + '_shulker_box') ?? colors[color] + '潜影盒';
  }
  const model = vanillaEntityModelCandidates([path])[0];
  const base = model === 'horse_v3' ? 'horse' : model === 'wither_boss' ? 'wither' : model;
  const direct = names?.get('entity.minecraft.' + stem);
  if (direct) return direct;
  if (!base) return;
  const label = names?.get('entity.minecraft.' + base) ?? entities[base];
  if (!label) return;
  const variant = stem.replace(base + '_', '');
  return colors[variant] ? colors[variant] + label : label;
}
