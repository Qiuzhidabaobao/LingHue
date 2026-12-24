import { useCallback, useEffect, useState } from 'react';
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUPS,
  SHORTCUT_SCOPE_LABELS,
  actionsInGroup,
  getShortcutAction,
  isShortcutEditable,
  type ShortcutAction,
} from './actions';
import { eventToBinding, formatBinding, normalizeBinding } from './bindings';
import { useShortcutStore } from './store';
import { useUiStore } from '../store/uiStore';
import './shortcuts.css';

function defaultOf(action: ShortcutAction): string {
  return normalizeBinding(action.defaultBinding) ?? action.defaultBinding;
}

/**
 * Settings → 快捷键. Every row comes from `actions.ts`; editing writes through
 * the shortcut store, which applies immediately and persists to localStorage.
 */
export function ShortcutsSettings(): React.ReactElement {
  const bindings = useShortcutStore((s) => s.bindings);
  const issues = useShortcutStore((s) => s.issues);
  const setBinding = useShortcutStore((s) => s.setBinding);
  const resetBinding = useShortcutStore((s) => s.resetBinding);
  const resetAll = useShortcutStore((s) => s.resetAll);
  const dismissIssues = useShortcutStore((s) => s.dismissIssues);
  const notify = useUiStore((s) => s.notify);
  const [recording, setRecording] = useState<string | null>(null);

  const applyBinding = useCallback(
    (id: string, combo: string): boolean => {
      const action = getShortcutAction(id);
      const result = setBinding(id, combo);
      if (result.ok) {
        const text = result.binding ? formatBinding(result.binding) : '未设置';
        notify('success', '快捷键已更新', `${action?.label ?? id}：${text}`);
        return true;
      }
      if (result.reason === 'conflict') {
        notify(
          'warning',
          '快捷键冲突',
          `「${formatBinding(combo)}」已用于「${result.conflict?.label ?? '其他动作'}」`,
        );
      } else if (result.reason === 'invalid') {
        notify(
          'warning',
          '无法识别该组合键',
          '请同时按下字母、数字、方向键或符号键',
        );
      } else {
        notify('warning', '该快捷键不可修改');
      }
      return false;
    },
    [notify, setBinding],
  );

  useEffect(() => {
    if (!recording) return;
    const handler = (event: KeyboardEvent): void => {
      // Capture phase + stopImmediatePropagation keeps the dialog's own Esc
      // handler (and any global editor shortcut) from firing while recording.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        setRecording(null);
        return;
      }
      const combo = eventToBinding(event);
      if (!combo) return; // modifier-only press: keep waiting
      if (applyBinding(recording, combo)) setRecording(null);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [recording, applyBinding]);

  const clearBinding = (action: ShortcutAction): void => {
    if (applyBinding(action.id, '')) setRecording(null);
  };

  const reset = (action: ShortcutAction): void => {
    resetBinding(action.id);
    notify('info', '已恢复默认快捷键', `${action.label}：${formatBinding(defaultOf(action))}`);
  };

  const resetEverything = (): void => {
    const confirmed =
      typeof window.confirm !== 'function' ||
      window.confirm('恢复全部默认快捷键？自定义设置将被覆盖。');
    if (!confirmed) return;
    resetAll();
    setRecording(null);
    notify('success', '已恢复默认快捷键');
  };

  const allDefault = SHORTCUT_ACTIONS.every((action) => {
    const current = bindings[action.id] ?? action.defaultBinding;
    return current === defaultOf(action);
  });

  return (
    <div className="lh-sc-settings">
      {issues.length > 0 && (
        <div className="lh-sc-issues">
          <div className="lh-sc-issues-head">
            <span>部分快捷键配置已回退</span>
            <div className="lh-toolbar-spacer" />
            <button className="lh-btn ghost sm" onClick={dismissIssues}>
              关闭
            </button>
          </div>
          {issues.map((issue, index) => (
            <div key={index}>{issue}</div>
          ))}
        </div>
      )}

      {SHORTCUT_GROUPS.map((group) => {
        const actions = actionsInGroup(group);
        if (actions.length === 0) return null;
        return (
          <section className="lh-sc-group" key={group}>
            <div className="lh-sc-group-title">
              {group}
              <span className="lh-sc-group-count">{actions.length} 项</span>
            </div>
            <div className="lh-sc-list">
              {actions.map((action) => {
                const binding = bindings[action.id] ?? action.defaultBinding;
                const isRecording = recording === action.id;
                const editable = isShortcutEditable(action);
                return (
                  <div className={`lh-sc-row${isRecording ? ' recording' : ''}`} key={action.id}>
                    <div className="lh-sc-meta" title={action.description}>
                      <div className="lh-sc-label">
                        {action.label}
                        <span className="lh-sc-scope">{SHORTCUT_SCOPE_LABELS[action.scope]}</span>
                      </div>
                    </div>
                    <div className="lh-sc-binding">
                      {isRecording ? (
                        <span className="lh-sc-recording-hint">按下组合键…（Esc 取消）</span>
                      ) : binding ? (
                        <kbd className="lh-kbd lh-sc-kbd" title={action.id}>
                          {formatBinding(binding)}
                        </kbd>
                      ) : (
                        <span className="lh-sc-kbd empty">未设置</span>
                      )}
                    </div>
                    <div className="lh-sc-actions">
                      {editable ? (
                        <>
                          <button
                            className={`lh-btn ghost sm${isRecording ? ' active' : ''}`}
                            onClick={() => setRecording(isRecording ? null : action.id)}
                            title={isRecording ? '取消录制' : '按下新的组合键'}
                          >
                            {isRecording ? '按下组合键…' : '修改'}
                          </button>
                          <button
                            className="lh-btn ghost sm"
                            disabled={!binding}
                            onClick={() => clearBinding(action)}
                            title="设为未绑定"
                          >
                            清除
                          </button>
                          <button
                            className="lh-btn ghost sm"
                            disabled={binding === defaultOf(action)}
                            onClick={() => reset(action)}
                            title="恢复默认组合键"
                          >
                            重置
                          </button>
                        </>
                      ) : (
                        <span className="lh-hint">固定</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      <div className="lh-sc-footer">
        <div className="lh-toolbar-spacer" />
        <button className="lh-btn ghost" disabled={allDefault} onClick={resetEverything}>
          全部恢复默认
        </button>
      </div>
    </div>
  );
}
