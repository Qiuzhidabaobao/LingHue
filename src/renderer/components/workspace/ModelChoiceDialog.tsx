import { Modal } from '../ui/Modal';
import type { EditablePreviewModel } from '../../editors/preview/previewModelChoices';

export function ModelChoiceDialog({ models, currentPath, onChoose, onClose }: {
  models: readonly EditablePreviewModel[];
  currentPath?: string | null;
  onChoose(path: string): void;
  onClose(): void;
}): React.ReactElement {
  return (
    <Modal title="选择要编辑的模型" onClose={onClose}>
      <div className="lh-field lh-scroll" style={{ maxHeight: '48vh' }}>
        {models.map((model) => (
          <button key={model.path} type="button" className="lh-btn ghost" title={model.path}
            disabled={model.path === currentPath} onClick={() => onChoose(model.path)}>
            {model.label} · {model.path.split('/').pop()}{model.path === currentPath ? '（当前）' : ''}
          </button>
        ))}
      </div>
    </Modal>
  );
}
