import { useLayoutEffect, useRef } from 'react';
import './dialog.css';

export interface ModalProps {
  title: string;
  onClose(): void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  /** When false the dialog is mandatory: no close button, Escape or backdrop dismissal. */
  closable?: boolean;
}

/**
 * Shared modal shell for every workspace dialog. Styling lives in `dialog.css`
 * and follows the v0.2 launch/workspace design (sage title bar, blurred
 * backdrop, near-black panel). Existing dialogs keep using this component so a
 * single change re-skins all of them.
 */
export function Modal({ title, onClose, children, footer, width, closable = true }: ModalProps): React.ReactElement {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const canClose = useRef(closable);
  useLayoutEffect(()=>{close.current=onClose;canClose.current=closable;});
  useLayoutEffect(() => {
    const dialog = panel.current!;
    const previous = document.activeElement;
    const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]'
    )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
    if(!dialog.contains(previous))dialog.focus({preventScroll:true});
    const onKey = (event: KeyboardEvent): void => {
      if(event.defaultPrevented||event.isComposing||Array.from(document.querySelectorAll('.lh-modal')).at(-1)!==dialog)return;
      if (event.key === 'Escape') {
        if (!canClose.current) return;
        event.preventDefault();
        close.current();
      }
      if(event.key!=='Tab')return;
      const list=controls();
      const index=list.indexOf(document.activeElement as HTMLElement);
      if(index<0||(event.shiftKey?index===0:index===list.length-1)){
        event.preventDefault();
        (list[event.shiftKey?list.length-1:0]??dialog).focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if(previous instanceof HTMLElement&&previous.isConnected&&!dialog.contains(previous))previous.focus({preventScroll:true});
    };
  }, []);

  return (
    <div
      className="lh-modal-backdrop"
      onMouseDown={(event) => {
        if (!closable) return;
        if (event.button === 0 && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="lh-modal"
        ref={panel}
        tabIndex={-1}
        style={width ? { width: `min(${width}px, 92vw)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="lh-modal-header">
          <span>{title}</span>
          {closable && (
            <button type="button" className="lh-modal-close" onClick={onClose} title="关闭" aria-label="关闭">
              ✕
            </button>
          )}
        </div>
        <div className="lh-modal-body">{children}</div>
        {footer && <div className="lh-modal-footer">{footer}</div>}
      </div>
    </div>
  );
}
