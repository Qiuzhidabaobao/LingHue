import { useDocumentSave } from '../../utils/workspaceSave';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useQueueStore } from '../../store/queueStore';
import { QueueAdvanceActions } from '../queue/QueueAdvanceActions';
import { navigateQueue } from '../../queue/queueNavigation';
import {
  baseName,
  isJsonLikePath,
  readTextFileContent,
  writeTextFileContent,
} from '../../utils/textFile';

type Phase = 'idle' | 'loading' | 'ready' | 'parse-error' | 'read-error' | 'unsupported';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Immutable deep write; `keys` addresses the node from the JSON root. */
function setIn(root: unknown, keys: Array<string | number>, value: unknown): unknown {
  if (keys.length === 0) return value;
  const [head, ...rest] = keys;
  const key = String(head);
  if (Array.isArray(root)) {
    const copy = root.slice();
    const index = Number(head);
    copy[index] = setIn(copy[index], rest, value);
    return copy;
  }
  if (isRecord(root)) {
    return { ...root, [key]: setIn(root[key], rest, value) };
  }
  return root;
}

function defaultArrayItem(items: unknown[]): unknown {
  const sample = items[0];
  if (typeof sample === 'number') return 0;
  if (typeof sample === 'boolean') return false;
  if (sample === null) return null;
  return '';
}

