import { useMemo, useState } from 'react';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '').trim();
}

export function NewProjectDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const appInfo = useProjectStore((s) => s.appInfo);
  const createProject = useProjectStore((s) => s.createProject);
  const notify = useUiStore((s) => s.notify);
  const [name, setName] = useState('我的材质包');
  const [parent, setParent] = useState(() => appInfo?.documentsPath ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanName = sanitize(name);
  const separator = parent.includes('\\') ? '\\' : '/';
  const targetPath = useMemo(
    () => (parent && cleanName ? `${parent.replace(/[\\/]+$/, '')}${separator}${cleanName}` : ''),
    [parent, cleanName, separator],
  );

  const chooseParent = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择项目保存位置');
      if (dir) setParent(dir);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const create = async (): Promise<void> => {
    if (!cleanName) {
      setError('请填写项目名称');
      return;
    }
    if (!parent) {
      setError('请选择保存位置');
      return;
    }
    setBusy(true);
    setError(null);
    const ok = await createProject(targetPath, cleanName);
    setBusy(false);
    if (ok) onClose();
    else setError('创建失败：目标文件夹可能已存在，请换一个名称');
  };

  return (
    <Modal
      title="新建材质包项目"
      width={560}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void create()}>
            {busy ? '创建中…' : '创建项目'}
          </button>
        </>
      }
    >
      <div className="lh-field">
        <span>项目名称</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
          }}
        />
      </div>
      <div className="lh-field">
        <span>保存位置</span>
        <div className="lh-row">
          <input className="lh-mono lh-grow" value={parent} readOnly placeholder="选择文件夹…" />
          <button className="lh-btn ghost sm" onClick={() => void chooseParent()}>
            选择…
          </button>
        </div>
      </div>
      <div className="lh-field">
        <span>将创建</span>
        <div className="lh-mono" style={{ color: 'var(--text-dim)', wordBreak: 'break-all' }}>
          {targetPath || '—'}
        </div>
      </div>
      <div className="lh-hint">
        项目文件夹本身就是 Java 材质包：根目录有 <code>pack.mcmeta</code> 与 <code>assets/</code>。
        把它放进 <code>.minecraft/resourcepacks</code>（或使用「热测试」按钮创建目录联接），
        游戏内即可按 <span className="lh-kbd">F3+T</span> 直接看到修改，无需导出打包。
        <br />
        内部数据（项目配置 / 快照 / 原版索引）存放在隐藏目录 <code>.linghue/</code> 中，游戏会忽略它。
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}
