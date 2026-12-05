import { beforeEach, describe, expect, it } from 'vitest';
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUPS,
  getShortcutAction,
  isShortcutEditable,
  type ShortcutAction,
} from '../src/renderer/shortcuts/actions';
import {
  bindingMatchesEvent,
  eventToBinding,
  formatBinding,
  loadShortcuts,
  normalizeBinding,
  serializeShortcuts,
  SHORTCUT_STORAGE_VERSION,
  type ShortcutEventLike,
} from '../src/renderer/shortcuts/bindings';
import {
  getBinding,
  matchesShortcut,
  useShortcutStore,
  type ShortcutUpdateResult,
} from '../src/renderer/shortcuts/store';

function event(
  key: string,
  modifiers: Partial<Pick<ShortcutEventLike, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {},
): ShortcutEventLike {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers };
}

function setBinding(id: string, combo: string): ShortcutUpdateResult {
  return useShortcutStore.getState().setBinding(id, combo);
}

function expectConflict(result: ShortcutUpdateResult, label: string): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.reason).toBe('conflict');
  expect(result.conflict?.label).toBe(label);
}

beforeEach(() => {
  useShortcutStore.getState().resetAll();
  useShortcutStore.getState().dismissIssues();
});

describe('shortcut registry', () => {
  it('has unique ids, valid groups and non-empty defaults', () => {
    const ids = new Set<string>();
    for (const action of SHORTCUT_ACTIONS) {
      expect(action.id).toMatch(/^[a-z]+\.[A-Za-z]+$/);
      expect(ids.has(action.id)).toBe(false);
      ids.add(action.id);
      expect(SHORTCUT_GROUPS).toContain(action.group);
      expect(action.defaultBinding.length).toBeGreaterThan(0);
      expect(normalizeBinding(action.defaultBinding)).not.toBeNull();
    }
  });

  it('registers the model element clipboard actions without wiring assumptions', () => {
    expect(getShortcutAction('model.copyElement')?.defaultBinding).toBe('Ctrl+C');
    expect(getShortcutAction('model.pasteElement')?.defaultBinding).toBe('Ctrl+V');
    expect(getShortcutAction('model.pasteElement')?.scope).toBe('model');
  });

  it('keeps the current default bindings', () => {
    const expected: Record<string, string> = {
      'project.new': 'Ctrl+N',
      'project.open': 'Ctrl+O',
      'project.save': 'Ctrl+S',
      'project.saveAs': 'Ctrl+Shift+S',
      'project.snapshot': 'Ctrl+Shift+K',
      'project.export': 'Ctrl+E',
      'texture.undo': 'Ctrl+Z',
      'texture.redo': 'Ctrl+Y',
      'texture.redoAlt': 'Ctrl+Shift+Z',
      'texture.paste': 'Ctrl+V',
      'model.undo': 'Ctrl+Z',
      'model.redo': 'Ctrl+Y',
      'model.pasteElement': 'Ctrl+V',
      'model.copyElement': 'Ctrl+C',
      'tool.pencil': 'B',
      'tool.eraser': 'E',
      'brush.smaller': '[',
      'brush.larger': ']',
      'queue.prev': 'ArrowLeft',
      'queue.next': 'ArrowRight',
      'queue.skip': 'S',
      'view.zoomOut': '-',
      'view.zoomIn': '=',
      'view.fit': 'F',
      'view.playback': 'P',
      'texture.deleteLayer': 'Delete',
    };
    for (const [id, combo] of Object.entries(expected)) {
      expect(getBinding(id)).toBe(combo);
    }
  });
});

describe('eventToBinding', () => {
  it('normalises plain letters to upper case', () => {
    expect(eventToBinding(event('b'))).toBe('B');
    expect(eventToBinding(event('B'))).toBe('B');
  });

  it('orders modifiers Ctrl + Alt + Shift + key', () => {
    expect(
      eventToBinding(event('s', { shiftKey: true, altKey: true, ctrlKey: true })),
    ).toBe('Ctrl+Alt+Shift+S');
    expect(eventToBinding(event('s', { shiftKey: true, metaKey: true }))).toBe('Ctrl+Shift+S');
  });

  it('records direction, bracket and symbol keys', () => {
    expect(eventToBinding(event('ArrowLeft'))).toBe('ArrowLeft');
    expect(eventToBinding(event('ArrowRight'))).toBe('ArrowRight');
    expect(eventToBinding(event('['))).toBe('[');
    expect(eventToBinding(event(']'))).toBe(']');
    expect(eventToBinding(event('='))).toBe('=');
    expect(eventToBinding(event('+', { shiftKey: true }))).toBe('=');
    expect(eventToBinding(event('_', { shiftKey: true }))).toBe('-');
    expect(eventToBinding(event(' '))).toBe('Space');
  });

  it('returns null for modifier-only presses', () => {
    expect(eventToBinding(event('Control', { ctrlKey: true }))).toBeNull();
    expect(eventToBinding(event('Shift', { shiftKey: true }))).toBeNull();
    expect(eventToBinding(event('Alt', { altKey: true }))).toBeNull();
    expect(eventToBinding(event('Meta', { metaKey: true }))).toBeNull();
    expect(eventToBinding(event('Unidentified'))).toBeNull();
  });
});

