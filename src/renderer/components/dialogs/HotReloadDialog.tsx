import { useState } from 'react';
import type { HotInstallResult } from '@shared/types';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

export function HotReloadDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const appInfo = useProjectStore((s) => s.appInfo);
  const installHot = useProjectStore((s) => s.installHot);
  const notify = useUiStore((s) => s.notify);
  const [targetDir, setTargetDir] = useState(appInfo?.minecraftResourcePacksDir ?? '');
  const [busy, setBusy] = useState<'junction' | 'copy' | null>(null);
  const [result, setResult] = useState<HotInstallResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const chooseTarget = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择 Minecraft 的 resourcepacks 文件夹');
      if (dir) setTargetDir(dir);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const install = async (mode: 'junction' | 'copy'): Promise<void> => {
    setBusy(mode);
    setError(null);
    setResult(null);
    try {
      const output = await installHot(mode, targetDir || undefined);
      if (output) setResult(output);
      else setError('安装失败，请检查资源包目录是否可写');
    } finally {
      setBusy(null);
    }
  };

  if (!info) {
    return <Modal title="热测试" onClose={onClose} children={<div>请先打开项目</div>} />;
  }

  return (
    <Modal
      title="热测试（游戏内直接预览，无需打包）"
      width={640}
      onClose={onClose}
      footer={
        <button className="lh-btn primary" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="lh-field">
        <span>项目文件夹（即材质包根目录）</span>
        <div className="lh-row">
          <input className="lh-mono lh-grow" value={info.filePath} readOnly />
          <button className="lh-btn ghost sm" onClick={() => void api.shell.openPath(info.filePath)}>
            打开
          </button>
        </div>
      </div>

      <div className="lh-field">
        <span>Minecraft 资源包目录（resourcepacks）</span>
        <div className="lh-row">
          <input
            className="lh-mono lh-grow"
            value={targetDir}
            placeholder="例如 C:\Users\你\AppData\Roaming\.minecraft\resourcepacks"
            onChange={(e) => setTargetDir(e.target.value)}
          />
          <button className="lh-btn ghost sm" onClick={() => void chooseTarget()}>
            选择…
          </button>
        </div>
        {!appInfo?.minecraftResourcePacksDir && (
          <span className="lh-hint">未自动检测到 `.minecraft/resourcepacks`，请手动选择。</span>
        )}
      </div>

      <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="lh-btn primary" disabled={busy !== null} onClick={() => void install('junction')}>
          {busy === 'junction' ? '创建中…' : '创建目录联接（推荐）'}
        </button>
        <button className="lh-btn ghost" disabled={busy !== null} onClick={() => void install('copy')}>
          {busy === 'copy' ? '复制中…' : '复制一份到资源包目录'}
        </button>
      </div>

      <div className="lh-hint">
        <strong>目录联接</strong>：游戏读取的就是你的工程目录，改完贴图回到游戏按 <span className="lh-kbd">F3+T</span> 即可看到效果，
        不需要导出或复制。<strong>复制</strong>：适合把成品分享给别人；再次复制会覆盖同名资源包内容。
        如果游戏正在运行，首次添加资源包后需要在「选项 → 资源包」里启用一次。
      </div>

      {result && (
        <div
          style={{
            padding: '8px 10px',
            border: '1px solid rgba(108,192,125,0.35)',
            background: 'var(--accent-soft)',
            borderRadius: 6,
            fontSize: 12,
            color: 'var(--text-dim)',
            wordBreak: 'break-all',
          }}
        >
          <div style={{ color: 'var(--accent)', fontWeight: 600, marginBottom: 3 }}>完成</div>
          <div>{result.message}</div>
          <div className="lh-mono" style={{ marginTop: 4 }}>
            {result.targetPath}
          </div>
          <button
            className="lh-btn sm ghost"
            style={{ marginTop: 6 }}
            onClick={() => void api.shell.openPath(result.targetPath)}
          >
            打开资源包位置
          </button>
        </div>
      )}
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}
