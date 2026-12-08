// Whitelisted IPC channel names. Both main and preload import this map so a
// renderer can never reach an unlisted handler.

export const IPC = {
  appInfo: 'app:info',
  appOpenPath: 'app:open-path',
  appJoinQqGroup: 'app:join-qq-group',
  appSetDataDir: 'app:set-data-dir',

  dialogOpenProject: 'dialog:open-project',
  dialogChooseDirectory: 'dialog:choose-directory',
  dialogOpenImage: 'dialog:open-image',
  dialogOpenPack: 'dialog:open-pack',
  dialogOpenLegacy: 'dialog:open-legacy',
  dialogOpenAsset: 'dialog:open-asset',
  dialogSaveFile: 'dialog:save-file',
  brushExport: 'brush:export',
  brushImport: 'brush:import',

  projectCreate: 'project:create',
  projectOpen: 'project:open',
  projectImport: 'project:import',
  projectHotInstall: 'project:hot-install',
  projectClose: 'project:close',
  projectSave: 'project:save',
  projectSaveAs: 'project:save-as',
  projectInfo: 'project:info',
  projectSwitchWorkMode: 'project:switch-work-mode',
  projectListFiles: 'project:list-files',
  projectReadFile: 'project:read-file',
  projectWriteFile: 'project:write-file',
  projectImportFile: 'project:import-file',
  projectDeleteFile: 'project:delete-file',
  projectRenameFile: 'project:rename-file',
  projectResourceEdits: 'project:resource-edits',
  projectResourceRenamePreview: 'project:resource-rename-preview',
  projectResourceRename: 'project:resource-rename',
  projectUpdateConfig: 'project:update-config',
  projectUpdatePackMeta: 'project:update-packmeta',
  projectCreateFolder: 'project:create-folder',
  projectSetProgress: 'project:set-progress',
  projectSetProgressBulk: 'project:set-progress-bulk',

  snapshotCreate: 'snapshot:create',
  snapshotList: 'snapshot:list',
  snapshotDiff: 'snapshot:diff',
  snapshotRestoreAll: 'snapshot:restore-all',
  snapshotRestoreFile: 'snapshot:restore-file',
  snapshotReadFile: 'snapshot:read-file',
  snapshotDelete: 'snapshot:delete',
  snapshotExportReport: 'snapshot:export-report',

  exportValidate: 'export:validate',
  exportRun: 'export:run',
  exportBatchRun: 'export:batch-run',

  logsList: 'logs:list',
  logsRead: 'logs:read',
  logsClear: 'logs:clear',
  logsOpenDir: 'logs:open-dir',
  logsWrite: 'logs:write',

  updateState: 'update:state',
  updateCheck: 'update:check',
  updateSetPreferences: 'update:set-preferences',
  updateSkip: 'update:skip',
  updateResetSkip: 'update:reset-skip',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  updateOpenRelease: 'update:open-release',

  referenceImport: 'reference:import',
  referenceClear: 'reference:clear',
  referenceReadFile: 'reference:read-file',
  referenceListFiles: 'reference:list-files',
  referenceCopyToProject: 'reference:copy-to-project',

  versionsGet: 'versions:get',
  versionsUpdate: 'versions:update',

  homeGet: 'home:get',
  homeSetPreferences: 'home:set-preferences',
  homeRemoveRecent: 'home:remove-recent',
  homeClearRecents: 'home:clear-recents',

  shellOpenPath: 'shell:open-path',
  shellOpenExternal: 'shell:open-external',
  shellShowItem: 'shell:show-item',

  event: 'app:event',
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];
