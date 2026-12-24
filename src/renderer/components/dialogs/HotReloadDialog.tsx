import { isBedrockProject } from '../../utils/workMode';
import { HotLog } from './HotLog';
import { useEffect, useRef, useState } from 'react';
import type { HotInstallResult } from '@shared/types';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';

function readLastTarget(key: string): { dir: string; mode: 'junction' | 'copy' } | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value?.dir === 'string' && (value.mode === 'junction' || value.mode === 'copy')) {
      return { dir: value.dir, mode: value.mode };
    }
  } catch {
    // An unavailable preference does not prevent manual installation.
  }
  return null;
}

export function HotReloadDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const appInfo = useProjectStore((s) => s.appInfo);
  const installHot = useProjectStore((s) => s.installHot);
  const preferenceKey = 'linghue.hot-test.' + (info?.filePath ?? '');
  const [lastTarget] = useState(() => info ? readLastTarget(preferenceKey) : null);
  const [targetDir, setTargetDir] = useState(lastTarget?.dir ?? appInfo?.minecraftResourcePacksDir ?? '');
  const checkedOnOpen = useRef(false);
  const [busy, setBusy] = useState<'junction' | 'copy' | null>(null);
  const [result, setResult] = useState<HotInstallResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const chooseTarget = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择 Minecraft 的 resourcepacks 文件夹');
      if (dir) {
        setTargetDir(dir);
        setResult(null);
        setError(null);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const install = async (mode: 'junction' | 'copy', dir = targetDir.trim()): Promise<void> => {
    setBusy(mode);
    setError(null);
    setResult(null);
    try {
      const output = await installHot(mode, dir || undefined);
      if (!output?.ok) {
        setError('热测试未就绪，请查看错误提示或切换资源包目录。');
        return;
      }
      setResult(output);
      const savedDir = dir || appInfo?.minecraftResourcePacksDir;
      if (savedDir) {
        try {
          localStorage.setItem(preferenceKey, JSON.stringify({ dir: savedDir, mode }));
        } catch {
          // The installation already succeeded.
        }
      }
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (isBedrockProject(info) || checkedOnOpen.current || lastTarget?.mode !== 'junction') return;
    checkedOnOpen.current = true;
    void install('junction', lastTarget.dir);
  }, [lastTarget, install]);

  if (!info) {
    return <Modal title="热测试" onClose={onClose} children={<div>请先打开项目</div>} />;
  }

  return (
    <Modal
      title={isBedrockProject(info) ? "基岩版内容日志" : "热测试"}
      width={640}
      onClose={onClose}
      footer={
        <button className="lh-btn primary" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="lh-field">
        <span>项目文件夹</span>
        <div className="lh-row">
          <input className="lh-mono lh-grow" value={info.filePath} readOnly />
          <button className="lh-btn ghost sm" onClick={() => void api.shell.openPath(info.filePath)}>
            打开
          </button>
        </div>
      </div>

      <HotLog root={info.filePath} close={onClose}/>
      {isBedrockProject(info) ? <div className="lh-hint">请在游戏中启用内容日志并加载 .mcpack。</div> : <>
      <div className="lh-field">
        <span>Minecraft 资源包目录（resourcepacks）</span>
        <div className="lh-row">
          <input
            className="lh-mono lh-grow"
            value={targetDir}
            placeholder="例如 C:\Users\你\AppData\Roaming\.minecraft\resourcepacks"
            disabled={busy !== null}
            onChange={(e) => {
              setTargetDir(e.target.value);
              setResult(null);
              setError(null);
            }}
          />
          <button className="lh-btn ghost sm" disabled={busy !== null} onClick={() => void chooseTarget()}>
            选择…
          </button>
        </div>
        {!targetDir && !appInfo?.minecraftResourcePacksDir && (
          <span className="lh-hint">未找到资源包目录，请手动选择。</span>
        )}
      </div>

      <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="lh-btn primary" disabled={busy !== null} onClick={() => void install('junction')}>
          {busy === 'junction' ? '正在检查联接…' : '检查或创建目录联接'}
        </button>
        <button className="lh-btn ghost" disabled={busy !== null} onClick={() => void install('copy')}>
          {busy === 'copy' ? '同步中…' : '复制或同步热测试副本'}
        </button>
      </div>

      <div className="lh-hint">
        <strong>目录联接</strong>直接读取项目。首次启用资源包后，按 <span className="lh-kbd">F3+T</span> 重载。
        <strong>同步副本</strong>会覆盖已修改的文件，并删除项目中已移除的同步文件。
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
      </>}
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}
