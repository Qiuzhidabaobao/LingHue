import { create } from 'zustand';
import type { ProjectEditorView } from '@shared/types';
import { applyAccent, applyTheme, readStoredAccent, readStoredBackground } from '../theme';
import { UI_PREF_KEYS, readUiPref, writeUiPref } from '../utils/uiPrefs';

/**
 * Legacy dockview panel ids. Kept so older callers (smoke script, model editor,
 * queue board…) keep compiling; `requestPanel` maps them onto workspace editors.
 */
export type PanelId = 'texture' | 'diff' | 'model' | 'preview' | 'queue';

/** Editors hosted by the workspace centre column. */
export type WorkspaceEditor = ProjectEditorView | 'brush';

/** Which side of the project tree is shown on the left. */
export const FILE_VIEWS = ['project', 'reference'] as const;
export type FileView = (typeof FILE_VIEWS)[number];

/** Texture-editor tools; the active one is restored across restarts. */
export const ACTIVE_TOOLS = [
  'pencil',
  'eraser',
  'fill',
  'gradient',
  'picker',
  'line',
  'rect',
  'ellipse',
  'selectRect',
  'selectEllipse',
  'selectLasso',
  'move',
  'rotate',
  'scale',
] as const;
export type ActiveTool = (typeof ACTIVE_TOOLS)[number];

/** Tool rail presentation; folded groups can be switched in Settings → 外观. */
export const TOOLBAR_MODES = ['folded', 'expanded'] as const;
export type ToolbarMode = (typeof TOOLBAR_MODES)[number];

/** Extra editors are opened on demand and rendered as closable trailing tabs. */
export const EXTRA_WORKSPACE_EDITORS: WorkspaceEditor[] = [
  'queue',
  'diff',
  'resource-tools',
  'atlas',
  'maintenance',
  'reference',
  'brush',
];

export function isExtraEditor(view: WorkspaceEditor): boolean {
  return EXTRA_WORKSPACE_EDITORS.includes(view);
}

const PANEL_TO_EDITOR: Record<PanelId, WorkspaceEditor> = {
  texture: 'texture',
  model: 'model',
  preview: 'preview',
  queue: 'queue',
  diff: 'diff',
};

export type NotificationKind = 'info' | 'success' | 'warning' | 'error';

export interface Notification {
  id: number;
  kind: NotificationKind;
  text: string;
  detail?: string;
}

export type DialogName =
  | 'export'
  | 'snapshot'
  | 'settings'
  | 'projectSettings'
  | 'newProject'
  | 'openProject'
  | 'importPack'
  | 'hotReload'
  | 'shortcuts';

export interface StatusInfo {
  file: string | null;
  size: string;
  zoom: string;
  coords: string;
  validation: string;
}

export interface TextureReturnView {
  projectPath: string;
  texturePath: string;
  modelPath: string;
  zoom: number;
  pan: { x: number; y: number };
  selection: import('../editors/texture/core/types').SelectionMask | null;
}

interface UiState {
  textureReturnView: TextureReturnView | null;
  setTextureReturnView(view: TextureReturnView | null): void;
  previewModelPreference: { projectPath: string; texturePath: string; id: string; atlasGroup?: string; focusEntity?: boolean } | null;
  setPreviewModelPreference(preference: UiState['previewModelPreference']): void;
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

  activeTool: ActiveTool;
  setActiveTool(tool: ActiveTool): void;

  /** Folded tool groups (default) or every tool expanded, persisted app-wide. */
  toolbarMode: ToolbarMode;
  setToolbarMode(mode: ToolbarMode): void;

  /** Workspace centre column: which editor is on screen. */
  activeEditor: WorkspaceEditor;
  setActiveEditor(view: WorkspaceEditor): void;
  /**
   * Model file to return to after drawing a texture opened from the model
   * sidebar. Clicking the 模型 tab while a texture is active navigates back.
   */
  modelReturnTarget: { projectPath: string; modelPath: string; texturePath: string } | null;
  setModelReturnTarget(target: UiState['modelReturnTarget']): void;
  /** On-demand editors (queue / diff) shown as extra tabs. */
  extraEditors: WorkspaceEditor[];
  /** Base editors switch directly; extra editors join `extraEditors` first. */
  openEditor(view: WorkspaceEditor): void;
  /** Closes an extra tab. Base editors are never removed. */
  closeEditor(view: WorkspaceEditor): void;

