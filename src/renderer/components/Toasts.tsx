import { useUiStore } from '../store/uiStore';

export function Toasts(): React.ReactElement {
  const notifications = useUiStore((s) => s.notifications);
  const dismiss = useUiStore((s) => s.dismiss);

  return (
    <div className="lh-toasts">
      {notifications.map((item) => (
        <div key={item.id} className={`lh-toast ${item.kind}`} onClick={() => dismiss(item.id)}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="lh-toast-title">{item.text}</div>
            {item.detail && <div className="lh-toast-detail">{item.detail}</div>}
          </div>
          <button className="lh-btn icon sm" onClick={() => dismiss(item.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
