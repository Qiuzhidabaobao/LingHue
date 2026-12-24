import { useState } from 'react';
import { useUiStore } from '../../store/uiStore';
import { useLayoutStore } from '../../store/layoutStore';
import { useProjectStore } from '../../store/projectStore';
import { useUpdateStore } from '../../store/updateStore';
import { ProjectTree } from '../ProjectTree';
import { EditorHost } from './EditorHost';
import { ResizeSplitter } from './ResizeSplitter';
import { WorkspaceHeader } from './WorkspaceHeader';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { WorkspaceTabs } from './WorkspaceTabs';
import './workspace.css';

/** Header 68 → tabs 46 → body(tree / editor / sidebar, widths customisable) → footer 30. */
export function WorkspaceShell(): React.ReactElement | null {
  const wide = useUiStore(s => ['atlas','maintenance','resource-tools','queue','diff'].includes(s.activeEditor));
  const info = useProjectStore((s) => s.info);
  const appInfo = useProjectStore((s) => s.appInfo);
  const updateInfo = useUpdateStore((s) => s.info);
  const updateStatus = useUpdateStore(s => s.downloaded ? '重启以更新到' : s.downloading ? '正在下载' : '发现新版本');
  const openUpdateDialog = useUpdateStore((s) => s.openDialog);
  const indexStatus = useProjectStore(s => s.indexStatus);
  const indexMessage = useProjectStore(s => s.indexMessage);
  const referenceAuto = useProjectStore((s) => s.referenceAuto);
  const referenceAutoMessage = useProjectStore((s) => s.referenceAutoMessage);
  const treeWidth = useLayoutStore((s) => s.treeWidth);
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const [materialProperties, setMaterialProperties] = useState<HTMLDivElement | null>(null);

  if (!info) return null;

  const version = appInfo?.appVersion ?? '';

  return (
    <div className="lh-workspace">
      <WorkspaceHeader />
      <div
        className="lh-workspace-main"
        style={
          {
            '--lh-tree-width': `${treeWidth}px`,
            '--lh-sidebar-width': wide ? '0px' : `${sidebarWidth}px`,
          } as React.CSSProperties
        }
      >
        <WorkspaceTabs />
        <ProjectTree embedded />
        <EditorHost materialProperties={materialProperties} />
        {!wide && <WorkspaceSidebar setMaterialProperties={setMaterialProperties} />}
        <ResizeSplitter side="left" label="调整文件树宽度" />
        {!wide && <ResizeSplitter side="right" label="调整右侧栏宽度" />}
      </div>
      <footer className="lh-workspace-footer">
        {indexStatus === 'checking' && <span role="status" className="lh-workspace-reference-status">
          <span className="lh-spinner lh-spinner-xs" />后台核对文件中
        </span>}
        {indexStatus === 'error' && <span role="status" className="lh-workspace-reference-status is-error"
          title={indexMessage}>文件核对未完成，切回窗口将重试</span>}
        <span className="lh-workspace-footer-spacer" />
        {referenceAuto === 'running' && (
          <span className="lh-workspace-reference-status" title={referenceAutoMessage ?? ''}>
            <span className="lh-spinner lh-spinner-xs" />
            {referenceAutoMessage ?? '正在同步原版资源…'}
          </span>
        )}
        {referenceAuto === 'error' && (
          <span className="lh-workspace-reference-status is-error" title={referenceAutoMessage ?? ''}>
            原版资源同步失败
          </span>
        )}
        {updateInfo?.available && (
          <button type="button" className="lh-workspace-update-badge" onClick={openUpdateDialog}>
            {updateStatus} v{updateInfo.latestVersion}
          </button>
        )}
        {info.dirty && <span className="lh-workspace-footer-dirty">未保存</span>}
        <span className="lh-workspace-footer-brand">
          LingHue·Texture maker{version ? ` ${version}` : ''}
        </span>
      </footer>
    </div>
  );
}
