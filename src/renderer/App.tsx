import { flushCurrentDocument, openValidatedExport, saveWorkspace } from './utils/workspaceSave';
import { useEffect } from 'react';
import { LaunchPage } from './components/launch/LaunchPage';
import { Toasts } from './components/Toasts';
import { DialogHost } from './components/dialogs/DialogHost';
import { WorkspaceShell } from './components/workspace/WorkspaceShell';
import { ProjectScanOverlay } from './components/ProjectScanOverlay';
import { PackDrop } from './components/PackDrop';
import { api, errorMessage } from './api';
import { applyTheme } from './theme';
import { useProjectStore } from './store/projectStore';
import { useUiStore, type PanelId, type WorkspaceEditor } from './store/uiStore';
import { useUpdateStore } from './store/updateStore';
import { useTextureEditorStore } from './editors/texture/state/editorStore';
import { useModelSession } from './editors/model/session';
import { useAssetClipboardStore } from './store/clipboardStore';
import { useSoftwareModeStore } from './store/softwareModeStore';
import { usePlayerStore } from './store/playerStore';
import { SoftwareModeDialog } from './components/softwareMode/SoftwareModeDialog';
import { PlayerModeApp } from './components/player/PlayerModeApp';
import { getShortcutAction, matchesShortcut, useShortcutStore } from './shortcuts';

/** Text fields keep their native typing / undo / copy-paste behaviour. */
function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)) return true;
  return element.isContentEditable;
}

/** Creator-only commands stay off until the software mode is known and onboarding is done. */
function creatorCommandsEnabled(): boolean {
  const state = useSoftwareModeStore.getState();
  return state.loaded && !state.onboardingRequired && state.mode === 'creator';
}

export default function App(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const bootstrap = useProjectStore((s) => s.bootstrap);
  const modeLoaded = useSoftwareModeStore((s) => s.loaded);
  const softwareMode = useSoftwareModeStore((s) => s.mode);
  const onboardingRequired = useSoftwareModeStore((s) => s.onboardingRequired);
  const panelRequest = useUiStore((s) => s.panelRequest);
  const consumePanelRequest = useUiStore((s) => s.consumePanelRequest);
  const accent = useUiStore((s) => s.accent);
  const background = useUiStore((s) => s.background);

  useEffect(() => {
    applyTheme(accent, background);
  }, [accent, background]);

  useEffect(() => {
    void bootstrap();
    void useSoftwareModeStore.getState().bootstrap();
    void useUpdateStore.getState().bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const confirmDirtyDocument = (event: BeforeUnloadEvent) => {
      const model = useModelSession.getState();
      if (model.dirty || model.saving || document.querySelector('.lh-doc-badge.is-dirty, [data-ui-unsaved="true"], [data-ui-writing="true"]')) {
        event.preventDefault();
        event.returnValue = 'unsaved';
      }
    };
    window.addEventListener('beforeunload', confirmDirtyDocument);
    return () => window.removeEventListener('beforeunload', confirmDirtyDocument);
  }, []);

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
      if (event.type === 'menu' && creatorCommandsEnabled()) {
        void handleMenu(event.command, event.filePath);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    // Menu actions are deliberately handled only here (the native menu no
    // longer registers accelerators), so a custom binding takes effect
    // immediately and the old key stops working. Menu items stay clickable.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (!creatorCommandsEnabled()) return;
      const typing = isTypingTarget(event.target);
      const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
      const run = (id: string, command: string): boolean => {
        if (!matchesShortcut(event, id)) return false;
        const action = getShortcutAction(id);
        // Save/save-as keep working inside text fields, matching the old
        // native accelerators; plain-letter bindings never fire while typing.
        if (typing && !(action?.allowInInput && hasModifier)) return false;
        event.preventDefault();
        void handleMenu(command);
        return true;
      };
      if (run('project.saveAs', 'save-as')) return;
      if (run('project.save', 'save')) return;
      if (run('project.new', 'new-project')) return;
      if (run('project.open', 'open-project')) return;
      if (run('project.importPack', 'import-pack')) return;
      if (run('project.snapshot', 'snapshot')) return;
      if (run('project.hotReload', 'hot-reload')) return;
      if (run('project.export', 'export')) return;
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
      texture: useTextureEditorStore,
      model: useModelSession,
      clipboard: useAssetClipboardStore,
      shortcuts: useShortcutStore,
      softwareMode: useSoftwareModeStore,
      player: usePlayerStore,
    };
  }, []);

  const creatorActive = modeLoaded && softwareMode === 'creator' && !onboardingRequired;
  const showPrimary = modeLoaded && !onboardingRequired;

  return (
    <div className="lh-app">
      {showPrimary &&
        (softwareMode === 'player' ? (
          <PlayerModeApp />
        ) : info ? (
          <WorkspaceShell key={info.filePath} />
        ) : (
          <LaunchPage />
        ))}
      {creatorActive && <ProjectScanOverlay />}
      <PackDrop />
      <Toasts />
      {showPrimary && <DialogHost />}
      {modeLoaded && onboardingRequired && <SoftwareModeDialog />}
    </div>
  );
}

async function handleMenu(command: string, filePath?: string): Promise<void> {
  if (useSoftwareModeStore.getState().mode !== 'creator') return;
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
        if (store.info) await saveWorkspace();
        return;
      case 'save-as': {
        if (!store.info) return;
        const targetPath = await api.dialog.chooseDirectory('另存为新的材质包文件夹（父目录）');
        if (!targetPath || !(await flushCurrentDocument())) return;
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
        if (store.info) await openValidatedExport();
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
