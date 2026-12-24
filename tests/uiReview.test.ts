import { describe, it, expect } from 'vitest';
import { parse } from 'jsonc-parser';
import { designs, viewBoxes } from '../src/renderer/editors/bedrockUi/overview';
import { copyTexturePath, countUiReferences, isolateTexture, isolationWarning, checkLayout, devices, screenFrame } from '../src/renderer/editors/bedrockUi/uiChecks';

const path='ui/hud_screen.json';
const code=`{ // preserve this
 "namespace":"hud", "root_panel":{"controls":[
   {"icon":{"type":"image","texture":"textures/ui/foo","size":[16,16],"offset":[175,0]}},
   {"icon2":{"type":"image","texture":"textures/ui/foo","size":[16,16]}},
   {"icon3":{"type":"image","texture":"textures/my/art","visible":false,"offset":[999,0]}}
 ]}
}`;
const sheet=designs(code,path)[0];
const [first]=viewBoxes(sheet,screenFrame(sheet,0));
describe('Bedrock UI image edit scope',()=>{
  it('isolates a single direct image retaining comments and other references',()=>{
    const copy=copyTexturePath('textures/ui/foo.png',['textures/UI/foo_lh_1.png']);
    expect(copy).toBe('textures/ui/foo_lh_2.png');
    const updated=isolateTexture(code,first,copy);
    expect(updated).toContain('// preserve this');
    const entries=parse(updated).root_panel.controls;
    expect(entries[0].icon.texture).toBe('textures/ui/foo_lh_2');
    expect(entries[1].icon2.texture).toBe('textures/ui/foo');
    expect(countUiReferences(code,'textures/ui/foo.png','root_panel',true)).toEqual({count:2,shared:false});
  });
  it('identifies a referenced template and prevents edits to inherited or dynamic images',()=>{
    expect(countUiReferences('{"key@hud.root_panel":{}}','textures/ui/foo.png','root_panel',false).shared).toBe(true);
    for(const box of [{...first,inherited:true},{...first,source:'shared'},{...first,virtual:true},
      {...first,raw:{texture:'$img'}},{...first,raw:{...first.raw,bindings:[{}]}}]) {
      expect(isolationWarning(box)).toBeTruthy();
      expect(()=>isolateTexture(code,box,'textures/ui/copy.png')).toThrow();
    }
  });
  it('only flags visible static bounds on the affected display',()=>{
    const problems=devices.map((d,i)=>{
      const rect=screenFrame(sheet,i);
      return checkLayout(viewBoxes(sheet,rect),rect,new Map(),{}).map(v=>v.box.name);
    });
    expect(problems).toEqual([[],[],['icon'],[]]);
  });
});