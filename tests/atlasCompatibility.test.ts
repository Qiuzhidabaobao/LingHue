import { describe, expect, it } from 'vitest';
import { atlasIndex } from '@shared/atlas';
import { blockEntityTexture, entityTextureLabel, itemVariantLabel } from '@shared/atlasNames';
import { analyzePlayerBlocks } from '@shared/playerBlocks';
import { createOverlayEntry, withOverlays } from '@shared/packmeta';
import { parseGeckoLibModel } from '../src/renderer/components/atlas/entityModelParse';
import { specialPreviewGeometry, specialPreviewKind } from '../src/renderer/components/atlas/specialEntityPreview';
import { vanillaEntityIconCandidates } from '../src/renderer/components/atlas/vanillaEntityIconKeys';
import { vanillaPose } from '../src/renderer/components/atlas/vanillaPose';
import { buildCreatorAtlasGroups, effectiveCreatorAtlas } from '../src/renderer/editors/atlas/creatorAtlasGroups';

const asset = (path: string) => ({ path, hash: 'x', size: 100 });
const entity = 'assets/minecraft/textures/entity/';

describe('atlas compatibility', () => {
  it.each([
    ['chest/normal', 'chest'], ['chest/ender', 'chest'], ['chest/trapped_right', 'chest_right'],
    ['chest/normal_left', 'chest_left'], ['bed/yellow', 'bed'], ['boat/oak', 'boat'],
    ['chest_boat/oak', 'chest_boat'], ['boat/bamboo', 'raft'], ['chest_boat/bamboo', 'chest_raft'],
  ])('uses the matching Java sheet for %s', (path, kind) => {
    const png = entity + path + '.png';
    expect(vanillaEntityIconCandidates([png])).toEqual([kind]);
    const model = parseGeckoLibModel(specialPreviewGeometry(kind));
    expect(model?.cubeCount).toBeGreaterThan(2);
    expect(model?.quads.every(face => face.uvs.every(uv => uv >= 0 && uv <= 1))).toBe(true);
    expect(specialPreviewKind(png.replace('minecraft', 'mod'))).toBeNull();
  });

  it('selects a single chest ahead of either half and maps colored blocks without foreign matches', () => {
    expect(vanillaEntityIconCandidates([entity + 'chest/normal_left.png', entity + 'chest/normal.png'])).toEqual(['chest']);
    expect(blockEntityTexture('minecraft:block:blue_shulker_box')).toBe(entity + 'shulker/shulker_blue.png');
    expect(blockEntityTexture('demo:block:red_bed')).toBeNull();
    expect(entityTextureLabel(entity + 'bed/blue.png', new Map([['block.minecraft.blue_bed', '海洋床']]))).toBe('海洋床');
    expect(itemVariantLabel('iron_helmet_gold_trim', new Map([['item.minecraft.iron_helmet', '铁头盔']]))).toBe('铁头盔（金纹饰）');
  });

  it('composes the witch layer with the inherited body and nose', () => {
    const cube = { origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] };
    const bone = (name: string) => ({ name, cubes: [cube] });
    const child = JSON.stringify({ 'geometry.witch:geometry.villager': { bones: [bone('nose'), bone('hat')] } });
    const parent = JSON.stringify({ 'geometry.villager': { bones: [bone('body'), bone('nose')] } });
    const parsed = parseGeckoLibModel(vanillaPose('witch', child, parent));
    expect(parsed).toMatchObject({ partCount: 3, cubeCount: 4 });
  });

  it('applies the torso pose only to its own cubes', () => {
    const body = { name: 'body', cubes: [{ origin: [0, 0, 0], size: [3, 10, 3], uv: [0, 0] }] };
    const geo = JSON.stringify({ 'minecraft:geometry': [{ bones: [body, { ...body, name: 'leg', parent: 'body' }] }] });
    const model = parseGeckoLibModel(vanillaPose('cat', geo));
    expect(model?.bounds.maxY).toBeCloseTo(10 / 16);
    expect(model?.bounds.minZ).toBeCloseTo(-10 / 16);
  });

  it('resolves a parent face using the active overlay and excludes unused or unrelated textures', async () => {
    const state = 'assets/minecraft/blockstates/display.json';
    const child = 'assets/minecraft/models/block/display.json';
    const parent = 'assets/minecraft/models/block/template.json';
    const tex = 'assets/minecraft/textures/block/tiles/display.png';
    const unrelated = 'assets/minecraft/textures/block/unrelated/display.png';
    const unused = 'assets/minecraft/textures/block/unused.png';
    const texts: Record<string, string> = {
      [state]: JSON.stringify({ variants: { '': { model: 'block/display' } } }),
      [child]: JSON.stringify({ parent: 'block/template', textures: { side: 'block/tiles/display' } }),
      [parent]: JSON.stringify({ textures: { side: 'block/unused' }, elements: [{ faces: { north: { texture: '#side' } } }] }),
    };
    const atlas = atlasIndex([asset('current/' + tex)], [state, child, parent, tex, unrelated, unused].map(asset), { [state]: '展示台' });
    const meta = withOverlays({ pack: {} }, [createOverlayEntry('current', { min: 40, max: 49 })]);
    expect(effectiveCreatorAtlas(atlas, meta, 50).get(tex)?.path).toBe(tex);
    const active = effectiveCreatorAtlas(atlas, meta, 46);
    const analysis = await analyzePlayerBlocks([{ info: { id: 'p', name: 'p' }, files: [...active.keys()].map(asset) }],
      async (_id, path) => texts[path] ?? null);
    const group = buildCreatorAtlasGroups(active, analysis.groups, true).find(g => g[0].group === 'minecraft:block:display');
    expect(group?.[0]).toMatchObject({ path: 'current/' + tex, label: '展示台' });
    expect(group?.map(f => f.path).sort()).toEqual([state, child, parent, 'current/' + tex].sort());
  });
});
