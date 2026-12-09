import { useEffect, useMemo, useState } from 'react';
import type { ProjectSessionInfo } from '@shared/types';
import {
  createOverlayEntry,
  overlayFormatRange,
  withOverlays,
  withSupportedFormats,
  type OverlayEntry,
  type PackFormatRange,
} from '@shared/packmeta';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { projectWorkMode } from '../../utils/workMode';

type Tab = 'general' | 'compat';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'general', label: '项目常规' },
  { id: 'compat', label: '版本兼容' },
];

/**
 * Project-scoped settings. Everything here writes to the open project's
 * `project.json` / `pack.mcmeta` only; application preferences (appearance,
 * updates, logs) stay in the global Settings dialog.
 */
export function ProjectSettingsDialog({ onClose }: { onClose(): void }): React.ReactElement | null {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const updateConfig = useProjectStore((s) => s.updateConfig);
  const updatePackMeta = useProjectStore((s) => s.updatePackMeta);
  const notify = useUiStore((s) => s.notify);
  const [tab, setTab] = useState<Tab>('general');
  const isBedrock = projectWorkMode(info) === 'bedrock';

  // Bedrock projects have no Java compat tab; never leave it selected.
  useEffect(() => {
    if (isBedrock) setTab('general');
  }, [isBedrock]);

  if (!info) return null;

  const tabs = isBedrock ? TABS.filter((item) => item.id === 'general') : TABS;
  const settings = info.config.settings;
  const update = async (patch: Partial<typeof settings>): Promise<void> => {
    await updateConfig({ settings: { ...settings, ...patch } });
  };

  const formatLabel = (format: number): string => {
    const matches = (versions?.java ?? []).filter((v) => v.packFormat === format);
    return matches.length > 0 ? `${matches[matches.length - 1]!.id}（${format}）` : `format ${format}`;
  };

  const applyCompat = async (range: PackFormatRange | null, entries: OverlayEntry[]): Promise<boolean> => {
    try {
      let meta = withSupportedFormats(info.packMeta, range);
      meta = withOverlays(meta, entries);
      await updatePackMeta(meta);
      notify(
        'success',
        '项目版本兼容已更新',
        entries.length > 0 ? `已确保 ${entries.length} 个 overlay 目录存在` : '已写入 pack.mcmeta',
      );
      return true;
    } catch (err) {
      notify('error', '保存项目兼容设置失败', errorMessage(err));
      return false;
    }
  };

  return (
    <Modal
      title={`项目设置 · ${info.config.name}`}
      width={880}
      onClose={onClose}
      footer={
        <button className="lh-btn primary" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="lh-tabs" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 6 }}>
        {tabs.map((item) => (
          <button
            key={item.id}
            className={`lh-tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {isBedrock && (
        <div className="lh-hint lh-project-mode-hint">
          <strong>基岩工作模式</strong>：不支持 Java <code>pack.mcmeta</code> / overlay 兼容设置；版本与兼容信息由{' '}
          <code>manifest.json</code> 的 <code>min_engine_version</code> 决定。
        </div>
      )}

      {tab === 'general' && (
        <>
          <div className="lh-section-title" style={{ padding: 0 }}>
            项目位置
          </div>
          <div className="lh-hint" style={{ wordBreak: 'break-all' }}>
            项目文件夹（{isBedrock ? '基岩资源包根目录' : '材质包根目录'}）：{info.filePath}
            <br />
            {isBedrock ? (
              <>
                <code>manifest.json</code>：版本 {info.config.bedrock.version.join('.')} · 最低引擎{' '}
                {info.config.bedrock.minEngineVersion.join('.')} · 材质包版本{' '}
                <strong>{info.config.packVersion}</strong>
              </>
            ) : (
              <>
                <code>pack.mcmeta</code>：pack_format {info.packFormat} · 材质包版本{' '}
                <strong>{info.config.packVersion}</strong> · 游戏版本{' '}
                {info.packMeta.pack.game_version ?? '—'}
                {info.supportedFormats
                  ? ` · 支持范围 ${info.supportedFormats.min}–${info.supportedFormats.max}`
                  : ' · 未启用多版本范围'}
              </>
            )}
            <br />
            文件 {info.files.length} 个 · 文件夹 {info.directories.length} 个 · 快照 {info.snapshotCount} 个
          </div>
          {isBedrock ? (
            <div className="lh-hint">
              基岩版材质包版本写入 <code>manifest.json</code> 的 <code>header.version</code> /{' '}
              <code>module.version</code>，不再使用 Java 的 <code>pack.mcmeta</code> / overlay 方案。
            </div>
          ) : (
            <div className="lh-hint">
              材质包版本采用 <code>v主版本.次版本</code> 方案；没有版本号的项目从{' '}
              <code>v1.0</code> 开始。每次创建快照后次版本自动 +1，并同步写入{' '}
              <code>pack.mcmeta</code> 的 <code>version</code> / <code>game_version</code> 字段。
            </div>
          )}
          <div className="lh-row">
            <button className="lh-btn ghost sm" onClick={() => void api.shell.showItemInFolder(info.filePath)}>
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

          <div className="lh-section-title" style={{ padding: 0 }}>
            导出与快照（仅本项目）
          </div>
          <label className="lh-check-row">
            <input
              type="checkbox"
              checked={settings.autoSnapshotBeforeExport}
              onChange={(e) => void update({ autoSnapshotBeforeExport: e.target.checked })}
            />
            导出前自动创建快照
          </label>
          <div className="lh-hint">
            导出对话框默认以全量打开；需要只打包改动文件时，在对话框里点小字「改为增量导出」。
          </div>
          <div className="lh-hint">
            这些值保存在项目的 <code>project.json</code> 中，只对当前项目生效；全局设置不再包含项目选项。
          </div>
        </>
      )}

      {tab === 'compat' && !isBedrock && (
        <CompatSection info={info} formatLabel={formatLabel} onApply={applyCompat} />
      )}
    </Modal>
  );
}

function CompatSection({
  info,
  formatLabel,
  onApply,
}: {
  info: ProjectSessionInfo;
  formatLabel(format: number): string;
  onApply(range: PackFormatRange | null, entries: OverlayEntry[]): Promise<boolean>;
}): React.ReactElement {
  const [enabled, setEnabled] = useState(Boolean(info.supportedFormats));
  const [minFormat, setMinFormat] = useState(info.supportedFormats?.min ?? info.packFormat ?? 46);
  const [maxFormat, setMaxFormat] = useState(info.supportedFormats?.max ?? info.packFormat ?? 46);
  const [entries, setEntries] = useState<OverlayEntry[]>(
    () => info.packMeta?.overlays?.entries?.map((entry) => ({ ...entry })) ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [newDir, setNewDir] = useState('');
  const [newMin, setNewMin] = useState(info.packFormat ?? 46);
  const [newMax, setNewMax] = useState(1024);

  // Reset when switching project.
  useEffect(() => {
    setEnabled(Boolean(info.supportedFormats));
    setMinFormat(info.supportedFormats?.min ?? info.packFormat ?? 46);
    setMaxFormat(info.supportedFormats?.max ?? info.packFormat ?? 46);
    setEntries(info.packMeta?.overlays?.entries?.map((entry) => ({ ...entry })) ?? []);
  }, [info.filePath]);

  const overlayDirs = useMemo(() => {
    const set = new Set<string>();
    for (const directory of info.directories) set.add(directory.split('/')[0]!);
    for (const file of info.files) set.add(file.path.split('/')[0]!);
    return [...set].sort();
  }, [info.directories, info.files]);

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

  const apply = async (nextEntries = entries): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      return await onApply(enabled ? { min: minFormat, max: maxFormat } : null, nextEntries);
    } finally {
      setBusy(false);
    }
  };

  const addOverlay = async (directory: string, range: PackFormatRange): Promise<void> => {
    if (!directory || entries.some((entry) => entry.directory.toLowerCase() === directory.toLowerCase())) return;
    const entry = createOverlayEntry(directory, range);
    if (await apply([...entries, entry])) {
      setEntries((current) => [...current, entry]);
      setNewDir((current) => current.trim() === directory ? '' : current);
    }
  };

  const missingDirs = entries
    .map((entry) => entry.directory)
    .filter((dir) => dir && !overlayDirs.includes(dir));

  return (
    <>
      <div className="lh-hint">
        Minecraft 1.20.2+ 原生多版本方案：<code>supported_formats</code> 声明整包支持的 pack_format
        范围；<code>overlays.entries</code> 让不同版本读取各自子目录里的 <code>assets/</code>
        （例如 <code>1.21.2/assets/…</code>）。点击「添加并保存」即可生成版本目录及其贴图、模型、方块状态和语言子目录。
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
        当前 <code>pack_format</code> = {info.packFormat}（热测试用的主格式；导出到旧版本时请把范围相应放宽）。
      </div>

      <div className="lh-section-title" style={{ padding: 0 }}>
        版本覆盖目录（overlays）
      </div>
      {entries.length === 0 && (
        <div className="lh-hint">
          还没有 overlay。常见做法是为不同版本各建一个 <code>1.21.2/</code> 这样的目录；添加后会自动创建。
        </div>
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
          disabled={busy || !newDir.trim() || entries.some((entry) => entry.directory.toLowerCase() === newDir.trim().toLowerCase())}
          onClick={() => void addOverlay(newDir.trim(), { min: newMin, max: newMax })}
        >
          添加并保存
        </button>
      </div>
      {missingDirs.length > 0 && (
        <div className="lh-hint" style={{ color: 'var(--gold)' }}>
          保存后将自动创建：{missingDirs.join('、')}（含 assets/minecraft 标准子目录）。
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
                title="登记并保存该版本目录（范围默认 1–1024，可再调整）"
                onClick={() => void addOverlay(dir, { min: 1, max: 1024 })}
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
          {busy ? '写入中…' : '保存项目兼容设置'}
        </button>
      </div>
    </>
  );
}
