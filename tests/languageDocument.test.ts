import { describe, it, expect } from 'vitest';
import {parse} from 'jsonc-parser';
import {addBedrockLanguages, isLanguagePath, readLanguage, writeLanguage, languagePath, missingTranslation, placeholderMismatch} from '../src/renderer/editors/resourceTools/languageDocument';
const java='assets/art/lang/zh_cn.json',bedrock='texts/zh_CN.lang';
describe('parallel language editing',()=>{
  it('preserves JSON comments, unrelated whitespace, UTF-8 BOM, CRLF and escaped line breaks',()=>{
    const input='\uFEFF{\r\n  // note\r\n  "a" : "A",\r\n  "b":"B" // b,\r\n}\r\n';
    const doc=readLanguage(java,input,'prev');
    const output=writeLanguage(doc,new Map([['a','甲'],['c','第一行\n第二行'],['extra','%1$s']]));
    expect(output).toContain('\uFEFF{\r\n  // note\r\n  "a" : "甲",');
    expect(output).toContain('"b":"B", // b,');
    expect(parse(output.slice(1))).toEqual({a:'甲',b:'B',c:'第一行\n第二行',extra:'%1$s'});
    expect(output.replace(/\r\n/g,'')).not.toContain('\n');
    expect(writeLanguage(doc,new Map())).toBe(input);
  });
  it('edits .lang without damaging comments or embedded equal signs',()=>{
    const input='\uFEFF## 注释\r\na.b =a=b\t## 一\r\n#two\r\nother=42';
    const doc=readLanguage(bedrock,input,'prev');
    expect(doc.entries.get('a.b')?.value).toBe('a=b');
    const out=writeLanguage(doc,new Map([['a.b','名=称'],['c','首行\n次行']]));
    expect(out).toEqual('\uFEFF## 注释\r\na.b =名=称\t## 一\r\n#two\r\nother=42\r\nc=首行\\n次行\r\n');
    expect(readLanguage(bedrock,out,'prev').entries.get('c')?.value).toBe('首行\n次行');
  });
  it('refuses ambiguous or malformed input',()=>{
    expect(()=>readLanguage(java,'{"a":"x","a":"y"}','')).toThrow();
    expect(()=>readLanguage(bedrock,'a=1\na=2','')).toThrow();
    expect(()=>readLanguage(java,'{"a":1}','')).toThrow();
    expect(()=>readLanguage(java,'{','')).toThrow();
    expect(()=>languagePath('texts/','../x','lang')).toThrow();
    expect(isLanguagePath('texts/languages.json')).toBe(false);
    expect(isLanguagePath('one/assets/art/lang/en_US.lang')).toBe(true);
  });
  it('registers new Bedrock languages once and preserves existing JSON comments',()=>{
    const out=addBedrockLanguages('[/* keep */"en_US"]',['zh_CN','en_US','zh_CN']);
    expect(out).toContain('/* keep */');
    expect(parse(out)).toEqual(['en_US','zh_CN']);
    expect(()=>addBedrockLanguages('{}',['zh_CN'])).toThrow();
  });
  it('recognises empty translations and changed placeholder sets',()=>{
    expect(missingTranslation('   ')).toBe(true);
    expect(missingTranslation(undefined)).toBe(true);
    expect(placeholderMismatch('%1$s has {0}', '{0} 属于 %1$s')).toBe(false);
    expect(placeholderMismatch('%1$s has {0}', '属于 %1$s')).toBe(true);
  });
});