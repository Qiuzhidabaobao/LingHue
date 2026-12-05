import { useEffect } from 'react';
import { LaunchPage } from './components/launch/LaunchPage';
import { Toasts } from './components/Toasts';
import { DialogHost } from './components/dialogs/DialogHost';
import { WorkspaceShell } from './components/workspace/WorkspaceShell';
import { ProjectScanOverlay } from './components/ProjectScanOverlay';
import { api, errorMessage } from './api';
import { applyTheme } from './theme';
import { useProjectStore } from './store/projectStore';
import { useUiStore, type PanelId, type WorkspaceEditor } from './store/uiStore';
import { useUpdateStore } from './store/updateStore';

export default function App(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const bootstrap = useProjectStore((s) => s.bootstrap);
  const panelRequest = useUiStore((s) => s.panelRequest);
  const consumePanelRequest = useUiStore((s) => s.consumePanelRequest);
  const accent = useUiStore((s) => s.accent);
  const background = useUiStore((s) => s.background);

  useEffect(() => {
    applyTheme(accent, background);
  }, [accent, background]);

  useEffect(() => {
    void bootstrap();
    void useUpdateStore.getState().bootstrap();
    // Fallback for a slow/blocked startup event: if the main-process check has
    // not reached us after a few seconds, run one silent check ourselves. The
    // store honours the "跳过此版本" preference for non-manual checks.
    const timer = window.setTimeout(() => {
      const update = useUpdateStore.getState();
      if (update.preferences.autoCheck && !update.info && !update.checking) void update.check(false);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [bootstrap]);

  // `requestPanel` already routes legacy dockview panel ids onto workspace
  // editors inside the store; here we only clear the pending request slot.
  useEffect(() => {
    if (!panelRequest) return;
    consumePanelRequest();
  }, [panelRequest, consumePanelRequest]);

  // Main-process events: menu commands, autosave, project changes, updates.
  useEffect(() => {
    const unsubscribe = api.events.subscribe((event) => {
      useProjectStore.getState().handleEvent(event);
      useUpdateStore.getState().handleEvent(event);
      if (event.type === 'menu') {
        void handleMenu(event.command, event.filePath);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const target = event.target as HTMLElement | null;
      const typing = target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      switch (event.key.toLowerCase()) {
        case 's':
          event.preventDefault();
          if (useProjectStore.getState().info) void useProjectStore.getState().save();
          break;
        case 'n':
          if (typing) return;
          event.preventDefault();
          void handleMenu('new-project');
          break;
        case 'o':
          if (typing) return;
          event.preventDefault();
          void handleMenu('open-project');
          break;
        case 'e':
          if (typing) return;
          event.preventDefault();
          if (useProjectStore.getState().info) useUiStore.getState().setDialog('export', true);
          break;
        case 'k':
          if (event.shiftKey) {
            event.preventDefault();
            if (useProjectStore.getState().info) useUiStore.getState().setDialog('snapshot', true);
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    // Automation hook used by the smoke screenshot script and manual QA.
    (window as unknown as Record<string, unknown>).__linghue = {
      openPanel: (id: string, params?: Record<string, unknown>) =>
        useUiStore.getState().requestPanel(id as PanelId, params),
      setActiveEditor: (id: string) => useUiStore.getState().openEditor(id as WorkspaceEditor),
      setDialog: (name: string, open: boolean) => useUiStore.getState().setDialog(name as never, open),
      setActivePath: (path: string, source?: 'project' | 'reference') =>
        useProjectStore.getState().setActivePath(path, source),
      store: useProjectStore,
      ui: useUiStore,
      update: useUpdateStore,
    };
  }, []);

  return (
    <div className="lh-app">
      {info ? <WorkspaceShell /> : <LaunchPage />}
      <ProjectScanOverlay />
      <Toasts />
      <DialogHost />
    </div>
  );
}

async function handleMenu(command: string, filePath?: string): Promise<void> {
  const store = useProjectStore.getState();
  const ui = useUiStore.getState();
  try {
    switch (command) {
      case 'new-project':
        ui.setDialog('newProject', true);
        return;
      case 'open-project': {
        if (filePath) {
          await store.openProject(filePath);
          return;
        }
        if (!store.info) {
          ui.setDialog('openProject', true);
          return;
        }
        const targetPath = await api.dialog.openProject();
        if (targetPath) await store.openProject(targetPath);
        return;
      }
      case 'import-pack':
        ui.setDialog('importPack', true);
        return;
      case 'hot-reload':
        if (store.info) ui.setDialog('hotReload', true);
        else ui.notify('warning', '请先打开项目');
        return;
      case 'save':
        if (store.info) await store.save();
        return;
      case 'save-as': {
        if (!store.info) return;
        const targetPath = await api.dialog.chooseDirectory('另存为新的材质包文件夹（父目录）');
        if (!targetPath) return;
        const name = `${store.info.config.name}-副本`;
        await store.saveAs(`${targetPath.replace(/[\\/]+$/, '')}/${name}`);
        return;
      }
      case 'close-project':
        if (store.info) await store.closeProject();
        return;
      case 'snapshot':
        if (store.info) ui.setDialog('snapshot', true);
        return;
      case 'export':
        if (store.info) ui.setDialog('export', true);
        else ui.notify('warning', '请先打开项目');
        return;
      case 'check-update':
        void useUpdateStore.getState().check(true);
        return;
      default:
        return;
    }
  } catch (err) {
    ui.notify('error', '操作失败', errorMessage(err));
  }
}