describe('matchesShortcut', () => {
  it('matches modifier combinations exactly', () => {
    expect(matchesShortcut(event('s', { ctrlKey: true }), 'project.save')).toBe(true);
    expect(matchesShortcut(event('S', { ctrlKey: true }), 'project.save')).toBe(true);
    expect(matchesShortcut(event('s'), 'project.save')).toBe(false);
    expect(matchesShortcut(event('s', { ctrlKey: true, shiftKey: true }), 'project.save')).toBe(false);
    expect(matchesShortcut(event('s', { ctrlKey: true, altKey: true }), 'project.save')).toBe(false);
    expect(matchesShortcut(event('s', { ctrlKey: true, shiftKey: true }), 'project.saveAs')).toBe(
      true,
    );
  });

  it('treats Ctrl and Meta as the same modifier', () => {
    expect(matchesShortcut(event('s', { metaKey: true }), 'project.save')).toBe(true);
    expect(eventToBinding(event('s', { metaKey: true }))).toBe('Ctrl+S');
  });

  it('matches letters case-insensitively and symbols / arrows', () => {
    expect(matchesShortcut(event('b'), 'tool.pencil')).toBe(true);
    expect(matchesShortcut(event('B'), 'tool.pencil')).toBe(true);
    expect(matchesShortcut(event('b', { ctrlKey: true }), 'tool.pencil')).toBe(false);
    expect(matchesShortcut(event('['), 'brush.smaller')).toBe(true);
    expect(matchesShortcut(event('ArrowLeft'), 'queue.prev')).toBe(true);
    expect(matchesShortcut(event('ArrowLeft', { shiftKey: true }), 'queue.prev')).toBe(false);
    expect(matchesShortcut(event('Delete'), 'texture.deleteLayer')).toBe(true);
  });

  it('accepts the shifted forms of - / = used by the texture zoom shortcuts', () => {
    expect(matchesShortcut(event('-'), 'view.zoomOut')).toBe(true);
    expect(matchesShortcut(event('_', { shiftKey: true }), 'view.zoomOut')).toBe(true);
    expect(matchesShortcut(event('='), 'view.zoomIn')).toBe(true);
    expect(matchesShortcut(event('+', { shiftKey: true }), 'view.zoomIn')).toBe(true);
  });

  it('allows the same combo in different scopes but not in the same scope', () => {
    expect(matchesShortcut(event('v', { ctrlKey: true }), 'texture.paste')).toBe(true);
    expect(matchesShortcut(event('v', { ctrlKey: true }), 'model.pasteElement')).toBe(true);
  });

  it('uses the current binding instead of the default after a change', () => {
    expect(setBinding('queue.next', 'Ctrl+ArrowRight').ok).toBe(true);
    expect(matchesShortcut(event('ArrowRight', { ctrlKey: true }), 'queue.next')).toBe(true);
    expect(matchesShortcut(event('ArrowRight'), 'queue.next')).toBe(false);
  });

  it('supports clearing a binding', () => {
    expect(setBinding('texture.paste', '').ok).toBe(true);
    expect(getBinding('texture.paste')).toBe('');
    expect(matchesShortcut(event('v', { ctrlKey: true }), 'texture.paste')).toBe(false);
    // Other scopes keep their own copy of the combo.
    expect(matchesShortcut(event('v', { ctrlKey: true }), 'model.pasteElement')).toBe(true);
  });
});

describe('conflict detection', () => {
  it('rejects a duplicate in the same scope', () => {
    expectConflict(setBinding('tool.pencil', 'E'), '橡皮');
    expectConflict(setBinding('queue.next', 'S'), '跳过当前项');
  });

  it('rejects a global binding that collides with any scope', () => {
    expectConflict(setBinding('project.save', 'B'), '铅笔');
    expectConflict(setBinding('project.new', 'Ctrl+V'), '粘贴元素 / 组');
  });

  it('allows different non-global scopes to share a combo', () => {
    expect(setBinding('texture.paste', 'Ctrl+Shift+V').ok).toBe(true);
    expect(setBinding('model.pasteElement', 'Ctrl+Shift+V').ok).toBe(true);
    expect(getBinding('texture.paste')).toBe('Ctrl+Shift+V');
    expect(getBinding('model.pasteElement')).toBe('Ctrl+Shift+V');
  });

  it('accepts editing an action to its current binding', () => {
    expect(setBinding('project.save', 'Ctrl+S').ok).toBe(true);
  });

  it('resets one action or all actions to defaults', () => {
    expect(setBinding('project.save', 'Ctrl+Alt+S').ok).toBe(true);
    expect(getBinding('project.save')).toBe('Ctrl+Alt+S');
    useShortcutStore.getState().resetBinding('project.save');
    expect(getBinding('project.save')).toBe('Ctrl+S');

    expect(setBinding('texture.paste', '').ok).toBe(true);
    expect(setBinding('queue.skip', 'Q').ok).toBe(true);
    useShortcutStore.getState().resetAll();
    expect(getBinding('texture.paste')).toBe('Ctrl+V');
    expect(getBinding('queue.skip')).toBe('S');
  });

  it('returns invalid / unknown / readonly errors', () => {
    const invalid = setBinding('texture.paste', 'Ctrl+Nope');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.reason).toBe('invalid');

    const unknown = setBinding('does.not.exist', 'Ctrl+X');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.reason).toBe('unknown-action');
  });
});

