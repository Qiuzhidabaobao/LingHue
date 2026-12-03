// M7-B: blockstate table editor (variants + one-to-many + multipart).

import { useEffect, useState } from 'react';
import {
  type BlockstateCase,
  type BlockstateVariant,
  type BlockstateVariantValue,
  modelPathFromRef,
  normalizeModelRef,
  parseVariantKey,
} from '@shared/model/modelFormat';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { useModelSession, useProjectModelNames } from '../session';

function CommitInput(props: {
  value: string;
  onCommit(value: string): void;
  className?: string;
  placeholder?: string;
  title?: string;
}): React.ReactElement {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  return (
    <input
      className={props.className ?? 'lh-minput'}
      value={text}
      placeholder={props.placeholder}
      title={props.title}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text !== props.value) props.onCommit(text);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        else if (event.key === 'Escape') {
          setText(props.value);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function ModelSelect(props: {
  value: string;
  names: string[];
  onChange(value: string): void;
}): React.ReactElement {
  const normalized = props.value ? normalizeModelRef(props.value) : '';
  const missing = Boolean(props.value) && !props.names.includes(normalized);
  const exact = props.names.includes(props.value);
  return (
    <select className="lh-minput lh-mvariant-model" value={props.value} onChange={(event) => props.onChange(event.target.value)}>
      {!props.value && <option value="">（选择模型）</option>}
      {Boolean(props.value) && !exact && (
        <option value={props.value}>
          {props.value}
          {missing ? '（缺失）' : ''}
        </option>
      )}
      {props.names.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  );
}

function NumberCell(props: {
  value: number | undefined;
  onChange(value: number | undefined): void;
  placeholder?: string;
  title?: string;
  width?: number;
}): React.ReactElement {
  return (
    <input
      className="lh-minput lh-minput-xs"
      type="number"
      value={props.value ?? ''}
      placeholder={props.placeholder ?? '默认'}
      title={props.title}
      style={props.width ? { width: props.width } : undefined}
      onChange={(event) => {
        const raw = event.target.value;
        if (raw === '') {
          props.onChange(undefined);
          return;
        }
        const next = Number(raw);
        if (Number.isFinite(next)) props.onChange(next);
      }}
    />
  );
}

export function BlockstateForm(): React.ReactElement {
  const blockstate = useModelSession((s) => s.blockstate);
  const mutate = useModelSession((s) => s.mutateBlockstate);
  const issues = useModelSession((s) => s.issues);
  const modelNames = useProjectModelNames();
  const notify = useUiStore((s) => s.notify);
  const [newKey, setNewKey] = useState('facing=north');
  const [newModel, setNewModel] = useState('');

  if (!blockstate) {
    return <div className="lh-empty-note">blockstate 尚未解析，请先用 JSON 标签页修复语法。</div>;
  }

  const variants = Object.entries(blockstate.variants ?? {});
  const multipart = blockstate.multipart ?? [];
  const defaultModel = modelNames[0] ?? 'block/stone';

  const openModel = (ref: string): void => {
    if (!ref) return;
    useProjectStore.getState().setActivePath(modelPathFromRef(ref));
    useUiStore.getState().requestPanel('model');
  };

  const addVariant = (): void => {
    const key = newKey.trim();
    if (!key) {
      notify('warning', '变体条件不能为空', '如需默认变体，请使用空字符串（部分格式支持）');
      return;
    }
    if (parseVariantKey(key) === null) {
      notify('warning', '变体条件格式不正确', '示例：facing=north,half=bottom');
      return;
    }
    if (Object.prototype.hasOwnProperty.call(blockstate.variants ?? {}, key)) {
      notify('warning', '变体条件已存在', key);
      return;
    }
    mutate(
      (draft) => {
        draft.variants = { ...(draft.variants ?? {}), [key]: { model: newModel || defaultModel } };
      },
      'blockstate-add-variant',
    );
  };

  const updateVariant = (key: string, index: number, patch: Partial<BlockstateVariant>): void => {
    mutate(
      (draft) => {
        const current = draft.variants?.[key];
        if (!current) return;
        if (Array.isArray(current)) Object.assign(current[index], patch);
        else Object.assign(current, patch);
      },
      `blockstate-variant-${key}-${index}`,
    );
  };

  const renameVariantKey = (oldKey: string, nextKey: string): void => {
    const clean = nextKey.trim();
    if (!clean || clean === oldKey) return;
    if (Object.prototype.hasOwnProperty.call(blockstate.variants ?? {}, clean)) {
      notify('warning', '变体条件已存在', clean);
      return;
    }
    mutate(
      (draft) => {
        if (!draft.variants) return;
        const next: Record<string, BlockstateVariantValue> = {};
        for (const [key, value] of Object.entries(draft.variants)) next[key === oldKey ? clean : key] = value;
        draft.variants = next;
      },
      `blockstate-rename-${oldKey}`,
    );
  };

  const addVariantModel = (key: string): void => {
    mutate(
      (draft) => {
        const current = draft.variants?.[key];
        if (!current) return;
        const list = Array.isArray(current) ? current : [current];
        const template = list[list.length - 1] ?? { model: defaultModel };
        draft.variants![key] = [...list, structuredClone(template)];
      },
      `blockstate-add-model-${key}`,
    );
  };

  const removeVariantModel = (key: string, index: number): void => {
    mutate(
      (draft) => {
        const current = draft.variants?.[key];
        if (!current) return;
        if (Array.isArray(current)) {
          const list = current.filter((_, i) => i !== index);
          if (list.length === 0) delete draft.variants![key];
          else if (list.length === 1) draft.variants![key] = list[0];
          else draft.variants![key] = list;
        } else {
          delete draft.variants![key];
        }
      },
      `blockstate-remove-model-${key}-${index}`,
    );
  };

  const deleteVariant = (key: string): void => {
    mutate(
      (draft) => {
        if (!draft.variants) return;
        delete draft.variants[key];
      },
      `blockstate-delete-variant-${key}`,
    );
  };

  const updateMultipart = (index: number, mutator: (entry: BlockstateCase) => void): void => {
    mutate(
      (draft) => {
        const entry = draft.multipart?.[index];
        if (entry) mutator(entry);
      },
      `blockstate-multipart-${index}`,
    );
  };

  const addWhen = (index: number): void => {
    updateMultipart(index, (entry) => {
      entry.when ??= {};
      let counter = 1;
      let key = 'property';
      while (Object.prototype.hasOwnProperty.call(entry.when, key)) key = `property${counter++}`;
      entry.when[key] = 'value';
    });
  };

  const renameWhen = (index: number, oldKey: string, nextKey: string): void => {
    const clean = nextKey.trim();
    if (!clean || clean === oldKey) return;
    updateMultipart(index, (entry) => {
      if (!entry.when) return;
      if (Object.prototype.hasOwnProperty.call(entry.when, clean)) return;
      const next: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(entry.when)) next[key === oldKey ? clean : key] = value;
      entry.when = next;
    });
  };

  const updateWhenValue = (index: number, key: string, raw: string): void => {
    updateMultipart(index, (entry) => {
      if (!entry.when) return;
      const parts = raw
        .split('|')
        .map((part) => part.trim())
        .filter(Boolean);
      entry.when[key] = parts.length > 1 ? parts : parts[0] ?? '';
    });
  };

  const addApply = (index: number): void => {
    updateMultipart(index, (entry) => {
      const list = Array.isArray(entry.apply) ? entry.apply : [entry.apply];
      const template = list[list.length - 1] ?? { model: defaultModel };
      entry.apply = [...list, structuredClone(template)];
    });
  };

  const updateApply = (index: number, applyIndex: number, patch: Partial<BlockstateVariant>): void => {
    updateMultipart(index, (entry) => {
      if (Array.isArray(entry.apply)) Object.assign(entry.apply[applyIndex], patch);
      else Object.assign(entry.apply, patch);
    });
  };

  const removeApply = (index: number, applyIndex: number): void => {
    updateMultipart(index, (entry) => {
      if (Array.isArray(entry.apply)) {
        const list = entry.apply.filter((_, i) => i !== applyIndex);
        entry.apply = list.length === 1 ? list[0] : list;
      } else {
        entry.apply = [];
      }
    });
  };

  return (
    <div className="lh-mform lh-mbsform">
      <section className="lh-msection">
        <header className="lh-msection-head">
          <span className="lh-msection-title">variants（{variants.length} 个条件）</span>
        </header>
        <div className="lh-msection-body">
          <div className="lh-hint">
            每行一个变体条件；同一条件可有多个模型（随机权重）。校验问题 {issues.length} 个（详见右侧「模型属性」）。
          </div>
          <table className="lh-table lh-mbs-table">
            <thead>
              <tr>
                <th style={{ minWidth: 180 }}>条件（prop=value,…）</th>
                <th style={{ minWidth: 180 }}>模型</th>
                <th style={{ width: 64 }}>x</th>
                <th style={{ width: 64 }}>y</th>
                <th style={{ width: 60 }}>uvlock</th>
                <th style={{ width: 74 }}>weight</th>
                <th style={{ width: 132 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {variants.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div className="lh-empty-note">还没有 variants。用下方输入框添加，或改用 multipart。</div>
                  </td>
                </tr>
              )}
              {variants.map(([key, value]) => {
                const list = Array.isArray(value) ? value : [value];
                const valid = parseVariantKey(key) !== null;
                return list.map((variant, index) => (
                  <tr key={`${key}:${index}`}>
                    {index === 0 && (
                      <td rowSpan={list.length} className={valid ? '' : 'lh-mbs-invalid'}>
                        <div className="lh-mbs-keycell">
                          <CommitInput
                            className={`lh-minput lh-mono ${valid ? '' : 'invalid'}`}
                            value={key}
                            onCommit={(next) => renameVariantKey(key, next)}
                            placeholder="默认变体（空）"
                            title={valid ? '变体条件' : '格式可疑，应为 prop=value[,prop=value]'}
                          />
                          <button className="lh-btn sm icon" title="删除该变体" onClick={() => deleteVariant(key)}>
                            ✕
                          </button>
                        </div>
                        {list.length > 1 && <div className="lh-hint">一行 {list.length} 个模型（weight 随机）</div>}
                      </td>
                    )}
                    <td>
                      <ModelSelect
                        value={variant.model}
                        names={modelNames}
                        onChange={(next) => updateVariant(key, index, { model: next })}
                      />
                    </td>
                    <td>
                      <NumberCell
                        value={variant.x}
                        onChange={(next) => updateVariant(key, index, { x: next })}
                        placeholder="0"
                        title="x 旋转（0/90/180/270）"
                      />
                    </td>
                    <td>
                      <NumberCell
                        value={variant.y}
                        onChange={(next) => updateVariant(key, index, { y: next })}
                        placeholder="0"
                        title="y 旋转（0/90/180/270）"
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={variant.uvlock ?? false}
                        onChange={(event) => updateVariant(key, index, { uvlock: event.target.checked })}
                        title="uvlock"
                      />
                    </td>
                    <td>
                      <NumberCell
                        value={variant.weight}
                        onChange={(next) => updateVariant(key, index, { weight: next })}
                        placeholder="1"
                        title="随机权重（仅多模型时生效）"
                        width={54}
                      />
                    </td>
                    <td>
                      <div className="lh-mbtn-row">
                        <button className="lh-btn sm ghost" onClick={() => addVariantModel(key)} title="同一条件再加一个模型">
                          ＋模型
                        </button>
                        <button
                          className="lh-btn sm ghost"
                          disabled={!variant.model || !modelNames.includes(normalizeModelRef(variant.model))}
                          onClick={() => openModel(variant.model)}
                          title="打开模型编辑器"
                        >
                          打开
                        </button>
                        <button className="lh-btn sm icon" onClick={() => removeVariantModel(key, index)} title="删除该模型">
                          ✕
                        </button>
                      </div>
                    </td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
          <div className="lh-mbrowse-add">
            <input
              className="lh-minput lh-mono"
              value={newKey}
              placeholder="facing=north"
              onChange={(event) => setNewKey(event.target.value)}
            />
            <ModelSelect value={newModel} names={modelNames} onChange={setNewModel} />
            <button className="lh-btn sm primary" onClick={addVariant}>
              ＋ 添加变体
            </button>
          </div>
        </div>
      </section>

      <section className="lh-msection">
        <header className="lh-msection-head">
          <span className="lh-msection-title">multipart（{multipart.length} 个分支）</span>
          <div className="lh-msection-actions">
            <button
              className="lh-btn sm ghost"
              onClick={() =>
                mutate(
                  (draft) => {
                    draft.multipart = [
                      ...(draft.multipart ?? []),
                      { when: {}, apply: { model: defaultModel } },
                    ];
                  },
                  'blockstate-add-multipart',
                )
              }
            >
              ＋ 分支
            </button>
          </div>
        </header>
        <div className="lh-msection-body">
          {multipart.length === 0 && <div className="lh-empty-note">没有 multipart 分支。</div>}
          {multipart.map((entry, index) => {
            const applies = Array.isArray(entry.apply) ? entry.apply : [entry.apply];
            return (
              <div className="lh-mmultipart" key={index}>
                <header className="lh-mmultipart-head">
                  <span>multipart #{index + 1}</span>
                  <button
                    className="lh-btn sm icon"
                    title="删除该分支"
                    onClick={() =>
                      mutate(
                        (draft) => {
                          draft.multipart = (draft.multipart ?? []).filter((_, i) => i !== index);
                        },
                        'blockstate-delete-multipart',
                      )
                    }
                  >
                    ✕
                  </button>
                </header>
                <div className="lh-mmultipart-block">
                  <div className="lh-mmultipart-title">when（条件，值用 | 分隔表示数组）</div>
                  {Object.entries(entry.when ?? {}).map(([property, value]) => (
                    <div className="lh-mwhen-row" key={property}>
                      <CommitInput
                        value={property}
                        className="lh-minput lh-mono"
                        onCommit={(next) => renameWhen(index, property, next)}
                        title="条件属性名"
                      />
                      <input
                        className="lh-minput lh-mono"
                        value={Array.isArray(value) ? value.join('|') : value}
                        onChange={(event) => updateWhenValue(index, property, event.target.value)}
                        title="条件值（数组用 | 分隔）"
                      />
                      <button
                        className="lh-btn sm icon"
                        title="删除条件"
                        onClick={() =>
                          updateMultipart(index, (target) => {
                            if (target.when) delete target.when[property];
                          })
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <button className="lh-btn sm ghost" onClick={() => addWhen(index)}>
                    ＋ 条件
                  </button>
                </div>
                <div className="lh-mmultipart-block">
                  <div className="lh-mmultipart-title">apply（模型，可多行随机）</div>
                  {applies.map((variant, applyIndex) => (
                    <div className="lh-mapply-row" key={applyIndex}>
                      <ModelSelect
                        value={variant.model}
                        names={modelNames}
                        onChange={(next) => updateApply(index, applyIndex, { model: next })}
                      />
                      <NumberCell
                        value={variant.x}
                        onChange={(next) => updateApply(index, applyIndex, { x: next })}
                        placeholder="x"
                        title="x 旋转"
                      />
                      <NumberCell
                        value={variant.y}
                        onChange={(next) => updateApply(index, applyIndex, { y: next })}
                        placeholder="y"
                        title="y 旋转"
                      />
                      <label className="lh-check-row" title="uvlock">
                        <input
                          type="checkbox"
                          checked={variant.uvlock ?? false}
                          onChange={(event) => updateApply(index, applyIndex, { uvlock: event.target.checked })}
                        />
                        uv
                      </label>
                      <NumberCell
                        value={variant.weight}
                        onChange={(next) => updateApply(index, applyIndex, { weight: next })}
                        placeholder="w"
                        title="weight"
                        width={52}
                      />
                      <button
                        className="lh-btn sm ghost"
                        disabled={!variant.model || !modelNames.includes(normalizeModelRef(variant.model))}
                        onClick={() => openModel(variant.model)}
                      >
                        打开
                      </button>
                      <button className="lh-btn sm icon" onClick={() => removeApply(index, applyIndex)} title="删除该模型">
                        ✕
                      </button>
                    </div>
                  ))}
                  <button className="lh-btn sm ghost" onClick={() => addApply(index)}>
                    ＋ 模型
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="lh-mnote">
        variants 与 multipart 通常二选一；保存时保留未知字段。模型引用不存在的项会标红（见右侧校验列表）。
      </div>
    </div>
  );
}
