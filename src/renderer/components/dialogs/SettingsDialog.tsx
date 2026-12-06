import { useEffect, useMemo, useState } from 'react';
import type { LogFileInfo, LogReadResult, VanillaSourcePreference } from '@shared/types';
import {
  APP_DISPLAY_NAME,
  APP_LICENSE,
  APP_NAME_EN,
  CHANGELOG_URL,
  ISSUES_URL,
  REPO_URL,
} from '@shared/appMeta';
import { Modal } from '../ui/Modal';
import { ColorPicker } from '../ui/ColorPicker';
import {
  ACCENT_PRESETS,
  BACKGROUND_PRESETS,
  DEFAULT_ACCENT,
  DEFAULT_BACKGROUND,
  isLightColor,
} from '../../theme';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useUpdateStore } from '../../store/updateStore';
import { UI_PREF_KEYS, readUiPref, writeUiPref } from '../../utils/uiPrefs';
import { useLayoutStore } from '../../store/layoutStore';
import { ShortcutsSettings } from '../../shortcuts/ShortcutsSettings';

type Tab = 'general' | 'appearance' | 'shortcuts' | 'updates' | 'logs' | 'about';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'general', label: '常规' },
  { id: 'appearance', label: '外观' },
  { id: 'shortcuts', label: '快捷键' },
  { id: 'updates', label: '更新' },
  { id: 'logs', label: '日志' },
  { id: 'about', label: '关于' },
];

const TAB_IDS = TABS.map((item) => item.id);

/** Compares Windows paths case/separator-insensitively. */
function isSamePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return normalize(a) === normalize(b);
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

