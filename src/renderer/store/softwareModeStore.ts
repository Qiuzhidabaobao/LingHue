import { create } from 'zustand';
import type { SoftwareModeState, SoftwareWorkMode } from '@shared/types';
import { api, errorMessage } from '../api';
import { notify } from './uiStore';

/** Renderer state for the installation-wide software work mode (player / creator). */
export interface SoftwareModeStoreState {
  mode: SoftwareWorkMode;
  /** True until this installation has picked a work mode once; drives the first-run dialog. */
  onboardingRequired: boolean;
  /** `bootstrap()` has settled, successfully or not. */
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  error: string | null;

  /**
   * Reads the persisted mode once. A failed read falls back to creator with
   * onboarding disabled so an unreachable dialog never traps the app.
   */
  bootstrap(): Promise<void>;
  /** Persists a mode change. Resolves false when it failed or another save is in flight. */
  setMode(mode: SoftwareWorkMode): Promise<boolean>;
}

const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;

/** Strips Electron's `Error invoking remote method '…': Error: ` wrapper. */
function stripError(err: unknown): string {
  let message = errorMessage(err).trim();
  while (REMOTE_ERROR_PREFIX.test(message)) message = message.replace(REMOTE_ERROR_PREFIX, '').trim();
  return message || '未知错误';
}

function modeFields(state: SoftwareModeState): Pick<SoftwareModeStoreState, 'mode' | 'onboardingRequired'> {
  return { mode: state.mode, onboardingRequired: state.onboardingRequired };
}

export const useSoftwareModeStore = create<SoftwareModeStoreState>()((set, get) => ({
  mode: 'creator',
  onboardingRequired: false,
  loaded: false,
  loading: false,
  saving: false,
  error: null,

  async bootstrap() {
    if (get().loaded || get().loading) return;
    set({ loading: true });
    try {
      const state = await api.home.getSoftwareMode();
      set({ ...modeFields(state), loaded: true, loading: false, error: null });
    } catch (err) {
      const detail = stripError(err);
      set({ mode: 'creator', onboardingRequired: false, loaded: true, loading: false, error: detail });
      notify('error', '读取软件工作模式失败', detail);
    }
  },

  async setMode(mode) {
    if (get().saving) return false;
    set({ saving: true });
    try {
      const state = await api.home.setSoftwareMode(mode);
      set({ ...modeFields(state), saving: false, error: null });
      return true;
    } catch (err) {
      const detail = stripError(err);
      set({ saving: false, error: detail });
      notify('error', '切换工作模式失败', detail);
      return false;
    }
  },
}));
