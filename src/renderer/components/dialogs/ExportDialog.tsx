import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BatchExportResult,
  ExportMode,
  ExportResult,
  ExportTarget,
  ExportValidation,
  ValidationIssue,
} from '@shared/types';
import { Modal } from '../ui/Modal';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';

type ExportVariant = 'single' | 'multi';

function targetKey(target: ExportTarget): string {
  return `${target.edition}:${target.version}`;
}

export function ExportDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const appInfo = useProjectStore((s) => s.appInfo);
  const createSnapshot = useProjectStore((s) => s.createSnapshot);
  const notify = useUiStore((s) => s.notify);

  const settings = info?.config.settings;
  const defaultJava = settings?.exportTargets.find((t) => t.edition === 'java')?.version ?? '1.21.4';
  const defaultBedrock = settings?.exportTargets.find((t) => t.edition === 'bedrock')?.version ?? '1.21.0';

  const [variant, setVariant] = useState<ExportVariant>('single');
  const [targets, setTargets] = useState<ExportTarget[]>([
    { edition: 'java', version: defaultJava },
    { edition: 'bedrock', version: defaultBedrock },
  ]);
  const [multiKeys, setMultiKeys] = useState<Set<string>>(
    () =>
      new Set(
        [
          { edition: 'java', version: defaultJava },
          { edition: 'bedrock', version: defaultBedrock },
        ].map((target) => targetKey(target as ExportTarget)),
      ),
  );
  const [outputDir, setOutputDir] = useState(() => appInfo?.documentsPath ?? '');
  const [mode, setMode] = useState<ExportMode>(settings?.exportMode ?? 'incremental');
  const [validation, setValidation] = useState<ExportValidation | null>(null);
  const [results, setResults] = useState<ExportResult[]>([]);
  const [failures, setFailures] = useState<BatchExportResult['failures']>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versionQuery, setVersionQuery] = useState('');
  const topRef = useRef<HTMLDivElement>(null);
  const validationSeq = useRef(0);
  const exportingRef = useRef(false);

  // Switching variants changes the content height; reset the modal body scroll
  // so the mode switch itself never ends up clipped under the title bar.
  useEffect(() => {
    const body = topRef.current?.closest('.lh-modal-body') as HTMLElement | null;
    if (body) body.scrollTop = 0;
  }, [variant]);

  const javaVersions = useMemo(
    () => (versions?.java ?? []).slice().sort((a, b) => b.order - a.order),
    [versions],
  );
  const bedrockVersions = useMemo(() => (versions?.bedrock ?? []).slice(), [versions]);

  const javaVersion = targets.find((t) => t.edition === 'java')?.version ?? defaultJava;
  const bedrockVersion = targets.find((t) => t.edition === 'bedrock')?.version ?? defaultBedrock;
  const includeJava = targets.some((t) => t.edition === 'java');
  const includeBedrock = targets.some((t) => t.edition === 'bedrock');

  const multiTargets = useMemo<ExportTarget[]>(() => {
    const all = [
      ...javaVersions.map((version) => ({ edition: 'java' as const, version: version.id })),
      ...bedrockVersions.map((version) => ({ edition: 'bedrock' as const, version: version.id })),
    ];
    return all.filter((target) => multiKeys.has(targetKey(target)));
  }, [javaVersions, bedrockVersions, multiKeys]);

  const activeTargets = variant === 'single' ? targets : multiTargets;

  const setTarget = (edition: 'java' | 'bedrock', version: string | null): void => {
    setValidation(null);
    setResults([]);
    setFailures([]);
    setTargets((prev) => {
      const rest = prev.filter((t) => t.edition !== edition);
      return version === null ? rest : [...rest, { edition, version }];
    });
  };

  const toggleMulti = (target: ExportTarget): void => {
    setValidation(null);
    setResults([]);
    setFailures([]);
    setMultiKeys((prev) => {
      const next = new Set(prev);
      const key = targetKey(target);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectJavaInRange = (): void => {
    const range = info?.supportedFormats;
    const pool = javaVersions.filter((version) =>
      range ? version.packFormat >= range.min && version.packFormat <= range.max : version.order >= javaVersions.length - 5,
    );
    const chosen = pool.length > 0 ? pool : javaVersions.slice(0, 5);
    setValidation(null);
    setMultiKeys((prev) => {
      const next = new Set(prev);
      for (const version of chosen) next.add(`java:${version.id}`);
      return next;
    });
  };

  const selectAllJava = (): void => {
    setValidation(null);
    setMultiKeys((prev) => {
      const next = new Set(prev);
      for (const version of javaVersions) next.add(`java:${version.id}`);
      return next;
    });
  };

  const clearJava = (): void => {
    setValidation(null);
    setMultiKeys((prev) => {
      const next = new Set(prev);
      for (const version of javaVersions) next.delete(`java:${version.id}`);
      return next;
    });
  };

  const runValidation = useCallback(async (): Promise<void> => {
    const seq = ++validationSeq.current;
    if (exportingRef.current) return;
    if (!info || activeTargets.length === 0) {
      setValidation(null);
      setBusy(null);
      return;
    }
    setBusy('正在校验…');
    setError(null);
    try {
      const next = await api.exportPack.validate(activeTargets, mode);
      // Rapid target toggles can finish out of order; only the newest request
      // is allowed to update the report.
      if (seq === validationSeq.current) setValidation(next);
    } catch (err) {
      if (seq === validationSeq.current) setError(errorMessage(err));
    } finally {
      if (seq === validationSeq.current && !exportingRef.current) setBusy(null);
    }
  }, [info, activeTargets, mode]);

  // Validate whenever the target matrix, variant or export mode changes. The
  // multi-version list can be long, so debounce it slightly.
  useEffect(() => {
    const timer = setTimeout(() => void runValidation(), variant === 'multi' ? 320 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant, mode, activeTargets]);

  const errors = useMemo(
    () => (validation?.issues ?? []).filter((issue) => issue.severity === 'error'),
    [validation],
  );
  const warnings = useMemo(
    () => (validation?.issues ?? []).filter((issue) => issue.severity === 'warning'),
    [validation],
  );

  const changeVariant = (next: ExportVariant): void => {
    if (next === 'multi') {
      // Carry the single-version choices over the first time the user opts into
      // multi-version export, so the batch never silently ignores them.
      setMultiKeys((prev) => {
        const set = new Set(prev);
        for (const target of targets) set.add(targetKey(target));
        return set;
      });
    }
    setVariant(next);
  };

  const browseOutput = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择多版本导出文件夹');
      if (dir) setOutputDir(dir);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleExport = async (): Promise<void> => {
    if (!info) return;
    if (activeTargets.length === 0) {
      notify('warning', '请至少选择一个导出目标');
      return;
    }
    if (variant === 'multi' && !outputDir.trim()) {
      notify('warning', '请选择多版本导出的输出文件夹');
      return;
    }
    setError(null);
    setResults([]);
    setFailures([]);
    exportingRef.current = true;
    try {
      if (settings?.autoSnapshotBeforeExport) {
        setBusy('导出前自动快照…');
        await createSnapshot('导出前自动快照');
      }
      if (variant === 'multi') {
        setBusy(`正在导出 ${activeTargets.length} 个版本…`);
        const batch = await api.exportPack.runBatch({
          targets: activeTargets,
          mode,
          outputDir: outputDir.trim(),
          force: errors.length > 0,
        });
        setResults(batch.results);
        setFailures(batch.failures);
        if (batch.failures.length === 0) {
          notify('success', `多版本导出完成（${batch.results.length} 个 ZIP）`, batch.outputDir);
        } else {
          notify(
            'warning',
            `多版本导出部分完成：成功 ${batch.results.length} / 失败 ${batch.failures.length}`,
            batch.failures.map((item) => `${item.target.edition} ${item.target.version}：${item.message}`).join('\n'),
          );
        }
        return;
      }
      const collected: ExportResult[] = [];
      for (const target of activeTargets) {
        setBusy(`正在导出 ${target.edition === 'java' ? 'Java' : '基岩'} ${target.version}…`);
        collected.push(await api.exportPack.run({ target, mode, force: errors.length > 0 }));
      }
      setResults(collected);
      notify('success', '导出完成', collected.map((r) => r.outputPath).join('\n'));
    } catch (err) {
      setError(errorMessage(err));
      notify('error', '导出失败', errorMessage(err));
    } finally {
      exportingRef.current = false;
      setBusy(null);
    }
  };

  const visibleJava = versionQuery.trim()
    ? javaVersions.filter((version) => version.id.toLowerCase().includes(versionQuery.trim().toLowerCase()))
    : javaVersions;

  const exportLabel =
    busy ??
    (errors.length > 0
      ? '仍要导出'
      : variant === 'multi'
        ? `导出 ${multiTargets.length} 个版本`
        : '导出');

  return (
    <Modal
      title="导出材质包"
      width={860}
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
            disabled={!!busy || activeTargets.length === 0}
            onClick={() => void handleExport()}
            title={errors.length > 0 ? '校验存在错误，仍可强制导出（可能不被游戏接受）' : undefined}
          >
            {exportLabel}
          </button>
        </>
      }
    >
      <div ref={topRef} className="lh-row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="lh-field" style={{ minWidth: 220 }}>
          <span>导出方式</span>
          <div className="lh-seg">
            <button className={variant === 'single' ? 'active' : ''} onClick={() => changeVariant('single')}>
              单版本
            </button>
            <button className={variant === 'multi' ? 'active' : ''} onClick={() => changeVariant('multi')}>
              多版本批量
            </button>
          </div>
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

      {variant === 'single' ? (
        <div className="lh-row" style={{ gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div className="lh-field" style={{ minWidth: 180 }}>
            <span>Java 版</span>
            <label className="lh-check-row">
              <input
                type="checkbox"
                checked={includeJava}
                onChange={(e) => setTarget('java', e.target.checked ? javaVersion : null)}
              />
              导出 Java 版
            </label>
            <select
              className="lh-select"
              value={javaVersion}
              disabled={!includeJava}
              onChange={(e) => setTarget('java', e.target.value)}
            >
              {javaVersions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id} · pack_format {v.packFormat}
                </option>
              ))}
            </select>
          </div>
          <div className="lh-field" style={{ minWidth: 180 }}>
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
              {bedrockVersions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                </option>
              ))}
            </select>
          </div>
          <div className="lh-dialog-note" style={{ flex: 1, minWidth: 240 }}>
            单版本模式每个选中版本会弹出一次保存位置；需要一次性导出多个版本请切换到
            <strong> 多版本批量</strong>。
          </div>
        </div>
      ) : (
        <>
          <div className="lh-dialog-note">
            一次导出 <strong>{multiTargets.length}</strong> 个版本：每个版本生成独立 ZIP，统一写入下方文件夹，文件名形如
            <code> 项目名-java-1.21.4.zip</code>。已有同名文件时自动追加序号，不会覆盖。
            需要「一个包兼容多版本」时，请先在 设置 → 版本兼容 中配置 overlays，再导出对应版本。
          </div>

          <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              className="lh-grow lh-mono"
              value={outputDir}
              placeholder="选择或输入多版本导出文件夹"
              onChange={(e) => setOutputDir(e.target.value)}
            />
            <button className="lh-btn ghost sm" onClick={() => void browseOutput()}>
              浏览…
            </button>
          </div>

          <div className="lh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="lh-section-title" style={{ padding: 0 }}>
              Java 版本
            </span>
            <span className="lh-hint">已选 {multiTargets.filter((t) => t.edition === 'java').length}</span>
            <span className="lh-toolbar-spacer" />
            <button className="lh-btn ghost sm" onClick={selectJavaInRange}>
              按兼容范围选择
            </button>
            <button className="lh-btn ghost sm" onClick={selectAllJava}>
              全选
            </button>
            <button className="lh-btn ghost sm" onClick={clearJava}>
              清空
            </button>
          </div>

          <div className="lh-row" style={{ gap: 8 }}>
            <input
              className="lh-grow"
              style={{ height: 28 }}
              placeholder="搜索 Java 版本…"
              value={versionQuery}
              onChange={(e) => setVersionQuery(e.target.value)}
            />
            <span className="lh-hint">{visibleJava.length} 个版本</span>
          </div>

          <div className="lh-version-grid">
            {visibleJava.map((version) => {
              const key = `java:${version.id}`;
              return (
                <label key={key} className="lh-version-option" title={`pack_format ${version.packFormat}`}>
                  <input
                    type="checkbox"
                    checked={multiKeys.has(key)}
                    onChange={() => toggleMulti({ edition: 'java', version: version.id })}
                  />
                  <span>
                    {version.id} · {version.packFormat}
                  </span>
                </label>
              );
            })}
            {visibleJava.length === 0 && <span className="lh-hint">没有匹配的 Java 版本</span>}
          </div>

          <div className="lh-row" style={{ gap: 8 }}>
            <span className="lh-section-title" style={{ padding: 0 }}>
              基岩版本
            </span>
            <span className="lh-hint">
              已选 {multiTargets.filter((t) => t.edition === 'bedrock').length} / {bedrockVersions.length}
            </span>
            <span className="lh-toolbar-spacer" />
            <button
              className="lh-btn ghost sm"
              onClick={() => {
                setValidation(null);
                setMultiKeys((prev) => {
                  const next = new Set(prev);
                  for (const version of bedrockVersions) next.add(`bedrock:${version.id}`);
                  return next;
                });
              }}
            >
              全选基岩
            </button>
          </div>
          <div className="lh-version-grid" style={{ maxHeight: 140 }}>
            {bedrockVersions.map((version) => {
              const key = `bedrock:${version.id}`;
              return (
                <label key={key} className="lh-version-option">
                  <input
                    type="checkbox"
                    checked={multiKeys.has(key)}
                    onChange={() => toggleMulti({ edition: 'bedrock', version: version.id })}
                  />
                  <span>{version.id}</span>
                </label>
              );
            })}
          </div>
        </>
      )}

      {error && <div className="lh-inline-error">{error}</div>}

      <div className="lh-section-title" style={{ padding: 0 }}>
        校验报告
        {validation && (
          <span className="lh-hint" style={{ marginLeft: 8 }}>
            {validation.counts.included} / {validation.counts.total} 个文件将被打包
            {variant === 'multi' && ` · ${activeTargets.length} 个版本`}
          </span>
        )}
      </div>

      {!validation ? (
        <div className="lh-hint">等待校验…</div>
      ) : (
        <div style={{ maxHeight: 220, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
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
              <span>跳过的资源（{validation.skipped.length}）</span>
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
            导出结果（{results.length}）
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
                  <td className="mono" style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }}>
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

      {failures.length > 0 && (
        <>
          <div className="lh-section-title" style={{ padding: 0, color: 'var(--danger)' }}>
            失败（{failures.length}）
          </div>
          {failures.map((failure) => (
            <div key={`${failure.target.edition}-${failure.target.version}`} className="lh-inline-error">
              {failure.target.edition === 'java' ? 'Java' : '基岩'} {failure.target.version}：{failure.message}
            </div>
          ))}
        </>
      )}
    </Modal>
  );
}

function IssueRow({ issue }: { issue: ValidationIssue }): React.ReactElement {
  const color =
    issue.severity === 'error' ? 'var(--danger)' : issue.severity === 'warning' ? 'var(--gold)' : 'var(--info)';
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
      <span style={{ color, width: 42, flexShrink: 0 }}>
        {issue.severity === 'error' ? '错误' : issue.severity === 'warning' ? '警告' : '提示'}
      </span>
      <span style={{ color: 'var(--text-dim)', wordBreak: 'break-all' }}>
        {issue.message}
        {issue.path && <span className="lh-mono" style={{ color: 'var(--text-faint)' }}> · {issue.path}</span>}
      </span>
    </div>
  );
}
