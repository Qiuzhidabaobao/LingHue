import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useDocumentRecovery } from '../../utils/documentRecovery';
import { useDocumentSave } from '../../utils/workspaceSave';
import { isJsonLikePath, readTextFileContent, writeTextFileContent } from '../../utils/textFile';

type Phase = 'idle' | 'loading' | 'ready' | 'binary' | 'parse-error' | 'read-error' | 'unsupported';
interface Format<T> {
  kind: 'json' | 'text';
  empty: T;
  parse(text: string): T;
  serialize(value: T): string;
  disk(value: T): string;
}

const identity = (text: string) => text;
export const plainText: Format<string> = {
  kind: 'text', empty: '', parse: identity, serialize: identity, disk: identity,
};
export const jsonForm: Format<unknown> = {
  kind: 'json', empty: undefined, parse: JSON.parse,
  serialize: value => JSON.stringify(value) ?? '',
  disk: value => JSON.stringify(value, null, 2) + '\n',
};

// Keep the original bytes-as-text for guarded writes, separate from the normalized
// baseline used for dirty checks and recovery (JSON whitespace is insignificant).
export function useFileDocument<T>(format: Format<T>) {
  const path = useProjectStore(s => s.activePath);
  const projectPath = useProjectStore(s => s.info?.filePath);
  const notify = useUiStore(s => s.notify);
  const [phase, setPhase] = useState<Phase>('idle');
  const [draft, setDraft] = useState<T>(format.empty);
  const [rawText, setRawText] = useState('');
  const [baseline, setBaseline] = useState('');
  const [bytes, setBytes] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const serialized = useMemo(() => format.serialize(draft), [format, draft]);
  const dirty = phase === 'ready' && draft !== undefined && serialized !== baseline;
  const recovery = useDocumentRecovery(projectPath, path, format.kind, serialized, phase === 'ready',
    () => notify('warning', '草稿存储不可用，请手动保存', path ?? ''));
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setError(null);
    setSaveError(null);
    setSavedAt(null);
    setDraft(format.empty);
    setRawText('');
    setBaseline('');
    setBytes(0);
    if (!path) return setPhase('idle');
    if (format.kind === 'json' && !isJsonLikePath(path)) return setPhase('unsupported');
    setPhase('loading');
    void readTextFileContent(path).then(content => {
      if (current !== generation.current) return;
      setBytes(content.bytes);
      if (format.kind === 'text' && content.binary) return setPhase('binary');
      setRawText(content.text);
      try {
        const base = format.serialize(format.parse(content.text));
        setDraft(format.parse(recovery.open(base)));
        setBaseline(base);
        setPhase('ready');
      } catch (err) {
        setError(errorMessage(err));
        setPhase('parse-error');
      }
    }).catch(err => {
      if (current !== generation.current) return;
      setError(errorMessage(err));
      setPhase('read-error');
    });
    return () => { generation.current++; };
  }, [format, projectPath, path, reloadToken]);

  function reload() {
    if (dirty && !window.confirm('放弃未保存的修改并重读文件？')) return;
    recovery.active.current?.clear();
    setReloadToken(token => token + 1);
  }

  async function handleSave(): Promise<boolean> {
    if (!path || !projectPath || !dirty || saving) return !dirty;
    const current = generation.current;
    const checkpoint = recovery.active.current;
    setSaving(true);
    setSaveError(null);
    try {
      const text = format.disk(draft);
      await writeTextFileContent(path, text, { projectPath, original: rawText });
      checkpoint?.saved(serialized);
      if (generation.current === current) {
        setRawText(text);
        setBaseline(serialized);
        setBytes(new TextEncoder().encode(text).byteLength);
        setSavedAt(new Date().toLocaleTimeString());
      }
      await useProjectStore.getState().refresh();
      notify('success', format.kind === 'json' ? 'JSON 已保存' : '文本已保存', path);
      return true;
    } catch (err) {
      if (generation.current === current) setSaveError(errorMessage(err));
      notify('error', format.kind === 'json' ? '保存 JSON 失败' : '保存文本失败', errorMessage(err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  useDocumentSave(handleSave);
  useEffect(() => () => { void saveRef.current(); }, []);
  return { path, draft, setDraft, phase, error, bytes, rawText, dirty, saving, savedAt, saveError, reload, handleSave };
}

export function DocumentHeader({ doc, title, children }: {
  doc: Pick<ReturnType<typeof useFileDocument>, 'path' | 'dirty' | 'saving' | 'savedAt' | 'saveError' | 'reload' | 'handleSave'>;
  title: string;
  children?: React.ReactNode;
}) {
  const { path, dirty, saving, savedAt, saveError, reload, handleSave } = doc;
  return (
    <header className="lh-doc-head">
      <span className="lh-doc-title">{title}</span>
      <span className="lh-doc-file" title={path ?? undefined}>{path}</span>
      {dirty && <span className="lh-doc-badge is-dirty">未保存</span>}
      {!dirty && savedAt && <span className="lh-doc-badge is-saved">已保存 {savedAt}</span>}
      {saveError && <span className="lh-doc-badge is-error">{saveError}</span>}
      <span className="lh-doc-spacer" />
      {children}
      <button type="button" className="lh-doc-btn" onClick={reload} disabled={saving}>重新加载</button>
      <button type="button" className="lh-doc-btn primary" onClick={() => void handleSave()} disabled={!dirty || saving}>
        {saving ? '保存中…' : '保存'}
      </button>
    </header>
  );
}
