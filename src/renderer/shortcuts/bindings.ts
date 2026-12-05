// Pure shortcut binding helpers: canonical strings, matching, conflict checks
// and the localStorage format. No React/DOM-only types live here so the module
// can be imported by the Node-based unit tests.

import {
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  type ShortcutScope,
  getShortcutAction,
} from './actions';

export const SHORTCUT_STORAGE_KEY = 'linghue.shortcuts.v1';
export const SHORTCUT_STORAGE_VERSION = 1;

/** Minimal shape of a keyboard event, compatible with DOM and React events. */
export interface ShortcutEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export interface ParsedBinding {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export interface StoredShortcuts {
  version: number;
  bindings: Record<string, string>;
}

export interface LoadedShortcuts {
  /** Fully resolved bindings for every registered action. */
  bindings: Record<string, string>;
  /** Human-readable warnings for invalid / duplicate stored values. */
  issues: string[];
}

const MODIFIER_ALIASES: Record<string, 'Ctrl' | 'Alt' | 'Shift'> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  cmd: 'Ctrl',
  command: 'Ctrl',
  meta: 'Ctrl',
  win: 'Ctrl',
  super: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
};

const MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
]);

const NAMED_KEYS: Record<string, string> = {
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  escape: 'Escape',
  esc: 'Escape',
  delete: 'Delete',
  del: 'Delete',
  backspace: 'Backspace',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  space: 'Space',
  spacebar: 'Space',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert',
  contextmenu: 'ContextMenu',
  printscreen: 'PrintScreen',
  pause: 'Pause',
};

/** Canonical display/matching token for a key ("b" → "B", "plus" → "="). */
function canonicalKeyToken(token: string): string | null {
  const value = token.trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (lower === 'plus' || value === '+') return '=';
  if (value === '_') return '-';
  if (NAMED_KEYS[lower]) return NAMED_KEYS[lower];
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(value)) return `F${Number(value.slice(1))}`;
  if (value.length === 1) {
    if (/[a-z]/i.test(value)) return value.toUpperCase();
    return value;
  }
  return null;
}

/** Key token for a KeyboardEvent.key, or null when the event is a modifier. */
function canonicalEventKey(key: string): string | null {
  if (!key) return null;
  if (MODIFIER_KEYS.has(key)) return null;
  if (key === 'Unidentified' || key === 'Dead' || key === 'Process') return null;
  if (key === ' ') return 'Space';
  return canonicalKeyToken(key);
}

/**
 * Maps a keyboard event to the canonical persistence string.
 * Returns `null` for modifier-only presses so recording can keep waiting.
 *
 * Windows note: Meta is normalised to Ctrl. Shift is dropped for `+` / `_`
 * because those symbols already require Shift on most layouts.
 */
