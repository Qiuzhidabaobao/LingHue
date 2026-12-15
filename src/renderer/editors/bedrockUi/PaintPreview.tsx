import { useEffect, useState } from 'react';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { renderSheet } from '../texture/model/document';
import { useTextureEditorStore } from '../texture/state/editorStore';
import { saveTexture } from '../texture/state/loadSave';
import { Canvas } from './Canvas';
import { useUiPaint, type PaintSession } from './paintSession';
import './designer.css';

const noop=()=>{};
export default function PaintPreview({session:s}:{session:PaintSession}){
  const doc=useTextureEditorStore(st=>st.doc);
  const revision=useTextureEditorStore(st=>st.revision);
  const [url,setUrl]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    if(doc?.path!==s.texture)return;
    // One snapshot per completed paint operation, shared by every occurrence of this texture.
    let alive=true;
    let object='';
    const frame=requestAnimationFrame(()=>renderSheet(doc).toBlob(blob=>{
      if(alive&&blob)setUrl(object=URL.createObjectURL(blob));
    }));
    return ()=>{alive=false;cancelAnimationFrame(frame);if(object)URL.revokeObjectURL(object);};
  },[doc,revision,s.texture]);
  async function back(){
    setBusy(true);
    try{
      if(doc?.dirty&&!await saveTexture())return;
      const st=useProjectStore.getState();
      if(st.info?.filePath!==s.project||st.activePath!==s.texture||useUiPaint.getState().session!==s)return;
      st.setActivePath(s.file);
      useUiStore.getState().openEditor('bedrock-ui');
    }finally{setBusy(false);}
  }
  return <div className="bu bu-paint">
    <div className="bu-bar"><strong title={s.title}>{s.title}</strong>
      <button className="primary" disabled={busy||doc?.path!==s.texture} onClick={()=>void back()}>保存并返回界面</button>
    </div>
    <Canvas {...s} live={{path:s.texture,url}} preview grid={false} zoom={1} edit={noop} select={noop} drop={noop}/>
    <small title={s.texture}>实时预览 · {s.texture}</small>
  </div>;
}
