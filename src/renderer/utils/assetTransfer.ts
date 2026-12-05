// Drag & drop helpers shared by the project tree (drag source) and the texture
// canvas / model panel (drop targets).
//
// Internal project assets use a private MIME type carrying `{ kind, path }`.
// OS file drops (Explorer → app window) arrive through `DataTransfer.files` and
// are handled separately by each drop target.

export const ASSET_DRAG_MIME = 'application/x-linghue-asset';

export type AssetDragKind = 'texture' | 'model';

export interface AssetDragPayload {
  kind: AssetDragKind;
  /** Project-relative path with POSIX separators. */
  path: string;
}

function isAssetDragKind(value: unknown): value is AssetDragKind {
  return value === 'texture' || value === 'model';
}

/** Normalises a project path and infers the asset kind. */
export function assetDragPayload(path: string): AssetDragPayload | null {
  const value = path.replace(/\\/g, '/');
  if (/\.png$/i.test(value)) return { kind: 'texture', path: value };
  if (/(^|\/)(models|blockstates)\/.+\.json$/i.test(value)) return { kind: 'model', path: value };
  return null;
}

/** Attaches the private payload (plus a plain-text fallback for debugging). */
export function setAssetDragData(dataTransfer: DataTransfer, payload: AssetDragPayload): void {
  dataTransfer.effectAllowed = 'copy';
  dataTransfer.setData(ASSET_DRAG_MIME, JSON.stringify(payload));
  dataTransfer.setData('text/plain', payload.path);
}

/** Reads an internal project-asset drag; null for OS files or unrelated drags. */
export function readAssetDrag(dataTransfer: DataTransfer | null): AssetDragPayload | null {
  if (!dataTransfer) return null;
  let raw = '';
  try {
    raw = dataTransfer.getData(ASSET_DRAG_MIME);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AssetDragPayload>;
    if (!isAssetDragKind(parsed.kind) || typeof parsed.path !== 'string') return null;
    const path = parsed.path.replace(/\\/g, '/');
    if (!path || !assetDragPayload(path)) return null;
    return { kind: parsed.kind, path };
  } catch {
    return null;
  }
}

/** OS files dragged from Explorer (or any drag that exposes real files). */
export function droppedFiles(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];
  return Array.from(dataTransfer.files ?? []);
}

/** True when the drag carries OS files (used to show a drop hint). */
export function hasOsFileDrag(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes('Files');
}

/** Adds a `dragover`-friendly drop effect without mutating the transfer. */
export function acceptDrop(dataTransfer: DataTransfer | null): void {
  if (dataTransfer) dataTransfer.dropEffect = 'copy';
}
