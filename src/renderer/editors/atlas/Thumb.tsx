import { useEffect, useState } from 'react';
import type { AtlasEntry } from '@shared/atlas';
import { createThumbnailCache } from '../../utils/thumbnailCache';

const thumbs = createThumbnailCache(192);
export function Thumb({file}:{file: Pick<AtlasEntry,'path'|'hash'|'project'>}){
  const key=file.path+'@'+file.hash;
  const [url,setUrl]=useState<string|null>(null);
  useEffect(()=>{
    let live=true;
    setUrl(thumbs.get(key));
    void thumbs.load(key,file.path,file.project?'project':'reference').then(next=>{if(live)setUrl(next)});
    return ()=>{live=false};
  },[key,file.path,file.project]);
  return url?<img alt="" src={url} draggable={false}/>:<span>▧</span>;
}
