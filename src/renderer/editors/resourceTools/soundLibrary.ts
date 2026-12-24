export type Obj = Record<string,unknown>;
const isObject = (v:unknown):v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function soundConfigPath(bedrock:boolean,namespace:string) {
  if(bedrock) return 'sounds/sound_definitions.json';
  if(!/^[a-z0-9_.-]+$/.test(namespace) || ['.','..'].includes(namespace)) throw Error('命名空间无效。');
  return 'assets/'+namespace+'/sounds.json';
}

export function soundRef(path:string, bedrock:boolean):string {
  const parsed = bedrock ? /^sounds\/([a-z0-9_./-]+)\.ogg$/i.exec(path)
    : /^assets\/([a-z0-9_.-]+)\/sounds\/([a-z0-9_./-]+)\.ogg$/.exec(path);
  if(!parsed || path.split('/').some(s=>!s||s==='.'||s==='..')) throw Error('请选择项目 sounds 目录下的 OGG 文件。');
  return bedrock ? 'sounds/'+parsed[1] : parsed[1]+':'+parsed[2];
}

export function soundTable(raw:unknown,bedrock:boolean) {
  if (!isObject(raw)) throw Error('音效配置根节点应为对象。');
  const wrapped = bedrock && ('sound_definitions' in raw || 'format_version' in raw || !Object.keys(raw).length);
  const events = wrapped ? raw.sound_definitions ?? {} : raw;
  if(!isObject(events)) throw Error('sound_definitions 应为对象。');
  return {events,wrap:(next:Obj):Obj=>wrapped?{format_version:'1.14.0',...raw,sound_definitions:next}:next};
}

export function eventList(events:Obj) {
  return Object.entries(events).flatMap(([event,def])=>isObject(def) && Array.isArray(def.sounds)
    ? [{event,def,sounds:def.sounds as unknown[]}] : []);
}

export type SoundChange = {
  event:string;
  action:'append'|'replace'|'remove';
  index:number;
  name:string;
  volume:number;
  pitch:number;
  category:string;
};

export function changeSound(raw:unknown,bedrock:boolean,change:SoundChange) {
  const {events,wrap}=soundTable(raw,bedrock);
  const {event,action,index,name,volume,pitch,category}=change;
  if(!/^[a-zA-Z0-9_./-]+$/.test(event)||event==='__proto__') throw Error('请填写有效的事件名。');
  const def = Object.hasOwn(events,event) ? events[event] : {sounds:[]};
  if(!isObject(def)||!Array.isArray(def.sounds)) throw Error('不支持编辑此事件格式。');
  const sounds = [...def.sounds];
  if(action!=='append' && (!Number.isInteger(index)||index<0||index>=sounds.length)) throw Error('请选择已有音效条目。');
  if(action==='remove') sounds.splice(index,1);
  else {
    if(!name || !Number.isFinite(volume) || volume<0 || !Number.isFinite(pitch) || pitch<=0) throw Error('请选择文件，音量不能小于 0，音高必须大于 0。');
    const old = action==='replace' && isObject(sounds[index]) ? sounds[index] : {};
    const entry: Obj = {...old,name,volume,pitch};
    if(entry.type==='event') throw Error('事件引用不能当作文件替换。');
    if(action==='append') sounds.push(entry);
    else sounds[index]=entry;
  }
  const next = {...events};
  if(sounds.length) next[event]={...def,...(bedrock ? {category:category || 'neutral'} : {}),sounds};
  else delete next[event];
  return wrap(next);
}

export function isVorbis(bytes:Uint8Array) {
  if (bytes.length<35 || new TextDecoder().decode(bytes.subarray(0,4))!=='OggS') return false;
  const first = 27+bytes[26];
  return bytes[first]===1 && new TextDecoder().decode(bytes.subarray(first+1,first+7))==='vorbis';
}
