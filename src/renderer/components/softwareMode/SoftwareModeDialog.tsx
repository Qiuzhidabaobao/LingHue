import { useState } from 'react';
import type { SoftwareWorkMode } from '@shared/types';
import { useSoftwareModeStore } from '../../store/softwareModeStore';
import { LaunchDialog } from '../launch/LaunchDialog';
import './softwareMode.css';

interface ModeOption {
  mode: SoftwareWorkMode;
  title: string;
  description: string;
  feature: string;
  icon: React.ReactNode;
}

const MODE_OPTIONS: readonly ModeOption[] = [
  {
    mode: 'player',
    title: '玩家模式',
    description: '导入多个材质包，在图鉴里挑选和混搭内容，再导出成自己的资源包。',
    feature: '批量导入 · 图鉴混搭 · 一键导出',
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3 3 7.5 12 12l9-4.5L12 3Z" />
        <path d="m3 12 9 4.5 9-4.5" />
        <path d="m3 16.5 9 4.5 9-4.5" />
      </svg>
    ),
  },
  {
    mode: 'creator',
    title: '创作者模式',
    description: '进入现有的创作欢迎页，新建或打开材质包项目，使用完整的编辑工具。',
    feature: '项目管理 · 贴图与模型编辑 · 资源工具',
    icon: (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 20 5.4 14.2 15.6 4a2.1 2.1 0 0 1 3 0l1.4 1.4a2.1 2.1 0 0 1 0 3L9.8 18.6 4 20Z" />
        <path d="m13.6 6 4.4 4.4" />
        <path d="m5.4 14.2 4.4 4.4" />
      </svg>
    ),
  },
];

/** Mandatory first-run chooser for the software work mode. */
export function SoftwareModeDialog(): React.ReactElement {
  const mode = useSoftwareModeStore((s) => s.mode);
  const saving = useSoftwareModeStore((s) => s.saving);
  const [selected, setSelected] = useState<SoftwareWorkMode>(mode);
  const [error, setError] = useState<string | null>(null);

  const select = (next: SoftwareWorkMode): void => {
    if (saving) return;
    setSelected(next);
    if (error) setError(null);
  };

  const confirm = async (): Promise<void> => {
    if (saving) return;
    setError(null);
    const ok = await useSoftwareModeStore.getState().setMode(selected);
    if (!ok) {
      setError(useSoftwareModeStore.getState().error ?? '切换工作模式失败，请稍后重试');
    }
  };

  return (
    <LaunchDialog
      title="选择工作模式"
      width={720}
      closable={false}
      onClose={() => undefined}
      footer={
        <button
          type="button"
          className="lh-btn primary"
          disabled={saving}
          onClick={() => void confirm()}
        >
          {selected === 'player' ? '进入玩家模式' : '进入创作者模式'}
        </button>
      }
    >
      <div className="lh-software-mode-intro">
        <span className="lh-software-mode-eyebrow">首次启动</span>
        <h2 className="lh-software-mode-heading">选择你的工作模式</h2>
        <p className="lh-software-mode-sub">之后可以在 设置 → 常规 中随时切换。</p>
      </div>

      <div className="lh-software-mode-cards" role="radiogroup" aria-label="工作模式">
        {MODE_OPTIONS.map((option) => {
          const active = selected === option.mode;
          return (
            <button
              key={option.mode}
              type="button"
              role="radio"
              aria-checked={active}
              className={`lh-software-mode-card${active ? ' is-active' : ''}`}
              disabled={saving}
              onClick={() => select(option.mode)}
            >
              <span className="lh-software-mode-card-icon" aria-hidden="true">
                {option.icon}
              </span>
              <span className="lh-software-mode-card-body">
                <span className="lh-software-mode-card-title">{option.title}</span>
                <span className="lh-software-mode-card-desc">{option.description}</span>
                <span className="lh-software-mode-card-feature">{option.feature}</span>
              </span>
            </button>
          );
        })}
      </div>

      <p className="lh-software-mode-note">选择后会记住这次决定；可随时在设置中切换。</p>

      {error && (
        <div className="lh-software-mode-error" role="alert">
          {error}
        </div>
      )}
    </LaunchDialog>
  );
}
