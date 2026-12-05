import { Fragment } from 'react';
import { Modal } from '../ui/Modal';
import {
  SHORTCUT_GROUPS,
  actionsInGroup,
  formatBinding,
  useShortcutStore,
  SHORTCUT_SCOPE_LABELS,
} from '../../shortcuts';
import '../../shortcuts/shortcuts.css';

/**
 * Read-only overview. The list is generated from the same registry that powers
 * Settings → 快捷键, so it can never drift from the actions the app handles.
 */
export function ShortcutsDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const bindings = useShortcutStore((s) => s.bindings);

  return (
    <Modal
      title="快捷键"
      onClose={onClose}
      width={720}
      footer={
        <button className="lh-btn primary" onClick={onClose}>
          知道了
        </button>
      }
    >
      <div className="lh-hint" style={{ marginBottom: 8 }}>
        以下为当前生效的快捷键；可在「设置 → 快捷键」中自定义。
      </div>
      <table className="lh-table">
        <tbody>
          {SHORTCUT_GROUPS.map((group) => {
            const actions = actionsInGroup(group);
            if (actions.length === 0) return null;
            return (
              <Fragment key={group}>
                <tr className="lh-sc-overview-group">
                  <td colSpan={2}>{group}</td>
                </tr>
                {actions.map((action) => {
                  const binding = bindings[action.id] ?? action.defaultBinding;
                  return (
                    <tr key={action.id}>
                      <td style={{ width: 220 }}>
                        {binding ? (
                          <kbd className="lh-kbd lh-sc-kbd">{formatBinding(binding)}</kbd>
                        ) : (
                          <span className="lh-hint">未设置</span>
                        )}
                      </td>
                      <td>
                        {action.label}
                        <span className="lh-hint" style={{ marginLeft: 6 }}>
                          {SHORTCUT_SCOPE_LABELS[action.scope]}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <div className="lh-hint" style={{ marginTop: 10 }}>
        鼠标操作（空格 + 拖动平移、Alt + 点击取色、Ctrl + 滚轮缩放、拖入贴图粘贴）保持固定，不在自定义范围内。
      </div>
    </Modal>
  );
}
