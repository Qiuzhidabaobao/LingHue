import { useId, useState } from 'react';
import { BUILTIN_VERSION_DATA } from '@shared/data/versions';
import {
  MODERN_RESOURCE_PACK_FORMAT, overlayFormatRange, packSupportedRange, toFormatVersion, writeCompatibility,
  type FormatBound, type OverlayEntry, type PackMeta,
} from '@shared/packmeta';
import type { JavaVersionEntry, ProjectSessionInfo } from '@shared/types';
import { normalizePackVersion } from '@shared/packVersion';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { isJsonObject, PackMetaFields } from './PackMetaFields';
import { PackFilters, PackLanguages } from './PackMetaBasics';

interface Range {
  min: FormatBound;
  max: FormatBound;
}

function readRange(source: PackMeta['pack'] | OverlayEntry, fallback: Range): Range {
  const read = (value: unknown, defaultValue: FormatBound): FormatBound => {
    if (Array.isArray(value) && value.length >= 1 && value.length <= 2 && value.every(Number.isSafeInteger)) return value;
    return toFormatVersion(value) ?? defaultValue;
  };
  return { min: read(source.min_format, fallback.min), max: read(source.max_format, fallback.max) };
}

function validRange({ min, max }: Range): boolean {
  const [low, minorLow = 0] = Array.isArray(min) ? min : [min];
  const [high, minorHigh = Infinity] = Array.isArray(max) ? max : [max];
  return low > 0 && (low < high || (low === high && minorLow <= minorHigh));
}

