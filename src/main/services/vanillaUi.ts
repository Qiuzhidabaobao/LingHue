import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { VanillaSourcePreference } from '@shared/types';
import type { UiAsset } from '@shared/bedrock/uiPath';
import { resolvePackFile, assertPackFile } from './packSecurity';
import { ensureDir, writeFileAtomic } from '../utils/fsx';
import { BEDROCK_SAMPLES_RAW, defaultLocalBedrockPackRoots, expandLocalRoots, resolveWindowsAppsBedrockRoots, type FetchLike } from './bedrockVanillaService';

interface Options {
  source: VanillaSourcePreference;
  cache: string;
  refresh?: boolean;
  fetch?: FetchLike;
  roots?: string[];
}

const limit = 8 * 1024 * 1024;
const downloads = new Map<string,Promise<UiAsset>>();
async function fetchAsset(file:string, fetch:FetchLike) {
  const response = await fetch(BEDROCK_SAMPLES_RAW+'/main/resource_pack/'+file, {
    signal: AbortSignal.timeout(15000), redirect:'error', credentials:'omit',
  });
  if (!response.ok || !response.body) throw Error('原版资源请求失败 '+response.status);
  const reader=response.body.getReader();
  const parts:Uint8Array[]=[];
  let length=0;
  for (;;) {
    const chunk=await reader.read();
    if (chunk.done) break;
    length+=chunk.value.length;
    if (length>limit) {await reader.cancel();throw Error('原版界面文件过大');}
    parts.push(chunk.value);
  }
  return Buffer.concat(parts);
}

function validate(file:string,data:Buffer) {
  assertPackFile(file,data);
  if (file.endsWith('.png') ? !data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    : !/^\s*(?:\/[*/]|\{)/.test(data.toString('utf8'))) throw Error('无法识别原版资源');
  return data;
}

async function local(root:string,file:string) {
  const name=await resolvePackFile(root,file);
  if ((await fs.stat(name)).size>limit) throw Error('原版界面文件过大');
  return validate(file,await fs.readFile(name));
}

export async function readVanillaUi(file:string,opt:Options):Promise<UiAsset> {
  if (typeof file!=='string'|| !/^(?:ui\/(?:[\w-]+\/)*[\w.-]+\.json|textures\/ui\/(?:[\w-]+\/)*[\w.-]+\.png)$/.test(file))
    throw Error('仅可读取原版界面和界面贴图');
  assertPackFile(file);
  if (opt.source!=='online') {
    const roots=opt.roots ?? expandLocalRoots(defaultLocalBedrockPackRoots());
    for (const root of roots) {
      const data=await local(root,file).catch(()=>null);
      if (data) return {data,source:'本机原版'};
    }
    if (!opt.roots) for (const root of await resolveWindowsAppsBedrockRoots()) {
      const data=await local(root,file).catch(()=>null);
      if (data) return {data,source:'本机原版'};
    }
    if (opt.source==='local') throw Error('本机未找到此界面，请检查原版目录或将原版来源改为自动。');
  }
  const dest=await resolvePackFile(opt.cache,file);
  const cached=await local(opt.cache,file).catch(()=>null);
  if (cached && !opt.refresh && Date.now()-(await fs.stat(dest)).mtimeMs < 86400000)
    return {source:'样例缓存',data:cached};
  const pending=downloads.get(dest);
  if(pending) return pending;
  const task=(async():Promise<UiAsset>=>{
    try {
      if (!opt.fetch) throw Error('当前离线');
      const data=validate(file,await fetchAsset(file,opt.fetch));
      await ensureDir(path.dirname(dest));
      await writeFileAtomic(dest,data);
      return {source:'Mojang 样例',data};
    } catch(err) {
      if (cached) return {source:'样例缓存',data:cached};
      throw new Error('无法读取 '+file+'。'+(err as Error).message);
    }
  })();
  downloads.set(dest,task);
  try{return await task;}finally{downloads.delete(dest);}
}
