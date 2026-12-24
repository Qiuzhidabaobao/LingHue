import {useEffect, useMemo, useState} from 'react';
import {atlasIndex} from '@shared/atlas';
import {api} from '../../api';
import {useProjectStore} from '../../store/projectStore';

let last: {key:string; names:Promise<Record<string,string>>}|undefined;
export function useAtlas(enabled:boolean) {
  const info=useProjectStore(s=>s.info);
  const refs=useProjectStore(s=>s.referenceFiles);
  const [names,setNames]=useState<{key:string;value:Record<string,string>}>();
  const root=info?.filePath;
  const key=useMemo(()=>enabled && info ? JSON.stringify([root,info.reference?.importedAt,info.files.length,refs.length,
    info.files.filter(f=>/\/(?:lang|models|blockstates)\//.test(f.path)||f.path.startsWith('texts/')).map(f=>f.hash)]) : '', [root,enabled,refs,info]);
  useEffect(()=>{
    if(!key||!root)return;
    let live=true;
    if(last?.key!==key)last={key,names:api.project.assetNames(root)};
    last.names.then(value=>{if(live)setNames({key,value})}).catch(()=>{if(last?.key===key)last=undefined;});
    return ()=>{live=false;};
  },[key,root]);
  return useMemo(()=>atlasIndex(enabled?(info?.files??[]):[],enabled?refs:[],names?.key===key?names.value:{}),[enabled,key,info?.files,refs,names]);
}
