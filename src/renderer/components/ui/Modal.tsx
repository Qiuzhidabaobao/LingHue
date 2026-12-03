import { useEffect } from 'react';

export interface ModalProps {
  title: string;
  onClose(): void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}

export function Modal({ title, onClose, children, footer, width }: ModalProps): React.ReactElement {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="lh-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lh-modal" style={width ? { width } : undefined} role="dialog" aria-label={title}>
        <div className="lh-modal-header">
          <span>{title}</span>
          <button className="lh-btn icon" onClick={onClose} title="关闭">
            ✕
          </button>
        </div>
        <div className="lh-modal-body">{children}</div>
        {footer && <div className="lh-modal-footer">{footer}</div>}
      </div>
    </div>
  );
}
