import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { HomePreferences } from '@shared/types';
import { useProjectStore } from '../../store/projectStore';

type MenuId = 'file' | 'project';

interface MenuEntry {
  key: string;
  label: string;
  shortcut?: string;
  run(): void;
}

type MenuRow = MenuEntry | { divider: true };

export interface LaunchHeaderProps {
  preferences: HomePreferences;
  onPreferenceChange(patch: Partial<HomePreferences>): void;
  onNewProject(): void;
  onOpenProject(): void;
  onImportPack(): void;
  onOpenSettings(): void;
  onCreateSample(): void;
  onClearRecents(): void;
}

/** Sorted, de-duplicated version ids for a launch-page dropdown. */
function versionIds(list: Array<{ id: string; order: number }> | undefined, current: string): string[] {
  const ids = (list ?? []).slice().sort((a, b) => b.order - a.order).map((entry) => entry.id);
  if (!ids.includes(current)) ids.unshift(current);
  return ids;
}

/** Top bar of the launch page: brand, menus, target versions, export and settings. */
export function LaunchHeader({
  preferences,
  onPreferenceChange,
  onNewProject,
  onOpenProject,
  onImportPack,
  onOpenSettings,
  onCreateSample,
  onClearRecents,
}: LaunchHeaderProps): React.ReactElement {
  const versions = useProjectStore((s) => s.versions);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const menuRoot = useRef<HTMLElement | null>(null);

  const javaVersions = useMemo(
    () => versionIds(versions?.java, preferences.defaultJavaVersion),
    [versions, preferences.defaultJavaVersion],
  );
  const bedrockVersions = useMemo(
    () => versionIds(versions?.bedrock, preferences.defaultBedrockVersion),
    [versions, preferences.defaultBedrockVersion],
  );

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRoot.current?.contains(event.target as Node)) setOpenMenu(null);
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

  const menus: Array<{ id: MenuId; label: string; rows: MenuRow[] }> = [
    {
      id: 'file',
      label: '文件',
      rows: [
        { key: 'new', label: '新建项目…', shortcut: 'Ctrl+N', run: onNewProject },
        { key: 'open', label: '打开项目…', shortcut: 'Ctrl+O', run: onOpenProject },
        { key: 'import', label: '导入材质包…', run: onImportPack },
        { divider: true },
        { key: 'settings', label: '设置…', run: onOpenSettings },
      ],
    },
    {
      id: 'project',
      label: '项目',
      rows: [
        { key: 'sample', label: '创建示例项目', run: onCreateSample },
        { divider: true },
        { key: 'clear', label: '清空最近记录', run: onClearRecents },
        { divider: true },
        { key: 'settings', label: '设置…', run: onOpenSettings },
      ],
    },
  ];

  return (
    <header className="lh-launch-header">
      <div className="lh-launch-logo" aria-hidden="true" />
      <div className="lh-launch-brand">
        <span className="lh-launch-brand-name">灵织绘梦-材质工坊</span>
        <span className="lh-launch-brand-sub">LingHue · Texture maker</span>
      </div>

      <nav className="lh-launch-menus" ref={menuRoot} aria-label="主菜单">
        <span className="lh-launch-sep" aria-hidden="true" />
        {menus.map((entry, index) => (
          <Fragment key={entry.id}>
            {index > 0 && <span className="lh-launch-sep" aria-hidden="true" />}
            <div className="lh-launch-menu">
              <button
                type="button"
                className="lh-launch-menu-trigger"
                aria-haspopup="menu"
                aria-expanded={openMenu === entry.id}
                onClick={() => setOpenMenu((current) => (current === entry.id ? null : entry.id))}
              >
                {entry.label}
              </button>
              {openMenu === entry.id && (
                <div className="lh-launch-dropdown" role="menu" aria-label={entry.label}>
                  {entry.rows.map((row, rowIndex) =>
                    'divider' in row ? (
                      <div key={`divider-${rowIndex}`} className="lh-launch-menu-divider" role="separator" />
                    ) : (
                      <button
                        key={row.key}
                        type="button"
                        role="menuitem"
                        className="lh-launch-menu-item"
                        onClick={() => {
                          setOpenMenu(null);
                          row.run();
                        }}
                      >
                        <span>{row.label}</span>
                        {row.shortcut && <span className="lh-launch-shortcut">{row.shortcut}</span>}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          </Fragment>
        ))}
        <span className="lh-launch-sep" aria-hidden="true" />
      </nav>

      <div className="lh-launch-header-right">
        <div className="lh-launch-version-capsule">
          <span className="lh-launch-vlabel" id="lh-launch-java-label">
            java
          </span>
          <select
            className="lh-launch-select lh-launch-select-java"
            aria-labelledby="lh-launch-java-label"
            title="Java 版目标版本"
            value={preferences.defaultJavaVersion}
            onChange={(event) => onPreferenceChange({ defaultJavaVersion: event.target.value })}
          >
            {javaVersions.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>

          <span className="lh-launch-vlabel" id="lh-launch-bedrock-label">
            基岩
          </span>
          <select
            className="lh-launch-select lh-launch-select-bedrock"
            aria-labelledby="lh-launch-bedrock-label"
            title="基岩版目标版本"
            value={preferences.defaultBedrockVersion}
            onChange={(event) => onPreferenceChange({ defaultBedrockVersion: event.target.value })}
          >
            {bedrockVersions.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </div>

        <div className="lh-launch-header-actions" role="group" aria-label="热测试与导出">
          <button type="button" className="lh-launch-hot" disabled title="打开项目后可热测试">
            热测试
          </button>
          <button type="button" className="lh-launch-export" disabled title="打开项目后可导出">
            导出
          </button>
        </div>

        <button type="button" className="lh-launch-gear" title="设置" aria-label="设置" onClick={onOpenSettings}>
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
