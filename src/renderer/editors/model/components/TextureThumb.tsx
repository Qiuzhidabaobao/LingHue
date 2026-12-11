// Thumbnails for the texture slots table + "open in texture editor" action.

import { useEffect, useState } from 'react';
import { textureRefToPath } from '@shared/model/modelFormat';
import { api, toBytes } from '../../../api';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { useModelSession } from '../session';

const thumbCache = new Map<string, string | null>();
const thumbPending = new Map<string, Promise<string | null>>();

function loadThumb(path: string): Promise<string | null> {
  if (thumbCache.has(path)) return Promise.resolve(thumbCache.get(path) ?? null);
  const pending = thumbPending.get(path);
  if (pending) return pending;
  const task = (async () => {
    try {
      let bytes: Uint8Array;
      try {
        bytes = toBytes(await api.project.readFile(path));
      } catch {
        // Fall back to the imported vanilla/reference pack for previewing.
        bytes = toBytes(await api.reference.readFile(path));
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
      thumbCache.set(path, url);
      return url;
    } catch {
      thumbCache.set(path, null);
      return null;
    } finally {
      thumbPending.delete(path);
    }
  })();
  thumbPending.set(path, task);
  return task;
}

/** Model file the texture editor should return to when the 模型 tab is clicked. */
function modelReturnTarget(): string | null {
  const candidates = [useModelSession.getState().path, useProjectStore.getState().activePath];
  for (const candidate of candidates) {
    if (candidate && /\/(?:models|blockstates)\/.+\.json$/i.test(candidate.replace(/\\/g, '/'))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Opens a texture reference in the texture editor panel when it resolves.
 *
 * The model path is remembered so clicking the 「模型」 workspace tab returns to
 * the model and refreshes its texture previews (round 2 requirement M1).
 */
export function openTextureInEditor(ref: string): boolean {
  const path = textureRefToPath(ref);
  if (!path) return false;
  const info = useProjectStore.getState().info;
  if (!info?.files.some((file) => file.path === path)) {
    useUiStore.getState().notify('warning', '贴图不在项目内', '可先从原版包复制到项目后再编辑');
    return false;
  }
  const returnPath = modelReturnTarget();
  if (returnPath) useUiStore.getState().setModelReturnTarget({ projectPath: info.filePath, modelPath: returnPath, texturePath: path });
  useProjectStore.getState().setActivePath(path);
  useUiStore.getState().requestPanel('texture');
  return true;
}

export function TextureThumb(props: {
  /** Direct texture reference (`block/stone`) or slot reference (`#all`). */
  ref: string | null;
  size?: number;
  onClick?: () => void;
  title?: string;
}): React.ReactElement {
  // Bare texture references default to `minecraft:` (vanilla resource location rule).
  const path = props.ref && !props.ref.startsWith('#') ? textureRefToPath(props.ref) : null;
  const [url, setUrl] = useState<string | null>(() => (path ? thumbCache.get(path) ?? null : null));

  useEffect(() => {
    if (!path) {
      setUrl(null);
      return;
    }
    let alive = true;
    void loadThumb(path).then((result) => {
      if (alive) setUrl(result);
    });
    return () => {
      alive = false;
    };
  }, [path]);

  const size = props.size ?? 22;
  if (!path) {
    return (
      <span
        className="lh-mthumb empty"
        style={{ width: size, height: size }}
        title={props.ref?.startsWith('#') ? `槽位引用 ${props.ref}（继承 / 需手动选择贴图）` : '无贴图'}
      >
        #
      </span>
    );
  }
  if (!url) {
    return (
      <span className="lh-mthumb missing" style={{ width: size, height: size }} title={`贴图不存在：${path}`}>
        !
      </span>
    );
  }
  return (
    <img
      className="lh-mthumb"
      src={url}
      width={size}
      height={size}
      alt={props.ref ?? ''}
      title={props.title ?? path}
      draggable={false}
      onClick={props.onClick}
      style={{ cursor: props.onClick ? 'pointer' : 'default' }}
    />
  );
}
