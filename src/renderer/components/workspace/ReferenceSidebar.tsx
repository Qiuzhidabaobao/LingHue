// Right-sidebar info card shown while a read-only vanilla/reference file is
// selected. Keeps the model/texture editors (which read the project tree) away
// from reference paths and exposes the copy-to-project action.

import { useProjectStore } from '../../store/projectStore';
import { formatBytes } from '../../utils/image';
import { baseName, extensionOf } from '../../utils/textFile';
import { copyReferenceFiles } from '../../utils/referenceCopy';

export function ReferenceSidebar({ path }: { path: string }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const entry = referenceFiles.find((file) => file.path === path);
  const existsInProject = Boolean(info?.files.some((file) => file.path === path));
  const sourcePath = info?.reference?.sourcePath ?? '';

  return (
    <aside className="lh-workspace-sidebar lh-ref-sidebar" aria-label="原版文件信息">
      <div className="lh-ref-side-head">
        <span className="lh-ref-side-title">原版文件</span>
        <span className="lh-ref-side-badge">只读</span>
      </div>
      <div className="lh-ref-side-body">
        <div className="lh-ref-side-name lh-mono" title={path}>
          {baseName(path)}
        </div>
        <div className="lh-ref-side-row">
          <span>路径</span>
          <span className="lh-ref-side-value lh-mono" title={path}>
            {path}
          </span>
        </div>
        <div className="lh-ref-side-row">
          <span>类型</span>
          <span className="lh-ref-side-value">{extensionOf(path).toUpperCase() || '未知'}</span>
        </div>
        <div className="lh-ref-side-row">
          <span>大小</span>
          <span className="lh-ref-side-value">{entry ? formatBytes(entry.size) : '—'}</span>
        </div>
        <div className="lh-ref-side-row">
          <span>来源</span>
          <span className="lh-ref-side-value lh-mono" title={sourcePath}>
            {sourcePath ? sourcePath.split(/[\\/]/).slice(-1)[0] : '原版包'}
          </span>
        </div>
        {existsInProject ? (
          <div className="lh-ref-side-note">项目内已有同路径文件，复制时会询问是否覆盖。</div>
        ) : null}
        <div className="lh-ref-side-actions">
          <button
            type="button"
            className="lh-btn sm primary"
            onClick={() => void copyReferenceFiles([path], { open: true })}
          >
            复制并打开
          </button>
          <button
            type="button"
            className="lh-btn sm ghost"
            onClick={() => void copyReferenceFiles([path])}
          >
            只复制
          </button>
        </div>
        <div className="lh-ref-side-note">
          原版文件仅供浏览与对照，不能直接修改。复制到项目后即可使用贴图 / 模型 / JSON 编辑器编辑。
        </div>
      </div>
    </aside>
  );
}
