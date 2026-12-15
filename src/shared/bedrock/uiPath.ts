export const HUD_PATH = 'ui/hud_screen.json';

export interface UiAsset {
  data: Uint8Array;
  source: '本机原版' | 'Mojang 样例' | '样例缓存';
}

export function isScreenPath(path?: string | null): path is string {
  return !!path && /^ui\/.+\.json$/i.test(path) &&
    !/^ui\/_(ui_defs|global_variables)\.json$/i.test(path);
}
