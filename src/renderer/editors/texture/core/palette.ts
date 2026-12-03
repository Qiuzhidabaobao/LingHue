// Palette parsing / serialisation helpers. Accepts both the plain "one hex per
// line" format and JSON (`["#fff"]` or `{ "palette": [...] }`).

const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeHex(value: string): string | null {
  const trimmed = value.trim().replace(/^0x/i, '#');
  const match = HEX_PATTERN.exec(trimmed);
  if (!match) return null;
  let hex = match[1].toLowerCase();
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return `#${hex}`;
}

export function normalizePalette(values: string[], max = 128): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const hex = normalizeHex(value);
    if (!hex || seen.has(hex)) continue;
    seen.add(hex);
    out.push(hex);
    if (out.length >= max) break;
  }
  return out;
}

export function parsePaletteText(text: string, max = 128): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const raw: unknown = JSON.parse(trimmed);
      if (Array.isArray(raw)) {
        return normalizePalette(raw.filter((v): v is string => typeof v === 'string'), max);
      }
      if (raw && typeof raw === 'object') {
        const record = raw as Record<string, unknown>;
        const list = record.palette ?? record.colors ?? record.recentColors;
        if (Array.isArray(list)) {
          return normalizePalette(list.filter((v): v is string => typeof v === 'string'), max);
        }
      }
    } catch {
      // Fall through to line parsing so partial / hand-written text still works.
    }
  }
  const candidates = trimmed
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !token.startsWith('//'));
  return normalizePalette(candidates, max);
}

export function serializePalette(palette: string[]): string {
  return palette.map((hex) => hex.toLowerCase()).join('\n');
}

export function paletteToJson(palette: string[]): string {
  return JSON.stringify({ palette }, null, 2);
}

export function addPaletteColor(palette: string[], hex: string, max = 128): string[] {
  const normalized = normalizeHex(hex);
  if (!normalized) return palette;
  return normalizePalette([...palette, normalized], max);
}

export function removePaletteColor(palette: string[], hex: string): string[] {
  const normalized = normalizeHex(hex);
  if (!normalized) return palette;
  return palette.filter((value) => value !== normalized);
}

/** "Recently used" list: newest first, unique, bounded. */
export function pushRecentColor(recent: string[], hex: string, max = 16): string[] {
  const normalized = normalizeHex(hex);
  if (!normalized) return recent;
  return normalizePalette([normalized, ...recent], max);
}
