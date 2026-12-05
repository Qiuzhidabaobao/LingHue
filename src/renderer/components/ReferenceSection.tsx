import { useState } from 'react';
import { api } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';

export function ReferenceSection(): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const importReference = useProjectStore((s) => s.importReference);
  const clearReference = useProjectStore((s) => s.clearReference);
  const updateConfig = useProjectStore((s) => s.updateConfig);
  const notify = useUiStore((s) => s.notify);
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!info) return <></>;
  const reference = info.reference;
  const compareMode = info.config.settings.compareMode;

  const pick = async (kind: 'jar' | 'zip' | 'folder'): Promise<void> => {
    const sourcePath = await api.dialog.openAsset(kind);
    if (!sourcePath) return;
    setBusy(true);
    await importReference(kind, sourcePath);
    setBusy(false);
  };

  return (
    <div className="lh-section" style={{ marginTop: 'auto' }}>
      <div className="lh-section-title" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <span>{open ? '▾' : '▸'} 原版对照</span>
        <span style={{ marginLeft: 'auto', fontSize: 10, textTransform: 'none' }}>
          {reference ? `${reference.fileCount} 文件` : '未导入'}
        </span>
      </div>
      {open && (
        <div className="lh-section-body">
          {reference ? (
            <>
              <div className="lh-hint" style={{ wordBreak: 'break-all' }} title={reference.sourcePath ?? ''}>
                {reference.sourceKind === 'jar' ? '原版 jar' : reference.sourceKind === 'zip' ? '资源包 zip' : '文件夹'}：
                {(reference.sourcePath ?? '').split(/[\\/]/).slice(-1)[0]}
                {!reference.readable && '（已不可读，需重新导入）'}
              </div>
              <div className="lh-hint">
                「原版文件」标签可浏览全部资源（贴图 / 模型 / blockstate / 语言 / 字体等）；点击只读预览，右键可复制到项目。
              </div>
              <div className="lh-field">
                <span>对照方式</span>
                <div className="lh-chip-row">
                  {(
                    [
                      ['side-by-side', '并排'],
                      ['overlay', '叠加'],
                      ['blink', '闪烁'],
                    ] as const
                  ).map(([value, label]) => (
                    <span
                      key={value}
                      className={`lh-chip ${compareMode === value ? 'active' : ''}`}
                      onClick={() =>
                        void updateConfig({ settings: { ...info.config.settings, compareMode: value } })
                      }
                    >
                      {label}
                    </span>
                  ))}
                </div>
              </div>
              <div className="lh-row">
                <button className="lh-btn sm ghost" onClick={() => void pick('jar')}>
                  换 jar
                </button>
                <button className="lh-btn sm ghost" onClick={() => void pick('zip')}>
                  换 zip
                </button>
                <button
                  className="lh-btn sm danger"
                  onClick={async () => {
                    await clearReference();
                    notify('info', '已移除原版包索引');
                  }}
                >
                  移除
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="lh-hint">
                导入原版包后，可在画布旁并排 / 叠加对照，并按队列逐张绘制；「原版文件」标签可浏览全部资源并复制到项目。
                只建立清单索引，不整包复制进项目。
              </div>
              <div className="lh-row" style={{ flexWrap: 'wrap' }}>
                <button className="lh-btn sm ghost" disabled={busy} onClick={() => void pick('jar')}>
                  原版 jar
                </button>
                <button className="lh-btn sm ghost" disabled={busy} onClick={() => void pick('zip')}>
                  资源包 zip
                </button>
                <button className="lh-btn sm ghost" disabled={busy} onClick={() => void pick('folder')}>
                  文件夹
                </button>
              </div>
              {busy && <div className="lh-hint">正在索引…</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
