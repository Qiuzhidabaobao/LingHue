import {useEffect, useMemo, useState} from 'react';
import {findResourceLogIssues} from '@shared/resourceTools';
import {overlayDirectories} from '@shared/packmeta';
import {api,errorMessage} from '../../api';
import {useProjectStore} from '../../store/projectStore';
import {useUiStore} from '../../store/uiStore';
import {openEditorForPath} from '../../utils/openFile';

type LogSession = {root:string; name:string; lines:string; before:string; rounds:number};
let remembered: LogSession | undefined;
export function HotLog({root,close}:{root:string;close:()=>void}){
  const info=useProjectStore(s=>s.info);
  const [session,update]=useState<LogSession|undefined>(remembered?.root===root?remembered:undefined);
  const [error,setError]=useState('');
  const [paused,pause]=useState(false);
  const file=session?.name;
  useEffect(()=>{remembered=session},[session]);
  useEffect(()=>{
    if(!file||paused)return;
    let live=true;
    async function check(){
      try{
        const delta=await api.project.pollGameLog(root);
        if(!live||!delta)return;
        update(old=>{
          if(!old)return old;
          let {lines,before,rounds}=old;
          for(const line of delta.split(/\r?\n/)){
            if(/Reloading ResourceManager|Reloading resource packs/i.test(line)){
              before=lines;lines='';rounds++;
            }else if(line)lines+=line+'\n';
          }
          return {...old,rounds,before:before.slice(-120000),lines:lines.slice(-120000)};
        });
      }catch(e){if(live){pause(true);setError(errorMessage(e))}}
    }
    void check();
    const timer=setInterval(()=>void check(),1500);
    return ()=>{live=false;clearInterval(timer)};
  },[file,paused,root]);
  const issues=useMemo(()=>{
    if(!info||!session)return [];
    const paths=info.files.map(f=>f.path);
    const overlays=overlayDirectories(info.packMeta);
    const before=new Set(findResourceLogIssues(session.before,paths,overlays).flatMap(i=>i.paths));
    return findResourceLogIssues(session.lines,paths,overlays).map(issue=>({...issue,again:issue.paths.some(p=>before.has(p))}));
  },[info,session]);
  async function choose(){
    try{
      const name=await api.project.selectGameLog(root);
      if(!name)return;
      pause(false);setError('');update({root,name,lines:'',before:'',rounds:0});
    }catch(e){setError(errorMessage(e))}
  }
  return <div className="lh-field">
    <div className="lh-resource-actions"><strong>重载日志</strong>
      <button className="lh-btn ghost sm" onClick={()=>void choose()}>{file?'更换日志':'选择游戏日志'}</button>
      {session&&<>
        <button className="lh-btn ghost sm" onClick={()=>{pause(!paused);setError('')}}>{paused?'继续':'暂停'}</button>
        <button className="lh-btn ghost sm" onClick={()=>update({...session,before:session.lines,lines:'',rounds:session.rounds+1})}>开始下一轮</button>
        <button className="lh-btn ghost sm" onClick={()=>update(undefined)}>停止跟踪</button>
      </>}
    </div>
    <small className="lh-hint">{file ? file + ' · 新增警告或错误 ' + issues.length + ' 条' : '选择 latest.log 或基岩版内容日志，仅检查新增内容。'}</small>
    {error&&<p role="alert">{error}</p>}
    {issues.length>0&&<div style={{maxHeight:180,overflow:'auto',overflowWrap:'anywhere',fontSize:12}}>
      {issues.slice(0,60).map((issue,i)=><p key={i}>{issue.again&&<strong>上轮也有异常 · </strong>}{issue.message}
        {issue.paths.map(path=><button key={path} className="lh-tool-link" onClick={()=>{
          useProjectStore.getState().setActivePath(path,'project');useUiStore.getState().setFileView('project');openEditorForPath(path);close();
        }}>{path} ↗</button>)}</p>)}
    </div>}
  </div>
}
