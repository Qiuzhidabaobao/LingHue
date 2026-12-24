import { create } from 'zustand';
import type {
  AppEvent,
  UpdateDownloadProgress,
  UpdateDownloadResult,
  UpdateInfo,
  UpdatePreferences,
  UpdateState,
} from '@shared/types';
import { api, errorMessage } from '../api';
import { notify } from './uiStore';
import { useProjectStore } from './projectStore';
import { projectTransitionBlocker } from '../utils/projectTransition';

interface UpdateStoreState {
  info: UpdateInfo | null;
  preferences: UpdatePreferences;
  lastCheckedAt: string | null;
  checking: boolean;
  downloading: boolean;
  progress: UpdateDownloadProgress | null;
  downloaded: UpdateDownloadResult | null;
  error: string | null;
  /** The update modal is visible. */
  open: boolean;

  bootstrap(): Promise<void>;
  handleEvent(event: AppEvent): void;
  check(manual?: boolean): Promise<boolean>;
  setAutoCheck(value: boolean): Promise<void>;
  skip(): Promise<void>;
  resetSkip(): Promise<void>;
  openDialog(): void;
  closeDialog(): void;
  restarting: boolean;
  backgroundDownload(): Promise<void>;
  install(): Promise<void>;
  openRelease(): Promise<void>;
}

function applyState(state: UpdateState): Pick<UpdateStoreState, 'info' | 'preferences' | 'lastCheckedAt'> {
  return {
    info: state.info,
    preferences: state.preferences,
    lastCheckedAt: state.lastCheckedAt,
  };
}

/** App-level update state shared by the startup prompt and Settings → 更新. */
export const useUpdateStore = create<UpdateStoreState>((set, get) => ({
  info: null,
  preferences: { autoCheck: true, skippedVersion: null },
  lastCheckedAt: null,
  checking: false,
  restarting: false,
  downloading: false,
  progress: null,
  downloaded: null,
  error: null,
  open: false,

  async bootstrap() {
    try {
      const state = await api.update.state();
      set(applyState(state));
    } catch (err) {
      console.warn('[update] 读取更新状态失败', err);
    }
  },

  handleEvent(event) {
    switch (event.type) {
      case 'update:available':
        if (!get().downloaded) set({ info: event.info, error: null, downloading: !!(event.info.asset && event.info.checksumAsset) });
        break;
      case 'update:progress':
        set({ progress: event.progress, downloading: true });
        break;
      case 'update:downloaded':
        set({ downloaded: event.result, downloading: false, progress: null, open: true, error: null });
        break;
      case 'update:error':
        set({ error: event.message, downloading: false, progress: null });
        break;
      default:
        break;
    }
  },

  async check(manual = true) {
    if (get().downloaded || get().downloading) {
      if (manual) set({ open: true });
      return true;
    }
    if (get().checking) return false;
    set({ checking: true, error: null });
    try {
      const state = await api.update.check();
      set({ ...applyState(state), checking: false });
      if (state.info?.available) {
        // The background/startup check must honour "跳过此版本"; an explicit
        // manual check from Settings/menu may still reopen the prompt.
        if (!manual && state.info.latestVersion === state.preferences.skippedVersion) return false;
        if (state.info.asset && state.info.checksumAsset) {
          await get().backgroundDownload();
        } else if (manual) set({ open: true });
        return true;
      }
      if (manual) notify('success', '已是最新版本', `当前 v${state.info?.currentVersion ?? ''}`);
      return false;
    } catch (err) {
      set({ checking: false, error: errorMessage(err) });
      if (manual) notify('error', '检查更新失败', errorMessage(err));
      return false;
    }
  },

  async setAutoCheck(value) {
    try {
      const state = await api.update.setPreferences({ autoCheck: value });
      set({ ...applyState(state) });
    } catch (err) {
      notify('error', '保存更新设置失败', errorMessage(err));
    }
  },

  async skip() {
    const info = get().info;
    if (!info) return;
    try {
      const state = await api.update.skip(info.latestVersion);
      set({ ...applyState(state), open: false });
      notify('info', `已跳过 v${info.latestVersion}`);
    } catch (err) {
      notify('error', '保存跳过版本失败', errorMessage(err));
    }
  },

  async resetSkip() {
    try {
      const state = await api.update.resetSkip();
      set({ ...applyState(state) });
      notify('success', '已恢复更新提醒');
    } catch (err) {
      notify('error', '重置失败', errorMessage(err));
    }
  },

  openDialog() {
    set({ open: true });
  },

  closeDialog() {
    set({ open: false });
  },

  async backgroundDownload() {
    const info = get().info;
    if (!info) return;
    if (!info.asset) {
      notify('warning', '该版本没有 Windows 安装包');
      return;
    }
    if (get().downloading || get().downloaded) return;
    set({ downloading: true, error: null, progress: null, open: false });
    try {
      const result = await api.update.download(info);
      if (!get().downloaded) set({ downloading: false, downloaded: result, progress: null, open: true });
    } catch (err) {
      set({ downloading: false, progress: null, error: errorMessage(err) });
      notify('error', '后台下载更新失败', errorMessage(err));
    }
  },

  async install() {
    const downloaded = get().downloaded;
    if (!downloaded || get().restarting) return;
    const blocker = projectTransitionBlocker();
    if (blocker) {
      set({ error: blocker + '完成后可从「设置 → 更新」重启。' });
      return;
    }
    set({ restarting: true, error: null });
    try {
      await useProjectStore.getState().flushUiState();
      await api.update.install(downloaded.filePath);
    } catch (err) {
      set({ error: errorMessage(err), restarting: false });
      notify('error', '重启更新失败', errorMessage(err));
    }
  },

  async openRelease() {
    const info = get().info;
    try {
      await api.update.openRelease(info?.releaseUrl ?? '');
    } catch (err) {
      notify('error', '打开发布页面失败', errorMessage(err));
    }
  },
}));
