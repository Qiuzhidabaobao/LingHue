// Lightweight UI state only. Never store pixels, models, undo stacks or drafts here.
interface LocalStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface PaintTools {
  tool: string;
  brush: string;
  color: string;
  symmetry: 'off' | 'horizontal' | 'vertical' | 'quad';
  onionOpacity: number;
  tilePreview: boolean;
  wrap: { x: boolean; y: boolean };
  showSeams: boolean;
}
export interface TextureView {
  width: number;
  height: number;
  frameHeight: number;
  frame: number;
  active: string;
  layers: string[];
  zoom?: number;
  pan?: { x: number; y: number };
}
type Triple = [number, number, number];
export interface CameraView { position: Triple; target: Triple }
export interface ModelView {
  count: number;
  element: number;
  faces: string[];
  hidden: number[];
  selected: number[];
}
interface View {
  treeScroll?: number;
  texture?: TextureView;
  paint?: PaintTools;
  model?: ModelView;
  camera?: CameraView;
  modelTool?: 'move' | 'rotate' | 'resize' | 'pivot';
  snap?: boolean;
  modelTab?: 'elements' | 'props';
}

const STORAGE_KEY = 'linghue.editorViews.v1';
const MAX_JSON = 800_000;
const smallNumber = (n: number) => Number.isFinite(n) && Math.abs(n) <= 1e7;
const triple = (v: Triple) => Array.isArray(v) && v.length === 3 && v.every(smallNumber);
const validList = (v: unknown): v is unknown[] => Array.isArray(v) && v.length <= 512;

// Treat disk state as untrusted. A corrupt entry should only reset that control.
function sanitize(data: View): View {
  const view: View = {};
  if (data.treeScroll !== undefined && smallNumber(data.treeScroll) && data.treeScroll >= 0) view.treeScroll = data.treeScroll;
  const { paint, texture, model, camera, modelTool, snap, modelTab } = data;
  if (paint && typeof paint.tool === 'string' && typeof paint.brush === 'string'
    && typeof paint.color === 'string' && /^#[0-9a-f]{6}$/i.test(paint.color)
    && ['off', 'horizontal', 'vertical', 'quad'].includes(paint.symmetry)
    && Number.isFinite(paint.onionOpacity) && paint.onionOpacity >= 0 && paint.onionOpacity <= 1
    && [paint.tilePreview, paint.wrap?.x, paint.wrap?.y, paint.showSeams].every(x => typeof x === 'boolean')) {
    view.paint = paint;
  }
  if (texture && validList(texture.layers) && texture.layers.every(x => typeof x === 'string')
    && typeof texture.active === 'string' && Number.isInteger(texture.frame)) {
    if (!smallNumber(texture.pan?.x ?? NaN) || !smallNumber(texture.pan?.y ?? NaN)
      || !Number.isFinite(texture.zoom) || texture.zoom! < 0.25 || texture.zoom! > 64) {
      delete texture.pan;
      delete texture.zoom;
    }
    view.texture = texture;
  }
  if (model && validList(model.faces) && validList(model.selected) && validList(model.hidden)) view.model = model;
  if (camera && triple(camera.position) && triple(camera.target)) {
    const distance = Math.hypot(...camera.position.map((v, i) => v - camera.target[i]));
    if (distance > 0.34 && distance < 14.01) view.camera = camera;
  }
  if (modelTool && ['move', 'rotate', 'resize', 'pivot'].includes(modelTool)) view.modelTool = modelTool;
  if (typeof snap === 'boolean') view.snap = snap;
  if (modelTab === 'elements' || modelTab === 'props') view.modelTab = modelTab;
  return view;
}

export class EditorViews {
  private entries = new Map<string, View>();
  private loaded = false;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly storage: () => LocalStore | undefined, private readonly limit = 192) {}

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = this.storage()?.getItem(STORAGE_KEY);
      if (!raw || raw.length > MAX_JSON) return;
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(-this.limit)) {
        if (Array.isArray(row) && typeof row[0] === 'string' && row[1] && typeof row[1] === 'object') {
          this.entries.set(row[0], sanitize(row[1]));
        }
      }
    } catch { /* Missing permissions or a damaged cache never block opening a file. */ }
  }

  get(root: string | null | undefined, path = ''): View {
    if (!root) return {};
    this.load();
    return this.entries.get(JSON.stringify([root, path])) ?? {};
  }

  set(root: string | null | undefined, path: string, patch: View) {
    if (!root) return;
    this.load();
    const key = JSON.stringify([root, path]);
    const view = { ...this.entries.get(key), ...patch };
    this.entries.delete(key);
    this.entries.set(key, view);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 450);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    this.dirty = false;
    try {
      const rows = [...this.entries];
      let json = JSON.stringify(rows);
      while (json.length > MAX_JSON) {
        rows.splice(0, Math.ceil(rows.length / 4));
        json = JSON.stringify(rows);
      }
      this.storage()?.setItem(STORAGE_KEY, json);
    } catch { /* Keep the in-memory cache when local storage is unavailable. */ }
  }
}

const host = globalThis as unknown as { localStorage?: LocalStore; addEventListener?(name: string, listener: () => void): void };
export const editorViews = new EditorViews(() => host.localStorage);
host.addEventListener?.('pagehide', () => editorViews.flush());
host.addEventListener?.('beforeunload', () => editorViews.flush());

export function textureSelection(view: TextureView | undefined, doc: {
  width: number; height: number; frameHeight: number; activeLayerId: string; layers: { id: string }[];
}) {
  if (!view || view.width !== doc.width || view.height !== doc.height || view.frameHeight !== doc.frameHeight) return;
  const ids = new Set(doc.layers.map(layer => layer.id));
  const active = ids.has(view.active) ? view.active : doc.activeLayerId;
  const layers = [...new Set([...view.layers.filter(id => ids.has(id)), active])];
  const frame = Math.max(0, Math.min(view.frame, Math.floor(doc.height / doc.frameHeight) - 1));
  return { active, layers, frame, zoom: view.zoom, pan: view.pan };
}

export function modelSelection(view: ModelView | undefined, count: number) {
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n < count;
  if (view && view.count === count && (valid(view.element) || view.element === -1)) {
    return { element: view.element, faces: [...new Set(view.faces)],
      hiddenElements: [...new Set(view.hidden.filter(valid))], selectedElements: [...new Set(view.selected.filter(valid))] };
  }
  return { element: count ? 0 : -1, faces: [], hiddenElements: [], selectedElements: [] };
}
