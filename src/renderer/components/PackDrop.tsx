import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import { useProjectStore } from '../store/projectStore';
import { usePlayerStore } from '../store/playerStore';
import { useSoftwareModeStore } from '../store/softwareModeStore';
import { notify } from '../store/uiStore';
import { acceptDrop, droppedFiles, hasOsFileDrag } from '../utils/assetTransfer';
import { projectTransitionBlocker } from '../utils/projectTransition';

export function PackDrop() {
  const [over, setOver] = useState(false);
  const destination = useProjectStore(s => s.appInfo?.documentsPath);
  const playerMode = useSoftwareModeStore(s => s.loaded && s.mode === 'player' && !s.onboardingRequired);
  useEffect(() => {
    setOver(false);
  }, [playerMode]);
  useEffect(() => {
    const reset = () => setOver(false);
    const leave = (e: DragEvent) => { if (!e.relatedTarget) reset(); };
    const hover = (e: DragEvent) => {
      const transfer = e.dataTransfer;
      if (!transfer || !hasOsFileDrag(transfer)) return;
      e.preventDefault();
      acceptDrop(transfer);
      const softwareMode = useSoftwareModeStore.getState();
      if (!softwareMode.loaded || softwareMode.onboardingRequired) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (softwareMode.mode === 'player') {
        e.stopPropagation();
        setOver(true);
        return;
      }
      // Leave PNG / model drags to the editors. Filenames are protected until drop.
      if (useProjectStore.getState().info && Array.from(transfer.items).some(item =>
          item.kind === 'file' && item.type && !/zip|mcpack|directory/i.test(item.type))) return;
      e.stopPropagation();
      setOver(true);
    };
    const drop = (e: DragEvent) => {
      reset();
      const transfer = e.dataTransfer;
      if (!transfer || !hasOsFileDrag(transfer)) return;
      e.preventDefault();
      const softwareMode = useSoftwareModeStore.getState();
      if (!softwareMode.loaded || softwareMode.onboardingRequired) return;
      if (document.querySelector('[aria-modal="true"]')) {
        e.stopPropagation();
        notify('warning', '请先关闭对话框再拖入材质包');
        return;
      }
      if (softwareMode.mode === 'player') {
        e.stopPropagation();
        let paths: string[] = [];
        try {
          paths = droppedFiles(transfer)
            .map((file) => api.project.droppedPath(file))
            .filter((path): path is string => Boolean(path));
        } catch (error) {
          notify('error', '读取拖入的文件失败', errorMessage(error));
          return;
        }
        if (paths.length === 0) {
          notify('warning', '请从文件管理器拖入材质包');
          return;
        }
        const player = usePlayerStore.getState();
        if (player.importing) {
          notify('info', '正在导入材质包，请稍候');
          return;
        }
        void player.importPaths(paths);
        return;
      }
      const files = droppedFiles(transfer);
      const project = useProjectStore.getState();
      const directory = Array.from(transfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory);
      if (project.info && !directory && !files.some(f => /\.(?:zip|mcpack)$/i.test(f.name) || !f.type && !f.name.includes('.'))) return;
      e.stopPropagation();
      if (files.length !== 1) return notify('warning', '请每次拖入一个材质包文件夹、ZIP 或 MCPACK 文件');
      const blocker = projectTransitionBlocker();
      if (blocker) return notify('warning', '暂时无法导入', blocker);
      try {
        const sourcePath = api.project.droppedPath(files[0]);
        if (!sourcePath) return notify('warning', '请从文件管理器拖入本地材质包');
        void project.importPack({ kind: 'drop', sourcePath });
      } catch (error) {
        notify('error', '读取拖入的文件失败', errorMessage(error));
      }
    };
    window.addEventListener('dragover', hover, true);
    window.addEventListener('dragleave', leave, true);
    window.addEventListener('drop', drop, true);
    window.addEventListener('dragend', reset, true);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('dragover', hover, true);
      window.removeEventListener('dragleave', leave, true);
      window.removeEventListener('drop', drop, true);
      window.removeEventListener('dragend', reset, true);
      window.removeEventListener('blur', reset);
    };
  }, []);
  if (!over) return null;
  return <div className="lh-scan-overlay" style={{pointerEvents:'none'}} role="status">
    <div className="lh-scan-card">
      <strong className="lh-scan-title">松开以导入材质包</strong>
      <span className="lh-scan-hint">
        {playerMode ? '可一次拖入多个 ZIP 或文件夹' : `在 ${destination || '默认项目目录'} 创建项目副本`}
      </span>
    </div>
  </div>;
}
