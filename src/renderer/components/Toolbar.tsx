import { useMemo } from 'react';
import { api } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';

export function Toolbar(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const openProject = useProjectStore((s) => s.openProject);
  const save = useProjectStore((s) => s.save);
  const updateConfig = useProjectStore((s) => s.updateConfig);
  const setDialog = useUiStore((s) => s.setDialog);
  const notify = useUiStore((s) => s.notify);

  const javaTarget = info?.config.settings.exportTargets.find((t) => t.edition === 'java')?.version ?? '1.21.4';
  const bedrockTarget = info?.config.settings.exportTargets.find((t) => t.edition === 'bedrock')?.version ?? '1.21.0';

  const javaVersions = useMemo(
    () => (versions?.java ?? []).slice().sort((a, b) => b.order - a.order),
    [versions],
  );

  const handleOpen = async (): Promise<void> => {
    try {
      const dir = await api.dialog.openProject();
      if (dir) await openProject(dir);
    } catch (err) {
      notify('error', '打开项目失败', err instanceof Error ? err.message : String(err));
    }
  };

  const setTarget = async (edition: 'java' | 'bedrock', version: string): Promise<void> => {
    if (!info) return;
    const others = info.config.settings.exportTargets.filter((t) => t.edition !== edition);
    await updateConfig({ settings: { ...info.config.settings, exportTargets: [...others, { edition, version }] } });
  };

  return (
    <div className="lh-toolbar">
      <div className="lh-brand">
        <div className="lh-brand-mark" />
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
          <span className="lh-brand-name">灵织绘梦</span>
          <span className="lh-brand-sub">材质工坊 · LingHue</span>
        </div>
      </div>

      <div className="lh-toolbar-group">
        <button className="lh-btn" title="新建材质包项目 (Ctrl+N)" onClick={() => setDialog('newProject', true)}>
          新建
        </button>
        <button className="lh-btn" title="打开材质包文件夹 (Ctrl+O)" onClick={() => void handleOpen()}>
          打开
        </button>
        <button className="lh-btn" title="导入现有材质包（文件夹 / zip / jar）" onClick={() => setDialog('importPack', true)}>
          导入
        </button>
        <button className="lh-btn" title="保存（文件已实时写入，这里同步 pack.mcmeta 与配置）" disabled={!info} onClick={() => void save()}>
          保存
        </button>
      </div>

      <div className="lh-toolbar-group">
        <span style={{ color: 'var(--text-faint)', fontSize: 11 }}>Java</span>
        <select
          className="lh-select"
          value={javaTarget}
          disabled={!info}
          onChange={(e) => void setTarget('java', e.target.value)}
          title="Java 版目标版本（导出默认值；切换时同步 pack.mcmeta 的 pack_format）"
        >
          {javaVersions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label} · {v.packFormat}
            </option>
          ))}
        </select>
        <span style={{ color: 'var(--text-faint)', fontSize: 11 }}>基岩</span>
        <select
          className="lh-select"
          value={bedrockTarget}
          disabled={!info}
          onChange={(e) => void setTarget('bedrock', e.target.value)}
          title="基岩版目标版本（导出默认值）"
        >
          {(versions?.bedrock ?? []).map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </div>

      <div className="lh-toolbar-group">
        <button className="lh-btn" title="打快照 (Ctrl+Shift+K)" disabled={!info} onClick={() => setDialog('snapshot', true)}>
          快照
        </button>
        <button
          className="lh-btn"
          title="热测试：把项目链接到游戏 resourcepacks，F3+T 即时预览"
          disabled={!info}
          onClick={() => setDialog('hotReload', true)}
        >
          🔥 热测试
        </button>
        <button className="lh-btn primary" title="导出材质包 (Ctrl+E)" disabled={!info} onClick={() => setDialog('export', true)}>
          导出
        </button>
      </div>

      <div className="lh-toolbar-spacer" />

      <div className="lh-toolbar-meta" title={info?.filePath ?? ''}>
        {info ? (
          <span>
            {info.config.name}
            {info.packFormat ? ` · pack_format ${info.packFormat}` : ''}
            {info.dirty ? ' •已修改' : ''}
          </span>
        ) : (
          <span>未打开项目</span>
        )}
      </div>
      <button
        className="lh-btn icon"
        title="设置"
        disabled={!info}
        onClick={() => {
          if (!info) {
            notify('warning', '请先打开项目');
            return;
          }
          setDialog('settings', true);
        }}
      >
        ⚙
      </button>
      <button className="lh-btn icon" title="快捷键" onClick={() => setDialog('shortcuts', true)}>
        ?
      </button>
    </div>
  );
}
