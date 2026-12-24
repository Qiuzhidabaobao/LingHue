import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FileEntry, ProgressState } from '@shared/types';
import { overlayDirectories } from '@shared/packmeta';
import { javaAsset, type ResourceRenamePreview } from '@shared/resourceTools';
import { Modal } from './ui/Modal';
import {
  createProjectFile,
  defaultDirectoryFor,
  renameProjectFile,
  suggestDefaultPath,
  type NewFileKind,
} from '../utils/fileOperations';
import { api, errorMessage } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { assetBaseName, assetKindFromPath, copyAsset } from '../store/clipboardStore';
import { openEditorForPath } from '../utils/openFile';
import { ensureResourceEditsHaveNoDrafts } from '../utils/resourceDrafts';

export interface MenuItem {
  label: string;
  onClick(): void;
  danger?: boolean;
  separator?: boolean;
  disabled?: boolean;
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose(): void;
}): React.ReactElement {
  useEffect(() => {
    const close = (): void => onClose();
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('resize', close);
    };
  }, [onClose]);

  const style: React.CSSProperties = {
    position: 'fixed',
    left: Math.min(x, window.innerWidth - 200),
    top: Math.min(y, window.innerHeight - 260),
    zIndex: 130,
    minWidth: 176,
    background: '#08161f',
    border: '1px solid #405155',
    borderRadius: 6,
    boxShadow: '0 14px 34px rgba(0, 0, 0, 0.55)',
    padding: '4px 0',
  };

  return createPortal(
    <div style={style} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, index) =>
        item.separator ? (
          <div key={`sep-${index}`} style={{ height: 1, background: '#243239', margin: '4px 0' }} />
        ) : (
          <button
            key={item.label}
            disabled={item.disabled}
            className="lh-menu-item"
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'left',
              padding: '6px 12px',
              background: 'transparent',
              border: 'none',
              color: item.danger ? '#e2686c' : '#bdc0c3',
              fontSize: 12.5,
              cursor: item.disabled ? 'default' : 'pointer',
              opacity: item.disabled ? 0.4 : 1,
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = '#12262f';
              e.currentTarget.style.color = item.danger ? '#ff8a8d' : '#ffffff';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
              e.currentTarget.style.color = item.danger ? '#e2686c' : '#bdc0c3';
            }}
            onClick={() => {
              onClose();
              item.onClick();
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

const KIND_LABEL: Record<NewFileKind, string> = {
  texture: '贴图 PNG',
  model: '方块模型',
  blockstate: 'blockstate',
  lang: '语言文件',
};

export function NewFileDialog({
  dir,
  onClose,
}: {
  dir: string;
  onClose(): void;
}): React.ReactElement {
  const [kind, setKind] = useState<NewFileKind>('texture');
  const [name, setName] = useState('new_texture');
  const [path, setPath] = useState(() => suggestDefaultPath(dir, 'texture', 'new_texture'));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useProjectStore((s) => s.refresh);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const requestPanel = useUiStore((s) => s.requestPanel);
  const notify = useUiStore((s) => s.notify);

  useEffect(() => {
    if (!touched) setPath(suggestDefaultPath(dir, kind, name));
  }, [kind, name, dir, touched]);

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await createProjectFile(path, kind);
      await refresh();
      setActivePath(path);
      if (kind === 'texture' || kind === 'model') requestPanel(kind === 'texture' ? 'texture' : 'model');
      notify('success', '文件已创建', path);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新建文件"
      width={540}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void create()}>
            创建
          </button>
        </>
      }
    >
      <div className="lh-chip-row">
        {(Object.keys(KIND_LABEL) as NewFileKind[]).map((value) => (
          <span
            key={value}
            className={`lh-chip ${kind === value ? 'active' : ''}`}
            onClick={() => {
              setKind(value);
              setTouched(false);
            }}
          >
            {KIND_LABEL[value]}
          </span>
        ))}
      </div>
      <div className="lh-field">
        <span>名称</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setTouched(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
          }}
        />
      </div>
      <div className="lh-field">
        <span>文件路径（相对项目根目录）</span>
        <input
          className="lh-mono"
          value={path}
          onChange={(e) => {
            setPath(e.target.value.replace(/\\/g, '/'));
            setTouched(true);
          }}
        />
      </div>
      <div className="lh-hint">
        默认贴图为 16×16 透明画布，模型为单贴图立方体。
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

