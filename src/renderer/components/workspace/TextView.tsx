import { useMemo } from 'react';
import { useUiStore } from '../../store/uiStore';
import { baseName, extensionOf } from '../../utils/textFile';
import { formatBytes } from '../../utils/image';
import { DocumentHeader, plainText, useFileDocument } from './useFileDocument';

export function TextView(): React.ReactElement {
  const openEditor = useUiStore(s => s.openEditor);
  const doc = useFileDocument(plainText);
  const { path, draft: text, setDraft: setText, bytes, dirty, phase, error } = doc;
  const encodedBytes = useMemo(() => new TextEncoder().encode(text).byteLength, [text]);
  const lineCount = useMemo(() => (text ? text.split('\n').length : 0), [text]);

  if (!path) {
    return (
      <div className="lh-doc-view">
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">≡</div>
          <div>请选择 UTF-8 文本文件</div>
        </div>
      </div>
    );
  }

  return (
    <div className="lh-doc-view">
      <DocumentHeader doc={doc} title="文本" />

      {phase === 'binary' && (
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">{extensionOf(path).toUpperCase() || 'BIN'}</div>
          <div>{baseName(path)} 无法作为文本编辑。</div>
          <div className="lh-hint">
            {bytes > 0 ? `${formatBytes(bytes)} · ` : ''}
            {/\.png$/i.test(path) ? '请在「贴图」中打开。' : '请切换编辑器。'}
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

      {phase === 'read-error' && (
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
