import type { SoftwareWorkMode } from '@shared/types';
import { useSoftwareModeStore } from '../../store/softwareModeStore';
import './softwareMode.css';

interface ModeOption {
  mode: SoftwareWorkMode;
  label: string;
  title: string;
}

const MODE_OPTIONS: readonly ModeOption[] = [
  { mode: 'player', label: '玩家', title: '切换到玩家模式：导入材质包并混搭' },
  { mode: 'creator', label: '创作者', title: '切换到创作者模式：进入创作欢迎页' },
];

/** Compact two-state pill for the player/creator software work mode. */
export function SoftwareModeSwitch(): React.ReactElement {
  const mode = useSoftwareModeStore((s) => s.mode);
  const loaded = useSoftwareModeStore((s) => s.loaded);
  const saving = useSoftwareModeStore((s) => s.saving);
  const onboardingRequired = useSoftwareModeStore((s) => s.onboardingRequired);
  const disabled = saving || !loaded || onboardingRequired;

  return (
    <div className="lh-software-mode-switch" role="group" aria-label="软件工作模式">
      {MODE_OPTIONS.map((option) => {
        const active = mode === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            className={`lh-software-mode-btn${active ? ' is-active' : ''}`}
            aria-pressed={active}
            title={option.title}
            disabled={disabled}
            onClick={() => {
              if (active) return;
              void useSoftwareModeStore.getState().setMode(option.mode);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
