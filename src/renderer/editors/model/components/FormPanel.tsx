// M7-② structured form: basic info, texture slots, elements list, display.

import { Fragment, useEffect, useState } from 'react';
import {
  DISPLAY_SLOTS,
  DISPLAY_SLOT_LABELS,
  type DisplaySlot,
  type ModelDisplay,
  createElement,
  resolveFaceTexture,
} from '@shared/model/modelFormat';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { useModelSession, useProjectModelNames } from '../session';
import { ElementEditor } from './ElementEditor';
import { openTextureInEditor, TextureThumb } from './TextureThumb';
import { Section, TriStateSelect, Vec3Field } from './fields';

export function FormPanel(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  if (!model) {
    return <div className="lh-empty-note">模型尚未解析，请先用 JSON 标签页修复语法。</div>;
  }
  return (
    <div className="lh-mform">
      <BasicSection />
      <TextureSection />
      <ElementsSection />
      <ElementEditor />
      <DisplaySection />
      <div className="lh-mnote">
        首版仅编辑方块模型；物品模型后置。导出基岩版时将自动丢弃 models/ 与 blockstates/，打包报告会列出丢弃清单。
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Basic information
// ---------------------------------------------------------------------------

const COMMON_PARENTS = [
  'block/cube_all',
  'block/cube_column',
  'block/cube_bottom_top',
  'block/cube',
  'block/orientable',
  'block/orientable_with_bottom',
  'block/cross',
  'block/block',
];

function BasicSection(): React.ReactElement {
  const model = useModelSession((s) => s.model)!;
  const mutate = useModelSession((s) => s.mutateModel);
  const parents = useModelSession((s) => s.parents);
  const cycle = useModelSession((s) => s.cycle);
  const files = useProjectStore((s) => s.info?.files);
  const projectModels = useProjectModelNames();
  const modelNames = [...new Set([...COMMON_PARENTS, ...projectModels])];
  const projectPaths = new Set((files ?? []).map((file) => file.path));
  const parentRef = model.parent ?? '';

  return (
    <Section title="基本信息" hint="parent 指向原版或项目内模型；父链会在下方列出并标出缺失项。">
      <label className="lh-mfield lh-mfield-wide">
        <span className="lh-mfield-label">parent（父模型）</span>
        <input
          className="lh-minput"
          list="lh-model-names"
          value={parentRef}
          placeholder="block/cube_all"
          onChange={(event) => {
            const value = event.target.value.trim();
            mutate((draft) => {
              if (value) draft.parent = value;
              else delete draft.parent;
            }, 'parent');
          }}
        />
      </label>
      <datalist id="lh-model-names">
        {modelNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      <div className="lh-mchain">
        <span className="lh-mchain-label">父链</span>
        <span className="lh-mchain-item current">当前模型</span>
        {parents.map((link) => {
          const openable = Boolean(link.model) && projectPaths.has(link.path);
          return (
            <Fragment key={link.path}>
              <span className="lh-mchain-arrow">→</span>
              <button
                type="button"
                className={`lh-mchain-item ${
                  openable ? '' : link.model ? 'reference' : 'missing'
                }`}
                title={
                  openable
                    ? link.path
                    : link.model
                      ? `${link.ref} 来自原版参考包（只读，不可直接编辑）`
                      : `${link.ref} 不在项目内`
                }
                disabled={!openable}
                onClick={() => {
                  if (!openable) return;
                  useProjectStore.getState().setActivePath(link.path);
                  useUiStore.getState().requestPanel('model');
                }}
              >
                {link.ref}
              </button>
            </Fragment>
          );
        })}
        {parents.length === 0 && !parentRef && <span className="lh-hint">无父模型</span>}
        {cycle && <span className="lh-mchain-item missing">循环引用</span>}
      </div>

      <div className="lh-mrow">
        <TriStateSelect
          label="ambientocclusion"
          value={model.ambientocclusion}
          onChange={(value) =>
            mutate((draft) => {
              draft.ambientocclusion = value;
            }, 'ao')
          }
        />
        <label className="lh-mfield">
          <span className="lh-mfield-label">gui_light</span>
          <select
            className="lh-minput"
            value={model.gui_light ?? ''}
            onChange={(event) => {
              const raw = event.target.value;
              mutate((draft) => {
                draft.gui_light = raw === '' ? undefined : (raw as 'front' | 'side');
              }, 'gui-light');
            }}
          >
            <option value="">默认</option>
            <option value="front">front</option>
            <option value="side">side</option>
          </select>
        </label>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Texture slots
// ---------------------------------------------------------------------------

function TextureSection(): React.ReactElement {
  const model = useModelSession((s) => s.model)!;
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const mutate = useModelSession((s) => s.mutateModel);
  const slots = Object.entries(model.textures ?? {});

  return (
    <Section
      title="贴图槽位"
      actions={
        <button
          className="lh-btn sm ghost"
          onClick={() =>
            mutate((draft) => {
              const textures = { ...(draft.textures ?? {}) };
              let index = 1;
              while (textures[`texture${index}`]) index += 1;
              const firstSlot = Object.keys(textures)[0];
              textures[`texture${index}`] = firstSlot ? `#${firstSlot}` : 'block/stone';
              draft.textures = textures;
            }, 'texture-add')
          }
        >
          ＋ 槽位
        </button>
      }
      hint="引用可写 #槽位（继承/别名）或直接写贴图路径，如 block/stone、mymod:block/x。点击缩略图可跳到贴图编辑器。"
    >
      {slots.length === 0 ? (
        <div className="lh-empty-note">还没有贴图槽位。父模型若声明了槽位，可继续使用。</div>
      ) : (
        <div className="lh-mtex-list">
          {slots.map(([slot, ref]) => (
            <TextureSlotRow
              key={slot}
              slot={slot}
              value={ref}
              effectiveTextures={effectiveTextures}
            />
          ))}
        </div>
      )}
    </Section>
  );
}

function TextureSlotRow(props: {
  slot: string;
  value: string;
  effectiveTextures: Record<string, string>;
}): React.ReactElement {
  const mutate = useModelSession((s) => s.mutateModel);
  const notify = useUiStore((s) => s.notify);
  const [slotText, setSlotText] = useState(props.slot);
  useEffect(() => setSlotText(props.slot), [props.slot]);

  const resolved = resolveFaceTexture(props.value, props.effectiveTextures);
  const jumpToTexture = (): void => {
    if (resolved) openTextureInEditor(resolved);
  };

  const commitRename = (): void => {
    const next = slotText.trim();
    if (!next || next === props.slot) {
      setSlotText(props.slot);
      return;
    }
    let duplicated = false;
    mutate((draft) => {
      const textures = { ...(draft.textures ?? {}) };
      if (Object.prototype.hasOwnProperty.call(textures, next)) {
        duplicated = true;
        return;
      }
      const renamed: Record<string, string> = {};
      for (const [key, value] of Object.entries(textures)) renamed[key === props.slot ? next : key] = value;
      draft.textures = renamed;
      for (const element of draft.elements ?? []) {
        for (const face of Object.values(element.faces)) {
          if (face && face.texture === `#${props.slot}`) face.texture = `#${next}`;
        }
      }
    }, `texture-rename-${props.slot}`);
    if (duplicated) {
      notify('warning', '槽位名重复', next);
      setSlotText(props.slot);
    }
  };

  return (
    <div className="lh-mtex-row">
      <TextureThumb ref={resolved} onClick={jumpToTexture} title={resolved ?? props.value} />
      <input
        className="lh-minput lh-mtex-slot"
        value={slotText}
        title="槽位名（失焦后提交，会同步更新面引用）"
        onChange={(event) => setSlotText(event.target.value)}
        onBlur={commitRename}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
        }}
      />
      <input
        className="lh-minput lh-mtex-ref"
        value={props.value}
        title="贴图引用"
        onChange={(event) =>
          mutate((draft) => {
            draft.textures = { ...(draft.textures ?? {}), [props.slot]: event.target.value };
          }, `texture-ref-${props.slot}`)
        }
      />
      <button className="lh-btn sm icon" disabled={!resolved} title="在贴图编辑器中打开" onClick={jumpToTexture}>
        ↗
      </button>
      <button
        className="lh-btn sm icon"
        title="删除槽位"
        onClick={() =>
          mutate((draft) => {
            const textures = { ...(draft.textures ?? {}) };
            delete textures[props.slot];
            draft.textures = textures;
          }, `texture-del-${props.slot}`)
        }
      >
        ✕
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Element list
// ---------------------------------------------------------------------------

function ElementsSection(): React.ReactElement {
  const model = useModelSession((s) => s.model)!;
  const selected = useModelSession((s) => s.selectedElement);
  const mutate = useModelSession((s) => s.mutateModel);
  const selectElement = useModelSession((s) => s.selectElement);
  const elements = model.elements ?? [];

  const addElement = (): void => {
    mutate((draft) => {
      draft.elements = [...(draft.elements ?? []), createElement()];
    }, 'element-add');
    selectElement(elements.length);
  };

  const duplicateElement = (): void => {
    if (selected < 0 || !elements[selected]) return;
    const copy = structuredClone(elements[selected]);
    mutate((draft) => {
      const list = [...(draft.elements ?? [])];
      list.splice(selected + 1, 0, copy);
      draft.elements = list;
    }, 'element-duplicate');
    selectElement(selected + 1);
  };

  const removeElement = (): void => {
    if (selected < 0 || !elements[selected]) return;
    mutate((draft) => {
      draft.elements = (draft.elements ?? []).filter((_, index) => index !== selected);
    }, 'element-remove');
    const remaining = elements.length - 1;
    selectElement(remaining > 0 ? Math.min(selected, remaining - 1) : -1);
  };

  const moveElement = (direction: -1 | 1): void => {
    const target = selected + direction;
    if (selected < 0 || target < 0 || target >= elements.length) return;
    mutate((draft) => {
      const list = [...(draft.elements ?? [])];
      [list[selected], list[target]] = [list[target], list[selected]];
      draft.elements = list;
    }, 'element-move');
    selectElement(target);
  };

  return (
    <Section
      title={`elements（${elements.length}）`}
      actions={
        <div className="lh-mbtn-row">
          <button className="lh-btn sm ghost" onClick={addElement} title="新增整块元素">
            ＋ 新增
          </button>
          <button className="lh-btn sm ghost" disabled={selected < 0} onClick={duplicateElement}>
            复制
          </button>
          <button className="lh-btn sm ghost" disabled={selected < 0} onClick={removeElement}>
            删除
          </button>
          <button className="lh-btn sm icon" disabled={selected <= 0} onClick={() => moveElement(-1)} title="上移">
            ↑
          </button>
          <button
            className="lh-btn sm icon"
            disabled={selected < 0 || selected >= elements.length - 1}
            onClick={() => moveElement(1)}
            title="下移"
          >
            ↓
          </button>
        </div>
      }
    >
      {elements.length === 0 ? (
        <div className="lh-empty-note">
          当前模型没有自有的 elements（几何体可能继承自父模型）。点「新增」可创建整块元素。
        </div>
      ) : (
        <div className="lh-mel-list">
          {elements.map((element, index) => (
            <button
              type="button"
              key={index}
              className={`lh-mel-row ${selected === index ? 'selected' : ''}`}
              onClick={() => selectElement(index)}
            >
              <span className="lh-mel-index">#{index + 1}</span>
              <span className="lh-mel-range lh-mono">
                {element.from.join(',')} → {element.to.join(',')}
              </span>
              <span className="lh-mel-faces">{Object.keys(element.faces).length} 面</span>
            </button>
          ))}
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// display
// ---------------------------------------------------------------------------

function DisplaySection(): React.ReactElement {
  const model = useModelSession((s) => s.model)!;
  const mutate = useModelSession((s) => s.mutateModel);
  const display = model.display ?? {};

  const setDisplayValue = (slot: DisplaySlot, patch: Partial<ModelDisplay>): void => {
    mutate((draft) => {
      const target = draft.display ?? (draft.display = {});
      const entry = target[slot] ?? (target[slot] = { scale: [1, 1, 1] });
      Object.assign(entry, patch);
    }, `display-${slot}`);
  };

  return (
    <Section title="display（8 个显示槽位）" hint="不设置时沿用父模型 / 游戏默认值。">
      {DISPLAY_SLOTS.map((slot) => {
        const entry = display[slot];
        return (
          <details className="lh-mdisplay" key={slot}>
            <summary>
              {DISPLAY_SLOT_LABELS[slot]}
              {!entry && <span className="lh-hint">（未设置）</span>}
            </summary>
            <div className="lh-mdisplay-body">
              {entry ? (
                <>
                  <Vec3Field
                    label="rotation"
                    value={entry.rotation ?? [0, 0, 0]}
                    min={-180}
                    max={180}
                    step={0.5}
                    onChange={(value) => setDisplayValue(slot, { rotation: value })}
                  />
                  <Vec3Field
                    label="translation"
                    value={entry.translation ?? [0, 0, 0]}
                    min={-64}
                    max={64}
                    step={0.5}
                    onChange={(value) => setDisplayValue(slot, { translation: value })}
                  />
                  <Vec3Field
                    label="scale"
                    value={entry.scale}
                    min={0}
                    max={8}
                    step={0.05}
                    onChange={(value) => setDisplayValue(slot, { scale: value })}
                  />
                  <button
                    className="lh-btn sm ghost"
                    onClick={() =>
                      mutate((draft) => {
                        if (!draft.display) return;
                        delete draft.display[slot];
                        if (Object.keys(draft.display).length === 0) delete draft.display;
                      }, `display-remove-${slot}`)
                    }
                  >
                    移除该槽位
                  </button>
                </>
              ) : (
                <button
                  className="lh-btn sm ghost"
                  onClick={() =>
                    setDisplayValue(slot, {
                      rotation: [0, 0, 0],
                      translation: [0, 0, 0],
                      scale: [1, 1, 1],
                    })
                  }
                >
                  ＋ 添加
                </button>
              )}
            </div>
          </details>
        );
      })}
    </Section>
  );
}
