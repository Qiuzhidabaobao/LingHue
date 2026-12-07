import { useProjectStore } from '../store/projectStore';

/**
 * Full-screen scanning indicator shown while a project folder is being opened
 * or imported. The project tree can contain thousands of files, so this gives
 * immediate feedback instead of a frozen launch page.
 */
export function ProjectScanOverlay(): React.ReactElement | null {
  const scanning = useProjectStore((s) => s.scanning);
  const message = useProjectStore((s) => s.scanMessage);
  if (!scanning) return null;
  const converting = message.includes('转换');
  return (
    <div className="lh-scan-overlay" role="status" aria-live="polite">
      <div className="lh-scan-card">
        <div className="lh-scan-spinner" aria-hidden="true" />
        <div className="lh-scan-title">{message}</div>
        <div className="lh-scan-hint">
          {converting
            ? '正在生成/打开另一种工作模式的项目镜像，请稍候…'
            : '正在读取项目结构、贴图与元数据，请稍候…'}
        </div>
      </div>
    </div>
  );
}
