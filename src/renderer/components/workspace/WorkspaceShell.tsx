import { useProjectStore } from '../../store/projectStore';
import { useUpdateStore } from '../../store/updateStore';
import { ProjectTree } from '../ProjectTree';
import { EditorHost } from './EditorHost';
import { WorkspaceHeader } from './WorkspaceHeader';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { WorkspaceTabs } from './WorkspaceTabs';
import './workspace.css';

/** Header 68 → tabs 46 → body(tree 270 / editor / sidebar 340) → footer 30. */
export function WorkspaceShell(): React.ReactElement | null {
  const info = useProjectStore((s) => s.info);
  const appInfo = useProjectStore((s) => s.appInfo);
  const updateInfo = useUpdateStore((s) => s.info);
  const openUpdateDialog = useUpdateStore((s) => s.openDialog);
  const referenceAuto = useProjectStore((s) => s.referenceAuto);
  const referenceAutoMessage = useProjectStore((s) => s.referenceAutoMessage);

  if (!info) return null;

  const version = appInfo?.appVersion ?? '';

  return (
    <div className="lh-workspace">
      <WorkspaceHeader />
      <div className="lh-workspace-main">
        <WorkspaceTabs />
        <ProjectTree embedded />
        <EditorHost />
        <WorkspaceSidebar />
      </div>
      <footer className="lh-workspace-footer">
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
            发现新版本 v{updateInfo.latestVersion}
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
