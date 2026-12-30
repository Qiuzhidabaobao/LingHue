import { describe, it, expect } from 'vitest';
import { javaLayerIds, bakeJavaLayers, companionSheet } from '../src/renderer/components/atlas/javaModelLayers';
import { matchesState } from '../src/renderer/editors/preview/previewModelChoices';
import { parseBlockstateText, serializeBlockstate } from '@shared/model/modelFormat';
import { buildBlockIconIndex, selectBlockIconChoice } from '../src/renderer/components/atlas/blockModelIconData';

const root = 'assets/minecraft/textures/entity/';
describe('Java atlas model layers', () => {
  it.each([
    ['chest/ender','chest'],['chest/normal_left','double_chest_left'],['boat/bamboo','boat/bamboo'],
    ['chest_boat/oak','chest_boat/oak'],['fox/fox','fox'],['horse/donkey','donkey'],
    ['fish/tropical_b','tropical_fish_large'],['illager/illusioner','illusioner'],
    ['sheep/sheep_fur','sheep#wool'],['skeleton/stray_overlay','stray#outer'],
  ])('maps %s by Java layer', (id,layer) => {
    expect(javaLayerIds(root+id+'.png')).toEqual([layer]);
  });

  it('keeps block and mob layers distinct', () => {
    expect(javaLayerIds(root+'shulker/shulker.png','minecraft:block:shulker_box')).toEqual(['shulker_box']);
    expect(javaLayerIds(root+'shulker/shulker.png')).toEqual(['shulker']);
    expect(javaLayerIds(root+'signs/hanging/oak.png','minecraft:block:oak_wall_hanging_sign')).toEqual(['hanging_sign/oak/wall']);
    expect(javaLayerIds(root+'bed/red.png')).toEqual(['bed_head','bed_foot']);
    expect(javaLayerIds('assets/mod/textures/entity/chest/normal.png')).toEqual([]);
    expect(javaLayerIds(root+'equipment/llama_body/trader_llama.png')).toEqual([]);
    expect(companionSheet(root+'chest/trapped_left.png')).toBe(root+'chest/trapped_right.png');
    expect(companionSheet(root+'wolf/wolf_collar.png')).toBe(root+'wolf/wolf_tame.png');
  });

  it('inherits empty parent pivots and scale, preserving each polygon UV and winding', () => {
    const face = [0,0,0,.1,.2, 1,0,0,.5,.2, 1,1,0,.5,.7, 0,1,0,.1,.7];
    const parts = {
      '/child': {pose:[1,0,0,0,0,0,1,1,1],faces:[face]},
      '': {pose:[0,0,0,0,0,Math.PI/2,2,2,2],faces:[]},
    };
    const data = bakeJavaLayers([['test',JSON.stringify(parts)]])!;
    expect(data.quads[0].uvs).toEqual([.1,.2,.5,.2,.5,.7,.1,.7]);
    expect(data.bounds.minY).toBeCloseTo(-.25);
    expect(data.bounds.maxX).toBeCloseTo(.125);
    expect(bakeJavaLayers([['test', JSON.stringify({'/missing/child':parts['/child']})]])).toBeNull();
  });

  it('round trips grouped multipart rules without attaching exclusive geometry', () => {
    const when = {OR:[{AND:[{north:'true'},{east:'low|tall'}]},{south:'true'}]};
    const state = parseBlockstateText(JSON.stringify({multipart:[{when,apply:{model:'block/test'}}]}));
    expect(JSON.parse(serializeBlockstate(state)).multipart[0].when).toEqual(when);
    const condition = state.multipart![0].when;
    expect(matchesState(condition,{north:'true',east:'low'})).toBe(true);
    expect(matchesState(condition,{north:'true',east:'none'})).toBe(false);
    expect(matchesState(condition,{south:'true'})).toBe(true);
  });

  it('keeps the selected state and its dominant variant for a shared texture', async () => {
    const state = 'assets/minecraft/blockstates/bench.json';
    const json = JSON.stringify({variants:{'':[{model:'block/rare',weight:1},{model:'block/common',weight:20}]}});
    const source = {readText:async (p:string)=>p===state?json:p.endsWith('/cube_all.json')?null:JSON.stringify({parent:'block/cube_all',textures:{all:'block/shared'}})};
    const index = await buildBlockIconIndex(source,[state]);
    const choice = selectBlockIconChoice(index,{groupId:'minecraft:block:bench',blockStatePath:state,coverPath:'assets/minecraft/textures/block/shared.png'});
    expect(choice?.parts[0].path).toBe('assets/minecraft/models/block/common.json');
  });
});
