import { useEffect, useState } from 'react';
import { PackMetaEditor } from './PackMetaEditor';
import { Modal } from '../ui/Modal';
import { api } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { projectWorkMode } from '../../utils/workMode';

type Tab = 'general' | 'compat';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'general', label: '项目常规' },
  { id: 'compat', label: '资源包设置' },
];

/**
 * Project-scoped settings. Everything here writes to the open project's
 * `project.json` / `pack.mcmeta` only; application preferences (appearance,
 * updates, logs) stay in the global Settings dialog.
 */
export function ProjectSettingsDialog({ onClose }: { onClose(): void }): React.ReactElement | null {
  const info = useProjectStore((s) => s.info);
  const updateConfig = useProjectStore((s) => s.updateConfig);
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
              材质包沿用已识别的版本号；没有版本号的项目从{' '}
              <code>v1.0</code> 开始。创建快照时最后一段自动加 1，并同步写入{' '}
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
            文件有变化时，导出前自动创建快照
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
        <PackMetaEditor key={info.filePath} info={info} />
      )}
    </Modal>
  );
}
