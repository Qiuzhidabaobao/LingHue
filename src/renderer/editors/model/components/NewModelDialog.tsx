// "新建方块模型" dialog (M7-A4): template + texture slot + target path.

import { useEffect, useMemo, useState } from 'react';
import {
  MODEL_TEMPLATES,
  createModelFromTemplate,
  isModelAssetPath,
  modelPathFromName,
  sanitizeModelName,
  serializeModel,
  type ModelTemplateId,
} from '@shared/model/modelFormat';
import { Modal } from '../../../components/ui/Modal';
import { useProjectStore } from '../../../store/projectStore';
import { useModelSession, useProjectTextureNames } from '../session';

export function NewModelDialog(): React.ReactElement | null {
  const open = useModelSession((s) => s.createOpen);
  const targetPath = useModelSession((s) => s.createTargetPath);
  const namespace = useModelSession((s) => s.namespace);
  const close = useModelSession((s) => s.closeCreateDialog);
  const createModelFile = useModelSession((s) => s.createModelFile);
  const textureNames = useProjectTextureNames();
  const files = useProjectStore((s) => s.info?.files);

  const [name, setName] = useState('new_block');
  const [template, setTemplate] = useState<ModelTemplateId>('cube_all');
  const [texture, setTexture] = useState('block/stone');
  const [texture2, setTexture2] = useState('block/oak_log');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const suggestion = targetPath
      ? (targetPath.match(/\/models\/(.+)\.json$/)?.[1] ?? 'new_block')
      : 'new_block';
    setName(suggestion.replace(/^block\//, ''));
    setTexture(textureNames[0] ?? 'block/stone');
    setTexture2(textureNames[1] ?? textureNames[0] ?? 'block/oak_log');
    setTemplate('cube_all');
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetPath]);

  const resolvedPath = useMemo(() => {
    if (targetPath && isModelAssetPath(targetPath)) return targetPath;
    const clean = sanitizeModelName(name);
    if (!clean) return '';
    const withFolder = clean.includes('/') ? clean : `block/${clean}`;
    return modelPathFromName(withFolder, namespace);
  }, [targetPath, name, namespace]);

  const exists = Boolean(resolvedPath) && (files ?? []).some((file) => file.path === resolvedPath);
  const preview = useMemo(() => serializeModel(createModelFromTemplate(template, texture, texture2)), [template, texture, texture2]);

  if (!open) return null;

  const handleCreate = async (): Promise<void> => {
    if (!resolvedPath) return;
    setBusy(true);
    const ok = await createModelFile({
      name,
      template,
      texture,
      texture2,
      targetPath: targetPath ?? null,
    });
    setBusy(false);
    if (ok) close();
  };

  return (
    <Modal
      title="新建方块模型"
      onClose={close}
      width={620}
      footer={
        <>
          <button className="lh-btn" onClick={close} disabled={busy}>
            取消
          </button>
          <button className="lh-btn primary" onClick={() => void handleCreate()} disabled={busy || !resolvedPath || exists}>
            {busy ? '创建中…' : '创建模型'}
          </button>
        </>
      }
    >
      <div className="lh-mnew">
        <label className="lh-mfield lh-mfield-wide">
          <span className="lh-mfield-label">文件路径（仅允许 assets/&lt;命名空间&gt;/models/）</span>
          <input className="lh-minput lh-mono" value={resolvedPath} readOnly />
        </label>
        {exists && <div className="lh-inline-warn">该路径已存在，请换一个名称。</div>}

        <label className="lh-mfield lh-mfield-wide">
          <span className="lh-mfield-label">模型名称（写入 models/block/&lt;名称&gt;.json）</span>
          <input
            className="lh-minput"
            value={name}
            disabled={Boolean(targetPath)}
            onChange={(event) => setName(event.target.value)}
            placeholder="new_block"
          />
        </label>

        <label className="lh-mfield lh-mfield-wide">
          <span className="lh-mfield-label">模板</span>
          <select className="lh-minput" value={template} onChange={(event) => setTemplate(event.target.value as ModelTemplateId)}>
            {MODEL_TEMPLATES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <div className="lh-hint">{MODEL_TEMPLATES.find((item) => item.id === template)?.description}</div>

        <div className="lh-mgrid2">
          <label className="lh-mfield">
            <span className="lh-mfield-label">{template === 'cube_column' ? '顶部（end）贴图' : '贴图（槽位引用）'}</span>
            <input className="lh-minput" list="lh-new-textures" value={texture} onChange={(event) => setTexture(event.target.value)} />
          </label>
          {template === 'cube_column' && (
            <label className="lh-mfield">
              <span className="lh-mfield-label">侧面（side）贴图</span>
              <input className="lh-minput" list="lh-new-textures" value={texture2} onChange={(event) => setTexture2(event.target.value)} />
            </label>
          )}
          <datalist id="lh-new-textures">
            {textureNames.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </div>
        <div className="lh-hint">
          可写 block/stone 或 mymod:block/foo。创建后会写入项目并打开；基岩版导出仍会自动丢弃模型。
        </div>

        <details className="lh-mdisplay">
          <summary>预览生成的 JSON</summary>
          <pre className="lh-mnew-preview lh-mono">{preview}</pre>
        </details>
      </div>
    </Modal>
  );
}
