import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ExportTarget } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

type MenuId = 'file' | 'project';

interface MenuEntry {
  key: string;
  label: string;
  shortcut?: string;
  run(): void;
}

type MenuRow = MenuEntry | { divider: true };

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
 * Workspace top bar (design mock 1): brand, 文件 / 项目 menus, project path and
 * the java / bedrock export-target capsule. Visual language mirrors the launch
 * page header but the layout is slightly denser (workspace mock).
 */
export function WorkspaceHeader(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const updateConfig = useProjectStore((s) => s.updateConfig);
  const setDialog = useUiStore((s) => s.setDialog);
  const openEditor = useUiStore((s) => s.openEditor);
  const notify = useUiStore((s) => s.notify);

  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const menuRootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRootRef.current?.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const javaTarget =
    info?.config.settings.exportTargets.find((target) => target.edition === 'java')?.version ?? '1.21.4';
  const bedrockTarget =
    info?.config.settings.exportTargets.find((target) => target.edition === 'bedrock')?.version ?? '1.21.0';

  const javaVersions = useMemo(() => versionOptions(versions?.java, javaTarget), [versions, javaTarget]);
  const bedrockVersions = useMemo(
    () => versionOptions(versions?.bedrock, bedrockTarget),
    [versions, bedrockTarget],
  );

  const displayPath = info ? info.filePath.replace(/\\/g, '/') : '';

  const saveAs = async (): Promise<void> => {
    const project = useProjectStore.getState();
    if (!project.info) return;
    try {
      const targetPath = await api.dialog.chooseDirectory('另存为新的材质包文件夹（父目录）');
      if (!targetPath) return;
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

  const menus: Array<{ id: MenuId; label: string; rows: MenuRow[] }> = [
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
          run: () => void useProjectStore.getState().save(),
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
          label: '项目设置（版本兼容 / 导出）…',
          run: () => setDialog('projectSettings', true),
        },
        { divider: true },
        { key: 'snapshot', label: '快照…', shortcut: 'Ctrl+Shift+K', run: () => setDialog('snapshot', true) },
        { key: 'export', label: '导出…', shortcut: 'Ctrl+E', run: () => setDialog('export', true) },
        { divider: true },
        { key: 'preview', label: '预览', run: () => openEditor('preview') },
        { key: 'diff', label: '文件对比', run: () => openEditor('diff') },
        { key: 'queue', label: '绘制队列', run: () => openEditor('queue') },
        { divider: true },
        { key: 'settings', label: '设置…', run: () => setDialog('settings', true) },
      ],
    },
  ];

  return (
    <header className="lh-workspace-header">
      <div className="lh-workspace-logo" aria-hidden="true" />
      <div className="lh-workspace-brand">
        <span className="lh-workspace-brand-name">灵织绘梦-材质工坊</span>
        <span className="lh-workspace-brand-sub">LingHue · Texture maker</span>
      </div>

      <nav className="lh-workspace-menus" ref={menuRootRef} aria-label="主菜单">
        <span className="lh-workspace-sep" aria-hidden="true" />
        {menus.map((entry, index) => (
          <Fragment key={entry.id}>
            {index > 0 && <span className="lh-workspace-sep" aria-hidden="true" />}
            <div className="lh-workspace-menu">
              <button
                type="button"
                className="lh-workspace-menu-trigger"
                aria-haspopup="menu"
                aria-expanded={openMenu === entry.id}
                onClick={() => setOpenMenu((current) => (current === entry.id ? null : entry.id))}
              >
                {entry.label}
              </button>
              {openMenu === entry.id && (
                <div className="lh-workspace-dropdown" role="menu" aria-label={entry.label}>
                  {entry.rows.map((row, rowIndex) =>
                    'divider' in row ? (
                      <div
                        key={`divider-${rowIndex}`}
                        className="lh-workspace-menu-divider"
                        role="separator"
                      />
                    ) : (
                      <button
                        key={row.key}
                        type="button"
                        role="menuitem"
                        className="lh-workspace-menu-item"
                        onClick={() => {
                          setOpenMenu(null);
                          row.run();
                        }}
                      >
                        <span>{row.label}</span>
                        {row.shortcut && <span className="lh-workspace-shortcut">{row.shortcut}</span>}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          </Fragment>
        ))}
      </nav>

      <span className="lh-workspace-sep" aria-hidden="true" />
      <span className="lh-workspace-path" title={info?.filePath ?? ''}>
        {displayPath}
      </span>

      <div className="lh-workspace-header-right">
        <div className="lh-workspace-version-capsule">
          <span className="lh-workspace-vlabel" id="lh-workspace-java-label">
            java
          </span>
          <select
            className="lh-workspace-select lh-workspace-select-java"
            aria-labelledby="lh-workspace-java-label"
            title="Java 版目标版本（导出默认值）"
            value={javaTarget}
            onChange={(event) => void setTarget('java', event.target.value)}
          >
            {javaVersions.map((version) => (
              <option key={version.id} value={version.id}>
                {version.label}
              </option>
            ))}
          </select>

          <span className="lh-workspace-vlabel" id="lh-workspace-bedrock-label">
            基岩
          </span>
          <select
            className="lh-workspace-select lh-workspace-select-bedrock"
            aria-labelledby="lh-workspace-bedrock-label"
            title="基岩版目标版本（导出默认值）"
            value={bedrockTarget}
            onChange={(event) => void setTarget('bedrock', event.target.value)}
          >
            {bedrockVersions.map((version) => (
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
            title="把项目链接到游戏的 resourcepacks，按 F3+T 热重载"
            onClick={() => setDialog('hotReload', true)}
          >
            热测试
          </button>
          <button
            type="button"
            className="lh-workspace-export"
            title="导出材质包 (Ctrl+E)"
            onClick={() => setDialog('export', true)}
          >
            导出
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
