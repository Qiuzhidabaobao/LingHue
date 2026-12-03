import { useEffect, useState } from 'react';
import { animationMetaPath, parseAnimationMeta } from '@shared/animation';
import type { ParsedAnimation } from '@shared/animation';
import { api, errorMessage, toBytes } from '../../api';
import { notify } from '../../store/uiStore';
import { loadProjectTexture, loadReferenceTexture, splitAnimationFrames } from '../../utils/texture';
import type { LoadedTexture } from '../../utils/texture';
import { planAnimationFrames } from './previewMath';
import type { FramePlan } from './previewMath';

export type AnimationAvailability = 'idle' | 'loading' | 'ready' | 'none' | 'error';

export interface PreviewAssets {
  /** Path these assets were loaded for (guards against stale one-frame paints). */
  path: string | null;
  texture: LoadedTexture | null;
  animation: ParsedAnimation | null;
  frames: HTMLCanvasElement[] | null;
  plan: FramePlan | null;
  loading: boolean;
  error: string | null;
  animationStatus: AnimationAvailability;
  /** Human readable reason shown when the animation mode is unavailable. */
  animationNote: string | null;
}

const EMPTY_ASSETS: PreviewAssets = {
  path: null,
  texture: null,
  animation: null,
  frames: null,
  plan: null,
  loading: false,
  error: null,
  animationStatus: 'idle',
  animationNote: null,
};

function isPngPath(path: string | null): path is string {
  return typeof path === 'string' && /\.png$/i.test(path);
}

/**
 * Loads the active texture plus its optional `*.png.mcmeta` animation and
 * slices the sprite sheet. Every async step is guarded by a cancelled flag so
 * quickly switching files cannot paint stale results.
 */
export function usePreviewAssets(activePath: string | null): PreviewAssets {
  const [assets, setAssets] = useState<PreviewAssets>(EMPTY_ASSETS);

  useEffect(() => {
    if (!isPngPath(activePath)) {
      setAssets(EMPTY_ASSETS);
      return;
    }

    let cancelled = false;
    setAssets({ ...EMPTY_ASSETS, path: activePath, loading: true, animationStatus: 'loading' });

    void (async () => {
      let texture: LoadedTexture;
      try {
        texture = await loadProjectTexture(activePath);
      } catch (err) {
        if (cancelled) return;
        const message = errorMessage(err);
        notify('error', '贴图预览加载失败', `${activePath}：${message}`);
        setAssets({ ...EMPTY_ASSETS, path: activePath, error: message });
        return;
      }
      if (cancelled) return;

      setAssets({ ...EMPTY_ASSETS, path: activePath, texture, loading: false, animationStatus: 'loading' });

      let metaBytes: Uint8Array | null = null;
      try {
        metaBytes = toBytes(await api.project.readFile(animationMetaPath(activePath)));
      } catch {
        // Missing .mcmeta is the normal case, not an error worth a toast.
        metaBytes = null;
      }
      if (cancelled) return;

      if (!metaBytes) {
        setAssets((prev) =>
          prev.texture === texture
            ? { ...prev, animationStatus: 'none', animationNote: '该贴图没有 .mcmeta 动画定义' }
            : prev,
        );
        return;
      }

      let animation: ParsedAnimation | null = null;
      try {
        const raw: unknown = JSON.parse(new TextDecoder('utf-8').decode(metaBytes));
        animation = parseAnimationMeta(raw);
      } catch (err) {
        if (cancelled) return;
        const message = errorMessage(err);
        notify('warning', '动画元数据无法解析', `${animationMetaPath(activePath)}：${message}`);
        setAssets((prev) =>
          prev.texture === texture ? { ...prev, animationStatus: 'error', animationNote: `mcmeta 解析失败：${message}` } : prev,
        );
        return;
      }

      if (!animation) {
        setAssets((prev) =>
          prev.texture === texture
            ? { ...prev, animationStatus: 'none', animationNote: 'mcmeta 中没有 animation 段' }
            : prev,
        );
        return;
      }

      try {
        const plan = planAnimationFrames(texture.width, texture.height, animation);
        const frames = splitAnimationFrames(texture.canvas, plan.count, plan.frameWidth, plan.frameHeight);
        setAssets((prev) =>
          prev.texture === texture
            ? { ...prev, animation, frames, plan, animationStatus: 'ready', animationNote: null }
            : prev,
        );
      } catch (err) {
        if (cancelled) return;
        const message = errorMessage(err);
        notify('warning', '动画帧切分失败', `${activePath}：${message}`);
        setAssets((prev) =>
          prev.texture === texture ? { ...prev, animationStatus: 'error', animationNote: `切帧失败：${message}` } : prev,
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activePath]);

  return assets;
}

export type ReferenceStatus = 'idle' | 'loading' | 'ready' | 'missing';

export interface ReferenceTextureState {
  status: ReferenceStatus;
  texture: LoadedTexture | null;
}

const EMPTY_REFERENCE: ReferenceTextureState = { status: 'idle', texture: null };

/**
 * Lazily loads the vanilla texture with the same path for side-by-side /
 * overlay comparison (§4.5 / §4.6). Missing files are expected, so they are
 * reported inline rather than as error toasts.
 */
export function useReferenceTexture(
  activePath: string | null,
  enabled: boolean,
  readable: boolean,
): ReferenceTextureState {
  const [state, setState] = useState<ReferenceTextureState>(EMPTY_REFERENCE);

  useEffect(() => {
    if (!enabled || !isPngPath(activePath) || !readable) {
      setState(EMPTY_REFERENCE);
      return;
    }

    let cancelled = false;
    setState({ status: 'loading', texture: null });

    void (async () => {
      try {
        const texture = await loadReferenceTexture(activePath);
        if (!cancelled) setState({ status: 'ready', texture });
      } catch {
        if (!cancelled) setState({ status: 'missing', texture: null });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activePath, enabled, readable]);

  return state;
}
