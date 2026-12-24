import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../../components/ui/Modal';
import { readTextFileContent } from '../../utils/textFile';
import { isScreenPath } from '@shared/bedrock/uiPath';
import { type ElementBox, type Sheet } from './layout';
import { viewBoxes } from './overview';
import { Canvas } from './Canvas';
import { texturePath } from './Properties';
import { checkLayout, copyTexturePath, countUiReferences, devices, isolationWarning, screenFrame } from './uiChecks';

export function ScreenReview({sheet,images,values,scene,locate,close}:{
  sheet:Sheet;images:Map<string,string>;values:Record<string,string>;scene:boolean;
  locate(device:number,key:string):void;close():void;
}) {
  const screens=useMemo(()=>devices.map((d,i)=>{
    const viewport=screenFrame(sheet,i);
    const boxes=viewBoxes(sheet,viewport);
    return {viewport,boxes,issues:checkLayout(boxes,viewport,images,values),name:d.name};
  }),[sheet,images,values]);
  return createPortal(<Modal title="四屏检查" width={1040} onClose={close}>
    <div className="bu">
      <div className="bu-screen-grid">
        {screens.map(({name,viewport,boxes,issues},i)=><section key={i}>
          <div className="bu-section">
            <strong>{name}</strong>
            <small>{issues.length?'待查看 '+issues.length+' 项':'未发现静态布局问题'}</small>
            <span className="bu-spacer"/>
            <button onClick={()=>locate(i,'')}>进入编辑</button>
          </div>
          <Canvas {...{viewport,boxes,images,values,scene}} preview grid={false} whole={!!sheet.scene} zoom={1}
            select={()=>{}} edit={()=>{}} drop={()=>{}} pick={key=>locate(i,key)}/>
          <div>{issues.map(({box,message},n)=>
            <button key={n} title={box.name} onClick={()=>locate(i,box.key)}>{box.name} · {message}</button>)}</div>
        </section>)}
      </div>
      <small>仅查可见静态布局及部分图片。原版资源和动态绑定需在游戏内核对。</small>
    </div>
  </Modal>,document.body);
}

export function TextureScope({box,files,images,path,code,close,choose}:{
  box:ElementBox;files:string[];images:Map<string,string>;path:string;code:string;
  close():void;choose(copy?:string):void;
}) {
  const texture=texturePath(box);
  const copy=copyTexturePath(texture,images.keys());
  const [report,setReport]=useState<{uses:string[];shared:boolean;failed:number}>();
  const target=String(box.path[0]);
  useEffect(()=>{
    let live=true;
    const uses:string[]=[];
    let shared=false,failed=0;
    void (async()=>{
      for (const file of files.filter(isScreenPath)) {
        if (!live)return;
        try {
          const text=file===path?code:(await readTextFileContent(file)).text;
          const result=countUiReferences(text,texture,target,file===path);
          if (result.count) uses.push(file+' × '+result.count);
          if (result.shared) shared=true;
        }catch{failed++;}
      }
      if (live) setReport({uses,shared,failed});
    })();
    return ()=>{live=false;};
  },[code,path,texture,target,files]);
  const warning=isolationWarning(box) || (report?.shared?'控件组被多处引用，可能影响其他实例。':'');
  return createPortal(<Modal title="选择贴图修改范围" width={550} onClose={close}
    footer={<div className="bu bu-actions">
      <button onClick={close}>取消</button>
      <button disabled={!report} onClick={()=>choose()}>修改全部引用</button>
      <button className="primary" disabled={!report||!!warning} title={warning||copy}
        onClick={()=>choose(copy)}>仅修改当前控件</button>
    </div>}>
    <div className="bu bu-scope">
      <strong>{box.name}</strong>
      <div>{texture}{!images.has(texture)&&' · 原版来源'}</div>
      {report?<><small>项目内直接引用</small>
        <div className="bu-scope-refs">{report.uses.map(s=><div key={s}>{s}</div>)}
          {!report.uses.length&&'未找到静态引用'}
        </div>
        {!!report.failed&&<small>{report.failed} 个界面未能检查。</small>}</>:<small>正在检查引用…</small>}
      <small>全部修改会影响所有引用，包括未列出的动态引用。原版文件将先复制到项目。</small>
      {warning?<strong>{warning}</strong>:<small>单独修改将创建 {copy}，仅替换此处引用。</small>}
    </div>
  </Modal>,document.body);
}