export function eventToBinding(event: ShortcutEventLike): string | null {
  const key = canonicalEventKey(event.key);
  if (!key) return null;
  const ctrl = event.ctrlKey || event.metaKey;
  const alt = event.altKey;
  const shift = event.key === '+' || event.key === '_' ? false : event.shiftKey;
  const parts: string[] = [];
  if (ctrl) parts.push('Ctrl');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** Parses a canonical combo. Returns null for invalid input; empty is unbound. */
export function parseBinding(combo: string): ParsedBinding | null {
  const trimmed = combo.trim();
  if (!trimmed) return null;

  let tokens = trimmed.split('+').map((token) => token.trim());
  let keyToken: string | undefined;

  // A literal plus key arrives as a trailing empty token ("Ctrl++"); because
  // eventToBinding canonicalises plus to "=" we only accept the common forms
  // defensively for configured defaults / storage.
  if (tokens.length >= 2 && tokens[tokens.length - 1] === '') {
    if (tokens[tokens.length - 2] === '') {
      tokens = tokens.slice(0, -2);
      keyToken = '+';
    } else {
      return null;
    }
  } else {
    keyToken = tokens.pop();
  }

  if (!keyToken) return null;
  const key = canonicalKeyToken(keyToken);
  if (!key) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  for (const token of tokens) {
    if (!token) return null;
    const modifier = MODIFIER_ALIASES[token.toLowerCase()];
    if (!modifier) return null;
    if (modifier === 'Ctrl') ctrl = true;
    else if (modifier === 'Alt') alt = true;
    else shift = true;
  }
  return { ctrl, alt, shift, key };
}

function serializeParsed(parsed: ParsedBinding): string {
  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  parts.push(parsed.key);
  return parts.join('+');
}

/**
 * Returns the canonical form of a user/stored combo.
 * - `''` means "explicitly unbound".
 * - `null` means the combo is invalid / unparseable.
 */
export function normalizeBinding(combo: string): string | null {
  if (!combo.trim()) return '';
  const parsed = parseBinding(combo);
  if (!parsed) return null;
  return serializeParsed(parsed);
}

/** True when the event exactly matches the binding's modifiers and key. */
export function bindingMatchesEvent(binding: string, event: ShortcutEventLike): boolean {
  if (!binding) return false;
  const parsed = parseBinding(binding);
  if (!parsed) return false;
  const eventKey = canonicalEventKey(event.key);
  if (!eventKey) return false;
  const ctrl = event.ctrlKey || event.metaKey;
  const shift = event.key === '+' || event.key === '_' ? false : event.shiftKey;
  return (
    parsed.ctrl === ctrl &&
    parsed.alt === event.altKey &&
    parsed.shift === shift &&
    parsed.key.toLowerCase() === eventKey.toLowerCase()
  );
}

const KEY_DISPLAY: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Space: 'Space',
  Delete: 'Delete',
  Backspace: 'Backspace',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

/** Human-readable combo for `<kbd>` elements ("Ctrl + Shift + S"). */
export function formatBinding(combo: string): string {
  const parsed = parseBinding(combo);
  if (!parsed) return combo.trim();
  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  parts.push(KEY_DISPLAY[parsed.key] ?? parsed.key);
  return parts.join(' + ');
}

/** All registered actions with their default bindings (fresh object). */
export function createDefaultBindings(): Record<string, string> {
  const bindings: Record<string, string> = {};
  for (const action of SHORTCUT_ACTIONS) bindings[action.id] = action.defaultBinding;
  return bindings;
}

/** global overlaps every scope; otherwise only the same scope conflicts. */
export function scopesOverlap(a: ShortcutScope, b: ShortcutScope): boolean {
  return a === 'global' || b === 'global' || a === b;
}

function findConflictAgainst(
  actionId: string,
  scope: ShortcutScope,
  combo: string,
  resolve: (other: ShortcutAction) => string,
): ShortcutAction | null {
  for (const other of SHORTCUT_ACTIONS) {
    if (other.id === actionId) continue;
    if (!scopesOverlap(scope, other.scope)) continue;
    if (normalizeBinding(resolve(other)) === combo) return other;
  }
  return null;
}

/**
 * Finds a conflicting action for `combo` under the current effective bindings.
 * Returns null when the combo is free / empty.
 */
export function findBindingConflict(
  bindings: Record<string, string>,
  actionId: string,
  combo: string,
): ShortcutAction | null {
  const action = getShortcutAction(actionId);
  const normalized = normalizeBinding(combo);
  if (!action || !normalized) return null;
  return findConflictAgainst(actionId, action.scope, normalized, (other) => {
    return bindings[other.id] ?? other.defaultBinding;
  });
}

/**
 * Loads the persisted format. Missing entries use defaults, unknown entries
 * (removed actions) are ignored, and invalid / duplicate values fall back to
 * the default with a reported issue.
 */
export function loadShortcuts(raw: string | null | undefined): LoadedShortcuts {
  const defaults = createDefaultBindings();
  const bindings: Record<string, string> = { ...defaults };
  const issues: string[] = [];

  if (!raw || !raw.trim()) return { bindings, issues };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    issues.push('快捷键配置无法解析，已恢复全部默认值。');
    return { bindings, issues };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as StoredShortcuts).version !== SHORTCUT_STORAGE_VERSION ||
    !(parsed as StoredShortcuts).bindings ||
    typeof (parsed as StoredShortcuts).bindings !== 'object'
  ) {
    issues.push('快捷键配置版本不受支持，已恢复全部默认值。');
    return { bindings, issues };
  }

  const stored = (parsed as StoredShortcuts).bindings;
  /** Overrides accepted during this pass; used to resolve duplicates in order. */
  const accepted: Record<string, string> = {};

  for (const action of SHORTCUT_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(stored, action.id)) continue;
    const value = stored[action.id];
    if (typeof value !== 'string') {
      issues.push(`「${action.label}」的已保存快捷键无效，已恢复默认。`);
      continue;
    }
    const normalized = normalizeBinding(value);
    if (normalized === null) {
      issues.push(`「${action.label}」的已保存快捷键无法识别，已恢复默认。`);
      continue;
    }
    if (normalized === '') {
      bindings[action.id] = '';
      accepted[action.id] = '';
      continue;
    }

    // Compare against defaults of not-yet-processed actions plus overrides we
    // already accepted. This rejects a stored value that steals another
    // action's default before it can clobber that default.
    const conflict = findConflictAgainst(action.id, action.scope, normalized, (other) => {
      return accepted[other.id] ?? other.defaultBinding;
    });
    if (!conflict) {
      bindings[action.id] = normalized;
      accepted[action.id] = normalized;
      continue;
    }

    const fallback = normalizeBinding(action.defaultBinding) ?? action.defaultBinding;
    const fallbackConflict = fallback
      ? findConflictAgainst(action.id, action.scope, fallback, (other) => {
          return accepted[other.id] ?? other.defaultBinding;
        })
      : null;
    if (fallback && !fallbackConflict) {
      bindings[action.id] = fallback;
      accepted[action.id] = fallback;
      issues.push(
        `「${action.label}」的快捷键 ${formatBinding(normalized)} 与「${conflict.label}」重复，已恢复默认。`,
      );
    } else {
      bindings[action.id] = '';
      accepted[action.id] = '';
      issues.push(
        `「${action.label}」的快捷键 ${formatBinding(normalized)} 与「${conflict.label}」重复，且默认值仍冲突，已设为未绑定。`,
      );
    }
  }

  return { bindings, issues };
}

export function serializeShortcuts(bindings: Record<string, string>): string {
  const data: StoredShortcuts = {
    version: SHORTCUT_STORAGE_VERSION,
    bindings: { ...bindings },
  };
  return JSON.stringify(data);
}

interface ShortcutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function shortcutStorage(): ShortcutStorage | null {
  try {
    return (globalThis as unknown as { localStorage?: ShortcutStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function readStoredShortcutRaw(): string | null {
  try {
    return shortcutStorage()?.getItem(SHORTCUT_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/** Persists silently; storage failures must never break the UI. */
export function writeStoredShortcuts(bindings: Record<string, string>): void {
  try {
    shortcutStorage()?.setItem(SHORTCUT_STORAGE_KEY, serializeShortcuts(bindings));
  } catch {
    // Private mode / quota exceeded — the in-memory bindings still work.
  }
}
