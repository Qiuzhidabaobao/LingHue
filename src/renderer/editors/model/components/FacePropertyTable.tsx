// 面属性 panel — one row per face, matching the workspace mock (图 2).
//
// This panel is deliberately independent from the 贴图 panel: it owns the
// per-face texture / tint / cull settings and the delete/restore checkbox.
// UV and face rotation stay in the 贴图 panel's icon toolbar.

import { useEffect, useState } from 'react';
import {
  FACE_NAMES,
  type FaceName,
  type JavaModel,
  type ModelElement,
  defaultFaceUv,
} from '@shared/model/modelFormat';
import { useModelSession, useProjectTextureNames } from '../session';
import { FACE_LABELS } from './FacePanel';

function defaultFaceTexture(model: JavaModel | null, textures: Record<string, string>): string {
  if (model?.textures?.all !== undefined || textures.all !== undefined) return '#all';
  const slot = Object.keys(textures)[0] ?? Object.keys(model?.textures ?? {})[0];
  return slot ? `#${slot}` : '#all';
}

function FaceTableRow({
  name,
  element,
}: {
  name: FaceName;
  element: ModelElement;
}): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const mutateModel = useModelSession((s) => s.mutateModel);

  const face = element.faces[name];
  const deleted = !face;
  const [textureDraft, setTextureDraft] = useState(face?.texture ?? '');

  useEffect(() => {
    setTextureDraft(face?.texture ?? '');
  }, [face?.texture, deleted]);

  const patchFace = (mutator: (face: NonNullable<ModelElement['faces'][FaceName]>) => void, key: string): void => {
    mutateModel((draft) => {
      const target = draft.elements?.[selectedElement];
      const current = target?.faces[name];
      if (!target || !current) return;
      mutator(current);
    }, key);
  };

  const toggleDeleted = (remove: boolean): void => {
    mutateModel((draft) => {
      const target = draft.elements?.[selectedElement];
      if (!target) return;
      if (remove) {
        delete target.faces[name];
      } else {
        target.faces[name] = {
          texture: defaultFaceTexture(draft, effectiveTextures),
          uv: defaultFaceUv(name, target.from, target.to),
        };
      }
    }, `sidebar-face-table-toggle-${selectedElement}-${name}`);
  };

  const commitTexture = (): void => {
    if (!face) return;
    const value = textureDraft.trim();
    if (!value) {
      setTextureDraft(face.texture);
      return;
    }
    if (value === face.texture) return;
    patchFace((target) => {
      target.texture = value;
    }, `sidebar-face-table-texture-${selectedElement}-${name}`);
  };

  return (
    <div className={`lh-mws-face-table-row${deleted ? ' is-deleted' : ''}`}>
      <span className="lh-mws-face-table-name">{FACE_LABELS[name]}</span>
      <label className="lh-mws-face-table-check" title="勾选删除该面；取消勾选恢复默认贴图和自动 UV">
        <input
          type="checkbox"
          checked={deleted}
          aria-label={`删除${FACE_LABELS[name]}面`}
          onChange={(event) => toggleDeleted(event.target.checked)}
        />
      </label>
      <input
        className="lh-mws-input lh-mono"
        list="lh-mws-face-table-textures"
        value={deleted ? '' : textureDraft}
        placeholder={deleted ? '已删除' : '#all'}
        disabled={deleted}
        aria-label={`${FACE_LABELS[name]}面贴图`}
        onChange={(event) => setTextureDraft(event.target.value)}
        onBlur={commitTexture}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            setTextureDraft(face?.texture ?? '');
            event.currentTarget.blur();
          }
        }}
      />
      <label
        className="lh-mws-face-tint"
        title={`勾选后为${FACE_LABELS[name]}面启用着色（tintindex = 0）`}
      >
        <input
          type="checkbox"
          checked={!deleted && face?.tintindex !== undefined}
          disabled={deleted}
          aria-label={`${FACE_LABELS[name]}面着色`}
          onChange={(event) => {
            const checked = event.target.checked;
            patchFace((target) => {
              if (checked) target.tintindex = 0;
              else delete target.tintindex;
            }, `sidebar-face-table-tint-${selectedElement}-${name}`);
          }}
        />
      </label>
      <select
        className="lh-mws-select"
        value={face?.cullface ?? ''}
        disabled={deleted}
        aria-label={`${FACE_LABELS[name]}面剔除`}
        onChange={(event) => {
          const value = event.target.value;
          patchFace((target) => {
            if (value) target.cullface = value as FaceName;
            else delete target.cullface;
          }, `sidebar-face-table-cull-${selectedElement}-${name}`);
        }}
      >
        <option value="">无</option>
        {FACE_NAMES.map((faceName) => (
          <option key={faceName} value={faceName}>
            {FACE_LABELS[faceName]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** 面属性 table: 删除面 / 贴图 / 着色 / 面剔除 for all six faces. */
export function FacePropertyTable(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const textureNames = useProjectTextureNames();
  const element = model?.elements?.[selectedElement] ?? null;

  if (!model || !element) {
    return <div className="lh-mws-empty-inline">先在元素列表中选择一个元素。</div>;
  }

  const textureOptions = [
    ...Object.keys(model.textures ?? {}).map((slot) => `#${slot}`),
    ...textureNames,
  ];

  return (
    <div className="lh-mws-face-table" role="group" aria-label="面属性">
      <div className="lh-mws-face-table-head" aria-hidden="true">
        <span />
        <span>删除面</span>
        <span>贴图</span>
        <span>着色</span>
        <span>面剔除</span>
      </div>
      <div className="lh-mws-face-table-body">
        {FACE_NAMES.map((name) => (
          <FaceTableRow key={name} name={name} element={element} />
        ))}
      </div>
      <datalist id="lh-mws-face-table-textures">
        {textureOptions.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
      <div className="lh-mws-face-table-hint">
        勾选「删除面」后该行输入框会变暗；取消勾选会恢复默认贴图与自动 UV。
      </div>
    </div>
  );
}
