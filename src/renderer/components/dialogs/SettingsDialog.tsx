import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../ui/Modal';
import { ColorPicker } from '../ui/ColorPicker';
import { ACCENT_PRESETS, DEFAULT_ACCENT } from '../../theme';
import { api } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import {
  createOverlayEntry,
  overlayFormatRange,
  withOverlays,
  withSupportedFormats,
  type OverlayEntry,
  type PackFormatRange,
} from '@shared/packmeta';
import {
  APP_DISPLAY_NAME,
  APP_LICENSE,
  APP_NAME_EN,
  CHANGELOG_URL,
  ISSUES_URL,
  REPO_URL,
} from '@shared/appMeta';

type Tab = 'general' | 'appearance' | 'compat' | 'about';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'general', label: '常规' },
  { id: 'appearance', label: '外观' },
  { id: 'compat', label: '版本兼容' },
  { id: 'about', label: '关于' },
];

export function SettingsDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const appInfo = useProjectStore((s) => s.appInfo);
  const versions = useProjectStore((s) => s.versions);
  const updateConfig = useProjectStore((s) => s.updateConfig);
  const updatePackMeta = useProjectStore((s) => s.updatePackMeta);
  const updateVersions = useProjectStore((s) => s.updateVersions);
  const accent = useUiStore((s) => s.accent);
  const setAccent = useUiStore((s) => s.setAccent);
  const notify = useUiStore((s) => s.notify);
  const [tab, setTab] = useState<Tab>('general');
  const [busy, setBusy] = useState(false);

  const settings = info?.config.settings;
  const update = async (patch: Partial<NonNullable<typeof settings>>): Promise<void> => {
    if (!info || !settings) return;
    await updateConfig({ settings: { ...settings, ...patch } });
  };

  const formatLabel = (format: number): string => {
    const matches = (versions?.java ?? []).filter((v) => v.packFormat === format);
    return matches.length > 0 ? `${matches[matches.length - 1]!.id}（${format}）` : `format ${format}`;
  };

  return (
    <Modal
      title="设置"
      width={720}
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
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <>
          <div className="lh-section-title" style={{ padding: 0 }}>
            写入与快照
          </div>
          <div className="lh-hint">
            项目文件实时写入磁盘（所以游戏内 F3+T 能立即生效），无需手动保存；`pack.mcmeta`
            在切换目标版本时自动同步。
          </div>
          <label className="lh-check-row">
            <input
              type="checkbox"
              checked={settings?.autoSnapshotBeforeExport ?? true}
              onChange={(e) => void update({ autoSnapshotBeforeExport: e.target.checked })}
            />
            导出前自动打快照
          </label>

          <div className="lh-section-title" style={{ padding: 0 }}>
            默认导出
          </div>
          <div className="lh-row">
            <label style={{ width: 130 }}>导出内容</label>
            <select
              className="lh-select"
              value={settings?.exportMode ?? 'incremental'}
              onChange={(e) => void update({ exportMode: e.target.value as 'incremental' | 'full' })}
            >
              <option value="incremental">增量：只导出标记过/改动过的文件</option>
              <option value="full">全量：导出项目内全部文件</option>
            </select>
          </div>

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
            项目
          </div>
          <div className="lh-hint" style={{ wordBreak: 'break-all' }}>
            项目文件夹（材质包根目录）：{info?.filePath ?? '—'}
            <br />
            <code>pack.mcmeta</code>：pack_format {info?.packFormat ?? '—'}
            {info?.supportedFormats
              ? ` · 支持范围 ${info.supportedFormats.min}–${info.supportedFormats.max}`
              : ' · 未启用多版本范围'}
            <br />
            内部数据：<code>.linghue/</code>（项目配置、快照、原版索引；游戏会忽略）
          </div>
          <div className="lh-row">
            <button
              className="lh-btn ghost sm"
              onClick={() => info && void api.shell.showItemInFolder(info.filePath)}
            >
              在资源管理器中显示
            </button>
            <button
              className="lh-btn ghost sm"
              onClick={() => {
                onClose();
                useUiStore.getState().setDialog('hotReload', true);
              }}
            >
              热测试设置…
            </button>
          </div>
        </>
      )}

      {tab === 'appearance' && (
        <AppearanceSection accent={accent} setAccent={setAccent} />
      )}

      {tab === 'compat' && (
        <CompatSection
          info={info}
          formatLabel={formatLabel}
          onApply={async (range, entries) => {
            if (!info) return;
            let meta = withSupportedFormats(info.packMeta, range);
            meta = withOverlays(meta, entries);
            await updatePackMeta(meta);
          }}
        />
      )}

      {tab === 'about' && (
        <AboutSection appInfo={appInfo} info={info} notify={notify} />
      )}
    </Modal>
  );
}

