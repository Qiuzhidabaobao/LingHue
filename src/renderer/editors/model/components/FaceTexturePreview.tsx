// Read-only texture preview for the model workspace sidebar.
//
// A model texture reference (`block/oak_planks`, `mymod:block/x`) is resolved to
// its pack path, the PNG bytes are read through `api.project.readFile` (falling
// back to the imported vanilla/reference pack) and rendered through a blob URL.
// The white square is reserved for the "project image placeholder" state: a
// reference exists but the PNG cannot be read. A missing reference (deleted
// face, unresolved `#slot`) uses the neutral state instead so the two cases stay
// distinguishable.

import { useEffect, useMemo, useState } from 'react';
import { textureRefToPath } from '@shared/model/modelFormat';
import { api, toBytes } from '../../../api';

export type TextureUrlState = 'idle' | 'loading' | 'ready' | 'missing';

const urlCache = new Map<string, string | null>();
const urlPending = new Map<string, Promise<string | null>>();

function cacheKey(path: string, epoch: number): string {
  return `${epoch}:${path}`;
}

function loadTextureUrl(path: string, epoch: number): Promise<string | null> {
  const key = cacheKey(path, epoch);
  if (urlCache.has(key)) return Promise.resolve(urlCache.get(key) ?? null);
  const pending = urlPending.get(key);
  if (pending) return pending;
  const task = (async () => {
    try {
      let bytes: Uint8Array;
      try {
        bytes = toBytes(await api.project.readFile(path));
      } catch {
        // Vanilla textures may only exist in the imported reference pack.
        bytes = toBytes(await api.reference.readFile(path));
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
      urlCache.set(key, url);
      return url;
    } catch {
      urlCache.set(key, null);
      return null;
    } finally {
      urlPending.delete(key);
    }
  })();
  urlPending.set(key, task);
  return task;
}

/**
 * Loads the PNG behind a model texture reference.
 *
 * `epoch` mirrors `useModelSession().textureEpoch`: the model session bumps it
 * when a project texture changed on disk, which forces a fresh blob URL.
 */
export function useTextureUrl(
  textureRef: string | null,
  epoch = 0,
): { url: string | null; state: TextureUrlState } {
  const path = useMemo(
    () => (textureRef && !textureRef.startsWith('#') ? textureRefToPath(textureRef) : null),
    [textureRef],
  );
  const [url, setUrl] = useState<string | null>(() => {
    if (!path) return null;
    return urlCache.get(cacheKey(path, epoch)) ?? null;
  });
  const [state, setState] = useState<TextureUrlState>(() => {
    if (!path) return 'idle';
    const cached = urlCache.get(cacheKey(path, epoch));
    if (cached) return 'ready';
    if (cached === null) return 'missing';
    return 'loading';
  });

  useEffect(() => {
    if (!path) {
      setUrl(null);
      setState('idle');
      return;
    }
    const key = cacheKey(path, epoch);
    if (urlCache.has(key)) {
      const cached = urlCache.get(key) ?? null;
      setUrl(cached);
      setState(cached ? 'ready' : 'missing');
      return;
    }
    let alive = true;
    setUrl(null);
    setState('loading');
    void loadTextureUrl(path, epoch).then((result) => {
      if (!alive) return;
      setUrl(result);
      setState(result ? 'ready' : 'missing');
    });
    return () => {
      alive = false;
    };
  }, [path, epoch]);

  return { url, state };
}

export interface FaceTexturePreviewProps {
  /** Resolved texture reference (`block/oak_planks`), not a `#slot`. */
  textureRef: string | null;
  epoch?: number;
  /** Shown when there is no reference at all (deleted face / unresolved slot). */
  emptyText?: string;
  /** Raw reference shown under the placeholder for diagnosis. */
  detail?: string | null;
  className?: string;
  onClick?: () => void;
}

/**
 * Large square preview of the currently selected face texture.
 *
 * States:
 * - ready   → real texture bytes (pixelated, contained)
 * - loading → dark frame with “读取贴图…”
 * - missing → white project-image placeholder with the failing reference
 * - empty   → dark frame with an explicit reason (no element / deleted face)
 */
export function FaceTexturePreview(props: FaceTexturePreviewProps): React.ReactElement {
  const { url, state } = useTextureUrl(props.textureRef, props.epoch ?? 0);
  const [strip, setStrip] = useState(false);
  const className = `lh-mws-face-preview${props.className ? ` ${props.className}` : ''}`;
  const detail = props.detail ?? props.textureRef;

  useEffect(() => {
    // A new blob URL invalidates the previous strip decision.
    setStrip(false);
  }, [url]);

  if (url) {
    return (
      <div
        className={`${className} is-ready${strip ? ' is-strip' : ''}`}
        title={props.textureRef ?? undefined}
        onClick={props.onClick}
      >
        <img
          src={url}
          alt={props.textureRef ?? '面贴图'}
          draggable={false}
          onLoad={(event) => {
            const image = event.currentTarget;
            // Animated textures are vertical strips (16×64, …). Minecraft faces
            // use the first frame, so crop to it instead of showing every frame.
            setStrip(
              image.naturalWidth > 0 &&
                image.naturalHeight > image.naturalWidth &&
                image.naturalHeight % image.naturalWidth === 0,
            );
          }}
        />
      </div>
    );
  }

  if (state === 'loading') {
    return (
      <div className={`${className} is-loading`} aria-busy="true">
        <span className="lh-mws-face-preview-note">读取贴图…</span>
      </div>
    );
  }

  if (state === 'missing') {
    return (
      <div className={`${className} is-missing`} title={props.textureRef ? `贴图缺失：${props.textureRef}` : undefined}>
        <span className="lh-mws-face-preview-note">贴图缺失</span>
        {detail ? <code className="lh-mws-face-preview-code">{detail}</code> : null}
        <span className="lh-mws-face-preview-note is-small">白色方块为项目图片占位</span>
      </div>
    );
  }

  return (
    <div className={`${className} is-empty`} title={props.detail ?? undefined}>
      <span className="lh-mws-face-preview-note">{props.emptyText ?? '无贴图'}</span>
      {detail ? <code className="lh-mws-face-preview-code">{detail}</code> : null}
    </div>
  );
}

export interface TextureSlotThumbProps {
  /** Resolved texture reference, or null for an unresolved slot. */
  textureRef: string | null;
  epoch?: number;
  size?: number;
}

/** Small slot-list thumbnail (white mini square when the PNG is missing). */
export function TextureSlotThumb(props: TextureSlotThumbProps): React.ReactElement {
  const size = props.size ?? 26;
  const { url, state } = useTextureUrl(props.textureRef, props.epoch ?? 0);
  const placeholder = !url && state !== 'loading';
  return (
    <span
      className={`lh-mws-thumb${placeholder ? ' is-placeholder' : ''}`}
      style={{ width: size, height: size }}
      title={props.textureRef ?? '无贴图（占位）'}
      aria-label={props.textureRef ?? '贴图占位'}
    >
      {url ? (
        <img src={url} alt={props.textureRef ?? ''} draggable={false} />
      ) : state === 'loading' ? (
        <span className="lh-mws-thumb-mark">…</span>
      ) : (
        <span className="lh-mws-thumb-mark">{props.textureRef ? '?' : '#'}</span>
      )}
    </span>
  );
}
