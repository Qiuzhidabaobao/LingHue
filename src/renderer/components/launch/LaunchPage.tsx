import { useCallback, useEffect, useState } from 'react';
import type { HomePreferences, HomeState, RecentProjectEntry, RecentView } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useUpdateStore } from '../../store/updateStore';
import { createSampleProject } from '../../utils/sampleProject';
import { LaunchHeader } from './LaunchHeader';
import { RecentProjects } from './RecentProjects';
import './launch.css';

/** Mirrors the main-process defaults so the page still renders if `home` IPC is unavailable. */
const DEFAULT_PREFERENCES: HomePreferences = {
  defaultJavaVersion: '1.21.4',
  defaultBedrockVersion: '1.21.0',
  recentView: 'table',
  vanillaSource: 'auto',
};

/**
 * Full-screen launch page shown while no project is open. It replaces the old
 * inline welcome screen and keeps its own data (recent projects + preferences)
 * so it never leaks styles or state into the workspace UI.
 */
export function LaunchPage(): React.ReactElement {
  const appInfo = useProjectStore((s) => s.appInfo);
  const notify = useUiStore((s) => s.notify);
  const setDialog = useUiStore((s) => s.setDialog);
  const updateInfo = useUpdateStore((s) => s.info);
  const updateStatus = useUpdateStore(s => s.downloaded ? '重启以更新到' : s.downloading ? '正在下载' : '发现新版本');
  const openUpdateDialog = useUpdateStore((s) => s.openDialog);
  const [home, setHome] = useState<HomeState | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const [openingPath, setOpeningPath] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const state = await api.home.get();
        if (!cancelled) setHome(state);
      } catch (err) {
        console.warn('[launch] 读取最近项目失败，使用空列表', err);
        if (!cancelled) setHome({ recents: [], preferences: DEFAULT_PREFERENCES });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (appInfo) {
      setAppVersion(appInfo.appVersion);
      return;
    }
    let cancelled = false;
    void api.app
      .info()
      .then((info) => {
        if (!cancelled) setAppVersion(info.appVersion);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [appInfo]);

  const preferences = home?.preferences ?? DEFAULT_PREFERENCES;
  const recents = home?.recents ?? [];

  const applyHome = useCallback((next: HomeState) => setHome(next), []);

  const changePreferences = useCallback(async (patch: Partial<HomePreferences>): Promise<void> => {
    setHome((current) => ({
      recents: current?.recents ?? [],
      preferences: { ...(current?.preferences ?? DEFAULT_PREFERENCES), ...patch },
    }));
    try {
      const next = await api.home.setPreferences(patch);
      setHome(next);
    } catch (err) {
      console.warn('[launch] 保存启动页偏好失败', err);
    }
  }, []);

  const changeView = useCallback(
    (view: RecentView): void => {
      if (view === preferences.recentView) return;
      void changePreferences({ recentView: view });
    },
    [changePreferences, preferences.recentView],
  );

  const openRecent = useCallback(
    async (entry: RecentProjectEntry): Promise<void> => {
      if (!entry.available) {
        notify('error', '项目路径不存在', entry.path);
        return;
      }
      setOpeningPath(entry.path);
      try {
        await useProjectStore.getState().openProject(entry.path);
      } catch (err) {
        notify('error', '打开项目失败', errorMessage(err));
      } finally {
        setOpeningPath(null);
      }
    },
    [notify],
  );

  const removeRecent = useCallback(
    async (path: string): Promise<void> => {
      try {
        applyHome(await api.home.removeRecent(path));
      } catch (err) {
        notify('error', '移除最近项目失败', errorMessage(err));
      }
    },
    [applyHome, notify],
  );

  const clearRecents = useCallback(async (): Promise<void> => {
    if (recents.length === 0) {
      notify('info', '最近项目已经是空的');
      return;
    }
    const confirmed =
      typeof window.confirm === 'function'
        ? window.confirm('清空最近项目列表？项目文件不会被删除。')
        : true;
    if (!confirmed) return;
    try {
      applyHome(await api.home.clearRecents());
      notify('success', '已清空最近项目列表');
    } catch (err) {
      notify('error', '清空最近项目失败', errorMessage(err));
    }
  }, [applyHome, notify, recents.length]);

  return (
    <div className="lh-launch">
      <LaunchHeader
        preferences={preferences}
        onPreferenceChange={(patch) => void changePreferences(patch)}
        onNewProject={() => setDialog('newProject', true)}
        onOpenProject={() => setDialog('openProject', true)}
        onImportPack={() => setDialog('importPack', true)}
        onOpenSettings={() => setDialog('settings', true)}
        onCreateSample={() => void createSampleProject()}
        onClearRecents={() => void clearRecents()}
      />

      <main className="lh-launch-main">
        <div className="lh-launch-content">
          <p className="lh-launch-greeting">Hello!!感谢你的使用 Ciallo! ~</p>
          <h1 className="lh-launch-headline">{recents.length?'继续创作':'开始你的第一个项目'}</h1>

          <div className="lh-launch-actions">
            <button type="button" className="lh-launch-btn" onClick={() => setDialog('newProject', true)}>
              新建项目
            </button>
            <button type="button" className="lh-launch-btn" onClick={() => setDialog('openProject', true)}>
              打开项目
            </button>
          </div>

          <p className="lh-hint">拖入材质包文件夹、ZIP 或 MCPACK 可创建项目副本。</p>

          <RecentProjects
            recents={recents}
            view={preferences.recentView}
            loading={home === null}
            openingPath={openingPath}
            onOpen={(entry) => void openRecent(entry)}
            onRemove={(path) => void removeRecent(path)}
            onViewChange={changeView}
          />
        </div>
      </main>

      <footer className="lh-launch-footer">
        {updateInfo?.available && (
          <button type="button" className="lh-launch-update-badge" onClick={openUpdateDialog}>
            {updateStatus} v{updateInfo.latestVersion} · 查看
          </button>
        )}
        {appVersion ? `LingHue·Texture maker ${appVersion}` : 'LingHue·Texture maker'}
      </footer>
    </div>
  );
}