/** Global (software-level) settings. Project settings live in ProjectSettingsDialog. */
export function SettingsDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const appInfo = useProjectStore((s) => s.appInfo);
  const versions = useProjectStore((s) => s.versions);
  const updateVersions = useProjectStore((s) => s.updateVersions);
  const accent = useUiStore((s) => s.accent);
  const setAccent = useUiStore((s) => s.setAccent);
  const background = useUiStore((s) => s.background);
  const setBackground = useUiStore((s) => s.setBackground);
  const notify = useUiStore((s) => s.notify);
  const [tab, setTab] = useState<Tab>(() => readUiPref(UI_PREF_KEYS.settingsTab, TAB_IDS, 'general'));
  const [busy, setBusy] = useState(false);
  const [movingData, setMovingData] = useState(false);
  const [vanillaSource, setVanillaSource] = useState<VanillaSourcePreference>('auto');

  useEffect(() => {
    let active = true;
    void api.home
      .get()
      .then((state) => {
        if (active) setVanillaSource(state.preferences.vanillaSource ?? 'auto');
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const changeVanillaSource = async (value: VanillaSourcePreference): Promise<void> => {
    setVanillaSource(value);
    try {
      await api.home.setPreferences({ vanillaSource: value });
      notify('success', '原版资源来源已保存', value === 'auto' ? '本机优先，缺失时使用官方模板' : value === 'local' ? '仅使用本机游戏文件' : '仅使用官方在线模板');
    } catch (error) {
      notify('error', '保存原版资源来源失败', errorMessage(error));
    }
  };

  const changeTab = (next: Tab): void => {
    writeUiPref(UI_PREF_KEYS.settingsTab, next);
    setTab(next);
  };

  const moveDataDirectory = async (target: string | null): Promise<void> => {
    const destination = target?.trim() || appInfo?.defaultUserDataPath || '';
    if (!destination) {
      notify('error', '无法确定目标数据目录', '请重新选择文件夹后重试');
      return;
    }
    const confirmed = window.confirm(
      `将软件数据迁移到：\n${destination}\n\n` +
        '最近的编辑队列、日志、版本数据与 Minecraft 缓存会复制到新位置；完成后软件会自动重启。\n' +
        '项目文件本身不在数据目录中，不会移动。',
    );
    if (!confirmed) return;
    setMovingData(true);
    try {
      // Persist any pending project UI state before the process restarts.
      await useProjectStore.getState().flushUiState();
      const result = await api.app.setDataDir(target?.trim() || null);
      if (isSamePath(result.dataDir, appInfo?.userDataPath)) {
        setMovingData(false);
        notify('info', '数据位置未变化', result.dataDir);
        return;
      }
      if (result.failed.length > 0) {
        // Locked files: the main process kept the old location active, so the
        // user can close the locking program and simply retry.
        setMovingData(false);
        const preview = result.failed.slice(0, 8).join('、');
        const suffix = result.failed.length > 8 ? ` 等 ${result.failed.length} 项` : '';
        notify(
          'warning',
          `数据未迁移：${result.failed.length} 项未能复制`,
          `${preview}${suffix}\n文件可能被占用，数据位置仍保持原样。关闭占用程序后可再次迁移。`,
        );
        return;
      }
      notify(
        'success',
        '数据位置已更新，正在重启软件…',
        `${result.dataDir}（已复制 ${result.copied.length} 项）`,
      );
      // The main process relaunches shortly; keep the buttons disabled meanwhile.
    } catch (err) {
      notify('error', '更改数据位置失败', errorMessage(err));
      setMovingData(false);
    }
  };

  const chooseDataDirectory = async (): Promise<void> => {
    try {
      const directory = await api.dialog.chooseDirectory('选择新的软件数据文件夹');
      if (directory) await moveDataDirectory(directory);
    } catch (err) {
      notify('error', '选择数据位置失败', errorMessage(err));
    }
  };

  return (
    <Modal
      title="设置"
      width={860}
      onClose={onClose}
      footer={
        <button className="lh-btn primary" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="lh-tabs" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 6 }}>
        {TABS.map((item) => (
          <button
            key={item.id}
            className={`lh-tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => changeTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <>
          <div className="lh-section-title" style={{ padding: 0 }}>
            版本数据
          </div>
          <div className="lh-hint">
            当前 {versions?.java.length ?? 0} 个 Java 版本、{versions?.bedrock.length ?? 0} 个基岩版本；数据源：
            {versions?.source ?? '内置表'}
          </div>
          <div className="lh-row">
            <button
              className="lh-btn ghost"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await updateVersions(true);
                setBusy(false);
              }}
            >
              {busy ? '更新中…' : '在线更新版本数据'}
            </button>
            <span className="lh-hint">失败时静默回退内置表</span>
          </div>

          <div className="lh-section-title" style={{ padding: 0 }}>
            原版资源来源
          </div>
          <div className="lh-hint">
            用于 Java 版原版参考包与基岩版原版索引：本机已安装游戏时优先读取本机客户端；本机没有时再使用 Mojang 官方模板。
          </div>
          <div className="lh-row">
            <select
              className="lh-select"
              value={vanillaSource}
              onChange={(event) => void changeVanillaSource(event.target.value as VanillaSourcePreference)}
              title="原版资源来源"
            >
              <option value="auto">自动：本机优先，缺失时官方模板</option>
              <option value="local">仅本机游戏文件</option>
              <option value="online">仅官方在线模板</option>
            </select>
            <span className="lh-hint">
              Java 在线回退 Mojang 官方客户端；基岩版在线回退 Mojang GitHub 模板。
            </span>
          </div>

          <div className="lh-section-title" style={{ padding: 0 }}>
            软件数据位置
          </div>
          <div className="lh-hint">
            最近项目、绘制队列标记、日志、版本数据与 Minecraft 客户端缓存保存在这里；项目文件本身不在此目录。
          </div>
          <div className="lh-row">
            <span className="lh-hint">当前位置</span>
            <input
              className="lh-grow lh-mono"
              readOnly
              value={appInfo?.userDataPath ?? '—'}
              title={appInfo?.userDataPath ?? ''}
            />
            <button
              type="button"
              className="lh-btn ghost sm"
              disabled={!appInfo?.userDataPath}
              onClick={() => {
                if (appInfo?.userDataPath) void api.shell.openPath(appInfo.userDataPath);
              }}
            >
              打开
            </button>
          </div>
          <div className="lh-row">
            <button className="lh-btn ghost" disabled={movingData} onClick={() => void chooseDataDirectory()}>
              {movingData ? '迁移中…' : '更改位置…'}
            </button>
            {appInfo?.customDataDir && (
              <button
                className="lh-btn ghost"
                disabled={movingData}
                onClick={() => void moveDataDirectory(null)}
              >
                恢复默认位置
              </button>
            )}
            <span className="lh-hint">
              默认位置：{appInfo?.defaultUserDataPath ?? '—'}
            </span>
          </div>
          <div className="lh-hint">
            迁移完成后软件会自动重启并使用新位置；若有文件被占用导致复制失败，会列出未复制的项目并保持原位置不变，可关闭占用程序后再次迁移。
          </div>

          <div className="lh-section-title" style={{ padding: 0 }}>
            项目设置
          </div>
          <div className="lh-hint">
            版本兼容、导出默认值与快照策略在「项目 → 项目设置」中，只对当前项目生效；本页只保留软件级设置。
          </div>
          <div className="lh-row">
            <button
              className="lh-btn ghost sm"
              disabled={!info}
              onClick={() => {
                onClose();
                useUiStore.getState().setDialog('projectSettings', true);
              }}
            >
              打开项目设置…
            </button>
          </div>
        </>
      )}

      {tab === 'appearance' && (
        <AppearanceSection
          accent={accent}
          setAccent={setAccent}
          background={background}
          setBackground={setBackground}
        />
      )}

      {tab === 'shortcuts' && <ShortcutsSettings />}

      {tab === 'updates' && <UpdateSection appVersion={appInfo?.appVersion ?? '—'} />}

      {tab === 'logs' && <LogsSection />}

      {tab === 'about' && <AboutSection appInfo={appInfo} info={info} notify={notify} />}
    </Modal>
  );
}

function AppearanceSection({
  accent,
  setAccent,
  background,
  setBackground,
}: {
  accent: string;
  setAccent(value: string): void;
  background: string;
  setBackground(value: string): void;
}): React.ReactElement {
  const light = isLightColor(background);
  const toolbarMode = useUiStore((s) => s.toolbarMode);
  const setToolbarMode = useUiStore((s) => s.setToolbarMode);
  const resetLayout = useLayoutStore((s) => s.resetLayout);
  return (
    <>
      <div className="lh-section-title" style={{ padding: 0 }}>
        软件色调
      </div>
      <div className="lh-hint">影响按钮、标题栏、强调文字等；目前所有页面都会跟随该颜色。</div>
      <div className="lh-chip-row">
        {ACCENT_PRESETS.map((preset) => (
          <span
            key={preset.value}
            className={`lh-chip ${accent.toLowerCase() === preset.value.toLowerCase() ? 'active' : ''}`}
            onClick={() => setAccent(preset.value)}
            title={preset.value}
          >
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 3,
                background: preset.value,
                marginRight: 5,
                verticalAlign: 'middle',
              }}
            />
            {preset.label}
          </span>
        ))}
        <span className="lh-chip" onClick={() => setAccent(DEFAULT_ACCENT)}>
          恢复默认
        </span>
      </div>
      <div style={{ marginTop: 10 }}>
        <ColorPicker value={accent} onChange={(hex) => setAccent(hex)} />
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        背景色
      </div>
      <div className="lh-hint">
        可自定义整个界面的背景；文字会自动切换为深色或浅色以保证可读性。当前为
        {light ? '浅色背景（深色文字）' : '深色背景（浅色文字）'}。
      </div>
      <div className="lh-chip-row">
        {BACKGROUND_PRESETS.map((preset) => (
          <span
            key={preset.value}
            className={`lh-chip ${background.toLowerCase() === preset.value.toLowerCase() ? 'active' : ''}`}
            onClick={() => setBackground(preset.value)}
            title={preset.value}
          >
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 3,
                background: preset.value,
                border: '1px solid rgba(127,127,127,0.5)',
                marginRight: 5,
                verticalAlign: 'middle',
              }}
            />
            {preset.label}
          </span>
        ))}
        <span className="lh-chip" onClick={() => setBackground(DEFAULT_BACKGROUND)}>
          恢复默认
        </span>
      </div>
      <div style={{ marginTop: 10 }}>
        <ColorPicker value={background} onChange={(hex) => setBackground(hex)} />
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        贴图工具条
      </div>
      <div className="lh-hint">
        「工具折叠」把矩形/圆形绘制、矩形/弧形选择、填充/渐变填充分别折叠为一个按钮，按钮显示当前模式，
        鼠标悬停 1 秒或点击后展开组内工具；「全部展开」始终显示所有工具按钮。
        工具条会根据当前工具数量与窗口高度自动选择单列或双列（双排）布局。
      </div>
      <div className="lh-chip-row">
        <span
          className={`lh-chip ${toolbarMode === 'folded' ? 'active' : ''}`}
          onClick={() => setToolbarMode('folded')}
          title="折叠同类工具，悬停 1 秒展开"
        >
          工具折叠
        </span>
        <span
          className={`lh-chip ${toolbarMode === 'expanded' ? 'active' : ''}`}
          onClick={() => setToolbarMode('expanded')}
          title="显示全部工具按钮"
        >
          全部展开
        </span>
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        界面分区
      </div>
      <div className="lh-hint">
        文件树与右侧栏之间的分界线可以拖动调整宽度：鼠标悬停 0.5 秒后显示拖动图标，拖动后的尺寸会长期保存；
        双击分界线或点击下方按钮恢复默认宽度。
      </div>
      <div className="lh-row">
        <button type="button" className="lh-btn ghost sm" onClick={() => resetLayout()}>
          恢复默认分区宽度
        </button>
      </div>
    </>
  );
}

function UpdateSection({ appVersion }: { appVersion: string }): React.ReactElement {
  const info = useUpdateStore((s) => s.info);
  const preferences = useUpdateStore((s) => s.preferences);
  const lastCheckedAt = useUpdateStore((s) => s.lastCheckedAt);
  const checking = useUpdateStore((s) => s.checking);
  const downloading = useUpdateStore((s) => s.downloading);
  const check = useUpdateStore((s) => s.check);
  const backgroundDownload = useUpdateStore((s) => s.backgroundDownload);
  const setAutoCheck = useUpdateStore((s) => s.setAutoCheck);
  const resetSkip = useUpdateStore((s) => s.resetSkip);
  const openDialog = useUpdateStore((s) => s.openDialog);
  const openRelease = useUpdateStore((s) => s.openRelease);

  return (
    <>
      <div className="lh-hint">
        软件启动时会自动向 GitHub Releases 查询是否有新版安装包；发现新版本时会弹窗提示，可立即更新或暂不更新。
        检查与下载都在主进程完成，失败会静默写进日志。
      </div>

      <label className="lh-check-row">
        <input
          type="checkbox"
          checked={preferences.autoCheck}
          onChange={(e) => void setAutoCheck(e.target.checked)}
        />
        启动时自动检查更新
      </label>

      <div className="lh-dialog-note">
        <div className="lh-update-versions">
          <span className="current">当前 v{appVersion}</span>
          <span className="lh-update-arrow">→</span>
          <span className="latest">{info ? `v${info.latestVersion}` : '尚未检查'}</span>
        </div>
        <div className="lh-hint" style={{ marginTop: 6 }}>
          {info?.available
            ? `发现新版本 v${info.latestVersion}${info.publishedAt ? ` · 发布于 ${formatTime(info.publishedAt)}` : ''}`
            : info
              ? '当前已是最新版本。'
              : '还没有检查结果。可以点击下方的「立即检查」。'}
          <br />
          上次检查：{formatTime(lastCheckedAt)}
          {preferences.skippedVersion ? ` · 已跳过 v${preferences.skippedVersion}` : ''}
        </div>
      </div>

      <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="lh-btn primary" disabled={checking} onClick={() => void check(true)}>
          {checking ? '检查中…' : '立即检查'}
        </button>
        {info?.available && (
          <button className="lh-btn ghost" onClick={() => openDialog()}>
            查看更新
          </button>
        )}
        {info?.available && info.asset && (
          <button
            className="lh-btn ghost"
            disabled={downloading}
            onClick={() => void backgroundDownload()}
            title="在后台下载安装包，不退出当前软件；下次启动会自动安装"
          >
            {downloading ? '后台下载中…' : '后台更新'}
          </button>
        )}
        <button className="lh-btn ghost" onClick={() => void openRelease()}>
          打开发布页面
        </button>
        {preferences.skippedVersion && (
          <button className="lh-btn ghost" onClick={() => void resetSkip()}>
            恢复 v{preferences.skippedVersion} 的提醒
          </button>
        )}
      </div>

      {info?.asset && (
        <div className="lh-hint">
          安装包资产：<code>{info.asset.name}</code>
          {info.asset.size > 0 ? ` · ${formatBytes(info.asset.size)}` : ''}
          {info.checksumAsset ? ' · 提供 SHA256SUMS 校验' : ''}
        </div>
      )}

      <div className="lh-section-title" style={{ padding: 0 }}>
        更新方式
      </div>
      <div className="lh-hint">
        启动时会先检查用户数据目录 <code>updates</code> 是否有新版本安装包：有则直接安装，没有才检查 GitHub。
        「立即更新」会下载、校验 SHA-256 后启动 NSIS 安装程序并退出当前版本；
        「后台更新」只下载安装包（默认保存到用户数据目录），不打断当前使用，下次启动自动安装。
      </div>
    </>
  );
}

function LogsSection(): React.ReactElement {
  const appInfo = useProjectStore((s) => s.appInfo);
  const notify = useUiStore((s) => s.notify);
  const [files, setFiles] = useState<LogFileInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState<LogReadResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const refreshList = async (quiet = false): Promise<void> => {
    try {
      const list = await api.logs.list();
      setFiles(list);
      setSelected((current) => {
        if (current && list.some((file) => file.name === current)) return current;
        return list[0]?.name ?? null;
      });
      if (!quiet) setError(null);
    } catch (err) {
      if (!quiet) setError(errorMessage(err));
    }
  };

  const loadFile = async (name: string, quiet = false): Promise<void> => {
    if (!quiet) setLoading(true);
    try {
      setContent(await api.logs.read(name, 1500));
      if (!quiet) setError(null);
    } catch (err) {
      if (!quiet) setError(errorMessage(err));
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => {
    void refreshList();
  }, []);

  useEffect(() => {
    if (selected) void loadFile(selected);
  }, [selected]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void refreshList(true);
      if (selected) void loadFile(selected, true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, selected]);

  const lines = useMemo(() => {
    const all = (content?.content ?? '').split('\n');
    return all.filter((line) => {
      if (issuesOnly && !/\[(ERR|WRN)\]/.test(line)) return false;
      if (query.trim() && !line.toLowerCase().includes(query.trim().toLowerCase())) return false;
      return true;
    });
  }, [content, issuesOnly, query]);

  const clearLogs = async (): Promise<void> => {
    const confirmed =
      typeof window.confirm === 'function' ? window.confirm('清空全部日志文件？该操作不可恢复。') : true;
    if (!confirmed) return;
    try {
      const result = await api.logs.clear();
      setContent(null);
      await refreshList();
      notify('success', '日志已清空', `删除 ${result.removed} 个文件`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div className="lh-hint" style={{ flex: 1, minWidth: 240, wordBreak: 'break-all' }}>
          日志目录：<code>{appInfo?.logsPath ?? '—'}</code>
          <br />
          主进程 / 渲染进程的 warn、error 与关键操作都会记录；按天分文件，保留 14 天。
        </div>
        <button className="lh-btn ghost sm" onClick={() => void api.logs.openDir()}>
          打开文件夹
        </button>
        <button className="lh-btn ghost sm" onClick={() => void refreshList()}>
          刷新
        </button>
        <button className="lh-btn danger sm" onClick={() => void clearLogs()}>
          清空日志
        </button>
      </div>

      <div className="lh-log-layout">
        <div className="lh-log-files">
          {files.length === 0 && <div className="lh-empty-note">还没有日志文件。</div>}
          {files.map((file) => (
            <button
              key={file.name}
              className={`lh-log-file${selected === file.name ? ' active' : ''}`}
              onClick={() => setSelected(file.name)}
            >
              <span className="lh-log-file-name">{file.name}</span>
              <span className="lh-log-file-meta">
                {formatBytes(file.size)} · {formatTime(file.modifiedAt)}
              </span>
            </button>
          ))}
        </div>

        <div className="lh-log-view">
          <div className="lh-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <label className="lh-check-row">
              <input type="checkbox" checked={issuesOnly} onChange={(e) => setIssuesOnly(e.target.checked)} />
              只看警告 / 错误
            </label>
            <label className="lh-check-row">
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
              自动刷新
            </label>
            <input
              className="lh-grow"
              style={{ height: 28, minWidth: 140 }}
              placeholder="搜索日志…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              className="lh-btn ghost sm"
              disabled={!content}
              onClick={() => {
                if (!content) return;
                void navigator.clipboard.writeText(lines.join('\n'));
                notify('info', '日志已复制', `${lines.length} 行`);
              }}
            >
              复制
            </button>
            <button className="lh-btn ghost sm" disabled={!selected || loading} onClick={() => selected && void loadFile(selected)}>
              {loading ? '读取中…' : '重新读取'}
            </button>
          </div>

          {error && <div className="lh-inline-error">{error}</div>}
          {content?.truncated && (
            <div className="lh-hint">
              仅显示最新 1500 行（文件共 {content.totalLines} 行）；完整内容请打开日志文件夹。
            </div>
          )}
          <div className="lh-log-content">
            {lines.length > 0 ? (
              lines.map((line, index) => (
                <div
                  key={index}
                  className={
                    /\[ERR\]/.test(line) ? 'lh-log-line-error' : /\[WRN\]/.test(line) ? 'lh-log-line-warn' : undefined
                  }
                >
                  {line || ' '}
                </div>
              ))
            ) : (
              <span className="lh-hint">{content ? '没有匹配的日志行。' : '选择左侧日志文件查看内容。'}</span>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function AboutSection({
  appInfo,
  info,
  notify,
}: {
  appInfo: ReturnType<typeof useProjectStore.getState>['appInfo'];
  info: ReturnType<typeof useProjectStore.getState>['info'];
  notify(kind: 'info' | 'success' | 'warning' | 'error', text: string, detail?: string): void;
}): React.ReactElement {
  const version = appInfo?.appVersion ?? '—';
  return (
    <>
      <div className="lh-row" style={{ gap: 12 }}>
        <div className="lh-brand-mark" style={{ width: 42, height: 42, borderRadius: 10 }} />
        <div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{APP_DISPLAY_NAME}</div>
          <div className="lh-hint" style={{ letterSpacing: 1.5 }}>
            {APP_NAME_EN} · {APP_LICENSE} · 开源不收费
          </div>
        </div>
        <div className="lh-toolbar-spacer" />
        <div style={{ textAlign: 'right' }}>
          <div className="lh-hint">当前版本</div>
          <div className="lh-mono" style={{ fontSize: 16, color: 'var(--accent)' }}>v{version}</div>
        </div>
      </div>

      <div className="lh-hint">
        软件版本采用四段式 <code>x.x.x.x</code>，当前值由 <code>package.json</code> 的{' '}
        <code>linghueVersion</code> 与 <code>src/shared/appVersion.ts</code> 提供；安装器仍使用三段式
        SemVer。每次发布的改动记录在仓库的 <code>CHANGELOG.md</code>。
        <br />
        交流群：<strong>1136436393</strong>（点击「加入交流群」；QQ 未运行时会自动复制群号）
      </div>

      <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="lh-btn ghost sm" onClick={() => void api.shell.openExternal(REPO_URL)}>
          打开代码库
        </button>
        <button className="lh-btn ghost sm" onClick={() => void api.shell.openExternal(CHANGELOG_URL)}>
          更新日志
        </button>
        <button className="lh-btn ghost sm" onClick={() => void api.shell.openExternal(ISSUES_URL)}>
          问题反馈
        </button>
        <button
          className="lh-btn ghost sm"
          onClick={() => {
            void api.app
              .joinQqGroup()
              .then((result) => {
                if (result.opened) {
                  notify('info', '已打开 QQ 加群页面', `交流群：${result.group}`);
                } else {
                  notify(
                    'info',
                    'QQ 群号已复制',
                    result.running
                      ? `QQ 已运行，但未能直接打开加群页；请在 QQ 中搜索 ${result.group}`
                      : `未检测到正在运行的 QQ，请打开 QQ 搜索 ${result.group} 添加交流群`,
                  );
                }
              })
              .catch((err) => notify('error', '打开交流群失败', errorMessage(err)));
          }}
        >
          加入交流群
        </button>
        <button
          className="lh-btn ghost sm"
          onClick={() => {
            void navigator.clipboard.writeText(`LingHue ${version}`);
            notify('info', '版本号已复制', `LingHue ${version}`);
          }}
        >
          复制版本号
        </button>
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        运行环境
      </div>
      <table className="lh-table">
        <tbody>
          <tr>
            <td style={{ width: 140 }}>LingHue</td>
            <td className="mono">{version}</td>
          </tr>
          <tr>
            <td>Electron</td>
            <td className="mono">{appInfo?.electron ?? '—'}</td>
          </tr>
          <tr>
            <td>Chromium</td>
            <td className="mono">{appInfo?.chromium ?? '—'}</td>
          </tr>
          <tr>
            <td>Node.js</td>
            <td className="mono">{appInfo?.node ?? '—'}</td>
          </tr>
          <tr>
            <td>平台</td>
            <td className="mono">{appInfo?.platform ?? '—'}</td>
          </tr>
          <tr>
            <td>用户数据</td>
            <td className="mono" style={{ wordBreak: 'break-all' }}>{appInfo?.userDataPath ?? '—'}</td>
          </tr>
        </tbody>
      </table>

      <div className="lh-section-title" style={{ padding: 0 }}>
        当前项目
      </div>
      <div className="lh-hint" style={{ wordBreak: 'break-all' }}>
        {info
          ? `${info.filePath}\npack_format ${info.packFormat} · ${info.files.length} 个文件 · ${info.snapshotCount} 个快照`
          : '未打开项目'}
      </div>
      <div className="lh-hint">
        本软件以 GPL-3.0 发布，可自由使用、修改、分发；不提供任何形式的收费版本。
      </div>
    </>
  );
}
