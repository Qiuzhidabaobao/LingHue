import { describe, expect, it } from 'vitest';
import { buildFont, codepoint, fontPaths, readGlyphs } from '@renderer/editors/resourceTools/bitmapFont';
import { changeSound, eventList, isVorbis, soundConfigPath, soundRef, soundTable } from '@renderer/editors/resourceTools/soundLibrary';
import { createImage } from '@renderer/editors/texture/core/pixels';

describe('bitmap font resources', () => {
  it('round-trips custom Unicode, colour and transparency, pads the last row, preserves other providers', () => {
    const paths = fontPaths('demo','default','custom');
    const old = { type:'space', advances:{' ':4} };
    const icons = new Map([
      [codepoint('U+E000'),createImage(8,8,[10,50,200,255])],
      [codepoint('U+1F680'),createImage(8,8,[12,13,14,35])],
      ['山',createImage(8,8)],
    ]);
    const result = buildFont({providers:[old,{type:'bitmap',file:paths.file,filter:{uniform:false}}]},
      paths.file,icons,2,8,7);
    expect(result.json.providers[0]).toEqual(old);
    expect(result.json.providers[1]).toMatchObject({chars:['\ue000🚀','山\0'],filter:{uniform:false}});
    expect(readGlyphs(result.sheet,(result.json.providers[1] as {chars:string[]}).chars).glyphs).toEqual(icons);
    expect(paths.png).toBe('assets/demo/textures/font/custom.png');
  });
  it('rejects invalid names, heights and code points', () => {
    expect(()=>fontPaths('minecraft','../default','a')).toThrow();
    expect(()=>codepoint('U+0000')).toThrow();
    expect(()=>codepoint('U+D800')).toThrow();
    expect(()=>buildFont({providers:[]},'a',new Map([['A',createImage(8,8)]]),1,8,9)).toThrow();
  });
});

describe('local sound library', () => {
  const change = {event:'door.open',action:'replace' as const,index:0,name:'custom:door',volume:0.7,pitch:1.15,category:'block'};
  it('edits only selected Java entry and retains weight and subtitle', () => {
    const orig = { 'door.open':{subtitle:'example',sounds:[{name:'old',weight:5},'other']}, other:{sounds:['other']} };
    const result = changeSound(orig,false,change);
    expect(result['door.open']).toEqual({subtitle:'example',sounds:[{weight:5,name:'custom:door',volume:0.7,pitch:1.15},'other']});
    expect(result.other).toEqual(orig.other);
    expect(orig['door.open'].sounds[0]).toEqual({name:'old',weight:5});
    expect(soundRef('assets/demo/sounds/door/open.ogg',false)).toBe('demo:door/open');
  });
  it('creates and removes Bedrock events without deleting unrelated settings', () => {
    const raw={format_version:'1.20.0',sound_definitions:{},data:1};
    const name=soundRef('sounds/custom/door.ogg',true);
    const result=changeSound(raw,true,{...change,action:'append',name});
    expect(eventList(soundTable(result,true).events)[0]).toMatchObject({
      event:'door.open',def:{category:'block'},sounds:[{name:'sounds/custom/door'}]});
    expect(changeSound(result,true,{...change,action:'remove'})).toEqual(raw);
    expect(soundConfigPath(true,'')).toBe('sounds/sound_definitions.json');
  });
  it('rejects invalid references, duplicate path fragments and invalid OGG data',()=>{
    expect(()=>soundRef('sounds/../test.ogg',true)).toThrow();
    expect(()=>soundRef('assets/test/sounds/abc.wav',false)).toThrow();
    expect(()=>changeSound({},false,change)).toThrow();
    expect(isVorbis(Uint8Array.from([0,1,2]))).toBe(false);
  });
});
