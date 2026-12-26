import { Fragment, useEffect, useRef, useState } from 'react';
import './headerMenus.css';

type MenuId = 'file' | 'project';

interface MenuEntry {
  key: string;
  label: string;
  shortcut?: string;
  run(): void;
}

type MenuRow = MenuEntry | { divider: true };

export interface HeaderMenu {
  id: MenuId;
  label: string;
  rows: MenuRow[];
}

export function HeaderMenus({ menus, onAtlas }: { menus: HeaderMenu[]; onAtlas?: () => void }) {
  const prefix = onAtlas ? 'lh-workspace' : 'lh-launch';
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const menuRoot = useRef<HTMLElement | null>(null);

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

  return (
    <>
      <div className={prefix + '-logo'} aria-hidden="true" />
      <div className={prefix + '-brand'}>
        <span className={prefix + '-brand-name'}>灵织绘梦-材质工坊</span>
        <span className={prefix + '-brand-sub'}>LingHue · Texture maker</span>
      </div>

      <nav className={prefix + '-menus'} ref={menuRoot} aria-label="主菜单">
        <span className={prefix + '-sep'} aria-hidden="true" />
        {menus.map((entry, index) => (
          <Fragment key={entry.id}>
            {index > 0 && <span className={prefix + '-sep'} aria-hidden="true" />}
            <div className={prefix + '-menu'}>
              <button
                type="button"
                className={prefix + '-menu-trigger'}
                aria-haspopup="menu"
                aria-expanded={openMenu === entry.id}
                onClick={() => setOpenMenu((current) => (current === entry.id ? null : entry.id))}
              >
                {entry.label}
              </button>
              {openMenu === entry.id && (
                <div className={prefix + '-dropdown'} role="menu" aria-label={entry.label}>
                  {entry.rows.map((row, rowIndex) =>
                    'divider' in row ? (
                      <div key={`divider-${rowIndex}`} className={prefix + '-menu-divider'} role="separator" />
                    ) : (
                      <button
                        key={row.key}
                        type="button"
                        role="menuitem"
                        className={prefix + '-menu-item'}
                        onClick={() => {
                          setOpenMenu(null);
                          row.run();
                        }}
                      >
                        <span>{row.label}</span>
                        {row.shortcut && <span className={prefix + '-shortcut'}>{row.shortcut}</span>}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          </Fragment>
        ))}
        {onAtlas ? (
          <button className="lh-workspace-menu-trigger" title="按名称、拼音或资源 ID 查找"
            onClick={() => { setOpenMenu(null); onAtlas(); }}>图鉴</button>
        ) : <span className="lh-launch-sep" aria-hidden="true" />}
      </nav>
    </>
  );
}
