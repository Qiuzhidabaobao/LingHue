// In-app asset clipboard for "copy texture / copy model" → paste workflows.
//
// This deliberately does NOT touch the OS clipboard: the source of truth is the
// project-relative path, and the consumer (texture canvas / model panel) reads
// the bytes through the existing project APIs. That keeps copy-paste working
// without extra IPC and without embedding large image data in clipboard state.

import { create } from 'zustand';

export type CopiedAssetKind = 'texture' | 'model';

export interface CopiedAsset {
  kind: CopiedAssetKind;
  /** Project-relative path (`assets/...`), POSIX separators. */
  path: string;
  /** Last path segment, used in toasts / menus. */
  name: string;
  copiedAt: number;
}

interface AssetClipboardState {
  asset: CopiedAsset | null;
  copy(asset: { kind: CopiedAssetKind; path: string }): void;
  clear(): void;
}

/** True for the asset kinds that can be copied from the project tree. */
export function assetKindFromPath(path: string | null | undefined): CopiedAssetKind | null {
  if (!path) return null;
  const value = path.replace(/\\/g, '/');
  if (/\.png$/i.test(value)) return 'texture';
  if (/(^|\/)(models|blockstates)\/.+\.json$/i.test(value)) return 'model';
  return null;
}

export function assetBaseName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] ?? path;
}

export const useAssetClipboardStore = create<AssetClipboardState>((set) => ({
  asset: null,
  copy(asset) {
    set({
      asset: {
        kind: asset.kind,
        path: asset.path.replace(/\\/g, '/'),
        name: assetBaseName(asset.path),
        copiedAt: Date.now(),
      },
    });
  },
  clear() {
    set({ asset: null });
  },
}));

/** Convenience for callers that already know the kind. */
export function copyAsset(kind: CopiedAssetKind, path: string): void {
  useAssetClipboardStore.getState().copy({ kind, path });
}
