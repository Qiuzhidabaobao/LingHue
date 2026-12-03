import { useEffect, useRef } from 'react';
import { DockviewReact, themeDark, type DockviewReadyEvent, type DockviewApi } from 'dockview-react';
import { Toolbar } from './components/Toolbar';
import { StatusBar } from './components/StatusBar';
import { ProjectTree } from './components/ProjectTree';
import { RightSidebar } from './components/RightSidebar';
import { WelcomeScreen } from './components/WelcomeScreen';
import { Toasts } from './components/Toasts';
import { DialogHost } from './components/dialogs/DialogHost';
import { TexturePanel } from './panels/TexturePanel';
import { DiffPanel } from './panels/DiffPanel';
import { ModelPanel } from './panels/ModelPanel';
import { PreviewPanel } from './panels/PreviewPanel';
import { QueuePanel } from './panels/QueuePanel';
import { api, errorMessage } from './api';
import { applyAccent } from './theme';
import { useProjectStore } from './store/projectStore';
import { useUiStore, type PanelId } from './store/uiStore';

const dockComponents = {
  texture: TexturePanel,
  diff: DiffPanel,
  model: ModelPanel,
  preview: PreviewPanel,
  queue: QueuePanel,
};

const PANEL_META: Record<PanelId, { title: string; component: string }> = {
  texture: { title: '贴图', component: 'texture' },
  diff: { title: '文件对比', component: 'diff' },
  model: { title: '模型', component: 'model' },
  preview: { title: '预览', component: 'preview' },
  queue: { title: '绘制队列', component: 'queue' },
};

export default function App(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const bootstrap = useProjectStore((s) => s.bootstrap);
  const panelRequest = useUiStore((s) => s.panelRequest);
  const consumePanelRequest = useUiStore((s) => s.consumePanelRequest);
  const accent = useUiStore((s) => s.accent);
  const dockApi = useRef<DockviewApi | null>(null);

  useEffect(() => {
    applyAccent(accent);
  }, [accent]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const openPanel = (id: PanelId, params?: Record<string, unknown>): void => {
    const dock = dockApi.current;
    if (!dock) return;
    const existing = dock.getPanel(id);
    if (existing) {
      existing.api.setActive();
      if (id === 'diff' && params?.snapshotId) {
        useUiStore.getState().setDiffSnapshotId(String(params.snapshotId));
      }
      return;
    }
    const reference = dock.getPanel('texture') ?? dock.panels[0];
    dock.addPanel({
      id,
      component: PANEL_META[id].component,
      title: PANEL_META[id].title,
      params,
      ...(reference
        ? { position: { referencePanel: reference.id, direction: 'within' as const } }
        : {}),
    });
  };

  const onReady = (event: DockviewReadyEvent): void => {
    dockApi.current = event.api;
    event.api.addPanel({ id: 'texture', component: 'texture', title: '贴图' });
    event.api.addPanel({
      id: 'preview',
      component: 'preview',
      title: '预览',
      position: { referencePanel: 'texture', direction: 'right' },
    });
  };

  useEffect(() => {
    if (!panelRequest) return;
    openPanel(panelRequest.id, panelRequest.params);
    consumePanelRequest();
  }, [panelRequest, consumePanelRequest]);

  useEffect(() => {
    if (!info && dockApi.current) {
      dockApi.current.clear();
    }
    if (info && dockApi.current) {
      if (!dockApi.current.getPanel('texture')) {
        dockApi.current.addPanel({ id: 'texture', component: 'texture', title: '贴图' });
        dockApi.current.addPanel({
          id: 'preview',
          component: 'preview',
          title: '预览',
          position: { referencePanel: 'texture', direction: 'right' },
        });
      }
    }
  }, [info]);

  // Main-process events: menu commands, autosave, project changes.
  useEffect(() => {
    const unsubscribe = api.events.subscribe((event) => {
      useProjectStore.getState().handleEvent(event);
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
      openPanel: (id: string, params?: Record<string, unknown>) => openPanel(id as PanelId, params),
      setDialog: (name: string, open: boolean) => useUiStore.getState().setDialog(name as never, open),
      setActivePath: (path: string) => useProjectStore.getState().setActivePath(path),
      store: useProjectStore,
    };
  }, []);

  return (
    <div className="lh-app">
      <Toolbar />
      <div className="lh-body">
        {info ? <ProjectTree /> : <div style={{ width: 0 }} />}
        <div className="lh-center">
          <DockviewReact
            components={dockComponents}
            onReady={onReady}
            theme={themeDark}
          />
          {!info && <WelcomeScreen />}
        </div>
        {info && <RightSidebar />}
      </div>
      <StatusBar />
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
        const targetPath = filePath ?? (await api.dialog.openProject());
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
      default:
        return;
    }
  } catch (err) {
    ui.notify('error', '操作失败', errorMessage(err));
  }
}
