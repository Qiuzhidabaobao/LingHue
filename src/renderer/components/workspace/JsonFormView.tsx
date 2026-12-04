import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import {
  baseName,
  isJsonPath,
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

function ScalarInput({
  value,
  onChange,
}: {
  value: unknown;
  onChange(next: unknown): void;
}): React.ReactElement {
  if (typeof value === 'boolean') {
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

  const [phase, setPhase] = useState<Phase>('idle');
  const [draft, setDraft] = useState<unknown>(undefined);
  const [rawText, setRawText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const path = activePath;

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
    if (!isJsonPath(path)) {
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
    if (dirty && !window.confirm('放弃当前未保存的修改并重新读取磁盘文件？')) return;
    setReloadToken((token) => token + 1);
  };

  const handleSave = async (): Promise<void> => {
    if (!path || phase !== 'ready' || !dirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const text = `${JSON.stringify(draft, null, 2)}\n`;
      await writeTextFileContent(path, text);
      setRawText(text);
      setBaseline(JSON.stringify(draft));
      setSavedAt(new Date().toLocaleTimeString());
      await useProjectStore.getState().refresh();
      notify('success', 'JSON 已保存', path);
    } catch (err) {
      setSaveError(errorMessage(err));
      notify('error', '保存 JSON 失败', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (!path) {
    return (
      <div className="lh-doc-view">
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">{'{ }'}</div>
          <div>从左侧文件树选择一个 JSON 文件</div>
          <div className="lh-hint">支持模型、blockstate、pack.mcmeta、语言文件等键值表单编辑。</div>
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
            Object.entries(draft).map(([key, value]) => (
              <JsonField
                key={key}
                label={key}
                value={value}
                keys={[key]}
                depth={0}
                onChange={updateAt}
              />
            ))
          ) : Array.isArray(draft) ? (
            <JsonField label="数组" value={draft} keys={[]} depth={0} onChange={updateAt} />
          ) : (
            <JsonField label="值" value={draft} keys={[]} depth={0} onChange={updateAt} />
          ))}
      </div>
    </div>
  );
}