function VersionSelect({ label, value, preferred, versions, onChange }: {
  label: string;
  value: FormatBound;
  preferred?: string;
  versions: JavaVersionEntry[];
  onChange(format: number): void;
}): React.ReactElement {
  const matching = typeof value === 'number' || (value[1] ?? 0) === 0
    ? versions.filter((item) => item.packFormat === toFormatVersion(value)) : [];
  const [chosen, setChosen] = useState('');
  const selected = matching.find((item) => item.id === chosen)
    ?? matching.find((item) => item.id === preferred) ?? matching[0];
  return (
    <label className="lh-field">
      <span>{label}</span>
      <select value={selected?.id ?? ''} onChange={(event) => {
        const version = versions.find((item) => item.id === event.target.value);
        if (version) {
          setChosen(version.id);
          onChange(version.packFormat);
        }
      }}>
        {!selected && <option value="" disabled>已有格式 {Array.isArray(value) ? value.join('.') : value}（请在高级模式中查看）</option>}
        {versions.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
      </select>
    </label>
  );
}

export function PackMetaEditor({ info }: { info: ProjectSessionInfo }): React.ReactElement {
  const [meta, setMeta] = useState(info.packMeta);
  const [advanced, setAdvanced] = useState(false);
  const [compatEdited, setCompatEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const versions = useProjectStore((s) => s.versions?.java) ?? BUILTIN_VERSION_DATA.java;
  const versionList = useId();
  const effectiveFormat = meta.pack?.pack_format ?? info.packFormat;
  const [range, setRangeDraft] = useState(() => readRange(meta.pack, packSupportedRange(meta) ?? { min: effectiveFormat, max: effectiveFormat }));
  const [overlays, setOverlayDrafts] = useState(() => (meta.overlays?.entries ?? []).map((entry) => ({
    entry, ...readRange(entry, overlayFormatRange(entry) ?? range),
  })));
  const setRange = (next: Range): void => {
    setCompatEdited(true);
    setRangeDraft(next);
  };
  const setOverlays = (next: typeof overlays): void => {
    setCompatEdited(true);
    setOverlayDrafts(next);
  };
  const pack = isJsonObject(meta.pack) ? meta.pack : {};
  const setPackField = (key: string, value: unknown): void => setMeta({ ...meta, pack: { ...pack, [key]: value } });
  const setTopField = (key: string, value: unknown): void => {
    const next = { ...meta };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setMeta(next);
  };
  const formatRange = advanced ? packSupportedRange(meta) : { min: toFormatVersion(range.min)!, max: toFormatVersion(range.max)! };
  const mixed = Boolean(formatRange && formatRange.min < MODERN_RESOURCE_PACK_FORMAT && formatRange.max >= MODERN_RESOURCE_PACK_FORMAT);
  const bothWritten = (pack.pack_format !== undefined || pack.supported_formats !== undefined)
    && (pack.min_format !== undefined || pack.max_format !== undefined);
  const overlayRanges = advanced
    ? (Array.isArray(meta.overlays?.entries) ? meta.overlays.entries.filter(isJsonObject).map(overlayFormatRange) : [])
    : overlays.map((row) => ({ min: toFormatVersion(row.min)!, max: toFormatVersion(row.max)! }));
  const mixedOverlay = overlayRanges.some((row) => row && row.min < MODERN_RESOURCE_PACK_FORMAT)
    && (Boolean(formatRange && formatRange.max >= MODERN_RESOURCE_PACK_FORMAT)
      || overlayRanges.some((row) => row && row.max >= MODERN_RESOURCE_PACK_FORMAT));

  const materialize = (): PackMeta => {
    if (advanced) return meta;
    if (!validRange(range) || overlays.some((row) => !validRange(row))) throw new Error('请检查游戏版本范围，最低版本不能高于最高版本。');
    const base = pack.description === undefined ? { ...meta, pack: { ...pack, description: '' } } : meta;
    return writeCompatibility(base, range.min, range.max, overlays);
  };

  const validate = (draft: PackMeta): void => {
    if (!isJsonObject(draft.pack)) throw new Error('请保留资源包基本信息（pack）对象。');
    if (draft.pack.description === undefined) throw new Error('请填写游戏里显示的介绍。');
    if (draft.pack.version !== undefined && !normalizePackVersion(draft.pack.version)) throw new Error('材质包自身的版本号请填写为 v2.5 或 v2.5.2。');
    if (draft.pack.game_version !== undefined && (typeof draft.pack.game_version !== 'string'
      || !/^[a-z0-9][a-z0-9._-]*$/i.test(draft.pack.game_version.trim()))) throw new Error('请填写有效的游戏版本，例如 1.21.4。');
    if (!advanced && isJsonObject(draft.filter) && Array.isArray(draft.filter.block)
      && draft.filter.block.some((rule: unknown) => isJsonObject(rule) && !rule.namespace && !rule.path)) {
      throw new Error('请为每条屏蔽规则填写资源来源或文件路径，以免屏蔽全部资源。');
    }
    if (!Number.isSafeInteger(draft.pack.pack_format) && (toFormatVersion(draft.pack.min_format) === null || toFormatVersion(draft.pack.max_format) === null)) {
      throw new Error('请设置资源包格式号，或同时设置最低和最高格式。');
    }
    if (draft.overlays === undefined) return;
    if (!isJsonObject(draft.overlays) || (draft.overlays.entries !== undefined && !Array.isArray(draft.overlays.entries))) {
      throw new Error('版本专用文件夹的 entries 必须是列表。');
    }
    const directories = new Set<string>();
    for (const entry of draft.overlays.entries ?? []) {
      if (!isJsonObject(entry) || typeof entry.directory !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(entry.directory)
        || entry.directory.endsWith('.') || directories.has(entry.directory.toLowerCase())) {
        throw new Error('每个版本专用文件夹需要一个不重复的目录名，例如 1.21.2。');
      }
      directories.add(entry.directory.toLowerCase());
    }
  };

  const changeMode = (nextAdvanced: boolean): void => {
    if (nextAdvanced === advanced) return;
    try {
      if (nextAdvanced) {
        if (compatEdited) setMeta(materialize());
      }
      else {
        validate(meta);
        const format = meta.pack.pack_format ?? info.packFormat;
        const nextRange = readRange(meta.pack, packSupportedRange(meta) ?? { min: format, max: format });
        setRangeDraft(nextRange);
        setOverlayDrafts((meta.overlays?.entries ?? []).map((entry) => ({
          entry, ...readRange(entry, overlayFormatRange(entry) ?? { min: format, max: format }),
        })));
      }
      setError('');
      setCompatEdited(false);
      setAdvanced(nextAdvanced);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const save = async (): Promise<void> => {
    setError('');
    setBusy(true);
    try {
      const draft = materialize();
      validate(draft);
      await useProjectStore.getState().updatePackMeta(draft);
      const saved = useProjectStore.getState().info;
      if (saved?.filePath === info.filePath) setMeta(saved.packMeta);
      setCompatEdited(false);
      useUiStore.getState().notify('success', '资源包设置已保存');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'grid', gap: 12 }}>
      <div className="lh-tabs" aria-label="资源包设置模式">
        <button className={`lh-tab ${advanced ? '' : 'active'}`} aria-pressed={!advanced} onClick={() => changeMode(false)}>简单设置</button>
        <button className={`lh-tab ${advanced ? 'active' : ''}`} aria-pressed={advanced} onClick={() => changeMode(true)}>高级表单</button>
      </div>
      {(mixed || bothWritten || mixedOverlay) && (
        <div role="status" className="lh-hint" style={{ color: 'var(--gold)' }}>
          {mixed || mixedOverlay ? '所选范围跨过新旧两种兼容格式。简单设置会同时写入需要的两套版本信息，让两代游戏各自读取。'
            : '此文件同时使用了两套版本字段，请检查两套字段声明的范围是否符合预期。'}
        </div>
      )}
      {formatRange && formatRange.min < 18 && formatRange.max > formatRange.min && (
        <div role="status" className="lh-hint">1.20.2 以前的游戏只识别一个资源包格式，不能识别版本范围或版本专用文件夹。</div>
      )}
      {advanced ? (
        <PackMetaFields label="pack.mcmeta" value={meta} onChange={(value) => setMeta(value as PackMeta)} />
      ) : (
        <>
          <label className="lh-field">
            <span>游戏里显示的介绍</span>
            {pack.description === undefined || typeof pack.description === 'string' ? (
              <textarea rows={2} value={pack.description ?? ''} onChange={(e) => setPackField('description', e.target.value)} />
            ) : <span className="lh-hint">现有介绍带有文字样式，可在高级表单中逐项修改。</span>}
          </label>
          <div className="lh-row" style={{ flexWrap: 'wrap' }}>
            <label className="lh-field"><span>材质包自身的版本号</span>
              <input value={typeof pack.version === 'string' ? pack.version : ''} placeholder="v2.5.2"
                onChange={(e) => setPackField('version', e.target.value)} />
            </label>
            <label className="lh-field"><span>主要测试的游戏版本</span>
              <input list={versionList} value={typeof pack.game_version === 'string' ? pack.game_version : ''}
                placeholder="例如 1.21.4" onChange={(e) => setPackField('game_version', e.target.value)} />
              <datalist id={versionList}>{versions.map((item) => <option key={item.id} value={item.id} />)}</datalist>
            </label>
          </div>
          <div className="lh-row" style={{ flexWrap: 'wrap' }}>
            <VersionSelect label="最低支持的游戏版本" value={range.min} preferred={meta.pack.game_version} versions={versions}
              onChange={(min) => setRange({ ...range, min })} />
            <VersionSelect label="最高支持的游戏版本" value={range.max} preferred={meta.pack.game_version} versions={versions}
              onChange={(max) => setRange({ ...range, max })} />
          </div>
          <div className="lh-section-title" style={{ padding: 0 }}>版本专用文件夹</div>
          <div className="lh-hint">只有指定范围内的游戏会读取这些文件夹。保存后会自动创建贴图、模型、方块状态和语言目录。</div>
          {overlays.map((row, i) => {
            const change = (next: typeof row): void => setOverlays(overlays.map((item, index) => index === i ? next : item));
            return (
              <div className="lh-row" key={i} style={{ flexWrap: 'wrap', alignItems: 'end' }}>
                <label className="lh-field"><span>文件夹名称</span><input value={row.entry.directory}
                  placeholder="例如 1.21.2" onChange={(e) => change({ ...row, entry: { ...row.entry, directory: e.target.value } })} /></label>
                <VersionSelect label="从游戏版本" value={row.min} versions={versions} onChange={(min) => change({ ...row, min })} />
                <VersionSelect label="到游戏版本" value={row.max} versions={versions} onChange={(max) => change({ ...row, max })} />
                <button className="lh-btn sm danger" onClick={() => setOverlays(overlays.filter((_, index) => index !== i))}>移除</button>
              </div>
            );
          })}
          <div className="lh-row" style={{ flexWrap: 'wrap' }}>
            <button className="lh-btn sm" onClick={() => setOverlays([...overlays, { entry: { directory: '' }, ...range }])}>添加版本专用文件夹</button>
            {[...new Set(info.directories.map((directory) => directory.split('/')[0]))]
              .filter((directory) => /^\d+\.\d+(\.\d+)?$/.test(directory) && !overlays.some((row) => row.entry.directory === directory))
              .map((directory) => <button key={directory} className="lh-btn sm" onClick={() => {
                const format = versions.find((item) => item.id === directory)?.packFormat;
                setOverlays([...overlays, { entry: { directory }, min: format ?? range.min, max: range.max }]);
              }}>添加已有文件夹 {directory}</button>)}
          </div>
          <PackLanguages value={meta.language} onChange={(value) => setTopField('language', value)} />
          <PackFilters value={meta.filter} onChange={(value) => setTopField('filter', value)} />
        </>
      )}
      {error && <div className="lh-hint" role="alert" style={{ color: 'var(--gold)' }}>{error}</div>}
      <div className="lh-row" style={{ justifyContent: 'flex-end' }}>
        <button className="lh-btn primary" onClick={() => void save()}>{busy ? '保存中…' : '保存资源包设置'}</button>
      </div>
    </fieldset>
  );
}