  /** Project tree source: project pack or imported vanilla pack. */
  fileView: FileView;
  setFileView(view: FileView): void;

  /** UI accent colour (persisted in localStorage; default = original emerald). */
  accent: string;
  setAccent(value: string): void;
  /** Custom app background colour; text contrast follows it automatically. */
  background: string;
  setBackground(value: string): void;
}

let notificationId = 1;
/** Last non-extra editor, restored when the active extra tab is closed. */
let lastBaseEditor: WorkspaceEditor = 'texture';

/**
 * Last non-extra editor. App-level extra tabs (the 画笔 area) must not be
 * persisted as a project's last editor, so the project store saves this value
 * instead when the brush area is on screen.
 */
export function currentBaseEditor(): Exclude<WorkspaceEditor, 'brush'> {
  return lastBaseEditor === 'brush' ? 'texture' : lastBaseEditor;
}

export const useUiStore = create<UiState>((set, get) => ({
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
    // Keep the legacy request slot for observers / automation, then route the
    // panel id onto the new workspace editor model.
    set({ panelRequest: { id, params } });
    if (params?.snapshotId) set({ diffSnapshotId: String(params.snapshotId) });
    get().openEditor(PANEL_TO_EDITOR[id] ?? 'texture');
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

  dialogs: {
    export: false,
    snapshot: false,
    settings: false,
    projectSettings: false,
    newProject: false,
    openProject: false,
    importPack: false,
    hotReload: false,
    shortcuts: false,
  },
  setDialog(name, open) {
    set((state) => ({ dialogs: { ...state.dialogs, [name]: open } }));
  },

  busy: null,
  setBusy(message) {
    set({ busy: message });
  },

  activeTool: readUiPref(UI_PREF_KEYS.activeTool, ACTIVE_TOOLS, 'pencil'),
  setActiveTool(tool) {
    writeUiPref(UI_PREF_KEYS.activeTool, tool);
    set({ activeTool: tool });
  },

  toolbarMode: readUiPref(UI_PREF_KEYS.toolbarMode, TOOLBAR_MODES, 'folded'),
  setToolbarMode(mode) {
    writeUiPref(UI_PREF_KEYS.toolbarMode, mode);
    set({ toolbarMode: mode });
  },

  activeEditor: 'texture',
  setActiveEditor(view) {
    if (!isExtraEditor(view)) lastBaseEditor = view;
    set({ activeEditor: view });
  },
  textureReturnView: null,
  setTextureReturnView: (textureReturnView) => set({ textureReturnView }),
  previewModelPreference: null,
  setPreviewModelPreference: (previewModelPreference) => set({ previewModelPreference }),
  modelReturnTarget: null,
  setModelReturnTarget(modelReturnTarget) {
    set({ modelReturnTarget });
  },
  extraEditors: [],
  openEditor(view) {
    if (!isExtraEditor(view)) {
      lastBaseEditor = view;
      set({ activeEditor: view });
      return;
    }
    set((state) => ({
      activeEditor: view,
      extraEditors: state.extraEditors.includes(view)
        ? state.extraEditors
        : [...state.extraEditors, view],
    }));
  },
  closeEditor(view) {
    set((state) => ({
      extraEditors: state.extraEditors.filter((item) => item !== view),
      activeEditor: state.activeEditor === view ? lastBaseEditor : state.activeEditor,
    }));
  },

  fileView: readUiPref(UI_PREF_KEYS.fileView, FILE_VIEWS, 'project'),
  setFileView(view) {
    writeUiPref(UI_PREF_KEYS.fileView, view);
    set({ fileView: view });
  },

  accent: readStoredAccent(),
  setAccent(value) {
    applyAccent(value);
    set({ accent: value });
  },

  background: readStoredBackground(),
  setBackground(value) {
    applyTheme(get().accent, value);
    set({ background: value });
  },
}));

export function notify(kind: NotificationKind, text: string, detail?: string): void {
  useUiStore.getState().notify(kind, text, detail);
}