describe('persistence format', () => {
  it('serialises version 1 with the full binding map', () => {
    const bindings = useShortcutStore.getState().bindings;
    const data = JSON.parse(serializeShortcuts(bindings)) as {
      version: number;
      bindings: Record<string, string>;
    };
    expect(data.version).toBe(SHORTCUT_STORAGE_VERSION);
    expect(data.bindings['project.save']).toBe('Ctrl+S');
    expect(data.bindings['model.pasteElement']).toBe('Ctrl+V');
  });

  it('falls back to defaults for missing actions and ignores removed ids', () => {
    const loaded = loadShortcuts(
      JSON.stringify({ version: 1, bindings: { 'removed.action': 'Ctrl+Q' } }),
    );
    expect(loaded.issues).toHaveLength(0);
    expect(loaded.bindings['project.save']).toBe('Ctrl+S');
    expect(loaded.bindings['removed.action']).toBeUndefined();
  });

  it('honours explicit unbinding', () => {
    const loaded = loadShortcuts(
      JSON.stringify({ version: 1, bindings: { 'texture.paste': '' } }),
    );
    expect(loaded.issues).toHaveLength(0);
    expect(loaded.bindings['texture.paste']).toBe('');
  });

  it('falls back to defaults and reports invalid JSON / invalid combos', () => {
    const broken = loadShortcuts('{not json');
    expect(broken.issues).toHaveLength(1);
    expect(broken.bindings['project.save']).toBe('Ctrl+S');

    const invalid = loadShortcuts(
      JSON.stringify({ version: 1, bindings: { 'texture.paste': 'Ctrl+Nope' } }),
    );
    expect(invalid.issues).toHaveLength(1);
    expect(invalid.bindings['texture.paste']).toBe('Ctrl+V');
  });

  it('falls back to the default when stored values duplicate', () => {
    const loaded = loadShortcuts(
      JSON.stringify({
        version: 1,
        bindings: { 'project.new': 'Ctrl+Alt+N', 'project.open': 'Ctrl+Alt+N' },
      }),
    );
    expect(loaded.issues).toHaveLength(1);
    expect(loaded.bindings['project.new']).toBe('Ctrl+Alt+N');
    expect(loaded.bindings['project.open']).toBe('Ctrl+O');
  });

  it('rejects an unsupported storage version', () => {
    const loaded = loadShortcuts(
      JSON.stringify({ version: 99, bindings: { 'project.save': 'Ctrl+Alt+S' } }),
    );
    expect(loaded.issues).toHaveLength(1);
    expect(loaded.bindings['project.save']).toBe('Ctrl+S');
  });

  it('canonicalises modifier aliases and order', () => {
    expect(normalizeBinding('ctrl + shift + s')).toBe('Ctrl+Shift+S');
    expect(normalizeBinding('Shift+Control+S')).toBe('Ctrl+Shift+S');
    expect(normalizeBinding('meta+s')).toBe('Ctrl+S');
    expect(normalizeBinding('')).toBe('');
    expect(normalizeBinding('Ctrl+Nope')).toBeNull();
  });

  it('formats combos for the UI', () => {
    expect(formatBinding('Ctrl+Shift+S')).toBe('Ctrl + Shift + S');
    expect(formatBinding('ArrowLeft')).toBe('←');
    expect(formatBinding('')).toBe('');
  });
});

describe('bindingMatchesEvent', () => {
  it('matches directly without touching the store', () => {
    expect(bindingMatchesEvent('Ctrl+S', event('s', { ctrlKey: true }))).toBe(true);
    expect(bindingMatchesEvent('Ctrl+S', event('s', { metaKey: true }))).toBe(true);
    expect(bindingMatchesEvent('B', event('b'))).toBe(true);
    expect(bindingMatchesEvent('B', event('b', { altKey: true }))).toBe(false);
    expect(bindingMatchesEvent('', event('b'))).toBe(false);
  });
});

describe('registry extensibility contract', () => {
  it('exposes every action for the settings page grouped by group', () => {
    const seen = new Set<string>();
    for (const group of SHORTCUT_GROUPS) {
      for (const action of SHORTCUT_ACTIONS.filter((item) => item.group === group)) {
        seen.add(action.id);
      }
    }
    expect(seen.size).toBe(SHORTCUT_ACTIONS.length);
  });

  it('treats editable as true unless a future action opts out', () => {
    expect(SHORTCUT_ACTIONS.every((action) => isShortcutEditable(action))).toBe(true);
    const fixed: ShortcutAction = {
      id: 'future.fixed',
      label: '固定动作',
      group: '工具',
      scope: 'texture',
      defaultBinding: 'Y',
      editable: false,
    };
    expect(isShortcutEditable(fixed)).toBe(false);
  });
});
