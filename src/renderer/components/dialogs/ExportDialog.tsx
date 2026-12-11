import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BatchExportResult,
  ChangeReportBaseline,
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
import { openEditorForPath } from '../../utils/openFile';
import { projectWorkMode } from '../../utils/workMode';
import './exportDialog.css';

type ExportVariant = 'single' | 'multi';

function targetKey(target: ExportTarget): string {
  return `${target.edition}:${target.version}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function severityLabel(severity: ValidationIssue['severity']): string {
  return severity === 'error' ? '错误' : severity === 'warning' ? '警告' : '提示';
}

/** Maps an issue path to the project's canonical file path (case-insensitive). */
function findProjectFilePath(path: string | undefined): string | null {
  if (!path) return null;
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized) return null;
  const lower = normalized.toLowerCase();
  const files = useProjectStore.getState().info?.files ?? [];
  return files.find((file) => file.path.toLowerCase() === lower)?.path ?? null;
}

/** UI-only remediation hints; the validation code is the stable contract. */
function adviceForIssue(issue: ValidationIssue): string {
  switch (issue.code) {
    case 'model.slot-missing':
      return '模型 textures 中缺少该槽位：补上槽位定义，或把面引用的槽位改成已有槽位。';
    case 'model.texture-missing':
      return '贴图不在项目或原版包内：导入或复制对应贴图，或修正模型中的贴图路径。';
    case 'model.parent-missing':
      return '父模型文件不存在：补上父模型文件，或把 parent 改成已存在的模型。';
    case 'model.chain-missing':
      return '父模型链断裂：补全链条中缺失的父模型，或改成直接指向有效的 parent。';
    case 'path.case-conflict':
      return '多个文件仅大小写不同却映射到同一路径：统一相关文件名的大小写。';
    case 'path.duplicate':
      return '多个源文件映射到同一导出路径：删除重复文件，或调整导出路径。';
    case 'path.illegal-character':
      return '文件名或导出路径含非法字符：去掉 \\ / : * ? " < > | 等字符后重试。';
    case 'lang.convert-failed':
      return '语言文件转换失败：检查 JSON 语法与键值格式，确认文件编码为 UTF-8。';
    case 'legacy.unmapped-name':
      return '该资源没有 1.13 前的名称映射：手动改成旧版对应名称，或从低版本导出中排除。';
    case 'item-model.overrides-manual':
      return '已生成 1.21.4+ 的基础 items 定义，但 overrides / CustomModelData 需要手工改写成 select、range_dispatch 等 item model 结构。';
    case 'item-model.definitions-unsupported':
      return '当前目标 ≤1.21.3，不识别 1.21.4+ 的 items 定义：请手工改为 models/item 的 overrides，或改导出 1.21.4 及以上版本。';
    case 'item-model.overrides-summary':
    case 'item-model.definitions-summary':
      return '同类提示较多已截断显示：可直接检查对应模型，或分批次处理后重新导出。';
    case 'texture.non-power-of-two':
      return '贴图尺寸不是 2 的幂：改为 16、32、64、128 等尺寸后重新导出。';
    case 'texture.size-unknown':
      return '无法读取 PNG 尺寸：用图像工具重新保存为有效 PNG。';
    case 'export.empty':
      return '本次没有可打包文件：增量模式先标记已修改文件，或切换到全量导出。';
    case 'version.unknown':
      return '版本数据中缺少该版本：到 设置 → 版本兼容 中重新拉取版本数据。';
    case 'model.parse-error':
      return '模型 JSON 解析失败：检查语法、逗号与括号是否完整。';
    case 'blockstate.parse-error':
      return 'blockstate JSON 解析失败：检查 variants / multipart 结构与语法。';
    case 'animation.parse-error':
    case 'animation.invalid-json':
      return '动画元数据解析失败：检查 .mcmeta 中的 animation JSON 结构。';
    case 'animation.frames-out-of-range':
      return '在动画属性中移除超出贴图范围的帧编号，或补齐贴图里的帧。';
    case 'animation.invalid-frame-size':
      return '让贴图尺寸能整除每帧的宽度和高度。';
    case 'animation.missing-texture':
      return '检查同名 PNG 是否存在，并确认它的版本专用文件夹会生效。';
    case 'overlay.inactive':
      return '如果这个版本也需要使用该目录，请在项目设置中调整目录的支持范围。';
    case 'overlay.undeclared':
      return '在项目设置中登记该文件夹并设置对应的游戏版本。';
    case 'model.uv-out-of-bounds':
      return 'UV 超出 0–16 范围：把该面的 uv 调整到贴图范围内。';
    case 'model.element-out-of-bounds':
      return 'element 超出 -16–32 空间：调整该 element 的 from / to 坐标。';
    case 'export.no-target':
      return '至少勾选一个导出目标后再校验或导出。';
    case 'export.dropped':
      return '这些 Java 模型 / blockstate 不会进入基岩版，属于正常转换行为。';
    case 'export.skipped':
      return '首版暂不导出声音 / 实体资源；如需保留请等待后续版本支持。';
    case 'export.auto-included':
      return '这些文件因哈希变化被自动补入；如需严格增量，可先创建快照再导出。';
    case 'bedrock.vanilla-unavailable':
      return '未取到 Mojang 官方原版索引，已退回内置命名表；联网后重新导出会自动更新索引。';
    case 'bedrock.vanilla-index':
      return '本次按 Mojang 官方原版资源包索引转换贴图路径与图集键。';
    case 'bedrock.vanilla-updated':
      return 'Mojang 原版内容有更新，新增的贴图键/路径已自动纳入本次转换。';
    case 'bedrock.texture-remapped':
      return '这些贴图已按原版真实路径修正（例如 granite → stone_granite），无需手工处理。';
    case 'bedrock.texture-unmatched':
      return '这些贴图在原版索引中没有对应项，通常是自定义贴图；只有行为包/自定义方块引用时才需要图集键。';
    case 'flipbook.item-unsupported':
      return '基岩版 flipbook 只作用于方块图集；物品动画不会播放，整张帧图会作为图标显示，请手工裁剪首帧。';
    case 'flipbook.frames-out-of-range':
      return '动画帧索引超出贴图实际帧数：检查 .mcmeta 的 frames 与 PNG 高度是否匹配。';
    case 'flipbook.frame-size-unsupported':
      return '基岩版要求动画帧纵向等高等宽堆叠；当前 PNG 布局无法精确对应，已尽量转换。';
    default:
      if (issue.severity === 'error') return '按提示修正该问题后重新校验；确认无影响时可强制导出。';
      if (issue.severity === 'warning') return '建议检查对应文件；确认不影响导出时可忽略。';
      return '这是提示信息，通常无需修改。';
  }
}

function ReportList({
  title,
  items,
  limit,
}: {
  title: string;
  items: string[];
  limit?: number;
}): React.ReactElement {
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <div className="lh-export-extra">
      <span className="lh-export-extra-title">{title}</span>
      <div className="lh-export-extra-list">
        {shown.join('、')}
        {limit && items.length > limit ? ' …' : ''}
      </div>
    </div>
  );
}

export function ExportDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const versions = useProjectStore((s) => s.versions);
  const appInfo = useProjectStore((s) => s.appInfo);
  const notify = useUiStore((s) => s.notify);

  const settings = info?.config.settings;
  const isBedrock = projectWorkMode(info) === 'bedrock';
  const defaultJava = settings?.exportTargets.find((t) => t.edition === 'java')?.version ?? '1.21.4';
  const defaultBedrock = settings?.exportTargets.find((t) => t.edition === 'bedrock')?.version ?? '1.21.0';

  const [variant, setVariant] = useState<ExportVariant>('single');
  const [targets, setTargets] = useState<ExportTarget[]>(() =>
    isBedrock
      ? [{ edition: 'bedrock', version: defaultBedrock }]
      : [
          { edition: 'java', version: defaultJava },
          { edition: 'bedrock', version: defaultBedrock },
        ],
  );
  const [multiKeys, setMultiKeys] = useState<Set<string>>(
    () =>
      new Set(
        isBedrock
          ? [`bedrock:${defaultBedrock}`]
          : [`java:${defaultJava}`, `bedrock:${defaultBedrock}`],
      ),
  );
  const [outputDir, setOutputDir] = useState(() => appInfo?.documentsPath ?? '');
  // 导出默认走全量；增量作为不常用的小字入口（不读取项目里的旧默认值，
  // 避免老项目打开导出框时仍停留在增量模式）。
  const [mode, setMode] = useState<ExportMode>('full');
  const [validation, setValidation] = useState<ExportValidation | null>(null);
  const [results, setResults] = useState<ExportResult[]>([]);
  const [failures, setFailures] = useState<BatchExportResult['failures']>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [includeChangeReport, setIncludeChangeReport] = useState(false);
  const [reportPaths, setReportPaths] = useState<string[]>([]);
  const [reportErrors, setReportErrors] = useState<string[]>([]);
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
      ...(isBedrock
        ? []
        : javaVersions.map((version) => ({ edition: 'java' as const, version: version.id }))),
      ...bedrockVersions.map((version) => ({ edition: 'bedrock' as const, version: version.id })),
    ];
    return all.filter((target) => multiKeys.has(targetKey(target)));
  }, [javaVersions, bedrockVersions, multiKeys, isBedrock]);

  const activeTargets = useMemo<ExportTarget[]>(() => {
    const chosen = variant === 'single' ? targets : multiTargets;
    // Bedrock work mode never allows a Java target, even if stale state from a
    // previous project survived a mode switch while this dialog stayed open.
    return isBedrock ? chosen.filter((target) => target.edition === 'bedrock') : chosen;
  }, [variant, targets, multiTargets, isBedrock]);

  // A project mode switch while the dialog is open must drop Java targets.
  useEffect(() => {
    if (!isBedrock) return;
    setTargets((prev) => {
      const next = prev.filter((target) => target.edition === 'bedrock');
      if (next.length === prev.length) return prev;
      return next.length > 0 ? next : [{ edition: 'bedrock', version: defaultBedrock }];
    });
    setMultiKeys((prev) => {
      const next = new Set([...prev].filter((key) => key.startsWith('bedrock:')));
      return next.size === prev.size ? prev : next;
    });
  }, [isBedrock, defaultBedrock]);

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

  const collectChangeReportBaseline = async (snapshotId: string | null): Promise<ChangeReportBaseline> => {
    if (!snapshotId) return { added: info?.files.map((entry) => entry.path) ?? [], modified: [] };
    const diff = await api.snapshot.diff(snapshotId);
    return {
      added: diff.entries.filter((entry) => entry.status === 'added').map((entry) => entry.path),
      modified: diff.entries.filter((entry) => entry.status === 'modified').map((entry) => entry.path),
    };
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
    setReportPaths([]);
    setReportErrors([]);
    exportingRef.current = true;
    try {
      const autoSnapshot = settings?.autoSnapshotBeforeExport;
      const baselineId = autoSnapshot && (mode === 'incremental' || includeChangeReport)
        ? (await api.snapshot.list())[0]?.id ?? null
        : undefined;
      const reportBaseline = includeChangeReport && baselineId !== undefined
        ? await collectChangeReportBaseline(baselineId)
        : undefined;
      if (autoSnapshot) {
        setBusy('检查是否需要创建快照…');
        const snapshot = await api.snapshot.createIfChanged('导出前自动快照');
        if (snapshot) await useProjectStore.getState().refreshSnapshots();
        await useProjectStore.getState().refresh();
      }
      if (variant === 'multi') {
        setBusy(`正在导出 ${activeTargets.length} 个版本…`);
        const batch = await api.exportPack.runBatch({
          targets: activeTargets,
          mode,
          outputDir: outputDir.trim(),
          force: errors.length > 0,
          includeChangeReport,
          changeReportBaseline: reportBaseline,
          snapshotBaselineId: baselineId,
        });
        setResults(batch.results);
        setFailures(batch.failures);
        setReportPaths(batch.changeReportPath ? [batch.changeReportPath] : []);
        setReportErrors(batch.changeReportError ? [batch.changeReportError] : []);
        if (batch.failures.length === 0) {
          notify(
            'success',
            `多版本导出完成（${batch.results.length} 个导出包）`,
            [batch.outputDir, batch.changeReportPath ? `变更说明：${batch.changeReportPath}` : null]
              .filter(Boolean)
              .join('\n'),
          );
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
        collected.push(
          await api.exportPack.run({
            target,
            mode,
            force: errors.length > 0,
            includeChangeReport,
            changeReportBaseline: reportBaseline,
            snapshotBaselineId: baselineId,
          }),
        );
      }
      setResults(collected);
      const reports = [...new Set(collected.map((result) => result.changeReportPath).filter(Boolean))] as string[];
      const reportFailures = collected
        .map((result) => result.changeReportError)
        .filter((value): value is string => Boolean(value));
      setReportPaths(reports);
      setReportErrors(reportFailures);
      notify(
        'success',
        '导出完成',
        [
          ...collected.map((r) => r.outputPath),
          ...reports.map((path) => `变更说明：${path}`),
          ...reportFailures.map((message) => `变更说明生成失败：${message}`),
        ].join('\n'),
      );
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

  const projectName = info?.config.name?.trim() || '项目名';
  const packVersion = info?.config.packVersion ?? 'v1.0';
  const multiJavaTarget = isBedrock ? undefined : multiTargets.find((target) => target.edition === 'java');
  const multiBedrockTarget = multiTargets.find((target) => target.edition === 'bedrock');
  const selectedExamples = [
    multiJavaTarget ? `${projectName}-${packVersion}-java-${multiJavaTarget.version}.zip` : null,
    multiBedrockTarget
      ? `${projectName}-${packVersion}-bedrock-${multiBedrockTarget.version}.mcpack`
      : null,
  ].filter((value): value is string => Boolean(value));
  // Before anything is selected, preview both output kinds with the default
  // versions instead of falling back to a single hard-coded extension.
  const filenameExamples =
    selectedExamples.length > 0
      ? selectedExamples
      : isBedrock
        ? [`${projectName}-${packVersion}-bedrock-${bedrockVersion}.mcpack`]
        : [
            `${projectName}-${packVersion}-java-${javaVersion}.zip`,
            `${projectName}-${packVersion}-bedrock-${bedrockVersion}.mcpack`,
          ];

  const javaSelected = multiTargets.filter((target) => target.edition === 'java').length;
  const bedrockSelected = multiTargets.filter((target) => target.edition === 'bedrock').length;

  const activateIssue = (issue: ValidationIssue): void => {
    if (!issue.path) return;
    const targetPath = findProjectFilePath(issue.path);
    if (!targetPath) {
      useUiStore.getState().notify('info', '该问题不是项目内文件', issue.path);
      return;
    }
    // Close the modal after selecting the file: the modal backdrop hides the
    // editor, so the author should land directly on the offending file.
    useProjectStore.getState().setActivePath(targetPath, 'project');
    openEditorForPath(targetPath);
    onClose();
  };

  return (
    <Modal
      title={isBedrock ? '导出材质包 · 基岩工作模式' : '导出材质包'}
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
      <div ref={topRef} className="lh-export-dialog">
        {isBedrock && (
          <div className="lh-export-mode-banner" role="note">
            <strong>基岩工作模式</strong>：直接打包当前项目，不再做 Java → 基岩转换；输出扩展名为{' '}
            <code>.mcpack</code>。
          </div>
        )}
        <div className="lh-export-top">
          <div className="lh-export-field">
            <span className="lh-export-label">导出方式</span>
            <div className="lh-seg lh-export-seg" role="group" aria-label="导出方式">
              <button
                type="button"
                className={variant === 'single' ? 'active' : ''}
                aria-pressed={variant === 'single'}
                onClick={() => changeVariant('single')}
              >
                单版本
              </button>
              <button
                type="button"
                className={variant === 'multi' ? 'active' : ''}
                aria-pressed={variant === 'multi'}
                onClick={() => changeVariant('multi')}
              >
                多版本批量
              </button>
            </div>
            <p className="lh-export-hint">
              {variant === 'single' ? '逐个版本选择保存位置。' : '一次写入同一输出文件夹。'}
            </p>
          </div>
          <div className="lh-export-field">
            <span className="lh-export-label">导出内容</span>
            <div className="lh-export-mode-row">
              <span className="lh-export-mode-value">
                {mode === 'full'
                  ? '全量导出（默认）——包含项目内全部可导出文件'
                  : '增量导出（仅已标记/哈希有变化的文件）'}
              </span>
            </div>
            <button
              type="button"
              className="lh-export-mode-link"
              aria-pressed={mode === 'incremental'}
              aria-label={mode === 'full' ? '改为增量导出' : '恢复全量导出'}
              onClick={() => setMode(mode === 'full' ? 'incremental' : 'full')}
            >
              {mode === 'full'
                ? '改为增量导出（只导出已标记或哈希有变化的文件）'
                : '恢复全量导出'}
            </button>
          </div>
          <div className="lh-export-field is-wide">
            <span className="lh-export-label">变更说明</span>
            <label className="lh-export-check">
              <input
                type="checkbox"
                checked={includeChangeReport}
                onChange={(event) => setIncludeChangeReport(event.target.checked)}
              />
              <span>同时导出变更说明 TXT</span>
            </label>
            <p className="lh-export-hint">
              {includeChangeReport
                ? '导出成功后，在导出文件所在目录生成一份新增 / 修改清单（相对最新快照比较）。'
                : '默认不生成；勾选后会在导出文件所在目录追加一份 TXT，失败不影响材质包导出。'}
            </p>
          </div>
        </div>

        {variant === 'single' ? (
          <>
            <div className={`lh-export-editions${isBedrock ? ' is-single' : ''}`}>
              {!isBedrock && (
                <section
                  className={`lh-export-edition${includeJava ? '' : ' is-off'}`}
                  aria-label="Java 版导出设置"
                >
                  <div className="lh-export-edition-head">
                    <span className="lh-export-edition-title">Java 版</span>
                    <span className="lh-export-edition-ext">.zip</span>
                  </div>
                  <label className="lh-export-check">
                    <input
                      type="checkbox"
                      checked={includeJava}
                      onChange={(e) => setTarget('java', e.target.checked ? javaVersion : null)}
                    />
                    <span>导出 Java 版</span>
                  </label>
                  <select
                    className="lh-select lh-export-select"
                    aria-label="Java 版导出目标"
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
                  <p className="lh-export-edition-hint">按所选版本写入 pack_format，导出为 .zip 文件。</p>
                </section>
              )}

              <section
                className={`lh-export-edition${includeBedrock ? '' : ' is-off'}`}
                aria-label="基岩版导出设置"
              >
                <div className="lh-export-edition-head">
                  <span className="lh-export-edition-title">基岩版</span>
                  <span className="lh-export-edition-ext">.mcpack</span>
                </div>
                <label className="lh-export-check">
                  <input
                    type="checkbox"
                    checked={includeBedrock}
                    disabled={isBedrock}
                    onChange={(e) => setTarget('bedrock', e.target.checked ? bedrockVersion : null)}
                  />
                  <span>{isBedrock ? '导出基岩版（工作模式已锁定）' : '导出基岩版'}</span>
                </label>
                <select
                  className="lh-select lh-export-select"
                  aria-label="基岩版导出目标"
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
                <p className="lh-export-edition-hint">
                  {isBedrock
                    ? '基岩工作模式直接打包当前项目，不再转换，导出为 .mcpack 文件。'
                    : '自动生成 manifest.json 与地形贴图索引，导出为 .mcpack 文件。'}
                </p>
              </section>
            </div>

            <div className="lh-export-note">
              {isBedrock ? (
                <>
                  当前为基岩工作模式：导出直接打包项目根目录，不再生成 Java 版目标；输出文件扩展名为{' '}
                  <code>.mcpack</code>。
                </>
              ) : (
                <>
                  单版本模式每个选中版本会弹出一次保存位置；需要一次性导出多个版本请切换到
                  <strong> 多版本批量</strong>。
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="lh-export-note">
              {isBedrock ? (
                <>
                  <p>
                    基岩工作模式直接打包当前项目，不再转换；一次导出{' '}
                    <strong>{multiTargets.length}</strong> 个版本，每个版本生成独立 <code>.mcpack</code>{' '}
                    文件，统一写入下方文件夹，已有同名文件时自动追加序号，不会覆盖。
                  </p>
                  <p>
                    文件名示例：
                    {filenameExamples.map((name, index) => (
                      <span key={name}>
                        {index > 0 ? ' / ' : ' '}
                        <code>{name}</code>
                      </span>
                    ))}
                    。
                  </p>
                </>
              ) : (
                <>
                  <p>
                    一次导出 <strong>{multiTargets.length}</strong> 个版本：每个版本生成独立文件（Java .zip / 基岩
                    .mcpack），统一写入下方文件夹，已有同名文件时自动追加序号，不会覆盖。
                  </p>
                  <p>
                    文件名示例：
                    {filenameExamples.map((name, index) => (
                      <span key={name}>
                        {index > 0 ? ' / ' : ' '}
                        <code>{name}</code>
                      </span>
                    ))}
                    。
                  </p>
                  <p>需要「一个包兼容多版本」时，请先在 设置 → 版本兼容 中配置 overlays，再导出对应版本。</p>
                </>
              )}
            </div>

            <div className="lh-export-output">
              <span className="lh-export-inline-label">输出文件夹</span>
              <input
                className="lh-mono"
                value={outputDir}
                placeholder="选择或输入多版本导出文件夹"
                aria-label="多版本导出文件夹"
                onChange={(e) => setOutputDir(e.target.value)}
              />
              <button type="button" className="lh-btn ghost" onClick={() => void browseOutput()}>
                浏览…
              </button>
            </div>

            {!isBedrock && (
              <>
                <div className="lh-export-toolbar">
                  <span className="lh-export-section-title">Java 版本</span>
                  <span className="lh-export-hint">已选 {javaSelected}</span>
                  <span className="lh-export-toolbar-spacer" />
                  <button type="button" className="lh-btn ghost sm" onClick={selectJavaInRange}>
                    按兼容范围选择
                  </button>
                  <button type="button" className="lh-btn ghost sm" onClick={selectAllJava}>
                    全选
                  </button>
                  <button type="button" className="lh-btn ghost sm" onClick={clearJava}>
                    清空
                  </button>
                </div>

                <div className="lh-export-search">
                  <input
                    className="lh-mono"
                    placeholder="搜索 Java 版本…"
                    aria-label="搜索 Java 版本"
                    value={versionQuery}
                    onChange={(e) => setVersionQuery(e.target.value)}
                  />
                  <span className="lh-export-hint">{visibleJava.length} 个版本</span>
                </div>

                <div className="lh-export-version-grid" role="group" aria-label="Java 版本选择">
                  {visibleJava.map((version) => {
                    const key = `java:${version.id}`;
                    return (
                      <label
                        key={key}
                        className="lh-version-option lh-export-version-option"
                        title={`pack_format ${version.packFormat}`}
                      >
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
                  {visibleJava.length === 0 && (
                    <span className="lh-export-version-empty">没有匹配的 Java 版本</span>
                  )}
                </div>
              </>
            )}

            <div className="lh-export-toolbar">
              <span className="lh-export-section-title">基岩版本</span>
              <span className="lh-export-hint">
                已选 {bedrockSelected} / {bedrockVersions.length}
              </span>
              <span className="lh-export-toolbar-spacer" />
              <button
                type="button"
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
            <div
              className="lh-export-version-grid is-bedrock"
              role="group"
              aria-label="基岩版本选择"
            >
              {bedrockVersions.map((version) => {
                const key = `bedrock:${version.id}`;
                return (
                  <label key={key} className="lh-version-option lh-export-version-option">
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

        {error && (
          <div className="lh-inline-error lh-export-error" role="alert">
            {error}
          </div>
        )}

        <div className="lh-export-report">
          <div className="lh-export-report-head">
            <span className="lh-export-section-title">校验报告</span>
            {validation && (
              <div className="lh-export-report-counts" aria-label="校验问题数量">
                <span className={`lh-export-count is-error${errors.length === 0 ? ' is-zero' : ''}`}>
                  错误 {errors.length}
                </span>
                <span className={`lh-export-count is-warning${warnings.length === 0 ? ' is-zero' : ''}`}>
                  警告 {warnings.length}
                </span>
              </div>
            )}
            {validation && (
              <span className="lh-export-hint lh-export-report-summary">
                {validation.counts.included} / {validation.counts.total} 个文件将被打包
                {variant === 'multi' && ` · ${activeTargets.length} 个版本`}
              </span>
            )}
          </div>

          {!validation ? (
            <div className="lh-export-report-empty is-pending">等待校验…</div>
          ) : (
            <div className="lh-export-report-scroll">
              {errors.length === 0 && warnings.length === 0 && (
                <div className="lh-export-report-empty">校验通过，没有错误或警告。</div>
              )}

              {errors.length > 0 && (
                <>
                  <div className="lh-export-issue-group is-error">
                    错误 <span>{errors.length}</span>
                  </div>
                  {errors.map((issue, index) => (
                    <IssueRow key={`${issue.code}-${index}`} issue={issue} onActivate={activateIssue} />
                  ))}
                </>
              )}

              {warnings.length > 0 && (
                <>
                  <div className="lh-export-issue-group is-warning">
                    警告 <span>{warnings.length}</span>
                  </div>
                  {warnings.map((issue, index) => (
                    <IssueRow key={`${issue.code}-${index}`} issue={issue} onActivate={activateIssue} />
                  ))}
                </>
              )}
              {validation.issues.some((issue) => issue.code === 'overlay.inactive') && (
                <>
                  <div className="lh-export-issue-group">版本专用文件夹</div>
                  {validation.issues.filter((issue) => issue.code === 'overlay.inactive').map((issue, index) => (
                    <IssueRow key={`${issue.code}-${index}`} issue={issue} onActivate={activateIssue} />
                  ))}
                </>
              )}

              {validation.dropped.length > 0 && (
                <ReportList title={`基岩版将丢弃（${validation.dropped.length}）`} items={validation.dropped} limit={60} />
              )}
              {validation.skipped.length > 0 && (
                <ReportList title={`跳过的资源（${validation.skipped.length}）`} items={validation.skipped} limit={80} />
              )}
              {validation.autoIncluded.length > 0 && (
                <ReportList
                  title={`哈希核对后自动补入（${validation.autoIncluded.length}）`}
                  items={validation.autoIncluded}
                  limit={40}
                />
              )}
            </div>
          )}
        </div>

        {results.length > 0 && (
          <section className="lh-export-results" aria-label="导出结果">
            <div className="lh-export-results-head">
              <span className="lh-export-section-title">导出结果</span>
              <span className="lh-export-hint">{results.length} 个导出包</span>
            </div>
            <div className="lh-export-table-scroll">
              <table className="lh-table lh-export-results-table">
                <colgroup>
                  <col className="lh-export-col-target" />
                  <col className="lh-export-col-count" />
                  <col className="lh-export-col-size" />
                  <col className="lh-export-col-path" />
                  <col className="lh-export-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">目标</th>
                    <th scope="col" className="is-num">
                      文件数
                    </th>
                    <th scope="col" className="is-num">
                      大小
                    </th>
                    <th scope="col">路径</th>
                    <th scope="col" className="is-actions">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((result) => (
                    <tr key={`${result.target.edition}-${result.target.version}`}>
                      <td>
                        <span className={`lh-export-edition-pill is-${result.target.edition}`}>
                          {result.target.edition === 'java' ? 'Java' : '基岩'}
                        </span>
                        <span className="lh-export-result-version">{result.target.version}</span>
                      </td>
                      <td className="is-num">{result.fileCount}</td>
                      <td className="is-num">{formatBytes(result.bytes)}</td>
                      <td>
                        <span className="lh-export-result-path" title={result.outputPath}>
                          {result.outputPath}
                        </span>
                      </td>
                      <td className="is-actions">
                        <button
                          type="button"
                          className="lh-btn sm ghost"
                          onClick={() => void api.shell.showItemInFolder(result.outputPath)}
                        >
                          打开
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {(reportPaths.length > 0 || reportErrors.length > 0) && (
          <section className="lh-export-report-files" aria-label="变更说明">
            <div className="lh-export-results-head">
              <span className="lh-export-section-title">变更说明 TXT</span>
              <span className="lh-export-hint">
                {reportPaths.length > 0 ? `已生成 ${reportPaths.length} 份` : '生成失败，材质包导出不受影响'}
              </span>
            </div>
            {reportPaths.map((path) => (
              <div className="lh-export-report-file" key={path}>
                <code title={path}>{path}</code>
                <button type="button" className="lh-btn sm ghost" onClick={() => void api.shell.openPath(path)}>
                  查看
                </button>
                <button type="button" className="lh-btn sm ghost" onClick={() => void api.shell.showItemInFolder(path)}>
                  定位
                </button>
              </div>
            ))}
            {reportErrors.map((message, index) => (
              <div className="lh-export-report-error" key={`${message}-${index}`}>
                变更说明生成失败：{message}
              </div>
            ))}
          </section>
        )}

        {failures.length > 0 && (
          <section className="lh-export-failures" aria-label="导出失败">
            <div className="lh-export-section-title is-danger">失败（{failures.length}）</div>
            {failures.map((failure) => (
              <div key={`${failure.target.edition}-${failure.target.version}`} className="lh-export-failure">
                {failure.target.edition === 'java' ? 'Java' : '基岩'} {failure.target.version}：{failure.message}
              </div>
            ))}
          </section>
        )}
      </div>
    </Modal>
  );
}

function IssueRow({
  issue,
  onActivate,
}: {
  issue: ValidationIssue;
  onActivate(issue: ValidationIssue): void;
}): React.ReactElement {
  const projectPath = findProjectFilePath(issue.path);
  const hasPath = Boolean(issue.path?.trim());
  const clickable = hasPath;

  const activate = (): void => {
    if (clickable) onActivate(issue);
  };

  return (
    <div
      className={`lh-export-issue is-${issue.severity}${clickable ? ' is-clickable' : ''}`}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={
        hasPath
          ? projectPath
            ? `在编辑器中打开：${issue.path}`
            : `该路径不是项目内文件：${issue.path}`
          : issue.code
      }
      onClick={clickable ? activate : undefined}
      onKeyDown={
        clickable
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                activate();
              }
            }
          : undefined
      }
    >
      <span className={`lh-export-issue-badge is-${issue.severity}`} title={issue.code}>
        {severityLabel(issue.severity)}
      </span>
      <div className="lh-export-issue-body">
        <span className="lh-export-issue-message">{issue.message}</span>
        {issue.path && (
          <span className="lh-export-issue-path">
            <span className="lh-export-issue-path-text">{issue.path}</span>
            {projectPath && (
              <span className="lh-export-issue-path-action" aria-hidden="true">
                打开 ↗
              </span>
            )}
          </span>
        )}
        <span className="lh-export-issue-advice">建议：{adviceForIssue(issue)}</span>
      </div>
    </div>
  );
}
