// Small controlled inputs shared by the model form panels.

import { useEffect, useState } from 'react';
import { FACE_LABELS, FACE_NAMES, type FaceName, type Vec3 } from '@shared/model/modelFormat';

export interface NumberFieldProps {
  label?: string;
  value: number;
  onChange(value: number): void;
  min?: number;
  max?: number;
  step?: number;
  slider?: boolean;
  sliderMin?: number;
  sliderMax?: number;
  title?: string;
  warn?: boolean;
  disabled?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Number input with an optional range slider. Keeps the raw text while typing so
 * `-` / `.` can be entered, and commits only finite numbers.
 */
export function NumberField(props: NumberFieldProps): React.ReactElement {
  const {
    label,
    value,
    onChange,
    min = -16,
    max = 32,
    step = 1,
    slider = false,
    sliderMin = 0,
    sliderMax = 16,
    title,
    warn = false,
    disabled = false,
  } = props;
  const [text, setText] = useState(String(value));

  useEffect(() => {
    // Keep partial input ("-", "1.") intact while the parsed value still matches.
    if (text === '' || text === '-' || text === '.' || text === '-.') return;
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed !== value) setText(String(value));
  }, [value, text]);

  return (
    <label className={`lh-mfield ${warn ? 'warn' : ''}`} title={title}>
      {label !== undefined && <span className="lh-mfield-label">{label}</span>}
      <input
        className="lh-minput"
        type="number"
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          if (raw.trim() === '' || raw === '-' || raw === '.' || raw === '-.') return;
          const next = Number(raw);
          if (Number.isFinite(next)) onChange(next);
        }}
        onBlur={() => setText(String(value))}
      />
      {slider && (
        <input
          className="lh-mrange"
          type="range"
          min={sliderMin}
          max={sliderMax}
          step={step}
          value={clamp(value, sliderMin, sliderMax)}
          disabled={disabled}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      )}
    </label>
  );
}

export interface Vec3FieldProps {
  label: string;
  value: Vec3;
  onChange(value: Vec3): void;
  min?: number;
  max?: number;
  step?: number;
  slider?: boolean;
  sliderMin?: number;
  sliderMax?: number;
  warn?: boolean;
  disabled?: boolean;
  axisLabels?: [string, string, string];
}

const AXES: Array<'X' | 'Y' | 'Z'> = ['X', 'Y', 'Z'];

export function Vec3Field(props: Vec3FieldProps): React.ReactElement {
  const { label, value, onChange, axisLabels, ...rest } = props;
  return (
    <div className="lh-mvec">
      <span className="lh-mvec-label">{label}</span>
      <div className="lh-mvec-grid">
        {AXES.map((axis, index) => (
          <NumberField
            key={axis}
            label={axisLabels?.[index] ?? axis}
            value={value[index]}
            onChange={(next) => {
              const result = [...value] as Vec3;
              result[index] = next;
              onChange(result);
            }}
            {...rest}
          />
        ))}
      </div>
    </div>
  );
}

export function FaceChips(props: {
  active: FaceName;
  enabled: Partial<Record<FaceName, unknown>>;
  onChange(face: FaceName): void;
}): React.ReactElement {
  return (
    <div className="lh-mface-chips">
      {FACE_NAMES.map((face) => {
        const on = Boolean(props.enabled[face]);
        return (
          <button
            key={face}
            type="button"
            className={`lh-mface-chip ${props.active === face ? 'active' : ''} ${on ? 'enabled' : ''}`}
            title={on ? `${FACE_LABELS[face]}面（已启用）` : `${FACE_LABELS[face]}面（未启用）`}
            onClick={() => props.onChange(face)}
          >
            <span>{FACE_LABELS[face]}</span>
            <i className={`lh-mface-dot ${on ? 'on' : ''}`} />
          </button>
        );
      })}
    </div>
  );
}

export function TriStateSelect(props: {
  label: string;
  value: boolean | undefined;
  onChange(value: boolean | undefined): void;
  trueLabel?: string;
  falseLabel?: string;
}): React.ReactElement {
  return (
    <label className="lh-mfield lh-mfield-wide">
      <span className="lh-mfield-label">{props.label}</span>
      <select
        className="lh-minput"
        value={props.value === undefined ? '' : String(props.value)}
        onChange={(event) => {
          const raw = event.target.value;
          props.onChange(raw === '' ? undefined : raw === 'true');
        }}
      >
        <option value="">默认</option>
        <option value="true">{props.trueLabel ?? '开启'}</option>
        <option value="false">{props.falseLabel ?? '关闭'}</option>
      </select>
    </label>
  );
}

export function Section(props: {
  title: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
  hint?: string;
}): React.ReactElement {
  return (
    <section className="lh-msection">
      <header className="lh-msection-head">
        <span className="lh-msection-title">{props.title}</span>
        <div className="lh-msection-actions">{props.actions}</div>
      </header>
      <div className="lh-msection-body">
        {props.children}
        {props.hint && <div className="lh-hint">{props.hint}</div>}
      </div>
    </section>
  );
}
