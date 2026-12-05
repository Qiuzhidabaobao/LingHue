// Read-only viewer for files from the imported vanilla / reference pack.
//
// The reference index can contain every non-sound asset (textures, models,
// blockstates, lang, font, shaders, pack.mcmeta, …). Project editors always read
// the project source tree, so selecting a vanilla file must never route through
// them. This viewer reads `api.reference.readFile` directly and offers
// "复制到项目" / "复制并打开" actions.

import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { formatBytes } from '../../utils/image';
import { baseName, extensionOf, isBinaryPath } from '../../utils/textFile';
import { copyReferenceFiles } from '../../utils/referenceCopy';

type Phase = 'idle' | 'loading' | 'ready' | 'error';

const MAX_TEXT_PREVIEW = 4 * 1024 * 1024;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp)$/i;

function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 8192);
  for (let index = 0; index < limit; index += 1) {
    if (bytes[index] === 0) return true;
  }
  return false;
}

function imageMime(path: string): string {
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  if (/\.gif$/i.test(path)) return 'image/gif';
  if (/\.webp$/i.test(path)) return 'image/webp';
  if (/\.bmp$/i.test(path)) return 'image/bmp';
  return 'application/octet-stream';
}

export function ReferenceView(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);
  const activeSource = useProjectStore((s) => s.activeSource);
  const referenceFiles = useProjectStore((s) => s.referenceFiles);
  const projectFiles = useProjectStore((s) => s.info?.files);
  const setStatus = useUiStore((s) => s.setStatus);

  const path = activeSource === 'reference' ? activePath : null;
  const entry = path
    ? referenceFiles.find((file) => file.path === path || file.path.toLowerCase() === path.toLowerCase())
    : null;
  const existsInProject = Boolean(path && (projectFiles ?? []).some((file) => file.path === path));

  const [phase, setPhase] = useState<Phase>('idle');
  const [size, setSize] = useState(0);
  const [text, setText] = useState('');
  const [binary, setBinary] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const [imageZoom, setImageZoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPhase('loading');
    setError(null);
    setText('');
    setBinary(false);
    setImageUrl(null);
    setImageSize(null);
    setImageZoom(1);
    setSize(0);
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (!path) {
      setPhase('idle');
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      try {
        const bytes = toBytes(await api.reference.readFile(path));
        if (cancelled) return;
        setSize(bytes.byteLength);
        setStatus({
          file: path,
          size: formatBytes(bytes.byteLength),
          zoom: '—',
          coords: '—',
          validation: '原版参考（只读）',
        });

        if (IMAGE_EXTENSIONS.test(path)) {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(new Blob([copy], { type: imageMime(path) }));
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          objectUrlRef.current = url;
          setImageUrl(url);
          setPhase('ready');
          return;
        }

        if (isBinaryPath(path) || looksBinary(bytes)) {
          setBinary(true);
          setPhase('ready');
          return;
        }

        let content = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
        if (content.length > MAX_TEXT_PREVIEW) {
          content = `${content.slice(0, MAX_TEXT_PREVIEW)}\n\n…（文件较大，仅显示前 ${
            MAX_TEXT_PREVIEW / 1024
          } KB）`;
        }
        setText(content);
        setPhase('ready');
      } catch (err) {
        if (cancelled) return;
        setError(errorMessage(err));
        setPhase('error');
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, [path, setStatus]);

  const copy = async (open: boolean): Promise<void> => {
    if (!path || copying) return;
    setCopying(true);
    try {
      await copyReferenceFiles([path], { open });
    } finally {
      setCopying(false);
    }
  };

  if (!path) {
    return (
      <div className="lh-doc-view">
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">▤</div>
          <div>从左侧「原版文件」选择一个文件</div>
          <div className="lh-hint">
            原版文件为只读预览；支持贴图、模型、blockstate、语言、字体等全部资源。可随时复制到项目中编辑。
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lh-doc-view lh-ref-view">
      <header className="lh-doc-head">
        <span className="lh-doc-title">原版文件</span>
        <span className="lh-doc-file" title={path}>
          {path}
        </span>
        <span className="lh-doc-badge">只读</span>
        {existsInProject ? (
          <span className="lh-doc-badge is-saved" title="项目内已有同路径文件">
            项目内已存在
          </span>
        ) : null}
        <span className="lh-doc-spacer" />
        <span className="lh-ref-size">{entry ? formatBytes(entry.size) : size ? formatBytes(size) : ''}</span>
        <button type="button" className="lh-doc-btn" disabled={copying} onClick={() => void copy(false)}>
          {copying ? '复制中…' : '复制到项目'}
        </button>
        <button
          type="button"
          className="lh-doc-btn primary"
          disabled={copying}
          onClick={() => void copy(true)}
        >
          复制并打开
        </button>
      </header>

      {phase === 'loading' && (
        <div className="lh-doc-loading">
          <div className="lh-spinner" />
          <span>正在读取原版文件…</span>
        </div>
      )}

      {phase === 'error' && (
        <div className="lh-doc-error">
          <div className="lh-inline-error">读取原版文件失败：{error}</div>
          <div className="lh-hint">
            原版包可能已被移动；请到「设置 → 原版对照」重新导入，或右键该文件直接复制。
          </div>
        </div>
      )}

      {phase === 'ready' && imageUrl && (
        <div className="lh-ref-image-stage">
          <img
            src={imageUrl}
            alt={baseName(path)}
            className="lh-ref-image"
            draggable={false}
            style={
              imageSize
                ? { width: imageSize.width * imageZoom, height: imageSize.height * imageZoom }
                : undefined
            }
            onLoad={(event) => {
              const width = event.currentTarget.naturalWidth;
              const height = event.currentTarget.naturalHeight;
              setImageSize({ width, height });
              // Vanilla textures are often 16×16: upscale so they stay readable.
              setImageZoom(Math.min(48, Math.max(1, Math.floor(520 / Math.max(width, height, 1)))));
            }}
          />
          <div className="lh-ref-image-caption">
            {imageSize
              ? `${imageSize.width}×${imageSize.height}${imageZoom > 1 ? ` · ×${imageZoom}` : ''} · `
              : ''}
            {formatBytes(size)}
          </div>
        </div>
      )}

      {phase === 'ready' && binary && (
        <div className="lh-doc-empty">
          <div className="lh-doc-empty-mark">{extensionOf(path).toUpperCase() || 'BIN'}</div>
          <div>{baseName(path)} 是二进制文件，无法直接预览。</div>
          <div className="lh-hint">{formatBytes(size)} · 可复制到项目后使用对应工具处理。</div>
          <button type="button" className="lh-doc-btn primary" disabled={copying} onClick={() => void copy(false)}>
            复制到项目
          </button>
        </div>
      )}

      {phase === 'ready' && !binary && !imageUrl && (
        <>
          <pre className="lh-ref-text">{text}</pre>
          <footer className="lh-text-foot">
            <span>UTF-8</span>
            <span className="lh-text-foot-sep" />
            <span>{text ? text.split('\n').length : 0} 行</span>
            <span className="lh-text-foot-sep" />
            <span>{formatBytes(size)}</span>
            <span className="lh-doc-spacer" />
            <span>原版参考 · 只读</span>
          </footer>
        </>
      )}
    </div>
  );
}
