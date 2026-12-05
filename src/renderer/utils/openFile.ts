// Chooses the workspace editor that fits a pack-relative file path.
// Shared by the project tree and the read-only vanilla-file viewer.

import { useUiStore, type WorkspaceEditor } from '../store/uiStore';

export function editorForPath(path: string): WorkspaceEditor | null {
  if (/\.png$/i.test(path)) return 'texture';
  if (/\/blockstates\/.+\.json$/i.test(path) || /(^|\/)pack\.mcmeta$/i.test(path)) return 'json';
  if (/\/models\/.+\.json$/i.test(path)) return 'model';
  if (/\.json$/i.test(path) || /\.mcmeta$/i.test(path)) return 'json';
  if (/\.(txt|lang|properties|md|markdown|ya?ml|csv|tsv|mcfunction|snbt|glsl|vert|frag)$/i.test(path)) {
    return 'text';
  }
  if (/\.(ogg|wav|mp3|flac|m4a|nbt|dat|bin|ttf|otf|woff2?)$/i.test(path)) return null;
  return 'text';
}

/** Opens the best editor for a project file (no-op for unsupported binaries). */
export function openEditorForPath(path: string): void {
  const editor = editorForPath(path);
  if (editor) useUiStore.getState().openEditor(editor);
}