function scalarKind(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export function ScalarInput({
  value,
  onChange,
}: {
  value: unknown;
  onChange(next: unknown): void;
}): React.ReactElement {  if (typeof value === 'boolean') {
    return (
      <label className="lh-json-bool">
        <input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />
        <span>{value ? 'true' : 'false'}</span>
      </label>
    );
  }
  if (typeof value === 'number') {
    return (
      <input
        className="lh-json-input lh-json-input-number"
        type="number"
        step="any"
        value={Number.isFinite(value) ? value : 0}
        onChange={(event) => {
          const next = event.target.valueAsNumber;
          onChange(Number.isNaN(next) ? 0 : next);
        }}
      />
    );
  }
  if (typeof value === 'string') {
    return (
      <input
        className="lh-json-input"
        type="text"
        value={value}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return <span className="lh-json-null">null</span>;
}

type NewKeyKind = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';

function defaultValueForKind(kind: NewKeyKind): unknown {
  switch (kind) {
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'object':
      return {};
    case 'array':
      return [];
    case 'null':
      return null;
    default:
      return '';
  }
}

/** Inline "new config item" form used by object nodes and the JSON root. */
export function AddKeyRow({
  existing,
  onAdd,
  arrayItem = false,
}: {
  existing: string[];
  onAdd(key: string, value: unknown): void;
  arrayItem?: boolean;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [kind, setKind] = useState<NewKeyKind>('string');
  const [error, setError] = useState('');

  const submit = (): void => {
    const clean = key.trim();
    if (!arrayItem && !clean) {
      setError('请输入键名');
      return;
    }
    if (existing.includes(clean)) {
      setError('该键已存在');
      return;
    }
    onAdd(clean, defaultValueForKind(kind));
    setKey('');
    setKind('string');
    setError('');
    setOpen(false);
  };

  if (!open) {
    return (
      <button type="button" className="lh-json-addkey-btn" onClick={() => setOpen(true)}>
        {arrayItem ? '＋ 添加一项' : '＋ 新建配置项'}
      </button>
    );
  }

  return (
    <div className="lh-json-addkey">
      {!arrayItem && <input
        autoFocus
        className="lh-json-input lh-json-addkey-name"
        value={key}
        placeholder="键名，例如 variants"
        onChange={(event) => {
          setKey(event.target.value);
          setError('');
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') submit();
          if (event.key === 'Escape') setOpen(false);
        }}
      />}
      <select
        className="lh-json-addkey-kind"
        value={kind}
        onChange={(event) => setKind(event.target.value as NewKeyKind)}
      >
        <option value="string">文本</option>
        <option value="number">数字</option>
        <option value="boolean">布尔</option>
        <option value="object">对象</option>
        <option value="array">数组</option>
        <option value="null">null</option>
      </select>
      <button type="button" className="lh-json-addkey-confirm" onClick={submit}>
        添加
      </button>
      <button type="button" className="lh-json-addkey-cancel" onClick={() => setOpen(false)}>
        取消
      </button>
      {error && <span className="lh-json-addkey-error">{error}</span>}
    </div>
  );
}

interface JsonFieldProps {
  label: string;
  value: unknown;
  keys: Array<string | number>;
  depth: number;
  onChange(keys: Array<string | number>, value: unknown): void;
}

function JsonField({ label, value, keys, depth, onChange }: JsonFieldProps): React.ReactElement {
  const arrayValue: unknown[] | null = Array.isArray(value) ? (value as unknown[]) : null;
  const objectValue: Record<string, unknown> | null = isRecord(value) ? value : null;

  if (!arrayValue && !objectValue) {
    return (
      <div className="lh-json-row">
        <span className="lh-json-key" title={label}>
          {label}
        </span>
        <span className="lh-json-kind">{scalarKind(value)}</span>
        <div className="lh-json-value">
          <ScalarInput value={value} onChange={(next) => onChange(keys, next)} />
        </div>
      </div>
    );
  }

  const items = arrayValue ?? [];
  const isArrayContainer = arrayValue !== null;
  const entries: Array<[string, unknown]> = isArrayContainer
    ? items.map((item, index) => [String(index), item])
    : Object.entries(objectValue ?? {});
  // Only flat arrays of primitives get add/remove controls; structural arrays
  // stay read-only in shape so the form cannot silently rewrite the schema.
  const canGrow =
    isArrayContainer && items.every((item) => !Array.isArray(item) && !isRecord(item));

  return (
    <section className={`lh-json-group${depth > 0 ? ' is-nested' : ''}`}>
      <header className="lh-json-group-head">
        <span className="lh-json-key">{label}</span>
        <span className="lh-json-kind">
          {isArrayContainer ? `数组 · ${items.length} 项` : `对象 · ${entries.length} 个键`}
        </span>
        <span className="lh-json-spacer" />
        {canGrow && (
          <button
            type="button"
            className="lh-json-add"
            title="添加一项"
            onClick={() => onChange(keys, [...items, defaultArrayItem(items)])}
          >
            ＋ 添加
          </button>
        )}
      </header>
      <div className="lh-json-group-body">
        {entries.length === 0 && (
          <div className="lh-json-empty">{isArrayContainer ? '空数组' : '空对象'}</div>
        )}
        {entries.map(([key, item]) =>
          isArrayContainer && canGrow ? (
            <div className="lh-json-row" key={key}>
              <span className="lh-json-key">[{key}]</span>
              <span className="lh-json-kind">{scalarKind(item)}</span>
              <div className="lh-json-value">
                <ScalarInput
                  value={item}
                  onChange={(next) => {
                    const copy = items.slice();
                    copy[Number(key)] = next;
                    onChange(keys, copy);
                  }}
                />
              </div>
              <button
                type="button"
                className="lh-json-remove"
                title="删除该项"
                aria-label={`删除第 ${key} 项`}
                onClick={() => onChange(keys, items.filter((_, index) => index !== Number(key)))}
              >
                ✕
              </button>
            </div>
          ) : (
            <JsonField
              key={key}
              label={isArrayContainer ? `[${key}]` : key}
              value={item}
              keys={[...keys, isArrayContainer ? Number(key) : key]}
              depth={depth + 1}
              onChange={onChange}
            />
          ),
        )}
        {!isArrayContainer && (
          <AddKeyRow
            existing={Object.keys(objectValue ?? {})}
            onAdd={(key, value) => onChange([...keys, key], value)}
          />
        )}
      </div>
    </section>
  );
}

/**
 * Editable form view for a project JSON file (pack.mcmeta, blockstates, models,
 * lang files…). Parsing failures fall back to a read-only raw-text view so the
 * file is still inspectable.
 */
export function JsonFormView(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const notify = useUiStore((s) => s.notify);
  const queueTotal = useQueueStore((s) => s.queue.length);
  const queueIndex = useQueueStore((s) => s.index);
  const queuePosition = queueTotal === 0 ? 0 : Math.min(queueIndex + 1, queueTotal);

  const [phase, setPhase] = useState<Phase>('idle');
  const [draft, setDraft] = useState<unknown>(undefined);
  const [rawText, setRawText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  // 切换编辑器会卸载本组件：离开前把未保存的 JSON 草稿写盘一次。
  const saveRef = useRef<() => Promise<boolean>>(async () => true);

  const path = activePath;
  const projectPath = useProjectStore(s=>s.info?.filePath);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSaveError(null);
    setSavedAt(null);

    if (!path) {
      setPhase('idle');
      setDraft(undefined);
      setRawText('');
      return () => {
        cancelled = true;
      };
    }
    if (!isJsonLikePath(path)) {
      setPhase('unsupported');
      setDraft(undefined);
      setRawText('');
      return () => {
        cancelled = true;
      };
    }

    setPhase('loading');
    void readTextFileContent(path)
      .then((content) => {
        if (cancelled) return;
        setRawText(content.text);
        try {
          const parsed = JSON.parse(content.text) as unknown;
          setDraft(parsed);
          setBaseline(JSON.stringify(parsed));
          setPhase('ready');
        } catch (err) {
          setDraft(undefined);
          setError(errorMessage(err));
          setPhase('parse-error');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setRawText('');
        setError(errorMessage(err));
        setPhase('read-error');
      });

    return () => {
      cancelled = true;
    };
  }, [path, reloadToken]);

  const dirty = useMemo(
    () => phase === 'ready' && draft !== undefined && JSON.stringify(draft) !== baseline,
    [phase, draft, baseline],
  );

  const updateAt = useCallback((keys: Array<string | number>, value: unknown): void => {
    setDraft((current: unknown) => setIn(current, keys, value));
  }, []);

  const reload = (): void => {
    if (dirty && !window.confirm('放弃未保存的修改并重读文件？')) return;
    setReloadToken((token) => token + 1);
  };

  const handleSave = async (): Promise<boolean> => {
    if (!path || phase !== 'ready' || !dirty || saving) return !dirty;
    setSaving(true);
    setSaveError(null);
    try {
      const text = `${JSON.stringify(draft, null, 2)}\n`;
      if (!projectPath) return false;
      await writeTextFileContent(path, text, {projectPath, original:rawText});
      setRawText(text);
      setBaseline(JSON.stringify(draft));
      setSavedAt(new Date().toLocaleTimeString());
      await useProjectStore.getState().refresh();
      notify('success', 'JSON 已保存', path);
      return true;
    } catch (err) {
      setSaveError(errorMessage(err));
      notify('error', '保存 JSON 失败', errorMessage(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  saveRef.current = handleSave;
  useDocumentSave(handleSave);
  useEffect(() => {
    return () => {
      // handleSave 内部检查 path / phase / dirty，未修改时不会写盘。
      void saveRef.current();
    };
  }, []);

  /** Saves the dirty JSON draft, then steps the persisted drawing queue. */
  const navigateQueueFromJson = async (direction: 'prev' | 'next'): Promise<void> => {
    if (dirty) {
      const saved = await handleSave();
      if (!saved) {
        notify('warning', '已取消翻页', 'JSON 保存失败，请检查错误');
        return;
      }
    }
    await navigateQueue(direction, { saveCurrent: false });
  };

  if (!path) {
    return (
      <div className="lh-doc-view">
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">{'{ }'}</div>
          <div>请选择 JSON 文件</div>
        </div>
      </div>
    );
  }

  if (phase === 'unsupported') {
    return (
      <div className="lh-doc-view">
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">{'{ }'}</div>
          <div>{baseName(path)} 不是 JSON 文件</div>
          <div className="lh-hint">请切换到「文本」标签查看或编辑该文件。</div>
        </div>
      </div>
    );
  }

  return (
    <div className="lh-doc-view">
      <header className="lh-doc-head">
        <span className="lh-doc-title">JSON 表单</span>
        <span className="lh-doc-file" title={path}>
          {path}
        </span>
        {dirty && <span className="lh-doc-badge is-dirty">未保存</span>}
        {!dirty && savedAt && <span className="lh-doc-badge is-saved">已保存 {savedAt}</span>}
        {saveError && <span className="lh-doc-badge is-error">{saveError}</span>}
        <span className="lh-doc-spacer" />
        <span className="lh-doc-queue-nav">
          <span className="lh-hint">
            {queueTotal > 0 ? `绘制队列 ${queuePosition} / ${queueTotal}` : '无绘制队列'}
          </span>
          <button
            type="button"
            className="lh-doc-btn"
            disabled={queuePosition <= 1}
            title="上一项（保存当前 JSON 后翻页）"
            onClick={() => void navigateQueueFromJson('prev')}
          >
            ◀ 上一项
          </button>
          <button
            type="button"
            className="lh-doc-btn"
            disabled={queueTotal === 0 || queuePosition >= queueTotal}
            title="下一项（保存当前 JSON 后翻页）"
            onClick={() => void navigateQueueFromJson('next')}
          >
            下一项 ▶
          </button>
          <QueueAdvanceActions saveCurrent={async () => !dirty || await handleSave()} />
        </span>
        <button type="button" className="lh-doc-btn" onClick={reload} disabled={saving}>
          重新加载
        </button>
        <button
          type="button"
          className="lh-doc-btn primary"
          onClick={() => void handleSave()}
          disabled={!dirty || saving}
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </header>

      <div className="lh-doc-body lh-json-body">
        {phase === 'loading' && (
          <div className="lh-doc-loading">
            <div className="lh-spinner" />
            <span>正在读取 JSON…</span>
          </div>
        )}

        {phase === 'read-error' && (
          <div className="lh-doc-error">
            <div className="lh-inline-error">读取文件失败：{error}</div>
          </div>
        )}

        {phase === 'parse-error' && (
          <>
            <div className="lh-doc-error">
              <div className="lh-inline-error">JSON 解析失败：{error}</div>
              <div className="lh-hint">表单不可用，下面是只读的原始文本。</div>
            </div>
            <pre className="lh-json-raw">{rawText}</pre>
          </>
        )}

        {phase === 'ready' &&
          (isRecord(draft) ? (
            <>
              {Object.entries(draft).map(([key, value]) => (
                <JsonField
                  key={key}
                  label={key}
                  value={value}
                  keys={[key]}
                  depth={0}
                  onChange={updateAt}
                />
              ))}
              <AddKeyRow
                existing={Object.keys(draft)}
                onAdd={(key, value) =>
                  setDraft((current: unknown) => ({ ...(isRecord(current) ? current : {}), [key]: value }))
                }
              />
            </>
          ) : Array.isArray(draft) ? (
            <JsonField label="数组" value={draft} keys={[]} depth={0} onChange={updateAt} />
          ) : (
            <JsonField label="值" value={draft} keys={[]} depth={0} onChange={updateAt} />
          ))}
      </div>
    </div>
  );
}
