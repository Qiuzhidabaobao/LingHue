import { useProjectStore } from '../../store/projectStore';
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
        {info.dirty && <span className="lh-workspace-footer-dirty">未保存</span>}
        <span className="lh-workspace-footer-brand">
          LingHue·Texture maker{version ? ` ${version}` : ''}
        </span>
      </footer>
    </div>
  );
}
