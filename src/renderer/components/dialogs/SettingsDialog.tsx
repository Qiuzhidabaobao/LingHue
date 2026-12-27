import { formatBytes, formatTime } from '@shared/format';
import { useEffect, useMemo, useState } from 'react';
import type { LogFileInfo, LogReadResult, VanillaSourcePreference } from '@shared/types';
import {
  APP_DISPLAY_NAME,
  QQ_GROUP,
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
} from '../../theme';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useUpdateStore } from '../../store/updateStore';
import { UI_PREF_KEYS, readUiPref, writeUiPref } from '../../utils/uiPrefs';
import { useLayoutStore } from '../../store/layoutStore';
import { ShortcutsSettings } from '../../shortcuts/ShortcutsSettings';
import { SoftwareModeSwitch } from '../softwareMode/SoftwareModeSwitch';
import { useSoftwareModeStore } from '../../store/softwareModeStore';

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
  const softwareMode = useSoftwareModeStore((s) => s.mode);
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
      notify('error', '请重新选择数据文件夹');
      return;
    }
    const confirmed = window.confirm(
      `迁移软件数据到以下位置？\n${destination}\n\n项目文件保留在原处。迁移完成后将自动重启。`,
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
          `迁移失败，${result.failed.length} 项未能复制`,
          `${preview}${suffix}\n数据位置未变。请关闭占用文件的程序后重试。`,
        );
        return;
      }
      notify(
        'success',
        '数据已迁移，正在重启…',
        result.dataDir,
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
            软件工作模式
          </div>
          <div className="lh-row">
            <div className="lh-hint" style={{ flex: 1 }}>
              创作者模式：完整项目编辑；玩家模式：导入材质包、图鉴混搭与导出。切换后会记住选择。
            </div>
            <SoftwareModeSwitch />
          </div>

          <div className="lh-section-title" style={{ padding: 0 }}>
            版本数据
          </div>
          <div className="lh-hint">
            Java 版 {versions?.java.length ?? 0} · 基岩版 {versions?.bedrock.length ?? 0}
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
              {busy ? '更新中…' : '在线更新'}
            </button>
          </div>

          <div className="lh-section-title" style={{ padding: 0 }}>
            原版资源来源
          </div>
          <div className="lh-row">
            <select
              className="lh-select"
              value={vanillaSource}
              onChange={(event) => void changeVanillaSource(event.target.value as VanillaSourcePreference)}
              title="原版资源来源"
            >
              <option value="auto">自动（本机优先）</option>
              <option value="local">仅本机游戏文件</option>
              <option value="online">仅官方在线资源</option>
            </select>
          </div>

          <div className="lh-section-title" style={{ padding: 0 }}>
            软件数据位置
          </div>
          <div className="lh-row">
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
            <button className="lh-btn ghost" title="请选择安装目录以外的文件夹" disabled={movingData} onClick={() => void chooseDataDirectory()}>
              {movingData ? '迁移中…' : '更改位置…'}
            </button>
            {appInfo?.customDataDir && (
              <button
                className="lh-btn ghost"
                title={appInfo.defaultUserDataPath}
                disabled={movingData}
                onClick={() => void moveDataDirectory(null)}
              >
                恢复默认位置
              </button>
            )}
          </div>

          {softwareMode !== 'player' && (
            <>
              <div className="lh-section-title" style={{ padding: 0 }}>
                当前项目
              </div>
              <div className="lh-row">
                <button
                  className="lh-btn ghost sm"
                  disabled={!info}
                  title={info ? undefined : '请先打开项目'}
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
  const toolbarMode = useUiStore((s) => s.toolbarMode);
  const setToolbarMode = useUiStore((s) => s.setToolbarMode);
  const resetLayout = useLayoutStore((s) => s.resetLayout);
  return (
    <>
      <div className="lh-section-title" style={{ padding: 0 }}>
        主题色
      </div>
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
      <div className="lh-chip-row">
        <span
          className={`lh-chip ${toolbarMode === 'folded' ? 'active' : ''}`}
          onClick={() => setToolbarMode('folded')}
          title="折叠同类工具，右键展开"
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
  const downloaded = useUpdateStore((s) => s.downloaded);
  const error = useUpdateStore((s) => s.error);
  const setAutoCheck = useUpdateStore((s) => s.setAutoCheck);
  const resetSkip = useUpdateStore((s) => s.resetSkip);
  const openDialog = useUpdateStore((s) => s.openDialog);
  const openRelease = useUpdateStore((s) => s.openRelease);

  return (
    <>
      <label className="lh-check-row">
        <input
          type="checkbox"
          checked={preferences.autoCheck}
          onChange={(e) => void setAutoCheck(e.target.checked)}
        />
        启动时自动检查并下载更新
      </label>

      <div className="lh-dialog-note">
        <div className="lh-update-versions">
          <span className="current">当前 v{appVersion}</span>
          {info?.available ? (
            <>
              <span className="lh-update-arrow">→</span>
              <span className="latest">v{info.latestVersion}</span>
              {info.asset && info.asset.size > 0 && <span className="lh-hint">{formatBytes(info.asset.size)}</span>}
            </>
          ) : (
            <span className="lh-hint">{checking ? '检查中…' : error ? '检查失败' : info ? '已是最新版本' : '尚未检查'}</span>
          )}
        </div>
        {lastCheckedAt && <div className="lh-hint">上次检查 {formatTime(lastCheckedAt)}</div>}
      </div>

      <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="lh-btn primary" disabled={checking} onClick={() => void check(true)}>
          {checking ? '检查中…' : '立即检查'}
        </button>
        {info?.available && (
          <button className="lh-btn ghost" onClick={() => openDialog()}>
            {downloaded ? '重启选项' : downloading ? '查看下载进度' : '查看更新'}
          </button>
        )}
        <button className="lh-btn ghost" onClick={() => void openRelease()}>
          查看发布页
        </button>
        {preferences.skippedVersion && (
          <button className="lh-btn ghost" onClick={() => void resetSkip()}>
            恢复 v{preferences.skippedVersion} 的提醒
          </button>
        )}
      </div>

      {error && <div className="lh-inline-error">{error}</div>}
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
        <div className="lh-hint" style={{ flex: 1 }}>保留最近 14 天的日志</div>
        <button className="lh-btn ghost sm" title={appInfo?.logsPath} onClick={() => void api.logs.openDir()}>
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
          {files.length === 0 && <div className="lh-empty-note">暂无日志</div>}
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
              显示最近 1500 行，共 {content.totalLines} 行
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
              <span className="lh-hint">{content ? '没有匹配的日志' : '选择日志文件'}</span>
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
      <div className="lh-row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="lh-brand-mark" style={{ width: 42, height: 42, borderRadius: 10 }} />
        <div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{APP_DISPLAY_NAME}</div>
          <div className="lh-hint">{APP_NAME_EN}</div>
        </div>
        <div className="lh-toolbar-spacer" />
        <span className="lh-mono" style={{ fontSize: 16, color: 'var(--accent)' }}>v{version}</span>
        <button
          className="lh-btn ghost sm"
          disabled={!appInfo?.appVersion}
          onClick={() => {
            void navigator.clipboard.writeText(`${APP_NAME_EN} ${version}`)
              .then(() => notify('info', '版本号已复制'))
              .catch((err) => notify('error', '复制失败', errorMessage(err)));
          }}
        >
          复制版本号
        </button>
      </div>

      <div className="lh-row" style={{ flexWrap: 'wrap' }}>
        <button className="lh-btn ghost sm" onClick={() => void api.shell.openExternal(REPO_URL)}>
          代码仓库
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
                if (result.copied) notify('info', 'QQ 群号已复制', result.group);
              })
              .catch((err) => notify('error', '打开交流群失败', errorMessage(err)));
          }}
        >
          加入 QQ 群 · {QQ_GROUP}
        </button>
      </div>

      <details className="lh-about-details">
        <summary tabIndex={0}>诊断信息</summary>
        <table className="lh-table">
          <tbody>
            <tr>
              <td style={{ width: 120 }}>平台</td>
              <td className="mono">{appInfo?.platform ?? '—'}</td>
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
              <td>用户数据</td>
              <td className="mono" style={{ wordBreak: 'break-all' }}>{appInfo?.userDataPath ?? '—'}</td>
            </tr>
            {info && (
              <tr>
                <td>当前项目</td>
                <td style={{ overflowWrap: 'anywhere' }}>
                  <div className="lh-mono">{info.filePath}</div>
                  {info.packFormat != null && <>pack_format {info.packFormat} · </>}
                  {info.files.length} 个文件 · {info.snapshotCount} 个快照
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </details>
    </>
  );
}
