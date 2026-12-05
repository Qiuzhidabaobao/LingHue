// Texture-area dialogs: import an external PNG or create a new texture.
//
// The model sidebar's texture area owns these actions (right-click → 导入贴图 /
// 新建贴图). Both dialogs choose the destination project folder; the import one
// also defaults its native file picker to the model's textures folder. Once the
// PNG exists it is bound into the open model (texture slot + selected faces) and
// the model JSON is saved, so a texture created here never stays a stand-alone
// project file that no model references.

import { useEffect, useMemo, useRef, useState } from 'react';
import { api, baseName, dirName, errorMessage, joinPath } from '../../../api';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { Modal } from '../../../components/ui/Modal';
import { ContextMenu, type MenuItem } from '../../../components/FileDialogs';
import { createProjectFile } from '../../../utils/fileOperations';
import { useModelSession } from '../session';
import {
  bindTextureToOpenModel,
  textureBindingNote,
} from '../modelTextureActions';

function namespaceFor(activePath: string | null): string {
  return /assets\/([^/]+)\//.exec(activePath ?? '')?.[1] ?? 'minecraft';
}

function defaultTextureFolder(activePath: string | null): string {
  const namespace = namespaceFor(activePath);
  const item = /\/models\/item\//.test(activePath ?? '');
  return `assets/${namespace}/textures/${item ? 'item' : 'block'}`;
}

function defaultSourceDir(
  info: ReturnType<typeof useProjectStore.getState>['info'],
  activePath: string | null,
): string {
  if (!info) return '';
  const namespace = namespaceFor(activePath);
  const candidates = [
    defaultTextureFolder(activePath),
    `assets/${namespace}/textures`,
    'assets/minecraft/textures',
  ];
  const relative =
    candidates.find(
      (dir) =>
        info.directories.includes(dir) || info.files.some((file) => file.path.startsWith(`${dir}/`)),
    ) ?? 'assets/minecraft/textures';
  return joinPath(info.filePath.replace(/\\/g, '/'), relative);
}

function textureFolders(info: ReturnType<typeof useProjectStore.getState>['info'], fallback: string): string[] {
  const folders = (info?.directories ?? []).filter((dir) => /(^|\/)textures(\/|$)/.test(dir));
  if (!folders.includes(fallback)) folders.push(fallback);
  return [...new Set(folders)].sort((a, b) => a.localeCompare(b));
}

function nativeBaseName(filePath: string): string {
  return baseName(filePath.replace(/\\/g, '/'));
}

function nativeDirName(filePath: string): string {
  return dirName(filePath.replace(/\\/g, '/'));
}

function uniqueTargetPath(
  files: Array<{ path: string }>,
  folder: string,
  filename: string,
): string {
  const clean = filename.replace(/\.png$/i, '') || 'texture';
  const existing = new Set(files.map((file) => file.path.toLowerCase()));
  for (let index = 0; index < 1000; index++) {
    const suffix = index === 0 ? '' : `-${index}`;
    const target = `${folder}/${clean}${suffix}.png`;
    if (!existing.has(target.toLowerCase())) return target;
  }
  return `${folder}/${clean}-${Date.now()}.png`;
}

/**
 * Path that decides the `assets/<namespace>` default folder. The model editor's
 * session wins over the active workspace file so a model opened from a queue /
 * other tab still defaults to its own namespace.
 */
function useTextureContextPath(activePath: string | null): string | null {
  const sessionPath = useModelSession((s) => s.path);
  const hasModel = useModelSession((s) => Boolean(s.model));
  return hasModel && sessionPath ? sessionPath : activePath;
}

function FolderPicker({
  folder,
  onChange,
}: {
  folder: string;
  onChange(folder: string): void;
}): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const refresh = useProjectStore((s) => s.refresh);
  const folders = useMemo(() => textureFolders(info, folder), [info, folder]);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(folder);
  const [error, setError] = useState<string | null>(null);

  const createFolder = async (): Promise<void> => {
    const value = draft.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!value) {
      setError('请输入文件夹路径');
      return;
    }
    if (!/^assets\/[^/]+\/textures(\/|$)/.test(value)) {
      setError('纹理文件夹必须位于 assets/<命名空间>/textures 下');
      return;
    }
    setError(null);
    try {
      await api.project.createFolder(value);
      await refresh();
      onChange(value);
      setCreating(false);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="lh-mws-folder-picker">
      <div className="lh-row">
        <select
          className="lh-select lh-grow"
          value={folder}
          aria-label="贴图存储位置"
          onChange={(event) => onChange(event.target.value)}
        >
          {folders.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="lh-btn ghost sm"
          onClick={() => {
            setDraft(folder);
            setCreating((value) => !value);
          }}
        >
          新建文件夹…
        </button>
      </div>
      {creating && (
        <div className="lh-row lh-mws-folder-create">
          <input
            className="lh-mono lh-grow"
            value={draft}
            placeholder="assets/minecraft/textures/block/new"
            onChange={(event) => {
              setDraft(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void createFolder();
            }}
          />
          <button type="button" className="lh-btn primary sm" onClick={() => void createFolder()}>
            创建
          </button>
        </div>
      )}
      {error && <div className="lh-inline-error">{error}</div>}
    </div>
  );
}

function TextureCreateDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const activePath = useProjectStore((s) => s.activePath);
  const refresh = useProjectStore((s) => s.refresh);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const requestPanel = useUiStore((s) => s.requestPanel);
  const notify = useUiStore((s) => s.notify);
  const contextPath = useTextureContextPath(activePath);
  const [folder, setFolder] = useState(() => defaultTextureFolder(contextPath));
  const [name, setName] = useState('new_texture');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (): Promise<void> => {
    const clean = name.trim().replace(/\.png$/i, '');
    if (!clean) {
      setError('请输入贴图名称');
      return;
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(clean)) {
      setError('名称只能包含字母、数字、下划线、点和连字符');
      return;
    }
    if (!info) {
      setError('没有打开项目');
      return;
    }
    const target = `${folder}/${clean}.png`;
    if (info.files.some((file) => file.path.toLowerCase() === target.toLowerCase())) {
      setError('该路径已有贴图，请换一个名称或文件夹');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.project.createFolder(folder);
      await createProjectFile(target, 'texture');
      await refresh();
      const binding = await bindTextureToOpenModel(target, notify);
      setActivePath(target);
      requestPanel('texture');
      notify('success', `贴图已创建${textureBindingNote(binding)}`, target);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新建贴图"
      width={620}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="lh-btn primary" disabled={busy} onClick={() => void create()}>
            {busy ? '创建中…' : '确认创建'}
          </button>
        </>
      }
    >
      <div className="lh-field">
        <span>存储位置</span>
        <FolderPicker folder={folder} onChange={setFolder} />
      </div>
      <div className="lh-field">
        <span>名称</span>
        <input
          autoFocus
          className="lh-mono"
          value={name}
          placeholder="new_texture"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void create();
          }}
        />
      </div>
      <div className="lh-hint">
        {'将创建 '}
        <code>{`${folder}/${name.trim().replace(/\.png$/i, '') || 'new_texture'}.png`}</code>
        {'；创建后会自动加入当前模型的贴图槽位并绑定到选中的面，随后打开贴图绘制界面。'}
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

function TextureImportDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const info = useProjectStore((s) => s.info);
  const activePath = useProjectStore((s) => s.activePath);
  const refresh = useProjectStore((s) => s.refresh);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const requestPanel = useUiStore((s) => s.requestPanel);
  const notify = useUiStore((s) => s.notify);
  const contextPath = useTextureContextPath(activePath);
  const defaultSource = defaultSourceDir(info, contextPath);
  const [source, setSource] = useState<string | null>(null);
  const [folder, setFolder] = useState(() => defaultTextureFolder(contextPath));
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoOpened = useRef(false);

  const browse = async (): Promise<void> => {
    try {
      const picked = await api.dialog.openImage(source ? nativeDirName(source) : defaultSource);
      if (picked) {
        setSource(picked);
        setName(nativeBaseName(picked).replace(/\.png$/i, ''));
        setError(null);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  useEffect(() => {
    if (autoOpened.current) return;
    autoOpened.current = true;
    void browse();
    // Only open once when the dialog mounts; later calls use the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const importTexture = async (): Promise<void> => {
    if (!source) {
      setError('请先选择要导入的 PNG 贴图');
      return;
    }
    const clean = name.trim().replace(/\.png$/i, '');
    if (!clean) {
      setError('请输入贴图名称');
      return;
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(clean)) {
      setError('名称只能包含字母、数字、下划线、点和连字符');
      return;
    }
    if (!info) {
      setError('没有打开项目');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.project.createFolder(folder);
      const target = uniqueTargetPath(info.files, folder, clean);
      await api.project.importFile(source, target);
      await refresh();
      const binding = await bindTextureToOpenModel(target, notify);
      setActivePath(target);
      requestPanel('texture');
      notify('success', `贴图已导入${textureBindingNote(binding)}`, target);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="导入贴图"
      width={640}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="lh-btn primary"
            disabled={busy || !source}
            onClick={() => void importTexture()}
          >
            {busy ? '导入中…' : '确认导入'}
          </button>
        </>
      }
    >
      <div className="lh-row lh-mws-dialog-path">
        <span>当前位置</span>
        <span className="lh-mono lh-grow" title={source ? nativeDirName(source) : defaultSource}>
          {source ? nativeDirName(source) : defaultSource}
        </span>
        <button type="button" className="lh-btn ghost sm" onClick={() => void browse()}>
          浏览…
        </button>
      </div>
      {source ? (
        <div className="lh-hint">
          已选择：<code>{nativeBaseName(source)}</code>
        </div>
      ) : (
        <div className="lh-hint">请选择一张 PNG 贴图；默认从项目的 textures 文件夹开始浏览。</div>
      )}
      <div className="lh-field">
        <span>导入到</span>
        <FolderPicker folder={folder} onChange={setFolder} />
      </div>
      <div className="lh-field">
        <span>名称</span>
        <input
          className="lh-mono"
          value={name}
          placeholder="选择文件后自动填写"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void importTexture();
          }}
        />
      </div>
      <div className="lh-hint">
        {'将导入为 '}
        <code>{`${folder}/${name.trim().replace(/\.png$/i, '') || 'texture'}.png`}</code>
        {'；同名文件会自动追加序号，不会覆盖现有贴图。导入后会自动加入当前模型的贴图槽位并绑定到选中的面。'}
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

/** Right-click surface for the model sidebar's texture area. */
export function TextureArea({ children }: { children: React.ReactNode }): React.ReactElement {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<'import' | 'create' | null>(null);

  const items: MenuItem[] = [
    { label: '导入贴图…', onClick: () => setDialog('import') },
    { label: '新建贴图…', onClick: () => setDialog('create') },
  ];

  return (
    <div
      className="lh-mws-texture-area"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      {children}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {dialog === 'import' && <TextureImportDialog onClose={() => setDialog(null)} />}
      {dialog === 'create' && <TextureCreateDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
