import { applyEdits, modify, parseTree, type ParseError, type Edit, type Node } from 'jsonc-parser';

interface Entry {value:string; offset:number; length:number}
export interface LanguageDocument {
  path:string;
  text:string;
  hash:string|null;
  entries:Map<string,Entry>;
}
export function isLanguagePath(path:string) {
  return /^(?:(?:[^/]+\/)*assets\/[^/]+\/lang\/[^/]+\.(?:json|lang)|texts\/[^/]+\.lang)$/i.test(path)
    && !path.split('/').some(p=>p==='.'||p==='..');
}
export function languageFolder(path:string) { return path.slice(0,path.lastIndexOf('/')+1); }
export function languageName(path:string) {return path.slice(path.lastIndexOf('/')+1).replace(/\.(json|lang)$/i,'');}
export function languagePath(folder:string,locale:string,ext:string) {
  if (!/^[a-zA-Z0-9]+(?:[_-][a-zA-Z0-9]+)*$/.test(locale)) throw Error('语言代码只能包含字母、数字、下划线和连接符。');
  const path=folder+locale+'.'+ext;
  if (!isLanguagePath(path)) throw Error('语言文件路径无效。');
  return path;
}

function parseTreeOrThrow(text:string,path:string):Node {
  const errors:ParseError[]=[];
  const node=parseTree(text,errors,{allowTrailingComma:true});
  if (!node||errors.length) throw Error(path+' 不是可编辑的 JSON，请先检查文件内容。');
  return node;
}

export function readLanguage(path:string,text:string,hash:string|null):LanguageDocument {
  if (!isLanguagePath(path)) throw Error('不是语言文件。');
  const entries=new Map<string,Entry>();
  const bom=text.startsWith('\uFEFF')?1:0;
  function add(key:string,value:string,offset:number,length:number) {
    if (entries.has(key)) throw Error(path+' 包含重复键「'+key+'」，请先在文本页修正。');
    entries.set(key,{value,offset:offset+bom,length});
  }
  const src=text.slice(bom);
  if (/\.json$/i.test(path)) {
    const root=parseTreeOrThrow(src,path);
    if (root.type!=='object') throw Error(path+' 顶层应为一个键值对象。');
    for (const prop of root.children??[]) {
      const [key,entry]=prop.children!;
      if (entry.type!=='string') throw Error(path+' 包含非文字值「'+key.value+'」，请先在文本页检查。');
      add(key.value,entry.value,entry.offset,entry.length);
    }
  } else {
    for (const match of src.matchAll(/[^\r\n]+/g)) {
      const line=match[0];
      const sep=line.indexOf('=');
      if (sep<1 || /^\s*(?:#|\/\/)/.test(line)) continue;
      const key=line.slice(0,sep).trim();
      if (!key) continue;
      const after=line.slice(sep+1);
      const stop=after.search(/[ \t]*##|\t+#/);
      const raw=after.slice(0,stop<0?undefined:stop);
      add(key,raw.replace(/\\n/g,'\n'),match.index!+sep+1,raw.length);
    }
  }
  return {path,text,hash,entries};
}

export function writeLanguage(doc:LanguageDocument,changes:Map<string,string>):string {
  if (!changes.size) return doc.text;
  const json=/\.json$/i.test(doc.path);
  const eol=doc.text.match(/\r\n|\r|\n/)?.[0]??'\n';
  const added:string[]=[];
  const edits:Edit[]=[];
  for (const [key,value] of changes) {
    const old=doc.entries.get(key);
    if (!old && (!key.trim()||key.trim()!==key||/^[#]|^\/\/|[\r\n=]/.test(key))) throw Error('无效的语言键「'+key+'」。');
    if (!json && /##|\t+#/.test(value)) throw Error('「'+key+'」含有注释标志，请在文本页修改。');
    const content=json ? JSON.stringify(value):value.replace(/\r\n|\r|\n/g,'\\n');
    if (old) edits.push({offset:old.offset,length:old.length,content});
    else added.push(json?JSON.stringify(key)+': '+content:key+'='+content);
  }
  let out=applyEdits(doc.text,edits);
  if (added.length) {
    if (json) {
      const start=out.startsWith('\uFEFF')?1:0;
      const root=parseTreeOrThrow(out.slice(start),doc.path);
      const last=root.children?.at(-1);
      const close=start+root.offset+root.length-1;
      const indent=/\n([ \t]+)"/.exec(out)?.[1]??'  ';
      let head=out.slice(0,close);
      if (last) {
        const end=start+last.offset+last.length;
        const tail=head.slice(end).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'');
        if (!tail.includes(',')) head=head.slice(0,end)+','+head.slice(end);
      }
      out=head+(head.endsWith(eol)?'':eol)+indent+added.join(','+eol+indent)+eol+out.slice(close);
    } else {
      out+=(out&&out!=='\uFEFF'&&!/[\r\n]$/.test(out)?eol:'')+added.join(eol)+eol;
    }
  }
  const verified=readLanguage(doc.path,out,doc.hash);
  for (const [key,value] of changes) {
    if (verified.entries.get(key)?.value!==(json?value:value.replace(/\r\n|\r/g,'\n'))) {
      throw Error('无法无损写回「'+key+'」，请在文本页修改。');
    }
  }
  return out;
}

export function addBedrockLanguages(text:string,locales:string[]) {
  const bom=text.startsWith('\uFEFF')?'\uFEFF':'';
  let data=text.slice(bom.length);
  const root=parseTreeOrThrow(data,'texts/languages.json');
  if (root.type!=='array'||root.children?.some(node=>node.type!=='string')) throw Error('texts/languages.json 需要是字符串数组。');
  const existing=new Set(root.children?.map(node=>node.value.toLowerCase()));
  for (const locale of locales) {
    if (existing.has(locale.toLowerCase())) continue;
    data=applyEdits(data,modify(data,[-1],locale,{formattingOptions:{
      insertSpaces:true,tabSize:2,eol:text.includes('\r\n')?'\r\n':'\n',
    }}));
    existing.add(locale.toLowerCase());
  }
  parseTreeOrThrow(data,'texts/languages.json');
  return bom+data;
}

export function missingTranslation(value:string|undefined) {return !value?.trim();}
export function placeholderMismatch(a:string,b:string) {
  const tokens=(s:string)=>s.replace(/%%/g,'').match(/%(?:\d+\$)?[sdf]|%\d+|\{\d+\}/g)?.sort().join('|')??'';
  return !!a&&!!b&&tokens(a)!==tokens(b);
}