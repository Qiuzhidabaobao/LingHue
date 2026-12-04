import { useUiStore } from '../../store/uiStore';
import { ExportDialog } from './ExportDialog';
import { SnapshotDialog } from './SnapshotDialog';
import { SettingsDialog } from './SettingsDialog';
import { ShortcutsDialog } from './ShortcutsDialog';
import { NewProjectDialog } from './NewProjectDialog';
import { OpenProjectDialog } from './OpenProjectDialog';
import { ImportPackDialog } from './ImportPackDialog';
import { HotReloadDialog } from './HotReloadDialog';
import { UpdateDialog } from './UpdateDialog';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';

export function DialogHost(): React.ReactElement | null {
  const dialogs = useUiStore((s) => s.dialogs);
  const setDialog = useUiStore((s) => s.setDialog);

  return (
    <>
      {dialogs.export && <ExportDialog onClose={() => setDialog('export', false)} />}
      {dialogs.snapshot && <SnapshotDialog onClose={() => setDialog('snapshot', false)} />}
      {dialogs.settings && <SettingsDialog onClose={() => setDialog('settings', false)} />}
      {dialogs.projectSettings && <ProjectSettingsDialog onClose={() => setDialog('projectSettings', false)} />}
      {dialogs.shortcuts && <ShortcutsDialog onClose={() => setDialog('shortcuts', false)} />}
      {dialogs.newProject && <NewProjectDialog onClose={() => setDialog('newProject', false)} />}
      {dialogs.openProject && <OpenProjectDialog onClose={() => setDialog('openProject', false)} />}
      {dialogs.importPack && <ImportPackDialog onClose={() => setDialog('importPack', false)} />}
      {dialogs.hotReload && <HotReloadDialog onClose={() => setDialog('hotReload', false)} />}
      <UpdateDialog />
    </>
  );
}
