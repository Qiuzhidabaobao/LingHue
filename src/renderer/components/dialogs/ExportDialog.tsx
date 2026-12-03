import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ExportMode, ExportResult, ExportTarget, ExportValidation, ValidationIssue } from '@shared/types';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

export function ExportDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const createSnapshot = useProjectStore((s) => s.createSnapshot);
  const notify = useUiStore((s) => s.notify);

  const settings = info?.config.settings;
  const defaultJava = settings?.exportTargets.find((t) => t.edition === 'java')?.version ?? '1.21.4';
  const defaultBedrock = settings?.exportTargets.find((t) => t.edition === 'bedrock')?.version ?? '1.21.0';

  const [targets, setTargets] = useState<ExportTarget[]>([
    { edition: 'java', version: defaultJava },
    { edition: 'bedrock', version: defaultBedrock },
  ]);
  const [mode, setMode] = useState<ExportMode>(settings?.exportMode ?? 'incremental');
  const [validation, setValidation] = useState<ExportValidation | null>(null);
  const [results, setResults] = useState<ExportResult[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const javaVersion = targets.find((t) => t.edition === 'java')?.version ?? defaultJava;
  const bedrockVersion = targets.find((t) => t.edition === 'bedrock')?.version ?? defaultBedrock;
  const includeJava = targets.some((t) => t.edition === 'java');
  const includeBedrock = targets.some((t) => t.edition === 'bedrock');

  const setTarget = (edition: 'java' | 'bedrock', version: string | null): void => {
    setValidation(null);
    setResults([]);
    setTargets((prev) => {
      const rest = prev.filter((t) => t.edition !== edition);
      return version === null ? rest : [...rest, { edition, version }];
    });
  };

  const runValidation = useCallback(async (): Promise<void> => {
    if (!info || targets.length === 0) return;
    setBusy('正在校验…');
    setError(null);
    try {
      setValidation(await api.exportPack.validate(targets, mode));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [info, targets, mode]);

  useEffect(() => {
    void runValidation();
    // Validate on open and whenever the target matrix changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [javaVersion, bedrockVersion, includeJava, includeBedrock, mode]);

  const errors = useMemo(
    () => (validation?.issues ?? []).filter((issue) => issue.severity === 'error'),
    [validation],
  );
  const warnings = useMemo(
    () => (validation?.issues ?? []).filter((issue) => issue.severity === 'warning'),
    [validation],
  );

  const exportOne = async (target: ExportTarget): Promise<ExportResult> => {
    setBusy(`正在导出 ${target.edition === 'java' ? 'Java' : '基岩'} ${target.version}…`);
    return api.exportPack.run({ target, mode, force: errors.length > 0 });
  };

  const handleExport = async (): Promise<void> => {
    if (!info) return;
    if (targets.length === 0) {
      notify('warning', '请至少选择一个导出目标');
      return;
    }
    setError(null);
    setResults([]);
    try {
      if (settings?.autoSnapshotBeforeExport) {
        setBusy('导出前自动快照…');
        await createSnapshot('导出前自动快照');
      }
      const collected: ExportResult[] = [];
      for (const target of targets) {
        collected.push(await exportOne(target));
      }
      setResults(collected);
      notify('success', '导出完成', collected.map((r) => r.outputPath).join('\n'));
    } catch (err) {
      setError(errorMessage(err));
      notify('error', '导出失败', errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      title="导出材质包"
      width={760}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn ghost" disabled={!!busy} onClick={() => void runValidation()}>
            重新校验
          </button>
          <button
            className="lh-btn primary"
            disabled={!!busy || targets.length === 0}
            onClick={() => void handleExport()}
            title={errors.length > 0 ? '校验存在错误，仍可强制导出（可能不被游戏接受）' : undefined}
          >
            {busy ?? (errors.length > 0 ? '仍要导出' : '导出')}
          </button>
        </>
      }
    >
      <div className="lh-row" style={{ gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div className="lh-field" style={{ minWidth: 150 }}>
          <span>Java 版</span>
          <label className="lh-check-row">
            <input type="checkbox" checked={includeJava} onChange={(e) => setTarget('java', e.target.checked ? javaVersion : null)} />
            导出 Java 版
          </label>
          <select className="lh-select" value={javaVersion} disabled={!includeJava} onChange={(e) => setTarget('java', e.target.value)}>
            {(versions?.java ?? [])
              .slice()
              .sort((a, b) => b.order - a.order)
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id} · pack_format {v.packFormat}
                </option>
              ))}
          </select>
        </div>
        <div className="lh-field" style={{ minWidth: 150 }}>
          <span>基岩版</span>
          <label className="lh-check-row">
            <input
              type="checkbox"
              checked={includeBedrock}
              onChange={(e) => setTarget('bedrock', e.target.checked ? bedrockVersion : null)}
            />
            导出基岩版
          </label>
          <select
            className="lh-select"
            value={bedrockVersion}
            disabled={!includeBedrock}
            onChange={(e) => setTarget('bedrock', e.target.value)}
          >
            {(versions?.bedrock ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.id}
              </option>
            ))}
          </select>
        </div>
        <div className="lh-field" style={{ minWidth: 190 }}>
          <span>导出内容</span>
          <div className="lh-seg">
            <button className={mode === 'incremental' ? 'active' : ''} onClick={() => setMode('incremental')}>
              增量
            </button>
            <button className={mode === 'full' ? 'active' : ''} onClick={() => setMode('full')}>
              全量
            </button>
          </div>
          <span className="lh-hint">
            {mode === 'incremental' ? '只包含标记为已修改或哈希有变化的文件' : '包含项目内全部可导出文件'}
          </span>
        </div>
      </div>

      {error && <div className="lh-inline-error">{error}</div>}

      <div className="lh-section-title" style={{ padding: 0 }}>
        校验报告
        {validation && (
          <span className="lh-hint" style={{ marginLeft: 8, textTransform: 'none', letterSpacing: 0 }}>
            {validation.counts.included} / {validation.counts.total} 个文件将被打包
          </span>
        )}
      </div>

      {!validation ? (
        <div className="lh-hint">等待校验…</div>
      ) : (
        <div style={{ maxHeight: 240, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {errors.length === 0 && warnings.length === 0 && (
            <div className="lh-hint" style={{ color: 'var(--accent)' }}>
              校验通过，没有发现问题。
            </div>
          )}
          {[...errors, ...warnings].map((issue, index) => (
            <IssueRow key={`${issue.code}-${index}`} issue={issue} />
          ))}
          {validation.dropped.length > 0 && (
            <div className="lh-field">
              <span>基岩版将丢弃（{validation.dropped.length}）</span>
              <div className="lh-hint" style={{ maxHeight: 90, overflow: 'auto' }}>
                {validation.dropped.slice(0, 60).join('、')}
                {validation.dropped.length > 60 ? ' …' : ''}
              </div>
            </div>
          )}
          {validation.skipped.length > 0 && (
            <div className="lh-field">
              <span>首版跳过的资源（{validation.skipped.length}）</span>
              <div className="lh-hint">{validation.skipped.join('、')}</div>
            </div>
          )}
          {validation.autoIncluded.length > 0 && (
            <div className="lh-field">
              <span>哈希核对后自动补入（{validation.autoIncluded.length}）</span>
              <div className="lh-hint">{validation.autoIncluded.slice(0, 40).join('、')}</div>
            </div>
          )}
        </div>
      )}

      {results.length > 0 && (
        <>
          <div className="lh-section-title" style={{ padding: 0 }}>
            导出结果
          </div>
          <table className="lh-table">
            <thead>
              <tr>
                <th>目标</th>
                <th>文件数</th>
                <th>大小</th>
                <th>路径</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {results.map((result) => (
                <tr key={`${result.target.edition}-${result.target.version}`}>
                  <td>
                    {result.target.edition === 'java' ? 'Java' : '基岩'} {result.target.version}
                  </td>
                  <td>{result.fileCount}</td>
                  <td>{(result.bytes / 1024).toFixed(1)} KB</td>
                  <td className="mono" style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {result.outputPath}
                  </td>
                  <td>
                    <button className="lh-btn sm ghost" onClick={() => void api.shell.showItemInFolder(result.outputPath)}>
                      打开
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Modal>
  );
}

function IssueRow({ issue }: { issue: ValidationIssue }): React.ReactElement {
  const color = issue.severity === 'error' ? 'var(--danger)' : issue.severity === 'warning' ? 'var(--gold)' : 'var(--info)';
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
      <span style={{ color, width: 42, flexShrink: 0 }}>{issue.severity === 'error' ? '错误' : issue.severity === 'warning' ? '警告' : '提示'}</span>
      <span style={{ color: 'var(--text-dim)', wordBreak: 'break-all' }}>
        {issue.message}
        {issue.path && <span className="lh-mono" style={{ color: 'var(--text-faint)' }}> · {issue.path}</span>}
      </span>
    </div>
  );
}