function AppearanceSection({
  accent,
  setAccent,
}: {
  accent: string;
  setAccent(value: string): void;
}): React.ReactElement {
  return (
    <>
      <div className="lh-section-title" style={{ padding: 0 }}>
        软件色调
      </div>
      <div className="lh-hint">默认是原来的翡翠绿；选择只影响界面强调色，不改项目内容。</div>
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
    </>
  );
}

function CompatSection({
  info,
  formatLabel,
  onApply,
}: {
  info: ReturnType<typeof useProjectStore.getState>['info'];
  formatLabel(format: number): string;
  onApply(range: PackFormatRange | null, entries: OverlayEntry[]): Promise<void>;
}): React.ReactElement {
  const [enabled, setEnabled] = useState(Boolean(info?.supportedFormats));
  const [minFormat, setMinFormat] = useState(info?.supportedFormats?.min ?? info?.packFormat ?? 46);
  const [maxFormat, setMaxFormat] = useState(info?.supportedFormats?.max ?? info?.packFormat ?? 46);
  const [entries, setEntries] = useState<OverlayEntry[]>(
    () => info?.packMeta?.overlays?.entries?.map((entry) => ({ ...entry })) ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [newDir, setNewDir] = useState('');
  const [newMin, setNewMin] = useState(info?.packFormat ?? 46);
  const [newMax, setNewMax] = useState(1024);

  // Reset when switching project.
  useEffect(() => {
    setEnabled(Boolean(info?.supportedFormats));
    setMinFormat(info?.supportedFormats?.min ?? info?.packFormat ?? 46);
    setMaxFormat(info?.supportedFormats?.max ?? info?.packFormat ?? 46);
    setEntries(info?.packMeta?.overlays?.entries?.map((entry) => ({ ...entry })) ?? []);
  }, [info?.filePath]);

  const overlayDirs = useMemo(() => {
    const set = new Set((info?.files ?? []).map((file) => file.path.split('/')[0]!));
    return [...set].sort();
  }, [info?.files]);

  // Version-looking top-level folders (e.g. `1.20.2`) that are not declared yet.
  const detectedDirs = useMemo(() => {
    const declared = new Set(entries.map((entry) => entry.directory));
    return overlayDirs.filter((dir) => /^\d+\.\d+(\.\d+)?$/.test(dir) && !declared.has(dir));
  }, [overlayDirs, entries]);

  const updateEntryRange = (index: number, min: number, max: number): void => {
    setEntries((current) =>
      current.map((entry, i) =>
        i === index ? { ...entry, formats: [min, max], min_format: min, max_format: max } : entry,
      ),
    );
  };

  const apply = async (): Promise<void> => {
    setBusy(true);
    try {
      await onApply(enabled ? { min: minFormat, max: maxFormat } : null, entries);
    } finally {
      setBusy(false);
    }
  };

  const missingDirs = entries
    .map((entry) => entry.directory)
    .filter((dir) => dir && !overlayDirs.includes(dir));

  return (
    <>
      <div className="lh-hint">
        Minecraft 1.20.2+ 原生多版本方案：<code>supported_formats</code> 声明整包支持的
        pack_format 范围；<code>overlays.entries</code> 让不同版本读取各自子目录里的
        <code>assets/</code>（例如 <code>1.21.2/assets/…</code>）。游戏运行时会自动选择匹配的
        overlay，一个包即可同时兼容多个版本。
      </div>

      <label className="lh-check-row">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        启用 <code>supported_formats</code> 多版本范围
      </label>
      {enabled && (
        <div className="lh-row">
          <label style={{ width: 70 }}>最小</label>
          <input
            type="number"
            min={1}
            value={minFormat}
            style={{ width: 90 }}
            onChange={(e) => setMinFormat(Number(e.target.value) || 1)}
          />
          <span className="lh-hint">{formatLabel(minFormat)}</span>
          <label style={{ width: 70, marginLeft: 12 }}>最大</label>
          <input
            type="number"
            min={1}
            value={maxFormat}
            style={{ width: 90 }}
            onChange={(e) => setMaxFormat(Number(e.target.value) || 1)}
          />
          <span className="lh-hint">{formatLabel(maxFormat)}</span>
        </div>
      )}
      <div className="lh-hint">
        当前 <code>pack_format</code> = {info?.packFormat ?? '—'}（热测试用的主格式；导出到旧版本时请把范围相应放宽）。
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        版本覆盖目录（overlays）
      </div>
      {entries.length === 0 && (
        <div className="lh-hint">还没有 overlay。常见的做法是为不同版本各建一个 <code>1.21.2/</code> 这样的目录。</div>
      )}
      {entries.map((entry, index) => {
        const range = overlayFormatRange(entry);
        return (
          <div className="lh-row" key={`${entry.directory}-${index}`} style={{ gap: 6 }}>
            <input
              className="lh-mono"
              style={{ width: 150 }}
              value={entry.directory}
              placeholder="1.21.2"
              onChange={(e) =>
                setEntries((current) =>
                  current.map((item, i) => (i === index ? { ...item, directory: e.target.value } : item)),
                )
              }
            />
            <input
              type="number"
              min={1}
              style={{ width: 80 }}
              value={range?.min ?? ''}
              onChange={(e) => updateEntryRange(index, Number(e.target.value) || 1, range?.max ?? 1024)}
            />
            <span className="lh-hint">–</span>
            <input
              type="number"
              min={1}
              style={{ width: 90 }}
              value={range?.max ?? ''}
              onChange={(e) => updateEntryRange(index, range?.min ?? 1, Number(e.target.value) || 1024)}
            />
            <button
              className="lh-btn sm danger"
              onClick={() => setEntries((current) => current.filter((_, i) => i !== index))}
            >
              移除
            </button>
          </div>
        );
      })}
      <div className="lh-row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <input
          className="lh-mono"
          style={{ width: 150 }}
          placeholder="目录名，如 1.21.2"
          value={newDir}
          onChange={(e) => setNewDir(e.target.value)}
        />
        <input
          type="number"
          min={1}
          style={{ width: 80 }}
          value={newMin}
          onChange={(e) => setNewMin(Number(e.target.value) || 1)}
        />
        <span className="lh-hint">–</span>
        <input
          type="number"
          min={1}
          style={{ width: 90 }}
          value={newMax}
          onChange={(e) => setNewMax(Number(e.target.value) || 1024)}
        />
        <button
          className="lh-btn sm ghost"
          disabled={!newDir.trim()}
          onClick={() => {
            setEntries((current) => [...current, createOverlayEntry(newDir.trim(), { min: newMin, max: newMax })]);
            setNewDir('');
          }}
        >
          添加 overlay
        </button>
      </div>
      {missingDirs.length > 0 && (
        <div className="lh-hint" style={{ color: 'var(--gold)' }}>
          以下 overlay 目录在项目里还不存在：{missingDirs.join('、')} —— 用文件树的「新建文件」创建
          <code>目录/assets/…</code> 后即可生效。
        </div>
      )}
      {detectedDirs.length > 0 && (
        <div className="lh-field">
          <span>检测到未登记的版本目录</span>
          <div className="lh-chip-row">
            {detectedDirs.map((dir) => (
              <span
                key={dir}
                className="lh-chip"
                title="把该目录添加为版本 overlay（范围默认 1–1024，可再调整）"
                onClick={() =>
                  setEntries((current) => [...current, createOverlayEntry(dir, { min: 1, max: 1024 })])
                }
              >
                + {dir}
              </span>
            ))}
          </div>
          <span className="lh-hint">
            这些目录里有资源但不在 pack.mcmeta 的 overlays 中；Minecraft 不会读取它们。
          </span>
        </div>
      )}

      <div className="lh-row" style={{ justifyContent: 'flex-end' }}>
        <button className="lh-btn primary" disabled={busy} onClick={() => void apply()}>
          {busy ? '写入中…' : '写入 pack.mcmeta'}
        </button>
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
        版本号由作者在确认发布时更新（<code>package.json</code> 的 version），本页面与安装器自动读取；
        每次发布的改动记录在仓库的 <code>CHANGELOG.md</code>。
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
            <td className="mono">{appInfo?.chromius ?? '—'}</td>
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