export function NewFolderDialog({
  dir,
  onClose,
}: {
  dir: string;
  onClose(): void;
}): React.ReactElement {
  const [value, setValue] = useState(() => (dir ? `${dir}/new_folder` : 'new_folder'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (): Promise<void> => {
    const target = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!target) {
      setError('请输入文件夹路径');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (await useProjectStore.getState().createFolder(target)) onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新建文件夹"
      width={540}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void create()}>
            {busy ? '创建中…' : '创建文件夹'}
          </button>
        </>
      }
    >
      <div className="lh-field">
        <span>文件夹路径（相对项目根目录）</span>
        <input
          autoFocus
          className="lh-mono"
          value={value}
          onChange={(e) => {
            setValue(e.target.value.replace(/\\/g, '/'));
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
          }}
        />
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

/** Namespace names follow Minecraft's resource-location rules. */
export const NAMESPACE_PATTERN = /^[a-z0-9_.-]+$/;

/**
 * Creates the standard asset skeleton for a mod namespace:
 * `assets/<ns>/{textures/block,textures/item,models/block,models/item,blockstates,lang}`.
 */
export function NewNamespaceDialog({ onClose }: { onClose(): void }): React.ReactElement {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notify = useUiStore((s) => s.notify);

  const create = async (): Promise<void> => {
    const namespace = value.trim().toLowerCase();
    if (!namespace) {
      setError('请输入命名空间');
      return;
    }
    if (namespace === '.' || namespace === '..' || !NAMESPACE_PATTERN.test(namespace)) {
      setError('命名空间只能包含小写字母、数字、下划线、点和连字符');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const base = `assets/${namespace}`;
      for (const dir of ['textures/block', 'textures/item', 'models/block', 'models/item', 'blockstates', 'lang']) {
        await api.project.createFolder(`${base}/${dir}`);
      }
      await useProjectStore.getState().refresh();
      notify('success', '命名空间已创建', base);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新建命名空间"
      width={540}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy} onClick={() => void create()}>
            {busy ? '创建中…' : '创建命名空间'}
          </button>
        </>
      }
    >
      <div className="lh-field">
        <span>命名空间（如 `create`、`mymod`）</span>
        <input
          autoFocus
          className="lh-mono"
          value={value}
          placeholder="mymod"
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void create();
          }}
        />
      </div>
      <div className="lh-hint">
        在 <code>assets/&lt;命名空间&gt;/</code> 下创建贴图、模型、方块状态和语言目录。
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

export function RenameDialog({
  path,
  files,
  onClose,
}: {
  path: string;
  files: FileEntry[];
  onClose(): void;
}): React.ReactElement {
  const [value, setValue] = useState(path);
  const [plan, setPlan] = useState<ResourceRenamePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useProjectStore((s) => s.refresh);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const notify = useUiStore((s) => s.notify);
  const info = useProjectStore((s) => s.info);
  const asset = info && info.config.workMode !== 'bedrock' ? javaAsset(path, overlayDirectories(info.packMeta)) : null;
  const candidate = value.trim();
  const destination = info ? javaAsset(candidate, overlayDirectories(info.packMeta)) : null;
  const supportsPreview = asset && asset.kind !== 'blockstate';
  const canMove = !supportsPreview || Boolean(destination && destination.kind === asset.kind && destination.overlay === asset.overlay);

  const doRename = async (): Promise<void> => {
    const target = value.trim().replace(/\\/g, '/');
    if (busy || !canMove) return;
    if (!target || target === path) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let updates = 0;
      if (supportsPreview && destination && info) {
        const name = destination.id;
        if (!plan || plan.to !== target) {
          setPlan(await api.project.previewResourceRename(info.filePath, path, name));
          return;
        }
        if (plan.warnings.length) return;
        ensureResourceEditsHaveNoDrafts([...plan.moves.flatMap(({ from, to }) => [from, to]), ...plan.references.map((item) => item.path)]);
        await api.project.applyResourceRename(info.filePath, path, name, plan.revision);
        updates = plan.references.length;
      } else {
        updates = (await renameProjectFile(files, path, target)).updated.length;
      }
      await refresh();
      setActivePath(target);
      notify(
        'success',
        '已重命名',
        updates > 0 ? `同时更新了 ${updates} 个引用文件` : '没有需要更新的引用',
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="重命名文件"
      width={540}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" disabled={busy || !canMove || candidate === path || !!plan?.warnings.length} onClick={() => void doRename()}>
            {supportsPreview && !plan ? '预览引用' : '重命名'}
          </button>
        </>
      }
    >
      <div className="lh-field">
        <span>新路径（相对项目根目录）</span>
        <input
          autoFocus
          className="lh-mono"
          value={value}
          onChange={(e) => { setValue(e.target.value.replace(/\\/g, '/')); setPlan(undefined); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void doRename();
          }}
        />
      </div>
      {!canMove && <div className="lh-inline-error">新路径需要保持原资源类型和版本层级。</div>}
      {plan && (
        <div className="lh-resource-list">
          {plan.moves.map(({ from, to }) => <div key={from}>{from} → {to}</div>)}
          {plan.references.map(({ path: reference, count }) => <div key={reference}>{reference} · {count} 处引用</div>)}
          {plan.warnings.map((warning) => <div role="alert" key={warning}>{warning}</div>)}
        </div>
      )}
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

function ResourceReferencesDialog({ root, path, onClose }: { root: string; path: string; onClose(): void }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.project.resourceReferences>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void api.project.resourceReferences(root, path).then((data) => {
      if (live) setResult(data);
    }, (reason) => {
      if (live) setError(errorMessage(reason));
    });
    return () => { live = false; };
  }, [root, path]);
  return (
    <Modal title="资源引用" width={680} onClose={onClose}>
      <div className="lh-mono">{path}</div>
      {error && <div role="alert">{error}</div>}
      {!result && !error && <div role="status">正在查找引用…</div>}
      {result && <ul className="lh-resource-list">
        {!result.references.length && <li>未找到直接引用此资源的项目文件。</li>}
        {result.references.map((entry) => <li key={entry.path}>
          <button className="lh-btn ghost sm" onClick={() => {
            if (useProjectStore.getState().info?.filePath !== root) return;
            useProjectStore.getState().setActivePath(entry.path, 'project');
            openEditorForPath(entry.path);
            onClose();
          }}>{entry.path} · {entry.count} 处</button>
        </li>)}
        {result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
      </ul>}
    </Modal>
  );
}

export function DeleteFileDialog({
  path,
  onClose,
}: {
  path: string;
  onClose(): void;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useProjectStore((s) => s.refresh);
  const setActivePath = useProjectStore((s) => s.setActivePath);
  const activePath = useProjectStore((s) => s.activePath);
  const notify = useUiStore((s) => s.notify);

  const remove = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api.project.deleteFile(path);
      if (activePath === path) setActivePath(null);
      await refresh();
      notify('success', '文件已删除', path);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="删除文件"
      width={480}
      onClose={onClose}
      footer={
        <>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn danger" disabled={busy} onClick={() => void remove()}>
            删除
          </button>
        </>
      }
    >
      <div>立即删除以下文件？如有快照，可从快照恢复。</div>
      <div className="lh-mono" style={{ color: 'var(--text-dim)', wordBreak: 'break-all' }}>
        {path}
      </div>
      {error && <div className="lh-inline-error">{error}</div>}
    </Modal>
  );
}

export function useFileMenu(activePath: string | null): {
  openMenu(event: React.MouseEvent, path: string, isDir: boolean): void;
  openNew(dir?: string): void;
  openNewFolder(dir?: string): void;
  layer: React.ReactNode;
} {
  const info = useProjectStore((s) => s.info);
  const refresh = useProjectStore((s) => s.refresh);
  const setProgress = useProjectStore((s) => s.setProgress);
  const notify = useUiStore((s) => s.notify);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; isDir: boolean } | null>(null);
  const [newDir, setNewDir] = useState<string | null>(null);
  const [newFolderDir, setNewFolderDir] = useState<string | null>(null);
  const [namespaceOpen, setNamespaceOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [referenceTarget, setReferenceTarget] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const files = info?.files ?? [];
  const menuItems = useMemo<MenuItem[]>(() => {
    if (!menu) return [];
    const target = menu.path;
    const dir = menu.isDir ? target : target.split('/').slice(0, -1).join('/');
    const isFile = !menu.isDir;
    /** Textures / model JSON can be handed to the in-app asset clipboard. */
    const assetKind = isFile ? assetKindFromPath(target) : null;
    const asset = isFile && info && info.config.workMode !== 'bedrock' ? javaAsset(target, overlayDirectories(info.packMeta)) : null;
    const mark = (state: ProgressState) => () => {
      const list = isFile ? [target] : files.filter((f) => f.path.startsWith(`${target}/`)).map((f) => f.path);
      void (async () => {
        for (const path of list) await setProgress(path, state);
        await refresh();
        notify('success', '已更新进度标记', `${list.length} 个文件`);
      })();
    };
    return [
      ...(asset?.kind==='texture' && /\.png$/i.test(target) ? [{
        label: '识别并打开对应模型',
        onClick: () => {
          void (async () => {
            const { projectTransitionBlocker } = await import('../utils/projectTransition');
            const project = useProjectStore.getState();
            if (!project.info || project.info.filePath!==info?.filePath || !project.info.files.some(f=>f.path===target)) return;
            if (target!==project.activePath || project.activeSource!=='project') {
              const reason = projectTransitionBlocker();
              if (reason) { notify('warning',reason); return; }
              project.setActivePath(target,'project');
              useUiStore.getState().openEditor('texture');
            }
            window.dispatchEvent(new Event('linghue:open-texture-model'));
          })().catch(error=>notify('error','无法识别模型',errorMessage(error)));
        },
      }] : []),
      { label: '新建文件…', onClick: () => setNewDir(dir) },
      { label: '新建文件夹…', onClick: () => setNewFolderDir(dir) },
      { label: '新建命名空间…', onClick: () => setNamespaceOpen(true) },
      ...(isFile
        ? [
            { label: '重命名…', onClick: () => setRenameTarget(target) },
            ...(asset && asset.kind !== 'blockstate' ? [
              { label: '查看资源引用…', onClick: () => setReferenceTarget(target) },
              { label: '撤销上次改名或移动…', onClick: () => {
                const root = info?.filePath;
                if (!root || !window.confirm('要撤销当前项目上次的改名或移动吗？当时一起更新的引用也会恢复。')) return;
                void (async () => {
                  const paths = await api.project.resourceRenameUndoPaths(root);
                  ensureResourceEditsHaveNoDrafts(paths);
                  const moves = await api.project.undoResourceRename(root);
                  if (!moves) { notify('info', '当前没有可撤销的改名或移动'); return; }
                  await refresh();
                  const project = useProjectStore.getState();
                  const active = moves.find((move) => move.from === project.activePath);
                  if (active && project.info?.filePath === root) project.setActivePath(active.to, 'project');
                  notify('success', '已撤销上次改名或移动');
                })().catch((reason) => notify('error', '撤销失败', errorMessage(reason)));
              } },
            ] : []),
            { label: '删除…', onClick: () => setDeleteTarget(target), danger: true },
            { label: '', separator: true, onClick: () => undefined },
            { label: '标记为未开始', onClick: mark('todo') },
            { label: '标记为已完成', onClick: mark('finished') },
      { label: '标记为绘制中', onClick: mark('modified') },
            { label: '标记为沿用原版', onClick: mark('vanilla') },
            { label: '', separator: true, onClick: () => undefined },
            ...(assetKind
              ? [
                  {
                    label: assetKind === 'texture' ? '复制贴图' : '复制模型',
                    onClick: () => {
                      const name = assetBaseName(target);
                      copyAsset(assetKind, target);
                      if (assetKind === 'texture') {
                        notify('info', `已复制贴图：${name}`, '在贴图面板 Ctrl+V 或拖到画布粘贴');
                      } else {
                        notify('info', `已复制模型：${name}`, '在模型面板 Ctrl+V 打开');
                      }
                    },
                  } satisfies MenuItem,
                ]
              : []),
            {
              label: '复制路径',
              onClick: () => {
                void navigator.clipboard.writeText(target);
                notify('info', '路径已复制');
              },
            },
          ]
        : [
            { label: '标记此目录为已完成', onClick: mark('finished') },
      { label: '标记此目录为绘制中', onClick: mark('modified') },
            { label: '标记此目录为沿用原版', onClick: mark('vanilla') },
          ]),
    ];
  }, [menu, files, info, notify, refresh, setProgress]);

  const layer = (
    <>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
      {newDir !== null && <NewFileDialog dir={newDir} onClose={() => setNewDir(null)} />}
      {newFolderDir !== null && (
        <NewFolderDialog dir={newFolderDir} onClose={() => setNewFolderDir(null)} />
      )}
      {namespaceOpen && <NewNamespaceDialog onClose={() => setNamespaceOpen(false)} />}
      {renameTarget && (
        <RenameDialog path={renameTarget} files={files} onClose={() => setRenameTarget(null)} />
      )}
      {referenceTarget && info && <ResourceReferencesDialog root={info.filePath} path={referenceTarget}
        onClose={() => setReferenceTarget(null)} />}
      {deleteTarget && <DeleteFileDialog path={deleteTarget} onClose={() => setDeleteTarget(null)} />}
    </>
  );

  return {
    openMenu(event, path, isDir) {
      event.preventDefault();
      event.stopPropagation();
      // Right-clicking is not selection: menu actions carry their own target
      // path. Changing activePath here would blank editors such as the model
      // workspace when the user only wants to copy a texture.
      setMenu({ x: event.clientX, y: event.clientY, path, isDir });
    },
    openNew(dir) {
      setNewDir(dir ?? defaultDirectoryFor(activePath));
    },
    openNewFolder(dir) {
      setNewFolderDir(dir ?? defaultDirectoryFor(activePath));
    },
    layer,
  };
}
