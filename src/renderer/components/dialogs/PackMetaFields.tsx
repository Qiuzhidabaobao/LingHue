import { AddKeyRow, ScalarInput } from '../workspace/JsonFormView';

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const FIELD_LABELS: Record<string, string> = {
  description: '游戏里显示的介绍',
  language: '自定义语言',
  name: '显示名称',
  region: '地区',
  bidirectional: '启用双向文字排版',
  filter: '屏蔽低优先级资源包里的文件',
  block: '屏蔽规则',
  namespace: '命名空间匹配规则（如 minecraft）',
  path: '文件路径匹配规则（正则表达式）',
  text: '文字',
  translate: '翻译键',
  color: '颜色',
  bold: '粗体',
  italic: '斜体',
  extra: '后续文字',
};

export function PackMetaFields({ label, value, onChange, onRemove, friendly = false }: {
  label: string;
  value: unknown;
  onChange(value: unknown): void;
  onRemove?(): void;
  friendly?: boolean;
}): React.ReactElement {
  const array = Array.isArray(value) ? value as unknown[] : null;
  const object = isJsonObject(value) ? value : null;
  const displayLabel = friendly && Object.hasOwn(FIELD_LABELS, label) ? FIELD_LABELS[label] : label;
  const remove = onRemove && (
    <button type="button" className="lh-btn sm danger" aria-label={`移除${displayLabel}`} onClick={onRemove}>移除</button>
  );
  if (!array && !object) {
    return (
      <div className="lh-json-row">
        <span className="lh-json-key">{displayLabel}</span>
        <div className="lh-json-value"><ScalarInput value={value} onChange={onChange} /></div>
        {remove}
      </div>
    );
  }
  return (
    <section className="lh-json-group is-nested">
      <header className="lh-json-group-head">
        <span className="lh-json-key">{displayLabel}</span>
        <span className="lh-json-spacer" />
        {remove}
      </header>
      <div className="lh-json-group-body">
        {array?.map((item, i) => (
          <PackMetaFields key={i} label={friendly ? `第 ${i + 1} 项` : `[${i}]`} value={item} friendly={friendly}
            onChange={(next) => onChange(array.map((old, index) => index === i ? next : old))}
            onRemove={() => onChange(array.filter((_, index) => index !== i))} />
        ))}
        {array && (
          <AddKeyRow existing={[]} onAdd={(_, next) => onChange([...array, next])} arrayItem />
        )}
        {object && Object.entries(object).map(([key, item]) => (
          <PackMetaFields key={key} label={key} value={item} friendly={friendly}
            onChange={(next) => onChange({ ...object, [key]: next })}
            onRemove={() => {
              const next = { ...object };
              delete next[key];
              onChange(next);
            }} />
        ))}
        {object && <AddKeyRow existing={Object.keys(object)} onAdd={(key, next) => onChange({ ...object, [key]: next })} />}
      </div>
    </section>
  );
}
