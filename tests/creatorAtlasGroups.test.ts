import { describe, expect, it } from 'vitest';
import type { AtlasEntry } from '@shared/atlas';
import type { PlayerBlockGroupDraft } from '@shared/playerBlocks';
import {
  buildCreatorAtlasGroups,
  projectBlockAnalysisKey,
} from '../src/renderer/editors/atlas/creatorAtlasGroups';

function entry(path: string, project: boolean, group: string, hash = 'h1'): AtlasEntry {
  return {
    path,
    size: 1,
    hash,
    label: path,
    search: path,
    group,
    id: path,
    category: '其他',
    project,
    reference: !project,
  };
}

it('uses the vanilla bed skin for its particle-only item template and keeps custom items separate', () => {
  const block = entry('assets/minecraft/blockstates/red_bed.json', false, 'minecraft:block:red_bed');
  const item = entry('assets/minecraft/models/item/red_bed.json', false, 'minecraft:item:red_bed');
  const skin = entry('assets/minecraft/textures/entity/bed/red.png', true, 'minecraft:entity/bed:red');
  const atlas = new Map([block,item,skin].map(file => [file.path,file]));
  const groups = buildCreatorAtlasGroups(atlas, [], true);
  expect(groups.some(group => group[0].group === item.group)).toBe(false);
  const bed = groups.find(group => group[0].group === block.group)!;
  expect(bed[0].path).toBe(skin.path);
  expect(bed.map(file => file.path)).toContain(item.path);
  atlas.set(item.path, {...item,project:true});
  expect(buildCreatorAtlasGroups(atlas, [], true).some(group => group[0].group === item.group)).toBe(true);
});

function draft(group: string, files: string[]): PlayerBlockGroupDraft {
  return { group, namespace: 'demo', blockId: 'ruby', label: '红宝石', category: '建筑方块', packs: [{ packId: 'project', files }] };
}

function entityDraft(group: string, files: string[]): PlayerBlockGroupDraft {
  return { ...draft(group, files), label: '猪', category: '生物', kind: 'entity' };
}

function shape(groups: readonly AtlasEntry[][]): string[][] {
  return groups.map((group) => group.map((file) => file.path));
}

