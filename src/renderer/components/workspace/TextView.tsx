import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import {
  baseName,
  extensionOf,
  readTextFileContent,
  writeTextFileContent,
} from '../../utils/textFile';
import { formatBytes } from '../../utils/image';

type Phase = 'idle' | 'loading' | 'ready' | 'binary' | 'error';

/** Plain-text editor for lang / mcmeta / txt / json and other project text. */
export function TextView(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const notify = useUiStore((s) => s.notify);
  const openEditor = useUiStore((s) => s.openEditor);

  const [phase, setPhase] = useState<Phase>('idle');
  const [text, setText] = useState('');
  const [bytes, setBytes] = useState(0);
  const [baseline, setBaseline] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  // 切换编辑器会卸载本组件：离开前把未保存草稿写盘一次，避免静默丢失。
  const saveRef = useRef<() => Promise<void>>(async () => undefined);

  const path = activePath;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSaveError(null);
    setSavedAt(null);

    if (!path) {
      setPhase('idle');
      setText('');
      setBaseline('');
      setBytes(0);
      return () => {
        cancelled = true;
      };
    }

    setPhase('loading');
    void readTextFileContent(path)
      .then((content) => {
        if (cancelled) return;
        setBytes(content.bytes);
        if (content.binary) {
          setText('');
          setBaseline('');
          setPhase('binary');
          return;
        }
        setText(content.text);
        setBaseline(content.text);
        setPhase('ready');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(errorMessage(err));
        setPhase('error');
      });

    return () => {
      cancelled = true;
    };
  }, [path, reloadToken]);

  const dirty = phase === 'ready' && text !== baseline;
  const encodedBytes = useMemo(() => new TextEncoder().encode(text).byteLength, [text]);
  const lineCount = useMemo(() => (text ? text.split('\n').length : 0), [text]);

  const reload = (): void => {
    if (dirty && !window.confirm('放弃当前未保存的修改并重新读取磁盘文件？')) return;
    setReloadToken((token) => token + 1);
  };

  const handleSave = async (): Promise<void> => {
    if (!path || phase !== 'ready' || !dirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await writeTextFileContent(path, text);
      setBaseline(text);
      setBytes(new TextEncoder().encode(text).byteLength);
      setSavedAt(new Date().toLocaleTimeString());
      await useProjectStore.getState().refresh();
      notify('success', '文本已保存', path);
    } catch (err) {
      setSaveError(errorMessage(err));
      notify('error', '保存文本失败', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  saveRef.current = handleSave;
  useEffect(() => {
    return () => {
      // handleSave 内部检查 path / phase / dirty，未修改时不会写盘。
      void saveRef.current();
    };
  }, []);

  if (!path) {
    return (
      <div className="lh-doc-view">
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">≡</div>
          <div>从左侧文件树选择一个文本文件</div>
          <div className="lh-hint">支持 .json / .mcmeta / .lang / .txt 等 UTF-8 文本。</div>
        </div>
      </div>
    );
  }

  return (
    <div className="lh-doc-view">
      <header className="lh-doc-head">
        <span className="lh-doc-title">文本</span>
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

      {phase === 'binary' && (
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">{extensionOf(path).toUpperCase() || 'BIN'}</div>
          <div>{baseName(path)} 是二进制 / 图片文件，不能用文本编辑器修改。</div>
          <div className="lh-hint">
            {bytes > 0 ? `${formatBytes(bytes)} · ` : ''}
            {/\.png$/i.test(path) ? '请使用「贴图」编辑器打开。' : '请使用对应的专用编辑器打开。'}
          </div>
          {/\.png$/i.test(path) && (
            <button type="button" className="lh-doc-btn primary" onClick={() => openEditor('texture')}>
              用贴图编辑器打开
            </button>
          )}
        </div>
      )}

      {phase === 'loading' && (
        <div className="lh-doc-loading">
          <div className="lh-spinner" />
          <span>正在读取文本…</span>
        </div>
      )}

      {phase === 'error' && (
        <div className="lh-doc-error">
          <div className="lh-inline-error">读取文件失败：{error}</div>
        </div>
      )}

      {phase === 'ready' && (
        <>
          <textarea
            className="lh-text-area"
            value={text}
            spellCheck={false}
            wrap="off"
            aria-label={`${baseName(path)} 文本内容`}
            onChange={(event) => setText(event.target.value)}
          />
          <footer className="lh-text-foot">
            <span>UTF-8</span>
            <span className="lh-text-foot-sep" />
            <span>{lineCount} 行</span>
            <span className="lh-text-foot-sep" />
            <span>{dirty ? `${formatBytes(encodedBytes)}（未保存）` : formatBytes(bytes)}</span>
            <span className="lh-doc-spacer" />
            <span>{dirty ? '有未保存的修改' : '已与磁盘同步'}</span>
          </footer>
        </>
      )}
    </div>
  );
}
