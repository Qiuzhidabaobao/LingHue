import { useEffect } from 'react';
import { useUiStore } from '../../../store/uiStore';
import { navigateQueue } from '../../../queue/queueNavigation';
import { useAssetClipboardStore } from '../../../store/clipboardStore';
import { pasteTextureFromPath } from '../state/paste';
import { useTextureEditorStore, type EditorTool } from '../state/editorStore';
import { matchesShortcut } from '../../../shortcuts';
import { isMapEditor } from '../../materialMaps/maps';

const TOOL_ACTIONS: Array<{ id: string; tool: EditorTool }> = [
  { id: 'tool.pencil', tool: 'pencil' },
  { id: 'tool.eraser', tool: 'eraser' },
  { id: 'tool.fill', tool: 'fill' },
  { id: 'tool.gradient', tool: 'gradient' },
  { id: 'tool.picker', tool: 'picker' },
  { id: 'tool.line', tool: 'line' },
  { id: 'tool.rect', tool: 'rect' },
  { id: 'tool.ellipse', tool: 'ellipse' },
  { id: 'tool.selectRect', tool: 'selectRect' },
  { id: 'tool.selectEllipse', tool: 'selectEllipse' },
  { id: 'tool.selectLasso', tool: 'selectLasso' },
  { id: 'tool.move', tool: 'move' },
  { id: 'tool.rotate', tool: 'rotate' },
  { id: 'tool.scale', tool: 'scale' },
];

function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)) return true;
  return element.isContentEditable;
}

/** Shortcuts only fire while the texture editor (or the neutral page body) owns focus. */
function isEditorContext(materialDrawing: boolean, previewDrawing: boolean): boolean {
  // The texture editor stays mounted (hidden) behind other workspaces so its
  // drafts survive; its shortcuts must not fire while the model / json / queue
  // editors are the visible one.
  const activeEditor = useUiStore.getState().activeEditor;
  if (activeEditor !== 'texture' && activeEditor !== 'animation' && !(materialDrawing && isMapEditor(activeEditor)) && !(previewDrawing && activeEditor === 'preview')) return false;
  const root = document.querySelector('.lh-tex-editor');
  if (!root) return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || active === document.documentElement) return true;
  return root.contains(active);
}

/**
 * Texture / animation editor shortcuts. Every combination is resolved through
 * the central registry, so Settings → 快捷键 changes take effect here without
 * touching this hook. Queue navigation is shared with the queue panel.
 */
export function useTextureShortcuts(materialDrawing = false, previewDrawing = false): void {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (isTyping(event.target)) return;
      if (!isEditorContext(materialDrawing, previewDrawing)) return;

      const state = useTextureEditorStore.getState();

      if (matchesShortcut(event, 'texture.undo')) {
        event.preventDefault();
        state.undo();
        return;
      }
      if (matchesShortcut(event, 'texture.redo') || matchesShortcut(event, 'texture.redoAlt')) {
        event.preventDefault();
        state.redo();
        return;
      }
      if (matchesShortcut(event, 'texture.paste')) {
        const asset = useAssetClipboardStore.getState().asset;
        // Only copied textures are pasteable; everything else keeps the
        // platform's default Ctrl+V behaviour.
        if (!asset || asset.kind !== 'texture') return;
        event.preventDefault();
        void (async () => {
          const result = await pasteTextureFromPath(asset.path);
          const notify = useUiStore.getState().notify;
          if (!result.ok) {
            notify('warning', '粘贴贴图失败', result.error);
            return;
          }
          if (result.clipped) {
            notify('info', '已按左上角粘贴，超出部分被裁剪', `${result.width}×${result.height}`);
          }
        })();
        return;
      }
      if (matchesShortcut(event, 'texture.deleteLayer')) {
        event.preventDefault();
        state.deleteLayer();
        return;
      }
      if (matchesShortcut(event, 'selection.all')) {
        event.preventDefault();
        state.selectAll();
        return;
      }
      if (matchesShortcut(event, 'selection.clear')) {
        event.preventDefault();
        state.clearSelection();
        return;
      }

      for (const entry of TOOL_ACTIONS) {
        if (!matchesShortcut(event, entry.id)) continue;
        event.preventDefault();
        useUiStore.getState().setActiveTool(entry.tool);
        return;
      }

      if (matchesShortcut(event, 'brush.smaller')) {
        event.preventDefault();
        state.nudgeBrush(-1);
        return;
      }
      if (matchesShortcut(event, 'brush.larger')) {
        event.preventDefault();
        state.nudgeBrush(1);
        return;
      }

      // Queue navigation is available both in the queue panel and while
      // editing a texture/animation item from the queue.
      if (matchesShortcut(event, 'queue.prev')) {
        event.preventDefault();
        void navigateQueue('prev');
        return;
      }
      if (matchesShortcut(event, 'queue.next')) {
        event.preventDefault();
        void navigateQueue('next');
        return;
      }
      if (matchesShortcut(event, 'queue.skip')) {
        event.preventDefault();
        void navigateQueue('skip');
        return;
      }

      if (matchesShortcut(event, 'view.zoomOut')) {
        event.preventDefault();
        state.setZoom(state.zoom / 1.2);
        return;
      }
      if (matchesShortcut(event, 'view.zoomIn')) {
        event.preventDefault();
        state.setZoom(state.zoom * 1.2);
        return;
      }
      if (matchesShortcut(event, 'view.fit') || matchesShortcut(event, 'view.fitZero')) {
        event.preventDefault();
        state.requestFit();
        return;
      }
      if (matchesShortcut(event, 'view.playback')) {
        state.togglePlayback();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [materialDrawing, previewDrawing]);
}
