import { useEffect } from 'react';
import { useUiStore } from '../../../store/uiStore';
import { useQueueStore } from '../../../store/queueStore';
import { useTextureEditorStore, type EditorTool } from '../state/editorStore';

const TOOL_KEYS: Record<string, EditorTool> = {
  b: 'pencil',
  e: 'eraser',
  g: 'fill',
  i: 'picker',
  l: 'line',
  r: 'rect',
  v: 'move',
};

function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)) return true;
  return element.isContentEditable;
}

/** Shortcuts only fire while the texture editor (or the neutral page body) owns focus. */
function isEditorContext(): boolean {
  const root = document.querySelector('.lh-tex-editor');
  if (!root) return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || active === document.documentElement) return true;
  return root.contains(active);
}

/**
 * Global editor shortcuts (§4.3). Ctrl+S / Ctrl+N / Ctrl+O / Ctrl+E stay owned
 * by App; this hook only handles editor-specific combinations plus queue nav.
 */
export function useTextureShortcuts(): void {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (isTyping(event.target)) return;
      if (!isEditorContext()) return;

      const mod = event.ctrlKey || event.metaKey;
      const state = useTextureEditorStore.getState();
      if (mod) {
        const key = event.key.toLowerCase();
        if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) state.redo();
          else state.undo();
          return;
        }
        if (key === 'y') {
          event.preventDefault();
          state.redo();
          return;
        }
        return;
      }
      if (event.altKey) return;

      const key = event.key.toLowerCase();
      const tool = TOOL_KEYS[key];
      if (tool) {
        event.preventDefault();
        useUiStore.getState().setActiveTool(tool);
        return;
      }
      if (key === '[') {
        event.preventDefault();
        state.nudgeBrush(-1);
        return;
      }
      if (key === ']') {
        event.preventDefault();
        state.nudgeBrush(1);
        return;
      }
      if (key === 's') {
        event.preventDefault();
        useQueueStore.getState().skip();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        useQueueStore.getState().prev();
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        useQueueStore.getState().next();
        return;
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        state.setZoom(state.zoom / 1.2);
        return;
      }
      if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        state.setZoom(state.zoom * 1.2);
        return;
      }
      if (key === 'f' || event.key === '0') {
        event.preventDefault();
        state.requestFit();
        return;
      }
      if (key === 'm') {
        state.setMagnifier(!state.magnifier);
        return;
      }
      if (key === 'p') {
        state.togglePlayback();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}
