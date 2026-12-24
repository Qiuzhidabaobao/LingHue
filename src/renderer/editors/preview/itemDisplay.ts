import { applyEdits, modify } from 'jsonc-parser';
import {
  DISPLAY_SLOTS, parseModelJson, type DisplaySlot, type JavaModel, type ModelDisplay, type Vec3,
} from '@shared/model/modelFormat';
import { textureRefFromPath } from '@shared/model/textureBinding';

export type Transform = { rotation:Vec3; translation:Vec3; scale:Vec3 };
export type DisplayEdits = Partial<Record<DisplaySlot,Transform>>;
export const SLOT_NAMES: Record<DisplaySlot,string> = {
  firstperson_righthand:'第一人称 · 右手', firstperson_lefthand:'第一人称 · 左手',
  thirdperson_righthand:'第三人称 · 右手', thirdperson_lefthand:'第三人称 · 左手',
  gui:'背包', ground:'掉落', fixed:'展示框', head:'头戴',
};

/** The second hand is a preview layer. It never adds a Java display key. */
export function oppositeHand(slot: DisplaySlot): DisplaySlot | undefined {
  if (!slot.endsWith('hand')) return undefined;
  return slot.replace(/_(left|right)hand$/,slot.endsWith('_lefthand')?'_righthand':'_lefthand') as DisplaySlot;
}
export function isItemTexture(path:string) {
  return /(?:^|\/)textures\/items?\/.+\.png$/i.test(path) && !path.split('/').includes('..');
}

export function defaultItemModel(path:string): string | undefined {
  const match = /^((?:.+\/)?assets\/[a-z0-9_.-]+)\/textures\/items?\/([a-z0-9_./-]+)\.png$/.exec(path);
  if (!match || /(^|\/)\.{1,2}(\/|$)/.test(path)) return undefined;
  return match[1]+'/models/item/'+match[2]+'.json';
}

export function modelForTexture(path:string) {
  const ref=textureRefFromPath(path);
  if (!ref || !defaultItemModel(path)) throw Error('请先在项目内选择物品模型。');
  return JSON.stringify({parent:'item/generated',textures:{layer0:ref}},null,2)+'\n';
}

export function effectiveDisplay(display:NonNullable<JavaModel['display']>,slot:DisplaySlot): Transform {
  const right = slot.replace('_lefthand','_righthand') as DisplaySlot;
  const value:ModelDisplay|undefined=display[slot]??display[right];
  return { rotation:value?.rotation ?? [0,0,0], translation:value?.translation ?? [0,0,0], scale:value?.scale ?? [1,1,1] };
}

export function previewTransform(input:Transform,slot:DisplaySlot):Transform {
  const sign = slot.endsWith('_lefthand') ? -1 : 1;
  const [a,b,c]=input.rotation, [x,y,z]=input.translation;
  return {rotation:[a,b*sign,c*sign], translation:[x*sign/16,y/16,z/16],scale:input.scale};
}

/** Write only edited slots. Keep unrecognised slots and extension properties intact. */
export function patchItemModel(text:string,edits:DisplayEdits):string {
  const raw = JSON.parse(text);
  parseModelJson(raw);
  let next=text;
  const eol=text.includes('\r\n')?'\r\n':'\n';
  const indent=/\n([ \t]+)"/.exec(text)?.[1]??'  ';
  for (const slot of DISPLAY_SLOTS) {
    const edit=edits[slot];
    if (!edit) continue;
    const old=raw.display?.[slot];
    if (old!==undefined && (!old || typeof old!=='object' || Array.isArray(old))) {
      throw Error('模型的 '+slot+' 格式无效，请先检查 JSON。');
    }
    for (const key of ['rotation','translation','scale'] as const) {
      if (edit[key].length!==3 || !edit[key].every(Number.isFinite)) throw Error('参数必须是有限数字。');
    }
    next=applyEdits(next,modify(next,['display',slot],{...old,...edit},{
      formattingOptions:{insertSpaces:!indent.includes('\t'),tabSize:indent.length,eol},
    }));
  }
  parseModelJson(JSON.parse(next));
  return next;
}