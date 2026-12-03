import { useState } from 'react';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

type Mode = 'folder' | 'zip' | 'jar' | 'legacy';

const MODE_LABEL: Record<Mode, string> = {
  folder: '材质包文件夹',
  zip: '资源包 zip',
  jar: 'Minecraft jar',
  legacy: '旧版 .mcproj',
};

const MODE_HINT: Record<Mode, string> = {
  folder: '就地打开：不复制文件，.linghue 会写进该文件夹，适合已经在 resourcepacks 里的包。',
  zip: '解包到目标文件夹（完整保留包内文件），然后作为项目打开。',
  jar: '从原版 jar 中只提取 textures / lang / models / blockstates，生成可编辑项目。',
  legacy: '旧的单文件 ZIP 项目会解包到同目录下的同名文件夹并转换为材质包结构（原文件保留不动）。',
};

export function ImportPackDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const appInfo = useProjectStore((s) => s.appInfo);
  const importPack = useProjectStore((s) => s.importPack);
  const openProject = useProjectStore((s) => s.openProject);
  const [mode, setMode] = useState<Mode>('folder');
  const [sourcePath, setSourcePath] = useState('');
  const [destination, setDestination] = useState(() => appInfo?.documentsPath ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickSource = async (): Promise<void> => {
    setError(null);
    try {
      const picked =
        mode === 'folder'
          ? await api.dialog.openProject()
          : mode === 'legacy'
            ? await api.dialog.openLegacy()
            : await api.dialog.openPack(mode as 'zip' | 'jar');
      if (picked) setSourcePath(picked);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const pickDestination = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择解包目标文件夹');
      if (dir) setDestination(dir);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const run = async (): Promise<void> => {
    if (!sourcePath) {
      setError('请先选择要导入的材质包');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === 'folder' || mode === 'legacy') {
        const ok = await openProject(sourcePath);
        if (ok) onClose();
      } else {
        if (!destination) {
          setError('请选择解包目标文件夹');
          return;
        }
        const ok = await importPack({ sourcePath, kind: mode, destination });
        if (ok) onClose();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="导入材质包项目"
      width={640}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy || !sourcePath} onClick={() => void run()}>
            {busy ? '导入中…' : mode === 'zip' || mode === 'jar' ? '解包并打开' : mode === 'legacy' ? '转换并打开' : '打开为项目'}
          </button>
        </>
      }
    >
      <div className="lh-chip-row">
        {(['folder', 'zip', 'jar', 'legacy'] as Mode[]).map((value) => (
          <span
            key={value}
            className={`lh-chip ${mode === value ? 'active' : ''}`}
            onClick={() => {
              setMode(value);
              setSourcePath('');
              setError(null);
            }}
          >
            {MODE_LABEL[value]}
          </span>
        ))}
      </div>
      <div className="lh-hint">{MODE_HINT[mode]}</div>

      <div className="lh-field">
        <span>来源</span>
        <div className="lh-row">
          <input className="lh-mono lh-grow" value={sourcePath} readOnly placeholder="选择…" />
          <button className="lh-btn ghost sm" onClick={() => void pickSource()}>
            浏览…
          </button>
        </div>
      </div>

      {(mode === 'zip' || mode === 'jar') && (
        <div className="lh-field">
          <span>解包到（会创建同名子文件夹）</span>
          <div className="lh-row">
            <input className="lh-mono lh-grow" value={destination} onChange={(e) => setDestination(e.target.value)} />
            <button className="lh-btn ghost sm" onClick={() => void pickDestination()}>
              选择…
            </button>
          </div>
        </div>
      )}

      <div className="lh-hint">
        导入后会自动生成/补全 <code>pack.mcmeta</code> 与 <code>.linghue/</code>（项目配置、快照、原版索引）。
        {mode === 'folder' ? ' 原文件夹位置不会改变，可直接用于游戏内热测试。' : ''}
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}
