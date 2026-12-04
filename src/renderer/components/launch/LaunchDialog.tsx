import { useEffect } from 'react';
import './launchDialog.css';

export interface LaunchDialogProps {
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Dialog width in px; capped to 92vw. Defaults to 820px. */
  width?: number;
  /** Minimum height of the scrollable content area, in px. */
  minHeight?: number;
  onClose(): void;
}

/**
 * Modal shell used by the launch-page dialogs (new / open project).
 *
 * Deliberately separate from `ui/Modal`: the design has a centered sage title
 * bar without a close glyph, a near-black panel and its own blurred backdrop.
 * All classes are `lh-launch-dialog-*` so the workspace dialogs stay untouched.
 */
export function LaunchDialog({
  title,
  children,
  footer,
  width,
  minHeight,
  onClose,
}: LaunchDialogProps): React.ReactElement {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="lh-launch-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.button === 0 && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="lh-launch-dialog"
        style={width ? { width: `min(${width}px, 92vw)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="lh-launch-dialog-header">{title}</div>
        <div className="lh-launch-dialog-body" style={minHeight ? { minHeight } : undefined}>
          {children}
        </div>
        {footer && <div className="lh-launch-dialog-footer">{footer}</div>}
      </div>
    </div>
  );
}
