import { useState } from 'react';
import { isJsonObject, PackMetaFields } from './PackMetaFields';

export function PackLanguages({ value, onChange }: {
  value: unknown;
  onChange(value: Record<string, unknown> | undefined): void;
}): React.ReactElement {
  const [code, setCode] = useState('');
  const languages = isJsonObject(value) ? value : {};
  const newCode = code.trim().toLowerCase();
  return (
    <section className="lh-json-group">
      <header className="lh-json-group-head">自定义语言</header>
      <div className="lh-json-group-body">
        {Object.entries(languages).map(([id, entry]) => (
          <PackMetaFields key={id} label={id} value={entry} friendly
            onChange={(next) => onChange({ ...languages, [id]: next })}
            onRemove={() => {
              const next = { ...languages };
              delete next[id];
              onChange(Object.keys(next).length ? next : undefined);
            }} />
        ))}
        <div className="lh-row" style={{ flexWrap: 'wrap' }}>
          <label className="lh-field"><span>新语言的代号</span>
            <input value={code} placeholder="例如 zh_cn" onChange={(e) => setCode(e.target.value)} />
          </label>
          <button className="lh-btn sm" disabled={!/^[a-z0-9_]+$/.test(newCode) || Object.hasOwn(languages, newCode)}
            onClick={() => {
              onChange({ ...languages, [newCode]: { name: '', region: '', bidirectional: false } });
              setCode('');
            }}>添加语言</button>
        </div>
      </div>
    </section>
  );
}

export function PackFilters({ value, onChange }: {
  value: unknown;
  onChange(value: Record<string, unknown> | undefined): void;
}): React.ReactElement {
  const filter = isJsonObject(value) ? value : {};
  const rules: unknown[] = Array.isArray(filter.block) ? filter.block : [];
  const changeRules = (block: unknown[]): void => {
    onChange(block.length || Object.keys(filter).some((key) => key !== 'block') ? { ...filter, block } : undefined);
  };
  return (
    <section className="lh-json-group">
      <header className="lh-json-group-head">屏蔽低优先级资源包里的文件</header>
      <div className="lh-json-group-body">
        {rules.map((rule, index) => {
          const fields = isJsonObject(rule) ? rule : {};
          const update = (key: string, value: string): void => {
            const next = { ...fields, [key]: value };
            if (!value) delete next[key];
            changeRules(rules.map((old, i) => i === index ? next : old));
          };
          return (
            <div className="lh-row" key={index} style={{ flexWrap: 'wrap' }}>
              <label className="lh-field"><span>资源来源（命名空间）</span>
                <input placeholder="如 minecraft，留空表示所有来源" value={typeof fields.namespace === 'string' ? fields.namespace : ''}
                  onChange={(e) => update('namespace', e.target.value)} />
              </label>
              <label className="lh-field"><span>要屏蔽的文件路径</span>
                <input placeholder="如 textures/block/.*，留空表示所有路径" value={typeof fields.path === 'string' ? fields.path : ''}
                  onChange={(e) => update('path', e.target.value)} />
              </label>
              <button className="lh-btn sm danger" onClick={() => changeRules(rules.filter((_, i) => i !== index))}>移除规则</button>
            </div>
          );
        })}
        <button className="lh-btn sm" onClick={() => changeRules([...rules, {}])}>添加屏蔽规则</button>
      </div>
    </section>
  );
}
