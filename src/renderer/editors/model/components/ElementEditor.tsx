// Selected-element editor: from/to, rotation, faces (6-way selector) and UVs.

import {
  FACE_LABELS,
  FACE_NAMES,
  MODEL_BODY_MAX,
  MODEL_BODY_MIN,
  MODEL_COORD_MAX,
  MODEL_COORD_MIN,
  defaultFaceUv,
  type ModelFace,
  type Vec4,
} from '@shared/model/modelFormat';
import { useModelSession, useProjectTextureNames } from '../session';
import { FaceChips, NumberField, Section, TriStateSelect, Vec3Field } from './fields';

export function ElementEditor(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedIndex = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const dragPreview = useModelSession((s) => s.dragPreview);
  const dragging = useModelSession((s) => s.dragging);
  const mutate = useModelSession((s) => s.mutateModel);
  const selectFace = useModelSession((s) => s.selectFace);
  const textureNames = useProjectTextureNames();

  const element = model?.elements?.[selectedIndex];
  if (!model || !element) {
    return (
      <Section title="element 编辑">
        <div className="lh-empty-note">在 elements 列表中选择一个元素（或先新增）即可编辑坐标与面。</div>
      </Section>
    );
  }

  const preview = dragPreview && dragPreview.index === selectedIndex ? dragPreview : null;
  const from = preview?.from ?? element.from;
  const to = preview?.to ?? element.to;
  const outOfBounds = [...from, ...to].some(
    (value) => value < MODEL_COORD_MIN || value > MODEL_COORD_MAX,
  );
  const face = element.faces[selectedFace];
  const slots = Object.keys(model.textures ?? {});
  const faceTextureOptions = [...slots.map((slot) => `#${slot}`), ...textureNames];
  const uv = face?.uv ?? defaultFaceUv(selectedFace, from, to);

  const patchElement = (mutator: (target: NonNullable<typeof element>) => void, key: string): void => {
    mutate((draft) => {
      const target = draft.elements?.[selectedIndex];
      if (target) mutator(target);
    }, `element-${selectedIndex}-${key}`);
  };

  const patchFace = (patch: Partial<ModelFace>, key: string): void => {
    mutate((draft) => {
      const target = draft.elements?.[selectedIndex]?.faces?.[selectedFace];
      if (target) Object.assign(target, patch);
    }, `element-${selectedIndex}-face-${selectedFace}-${key}`);
  };

  const enableFace = (): void => {
    mutate((draft) => {
      const target = draft.elements?.[selectedIndex];
      if (!target) return;
      const slot = Object.keys(draft.textures ?? {})[0];
      target.faces[selectedFace] = {
        texture: slot ? `#${slot}` : textureNames[0] ?? 'block/stone',
        uv: defaultFaceUv(selectedFace, target.from, target.to),
      };
    }, `element-${selectedIndex}-face-${selectedFace}-enable`);
  };

  const disableFace = (): void => {
    mutate((draft) => {
      const target = draft.elements?.[selectedIndex];
      if (!target) return;
      delete target.faces[selectedFace];
    }, `element-${selectedIndex}-face-${selectedFace}-disable`);
  };

  const addRotation = (): void => {
    patchElement((target) => {
      target.rotation = { origin: [8, 8, 8], axis: 'y', angle: 0, rescale: false };
    }, 'rotation-add');
  };

  const removeRotation = (): void => {
    patchElement((target) => {
      delete target.rotation;
    }, 'rotation-remove');
  };

  const updateUv = (index: number, value: number): void => {
    const next = [...uv] as Vec4;
    next[index] = value;
    patchFace({ uv: next }, 'uv');
  };

  const copyFaceToAll = (): void => {
    if (!face) return;
    mutate((draft) => {
      const target = draft.elements?.[selectedIndex];
      if (!target) return;
      const source = target.faces[selectedFace];
      if (!source) return;
      for (const name of FACE_NAMES) {
        if (name === selectedFace) continue;
        const destination = target.faces[name];
        if (!destination) continue;
        destination.texture = source.texture;
        if (source.uv) destination.uv = [...source.uv];
        else delete destination.uv;
        if (source.cullface) destination.cullface = source.cullface;
        else delete destination.cullface;
        if (source.rotation !== undefined) destination.rotation = source.rotation;
        else delete destination.rotation;
        if (source.tintindex !== undefined) destination.tintindex = source.tintindex;
        else delete destination.tintindex;
      }
    }, `element-${selectedIndex}-face-copy-all`);
  };

  return (
    <Section
      title={`element #${selectedIndex + 1} 编辑`}
      hint={`坐标单位为 1/16 方块；允许 ${MODEL_COORD_MIN}–${MODEL_COORD_MAX}（3×3 方块范围，中心 ${MODEL_BODY_MIN}–${MODEL_BODY_MAX} 为方块本体）。超出会告警但仍允许保存。`}
    >
      <div className="lh-mrow lh-mrow-between">
        <span className="lh-hint">整体平移可用「拖拽 Gizmo」标签页；下表数值与拖拽双向同步。</span>
        <button
          className="lh-btn sm ghost"
          onClick={() =>
            patchElement((target) => {
              target.from = [0, 0, 0];
              target.to = [16, 16, 16];
            }, 'whole-block')
          }
          title="把 from/to 恢复为整块 0..16"
        >
          设为整块
        </button>
      </div>

      <div className="lh-mgrid2">
        <Vec3Field
          label="from"
          value={from}
          onChange={(value) => patchElement((target) => (target.from = value), 'from')}
          min={MODEL_COORD_MIN}
          max={MODEL_COORD_MAX}
          slider
          sliderMin={MODEL_COORD_MIN}
          sliderMax={MODEL_COORD_MAX}
          warn={outOfBounds}
          disabled={dragging}
        />
        <Vec3Field
          label="to"
          value={to}
          onChange={(value) => patchElement((target) => (target.to = value), 'to')}
          min={MODEL_COORD_MIN}
          max={MODEL_COORD_MAX}
          slider
          sliderMin={MODEL_COORD_MIN}
          sliderMax={MODEL_COORD_MAX}
          warn={outOfBounds}
          disabled={dragging}
        />
      </div>
      {outOfBounds && (
        <div className="lh-inline-warn">
          element 超出 {MODEL_COORD_MIN}–{MODEL_COORD_MAX}（3×3 方块范围，中心 {MODEL_BODY_MIN}–{MODEL_BODY_MAX} 为方块本体），游戏内可能被裁切。
        </div>
      )}

      <div className="lh-mrow">
        <TriStateSelect
          label="shade"
          value={element.shade}
          onChange={(value) => patchElement((target) => (target.shade = value), 'shade')}
        />
        {element.rotation ? (
          <button className="lh-btn sm ghost" onClick={removeRotation}>
            移除旋转
          </button>
        ) : (
          <button className="lh-btn sm ghost" onClick={addRotation}>
            ＋ 添加旋转
          </button>
        )}
      </div>

      {element.rotation && (
        <div className="lh-mrotation">
          <Vec3Field
            label="rotation.origin"
            value={element.rotation.origin}
            onChange={(value) => patchElement((target) => {
              if (target.rotation) target.rotation.origin = value;
            }, 'rotation-origin')}
            min={MODEL_COORD_MIN}
            max={MODEL_COORD_MAX}
          />
          <div className="lh-mrow">
            <label className="lh-mfield">
              <span className="lh-mfield-label">axis</span>
              <select
                className="lh-minput"
                value={element.rotation.axis}
                onChange={(event) =>
                  patchElement((target) => {
                    if (target.rotation) target.rotation.axis = event.target.value as 'x' | 'y' | 'z';
                  }, 'rotation-axis')
                }
              >
                <option value="x">x</option>
                <option value="y">y</option>
                <option value="z">z</option>
              </select>
            </label>
            <NumberField
              label="angle"
              value={element.rotation.angle}
              min={-45}
              max={45}
              step={22.5}
              onChange={(value) =>
                patchElement((target) => {
                  if (target.rotation) target.rotation.angle = value;
                }, 'rotation-angle')
              }
            />
            <label className="lh-check-row">
              <input
                type="checkbox"
                checked={element.rotation.rescale ?? false}
                onChange={(event) =>
                  patchElement((target) => {
                    if (target.rotation) target.rotation.rescale = event.target.checked;
                  }, 'rotation-rescale')
                }
              />
              rescale
            </label>
          </div>
        </div>
      )}

      <div className="lh-mface-block">
        <div className="lh-mface-title">面编辑（点击切换当前面）</div>
        <FaceChips active={selectedFace} enabled={element.faces} onChange={selectFace} />
        {!face ? (
          <div className="lh-mface-empty">
            <span>该面未启用，游戏内不会渲染。</span>
            <button className="lh-btn sm primary" onClick={enableFace}>
              启用 {FACE_LABELS[selectedFace]} 面
            </button>
          </div>
        ) : (
          <div className="lh-mface-body">
            <div className="lh-mrow">
              <label className="lh-mfield lh-mfield-grow">
                <span className="lh-mfield-label">texture（槽位或贴图路径）</span>
                <input
                  className="lh-minput"
                  list="lh-face-textures"
                  value={face.texture}
                  onChange={(event) => patchFace({ texture: event.target.value }, 'texture')}
                />
              </label>
              <datalist id="lh-face-textures">
                {faceTextureOptions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <button className="lh-btn sm ghost" onClick={disableFace}>
                禁用此面
              </button>
            </div>

            <div className="lh-mfield">
              <span className="lh-mfield-label">
                uv [u1, v1, u2, v2]（0–16，V 向下）
                {!face.uv && <em className="lh-hint"> 未显式设置，当前使用自动 UV</em>}
              </span>
              <div className="lh-muv-grid">
                {(['U1', 'V1', 'U2', 'V2'] as const).map((label, index) => (
                  <NumberField
                    key={label}
                    label={label}
                    value={uv[index]}
                    min={-16}
                    max={32}
                    step={0.5}
                    warn={uv.some((value) => value < 0 || value > 16)}
                    onChange={(value) => updateUv(index, value)}
                  />
                ))}
              </div>
            </div>
            <div className="lh-mrow lh-mrow-wrap">
              <button
                className="lh-btn sm ghost"
                onClick={() => patchFace({ uv: defaultFaceUv(selectedFace, from, to) }, 'uv-auto')}
                title="按当前 element 尺寸计算默认 UV"
              >
                填入自动 UV
              </button>
              <button className="lh-btn sm ghost" onClick={() => patchFace({ uv: undefined }, 'uv-clear')}>
                清除 UV
              </button>
              <button className="lh-btn sm ghost" onClick={copyFaceToAll} title="复制贴图/UV/旋转/tint 到其它已启用面">
                复制到所有已启用面
              </button>
            </div>

            <div className="lh-mrow lh-mrow-wrap">
              <label className="lh-mfield">
                <span className="lh-mfield-label">rotation</span>
                <select
                  className="lh-minput"
                  value={String(face.rotation ?? 0)}
                  onChange={(event) =>
                    patchFace({ rotation: Number(event.target.value) as 0 | 90 | 180 | 270 }, 'rotation')
                  }
                >
                  <option value="0">0°</option>
                  <option value="90">90°</option>
                  <option value="180">180°</option>
                  <option value="270">270°</option>
                </select>
              </label>
              <label className="lh-mfield">
                <span className="lh-mfield-label">cullface</span>
                <select
                  className="lh-minput"
                  value={face.cullface ?? ''}
                  onChange={(event) =>
                    patchFace(
                      {
                        cullface: event.target.value === '' ? undefined : (event.target.value as ModelFace['cullface']),
                      },
                      'cullface',
                    )
                  }
                >
                  <option value="">无</option>
                  {FACE_NAMES.map((name) => (
                    <option key={name} value={name}>
                      {name}（{FACE_LABELS[name]}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="lh-mfield">
                <span className="lh-mfield-label">tintindex</span>
                <input
                  className="lh-minput"
                  type="number"
                  value={face.tintindex ?? ''}
                  placeholder="无"
                  onChange={(event) => {
                    const raw = event.target.value;
                    if (raw === '') {
                      patchFace({ tintindex: undefined }, 'tintindex');
                      return;
                    }
                    const next = Number(raw);
                    if (Number.isFinite(next)) patchFace({ tintindex: next }, 'tintindex');
                  }}
                />
              </label>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}
