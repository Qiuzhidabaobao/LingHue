import { useState } from 'react';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { LaunchDialog } from '../launch/LaunchDialog';

interface OpenProjectDialogProps {
  onClose(): void;
}

export function OpenProjectDialog({ onClose }: OpenProjectDialogProps): React.ReactElement {
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择项目文件夹');
      if (!dir) return;
      setPath(dir);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const open = async (): Promise<void> => {
    if (busy) return;
    const target = path.trim();
    if (!target) {
      setError('请选择或输入项目文件夹路径');
      return;
    }
    setBusy(true);
    setError(null);
    const ok = await useProjectStore.getState().openProject(target);
    setBusy(false);
    if (ok) {
      onClose();
      return;
    }
    // The store already toasted the failure; keep the dialog open with a hint.
    setError(useProjectStore.getState().error ?? '打开项目失败，请检查路径后重试');
  };

  return (
    <LaunchDialog
      title="打开项目"
      minHeight={444}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="lh-launch-dialog-btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="lh-launch-dialog-btn"
            disabled={busy}
            onClick={() => void open()}
          >
            打开项目
          </button>
        </>
      }
    >
      <div className="lh-launch-dialog-section" style={{ marginTop: 0 }}>
        项目位置
      </div>
      <div className="lh-launch-dialog-location">
        <input
          className="lh-launch-dialog-input lh-launch-dialog-grow"
          autoFocus
          value={path}
          placeholder="选择或输入项目文件夹路径"
          onChange={(event) => {
            setPath(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void open();
          }}
        />
        <button type="button" className="lh-launch-dialog-btn lh-launch-dialog-browse" onClick={() => void browse()}>
          浏览
        </button>
      </div>

      {error && <div className="lh-launch-dialog-error">{error}</div>}
    </LaunchDialog>
  );
}
