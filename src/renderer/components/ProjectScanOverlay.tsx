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
  return (
    <div className="lh-scan-overlay" role="status" aria-live="polite">
      <div className="lh-scan-card">
        <div className="lh-scan-spinner" aria-hidden="true" />
        <div className="lh-scan-title">{message}</div>
      </div>
    </div>
  );
}
