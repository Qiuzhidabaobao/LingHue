import { DEFAULT_MAP_OPTIONS, isMapEditor, type MapEditorId, type MapOptions } from './maps';

export interface MapPreset { name: string; editor: MapEditorId; options: MapOptions }
const STORE = 'linghue.texture-map-presets';

export function readMapPresets(): MapPreset[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter((preset): preset is MapPreset =>
      typeof preset?.name === 'string' && isMapEditor(preset.editor) && preset.options && typeof preset.options === 'object',
    ).map((preset) => ({ ...preset, options: { ...DEFAULT_MAP_OPTIONS, ...preset.options } }));
  } catch {
    return [];
  }
}

export function saveMapPreset(preset: MapPreset): void {
  const rest = readMapPresets().filter((candidate) => candidate.name !== preset.name || candidate.editor !== preset.editor);
  localStorage.setItem(STORE, JSON.stringify([...rest, preset]));
}

export function deleteMapPreset(name: string, editor: MapEditorId): void {
  localStorage.setItem(STORE, JSON.stringify(readMapPresets().filter((preset) => preset.name !== name || preset.editor !== editor)));
}
