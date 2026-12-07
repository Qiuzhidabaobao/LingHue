// Chooses the workspace editor that fits a pack-relative file path.
// Shared by the project tree and the read-only vanilla-file viewer.

import type { Edition } from '@shared/types';
import { useProjectStore } from '../store/projectStore';
import { useUiStore, type WorkspaceEditor } from '../store/uiStore';
import { projectWorkMode } from './workMode';

export function editorForPath(path: string, workMode: Edition = 'java'): WorkspaceEditor | null {
  if (workMode === 'bedrock') {
    // Native Bedrock layout: no Java `assets/` tree and no Java 3D model editor.
    // PNGs are textures, language files are plain text, every JSON (manifest,
    // blocks, textures/*.json, models/**/*.json) uses the JSON editor.
    if (/\.png$/i.test(path)) return 'texture';
    if (/\.lang$/i.test(path)) return 'text';
    if (/\.json$/i.test(path)) return 'json';
    return 'text';
  }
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
export function openEditorForPath(path: string, workMode?: Edition): void {
  // Callers that do not know the mode (queue navigation, reference copy…) let
  // the open project decide, so Bedrock JSON never lands in the Java model editor.
  const mode = workMode ?? projectWorkMode(useProjectStore.getState().info);
  const editor = editorForPath(path, mode);
  if (editor) useUiStore.getState().openEditor(editor);
}