describe('creator atlas block grouping', () => {
  it('keeps the flat grouping and PNG-first order when there are no drafts', () => {
    const atlas = new Map<string, AtlasEntry>([
      ['assets/demo/models/block/ruby.json', entry('assets/demo/models/block/ruby.json', true, 'demo:block:ruby')],
      ['assets/demo/textures/block/ruby.png', entry('assets/demo/textures/block/ruby.png', false, 'demo:block:ruby')],
    ]);
    expect(shape(buildCreatorAtlasGroups(atlas, []))).toEqual([
      ['assets/demo/textures/block/ruby.png', 'assets/demo/models/block/ruby.json'],
    ]);
  });

  it('moves project entries into the draft key and merges same-key reference entries', () => {
    const state = 'assets/demo/blockstates/ruby.json';
    const model = 'assets/demo/models/block/ruby_model.json';
    const inner = 'assets/demo/models/block/ruby_model_inner.json';
    const texture = 'assets/demo/textures/block/ruby.png';
    const refSide = 'assets/demo/textures/block/ruby_side.png';
    const refTop = 'assets/demo/textures/block/ruby_top.png';
    const atlas = new Map<string, AtlasEntry>([
      [state, entry(state, true, 'demo:block:ruby')],
      [model, entry(model, true, 'demo:block:ruby_model')],
      [inner, entry(inner, true, 'demo:block:ruby_model_inner')],
      [texture, entry(texture, true, 'demo:block:ruby')],
      [refSide, entry(refSide, false, 'demo:block:ruby_side')],
      [refTop, entry(refTop, false, 'demo:block:ruby')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [draft('demo:block:ruby', [state, model, inner, texture])]);
    const byKey = new Map(groups.map((group) => [group[0]!.group, group] as const));
    expect([...byKey.keys()]).toEqual(['demo:block:ruby', 'demo:block:ruby_side']);
    expect(byKey.get('demo:block:ruby')!.map((file) => file.path)).toEqual([
      texture,
      refTop,
      state,
      model,
      inner,
    ]);
    expect(byKey.get('demo:block:ruby')!.every((file) => file.group === 'demo:block:ruby')).toBe(true);
    expect(byKey.get('demo:block:ruby_side')!.map((file) => file.path)).toEqual([refSide]);
  });

  it('never consumes reference-only entries from a stale draft', () => {
    const texture = 'assets/demo/textures/block/ruby.png';
    const atlas = new Map<string, AtlasEntry>([[texture, entry(texture, false, 'demo:block:ruby')]]);
    const groups = buildCreatorAtlasGroups(atlas, [draft('demo:block:ruby', [texture])]);
    expect(shape(groups)).toEqual([[texture]]);
    expect(groups[0]![0]!.group).toBe('demo:block:ruby');
  });

  it('ignores draft files that are not displayable atlas content', () => {
    const meta = 'assets/demo/textures/block/ruby.png.mcmeta';
    const state = 'assets/demo/blockstates/ruby.json';
    const atlas = new Map<string, AtlasEntry>([
      [meta, entry(meta, true, 'demo:meta:ruby')],
      [state, entry(state, true, 'demo:block:ruby')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [draft('demo:block:ruby', [state, meta])]);
    expect(shape(groups)).toEqual([[state]]);
  });

  it('keeps a file shared by several drafts in each draft group', () => {
    const rubyState = 'assets/demo/blockstates/ruby.json';
    const lampState = 'assets/demo/blockstates/ruby_lamp.json';
    const shared = 'assets/demo/models/block/ruby_shared.json';
    const atlas = new Map<string, AtlasEntry>([
      [rubyState, entry(rubyState, true, 'demo:block:ruby')],
      [lampState, entry(lampState, true, 'demo:block:ruby_lamp')],
      [shared, entry(shared, true, 'demo:block:ruby_shared')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [
      draft('demo:block:ruby', [rubyState, shared]),
      draft('demo:block:ruby_lamp', [lampState, shared]),
    ]);
    expect(shape(groups)).toEqual([
      [rubyState, shared],
      [lampState, shared],
    ]);
  });
});

describe('creator atlas entity grouping', () => {
  const entityGroup = 'demo:assets/demo/textures/entity:pig';

  it('keeps project entity textures and CEM/GeckoLib models in one draft group', () => {
    const texture = 'assets/demo/textures/entity/pig.png';
    const jem = 'assets/demo/entity/pig.jem';
    const jpm = 'assets/demo/entity/pig_head.jpm';
    const geo = 'assets/demo/geo/pig.geo.json';
    const atlas = new Map<string, AtlasEntry>([
      [texture, entry(texture, true, entityGroup)],
      [jem, entry(jem, true, 'demo:assets/demo/entity:pig.jem')],
      [jpm, entry(jpm, true, 'demo:assets/demo/entity:pig_head.jpm')],
      [geo, entry(geo, true, 'demo:assets/demo/geo:pig.geo.json')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [entityDraft(entityGroup, [texture, jem, jpm, geo])]);
    expect(shape(groups)).toEqual([[texture, jem, jpm, geo]]);
    expect(groups[0]!.every((file) => file.group === entityGroup)).toBe(true);
  });

  it('does not create separate groups for the old entity model file groups', () => {
    const texture = 'assets/demo/textures/entity/pig.png';
    const model = 'assets/demo/entity/pig.jem';
    const atlas = new Map<string, AtlasEntry>([
      [texture, entry(texture, true, entityGroup)],
      [model, entry(model, true, 'demo:assets/demo/entity:pig.jem')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [entityDraft(entityGroup, [texture, model])]);
    expect(shape(groups)).toEqual([[texture, model]]);
  });

  it('does not consume reference entity models or move reference textures', () => {
    const texture = 'assets/demo/textures/entity/pig.png';
    const model = 'assets/demo/entity/pig.jem';
    const referenceModel = 'assets/demo/entity/pig_extra.jem';
    const referenceTexture = 'assets/demo/textures/entity/pig_ref.png';
    const referenceGroup = 'demo:assets/demo/textures/entity:pig_ref';
    const atlas = new Map<string, AtlasEntry>([
      [texture, entry(texture, true, entityGroup)],
      [model, entry(model, true, 'demo:assets/demo/entity:pig.jem')],
      [referenceModel, entry(referenceModel, false, 'demo:assets/demo/entity:pig_extra.jem')],
      [referenceTexture, entry(referenceTexture, false, referenceGroup)],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [
      entityDraft(entityGroup, [texture, model, referenceModel, referenceTexture]),
    ]);
    const byKey = new Map(groups.map((group) => [group[0]!.group, group] as const));
    expect(byKey.get(entityGroup)!.map((file) => file.path)).toEqual([texture, model]);
    expect(byKey.get(referenceGroup)!.map((file) => file.path)).toEqual([referenceTexture]);
    expect(shape(groups)).not.toContainEqual([referenceModel]);
    expect(shape(groups).flat()).not.toContain(referenceModel);
  });

  it('adds only listed project entity models and rejects non-entity model files', () => {
    const texture = 'assets/demo/textures/entity/pig.png';
    const model = 'assets/demo/entity/pig.jem';
    const unrelatedModel = 'assets/demo/entity/cow.jem';
    const foreignModel = 'assets/demo/models/entity/pig.bbmodel';
    const atlas = new Map<string, AtlasEntry>([
      [texture, entry(texture, true, entityGroup)],
      [model, entry(model, true, 'demo:assets/demo/entity:pig.jem')],
      [unrelatedModel, entry(unrelatedModel, true, 'demo:assets/demo/entity:cow.jem')],
      [foreignModel, entry(foreignModel, true, 'demo:assets/demo/models/entity:pig.bbmodel')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [
      entityDraft(entityGroup, [texture, model, foreignModel]),
    ]);
    expect(shape(groups)).toEqual([[texture, model]]);
    expect(shape(groups).flat()).not.toContain(unrelatedModel);
    expect(shape(groups).flat()).not.toContain(foreignModel);
  });

  it('keeps each entity model in the draft group that lists it', () => {
    const pigTexture = 'assets/demo/textures/entity/pig.png';
    const pigModel = 'assets/demo/entity/pig.jem';
    const cowTexture = 'assets/demo/textures/entity/cow.png';
    const cowModel = 'assets/demo/entity/cow.jem';
    const cowGroup = 'demo:assets/demo/textures/entity:cow';
    const atlas = new Map<string, AtlasEntry>([
      [pigTexture, entry(pigTexture, true, entityGroup)],
      [pigModel, entry(pigModel, true, 'demo:assets/demo/entity:pig.jem')],
      [cowTexture, entry(cowTexture, true, cowGroup)],
      [cowModel, entry(cowModel, true, 'demo:assets/demo/entity:cow.jem')],
    ]);
    const groups = buildCreatorAtlasGroups(atlas, [
      entityDraft(entityGroup, [pigTexture, pigModel]),
      entityDraft(cowGroup, [cowTexture, cowModel]),
    ]);
    expect(shape(groups)).toEqual([
      [pigTexture, pigModel],
      [cowTexture, cowModel],
    ]);
  });
});

describe('project block analysis key', () => {
  const file = { path: 'assets/demo/blockstates/ruby.json', size: 1, hash: 'a' };
  it('is empty without a project root or files', () => {
    expect(projectBlockAnalysisKey(undefined, [file])).toBe('');
    expect(projectBlockAnalysisKey('E:/project', [])).toBe('');
  });

  it('changes with root, file count and relevant file hashes or paths', () => {
    const base = projectBlockAnalysisKey('E:/project', [file]);
    expect(projectBlockAnalysisKey('E:/project', [{ ...file }])).toBe(base);
    expect(projectBlockAnalysisKey('E:/other', [file])).not.toBe(base);
    expect(projectBlockAnalysisKey('E:/project', [file, { path: 'assets/demo/models/block/ruby.json', size: 1, hash: 'b' }])).not.toBe(base);
    expect(projectBlockAnalysisKey('E:/project', [{ ...file, hash: 'b' }])).not.toBe(base);
    expect(projectBlockAnalysisKey('E:/project', [{ ...file, path: 'assets/demo/blockstates/gem.json' }])).not.toBe(base);
  });
});
