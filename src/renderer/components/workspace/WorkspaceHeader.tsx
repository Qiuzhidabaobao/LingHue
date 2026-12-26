import { flushCurrentDocument, openValidatedExport, saveWorkspace } from '../../utils/workspaceSave';
import { useExportReturn } from '../dialogs/ExportReturn';
import { useMemo, useState } from 'react';
import { HeaderMenus, type HeaderMenu } from '../ui/HeaderMenus';
import type { Edition, ExportTarget } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { projectWorkMode } from '../../utils/workMode';

interface VersionOption {
  id: string;
  label: string;
}

/** Sorted versions for a dropdown, keeping the project's current value visible. */
function versionOptions(
  list: Array<{ id: string; label: string; order: number }> | undefined,
  current: string,
): VersionOption[] {
  const options = (list ?? [])
    .slice()
    .sort((a, b) => b.order - a.order)
    .map((entry) => ({ id: entry.id, label: entry.label }));
  if (current && !options.some((entry) => entry.id === current)) {
    options.unshift({ id: current, label: current });
  }
  return options;
}

/**
 * Workspace top bar (design mock 1): brand, 文件 / 项目 menus, project path +
 * work-mode badge, the Java/基岩 work-mode switch with the active mode's export
 * target, and the 热测试 / 导出 / 设置 actions. Visual language mirrors the
 * launch page header but the layout is slightly denser (workspace mock).
 */
