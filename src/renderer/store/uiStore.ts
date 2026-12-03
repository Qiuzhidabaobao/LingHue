import { create } from 'zustand';
import { applyAccent, readStoredAccent } from '../theme';

export type PanelId = 'texture' | 'diff' | 'model' | 'preview' | 'queue';

export type NotificationKind = 'info' | 'success' | 'warning' | 'error';

export interface Notification {
  id: number;
  kind: NotificationKind;
  text: string;
  detail?: string;
}

export type DialogName = 'export' | 'snapshot' | 'settings' | 'newProject' | 'importPack' | 'hotReload' | 'shortcuts';

export interface StatusInfo {
  file: string | null;
  size: string;
  zoom: string;
  coords: string;
  validation: string;
}

interface UiState {
  notifications: Notification[];
  notify(kind: NotificationKind, text: string, detail?: string): void;
  dismiss(id: number): void;

  panelRequest: { id: PanelId; params?: Record<string, unknown> } | null;
  requestPanel(id: PanelId, params?: Record<string, unknown>): void;
  consumePanelRequest(): void;

  /** Snapshot currently targeted by the diff view. */
  diffSnapshotId: string | null;
  setDiffSnapshotId(id: string | null): void;

  status: StatusInfo;
  setStatus(patch: Partial<StatusInfo>): void;

  dialogs: Record<DialogName, boolean>;
  setDialog(name: DialogName, open: boolean): void;

  busy: string | null;
  setBusy(message: string | null): void;

  activeTool: 'pencil' | 'eraser' | 'fill' | 'picker' | 'line' | 'rect' | 'move';
  setActiveTool(tool: UiState['activeTool']): void;

  /** UI accent colour (persisted in localStorage; default = original emerald). */
  accent: string;
  setAccent(value: string): void;
}

let notificationId = 1;

export const useUiStore = create<UiState>((set) => ({
  notifications: [],
  notify(kind, text, detail) {
    const item: Notification = { id: notificationId++, kind, text, detail };
    set((state) => ({ notifications: [...state.notifications.slice(-4), item] }));
    if (kind !== 'error') {
      setTimeout(() => {
        set((state) => ({ notifications: state.notifications.filter((n) => n.id !== item.id) }));
      }, 4200);
    }
  },
  dismiss(id) {
    set((state) => ({ notifications: state.notifications.filter((n) => n.id !== id) }));
  },

  panelRequest: null,
  requestPanel(id, params) {
    set({ panelRequest: { id, params } });
  },
  consumePanelRequest() {
    set({ panelRequest: null });
  },

  diffSnapshotId: null,
  setDiffSnapshotId(id) {
    set({ diffSnapshotId: id });
  },

  status: { file: null, size: '', zoom: '100%', coords: '—', validation: '就绪' },
  setStatus(patch) {
    set((state) => ({ status: { ...state.status, ...patch } }));
  },

  dialogs: { export: false, snapshot: false, settings: false, newProject: false, importPack: false, hotReload: false, shortcuts: false },
  setDialog(name, open) {
    set((state) => ({ dialogs: { ...state.dialogs, [name]: open } }));
  },

  busy: null,
  setBusy(message) {
    set({ busy: message });
  },

  activeTool: 'pencil',
  setActiveTool(tool) {
    set({ activeTool: tool });
  },

  accent: readStoredAccent(),
  setAccent(value) {
    applyAccent(value);
    set({ accent: value });
  },
}));

export function notify(kind: NotificationKind, text: string, detail?: string): void {
  useUiStore.getState().notify(kind, text, detail);
}