export function WorkspaceHeader(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const scanning = useProjectStore((s) => s.scanning);
  const updateConfig = useProjectStore((s) => s.updateConfig);
  const setDialog = useUiStore((s) => s.setDialog);
  const openEditor = useUiStore((s) => s.openEditor);
  const notify = useUiStore((s) => s.notify);

  const resumeExport = useExportReturn(s=>!!s.pending && s.pending.project === info?.filePath);
  const workMode = projectWorkMode(info);
  const [switchingTo, setSwitchingTo] = useState<Edition | null>(null);

  const javaTarget =
    info?.config.settings.exportTargets.find((target) => target.edition === 'java')?.version ?? '1.21.4';
  const bedrockTarget =
    info?.config.settings.exportTargets.find((target) => target.edition === 'bedrock')?.version ?? '1.21.0';

  // The header only edits the active mode's version; the other edition's target
  // is preserved by `setTarget` so switching modes never loses a choice.
  const activeTarget = workMode === 'bedrock' ? bedrockTarget : javaTarget;
  const modeVersions = useMemo(
    () => versionOptions(workMode === 'bedrock' ? versions?.bedrock : versions?.java, activeTarget),
    [versions, workMode, activeTarget],
  );

  const displayPath = info ? info.filePath.replace(/\\/g, '/') : '';

  const saveAs = async (): Promise<void> => {
    const project = useProjectStore.getState();
    if (!project.info) return;
    try {
      const targetPath = await api.dialog.chooseDirectory('另存为新的材质包文件夹（父目录）');
      if (!targetPath || !(await flushCurrentDocument())) return;
      await project.saveAs(`${targetPath.replace(/[\\/]+$/, '')}/${project.info.config.name}-副本`);
    } catch (err) {
      notify('error', '另存为失败', errorMessage(err));
    }
  };

  const setTarget = async (edition: 'java' | 'bedrock', version: string): Promise<void> => {
    const project = useProjectStore.getState();
    if (!project.info) return;
    try {
      const others = project.info.config.settings.exportTargets.filter((target) => target.edition !== edition);
      const exportTargets: ExportTarget[] = [...others, { edition, version }];
      await updateConfig({ settings: { ...project.info.config.settings, exportTargets } });
    } catch (err) {
      notify('error', '切换导出目标失败', errorMessage(err));
    }
  };

  /**
   * The main process closes the current project and opens the Java/Bedrock
   * mirror, then returns the new session; the store applies it without calling
   * `openProject` again.
   */
  const switchMode = async (mode: Edition): Promise<void> => {
    const project = useProjectStore.getState();
    if (!project.info || mode === projectWorkMode(project.info)) return;
    if (switchingTo || project.scanning) return;
    setSwitchingTo(mode);
    try {
      await project.switchWorkMode(mode);
    } finally {
      setSwitchingTo(null);
    }
  };

  const menus: HeaderMenu[] = [
    {
      id: 'file',
      label: '文件',
      rows: [
        { key: 'new', label: '新建项目…', shortcut: 'Ctrl+N', run: () => setDialog('newProject', true) },
        { key: 'open', label: '打开项目…', shortcut: 'Ctrl+O', run: () => setDialog('openProject', true) },
        { key: 'import', label: '导入材质包…', run: () => setDialog('importPack', true) },
        { divider: true },
        {
          key: 'save',
          label: '保存',
          shortcut: 'Ctrl+S',
          run: () => void saveWorkspace(),
        },
        { key: 'save-as', label: '另存为…', run: () => void saveAs() },
        {
          key: 'close',
          label: '关闭项目',
          run: () => void useProjectStore.getState().closeProject(),
        },
      ],
    },
    {
      id: 'project',
      label: '项目',
      rows: [
        {
          key: 'project-settings',
          label: '项目设置（资源包 / 导出）…',
          run: () => setDialog('projectSettings', true),
        },
        { divider: true },
        { key: 'snapshot', label: '快照…', shortcut: 'Ctrl+Shift+K', run: () => setDialog('snapshot', true) },
        { key: 'export', label: '导出…', shortcut: 'Ctrl+E', run: () => void openValidatedExport() },
        { divider: true },
        { key: 'diff', label: '历史版本', run: () => openEditor('diff') },
        { key: 'atlas', label: '游戏资源图鉴', run: () => openEditor('atlas') },
        { key: 'maintenance', label: '资源包维护（同步 / 升级 / 合并）', run: () => openEditor('maintenance') },
        { key: 'queue', label: '绘制队列', run: () => openEditor('queue') },
        { key: 'resource-tools', label: '资源工具', run: () => openEditor('resource-tools') },
        { divider: true },
        { key: 'settings', label: '设置…', run: () => setDialog('settings', true) },
      ],
    },
  ];

  return (
    <header className="lh-workspace-header">
      <HeaderMenus menus={menus} onAtlas={() => openEditor('atlas')} />

      <span className="lh-workspace-sep" aria-hidden="true" />
      <span className="lh-workspace-path" title={info?.filePath ?? ''}>
        {displayPath}
      </span>
      <span
        className={`lh-workspace-mode-badge is-${workMode}`}
        title={`当前为 ${workMode === 'bedrock' ? '基岩' : 'Java'} 版 · 切换时创建或打开项目副本`}
      >
        {workMode === 'bedrock' ? '基岩' : 'Java'}
      </span>

      <div className="lh-workspace-header-right">
        <div className="lh-workspace-mode-capsule">
          <div className="lh-workspace-mode-switch" role="group" aria-label="工作模式">
            {(['java', 'bedrock'] as const).map((mode) => {
              const active = workMode === mode;
              const loading = switchingTo === mode;
              const label = mode === 'bedrock' ? '基岩' : 'Java';
              return (
                <button
                  key={mode}
                  type="button"
                  className={`lh-workspace-mode-btn${active ? ' is-active' : ''}${
                    loading ? ' is-loading' : ''
                  }`}
                  aria-pressed={active}
                  aria-busy={loading}
                  disabled={!info || scanning || switchingTo !== null}
                  title={
                    active
                      ? `当前为 ${label} 工作模式`
                      : `创建或打开 ${label} 版项目副本`
                  }
                  onClick={() => void switchMode(mode)}
                >
                  {loading && <span className="lh-workspace-mode-spinner" aria-hidden="true" />}
                  {label}
                </button>
              );
            })}
          </div>

          <span className="lh-workspace-mode-divider" aria-hidden="true" />

          <select
            className="lh-workspace-select lh-workspace-mode-version"
            aria-label={`${workMode === 'bedrock' ? '基岩' : 'Java'} 版目标版本`}
            title={`${workMode === 'bedrock' ? '基岩' : 'Java'} 版目标版本（导出默认值）`}
            value={activeTarget}
            disabled={!info || scanning}
            onChange={(event) => void setTarget(workMode, event.target.value)}
          >
            {modeVersions.map((version) => (
              <option key={version.id} value={version.id}>
                {version.label}
              </option>
            ))}
          </select>
        </div>

        <div className="lh-workspace-actions" role="group" aria-label="热测试与导出">
          <button
            type="button"
            className="lh-workspace-hot"
            title={workMode === "bedrock" ? "跟踪内容日志" : "链接 resourcepacks，按 F3+T 热重载"}
            onClick={() => setDialog('hotReload', true)}
          >
            热测试
          </button>
          <button
            type="button"
            className="lh-workspace-export"
            title="导出材质包 (Ctrl+E)"
            onClick={() => void openValidatedExport()}
          >
            {resumeExport ? "返回校验" : "导出"}
          </button>
        </div>

        <button
          type="button"
          className="lh-workspace-gear"
          title="设置"
          aria-label="设置"
          onClick={() => setDialog('settings', true)}
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>
  );
}
