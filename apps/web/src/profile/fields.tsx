import type { ReactNode } from 'react';

/**
 * 表单原子组件：统一标签、必填标记、提示 / 警告 / 错误的消息 id 关联，
 * 保证错误提示与输入框可被读屏软件正确关联（PRD 12 可访问性）。
 */

export function fieldDomId(key: string): string {
  return `profile-field-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

export interface MessageParts {
  hint?: string;
  warning?: string;
  error?: string;
}

export function messageIds(id: string, parts: MessageParts): string | undefined {
  const ids = [
    parts.hint ? `${id}-hint` : null,
    parts.warning ? `${id}-warn` : null,
    parts.error ? `${id}-error` : null,
  ].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

function FieldMessages({ id, ...parts }: { id: string } & MessageParts) {
  return (
    <>
      {parts.hint ? (
        <p className="field__hint" id={`${id}-hint`}>
          {parts.hint}
        </p>
      ) : null}
      {parts.warning ? (
        <p className="field__warn" id={`${id}-warn`}>
          {parts.warning}
        </p>
      ) : null}
      {parts.error ? (
        <p className="field__error" id={`${id}-error`} role="alert">
          {parts.error}
        </p>
      ) : null}
    </>
  );
}

interface FieldBaseProps extends MessageParts {
  id: string;
  label: string;
  required?: boolean;
}

interface FieldProps extends FieldBaseProps {
  children: ReactNode;
}

export function Field({ id, label, required, hint, warning, error, children }: FieldProps) {
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required ? (
          <span className="field__req">必填</span>
        ) : (
          <span className="field__opt">选填</span>
        )}
      </label>
      {children}
      <FieldMessages id={id} hint={hint} warning={warning} error={error} />
    </div>
  );
}

interface TextFieldProps extends FieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'number';
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  inputMode?: 'text' | 'numeric' | 'decimal';
}

export function TextField({
  id,
  label,
  required,
  hint,
  warning,
  error,
  value,
  onChange,
  type = 'text',
  placeholder,
  min,
  max,
  step,
  inputMode,
}: TextFieldProps) {
  return (
    <Field id={id} label={label} required={required} hint={hint} warning={warning} error={error}>
      <input
        id={id}
        className={`input${error ? ' input--invalid' : ''}`}
        type={type}
        value={value}
        placeholder={placeholder}
        min={min}
        max={max}
        step={step}
        inputMode={inputMode}
        aria-invalid={error ? true : undefined}
        aria-describedby={messageIds(id, { hint, warning, error })}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

interface SelectFieldProps extends FieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  placeholder?: string;
}

export function SelectField({
  id,
  label,
  required,
  hint,
  warning,
  error,
  value,
  onChange,
  options,
  placeholder = '请选择',
}: SelectFieldProps) {
  return (
    <Field id={id} label={label} required={required} hint={hint} warning={warning} error={error}>
      <select
        id={id}
        className={`input${error ? ' input--invalid' : ''}`}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={messageIds(id, { hint, warning, error })}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

interface RadioGroupProps extends MessageParts {
  id: string;
  name: string;
  legend: string;
  required?: boolean;
  value: string;
  options: ReadonlyArray<{ value: string; label: string; hint?: string }>;
  onChange: (value: string) => void;
}

export function RadioGroup({
  id,
  name,
  legend,
  required,
  value,
  options,
  onChange,
  hint,
  warning,
  error,
}: RadioGroupProps) {
  return (
    <fieldset className="field field--group" id={id} tabIndex={-1}>
      <legend className="field__label">
        {legend}
        {required ? (
          <span className="field__req">必填</span>
        ) : (
          <span className="field__opt">选填</span>
        )}
      </legend>
      <div className="choice-grid">
        {options.map((option) => (
          <label
            key={option.value}
            className={`choice${value === option.value ? ' is-checked' : ''}`}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              aria-describedby={messageIds(id, { hint, warning, error })}
              onChange={() => onChange(option.value)}
            />
            <span className="choice__body">
              <strong>{option.label}</strong>
              {option.hint ? <em>{option.hint}</em> : null}
            </span>
          </label>
        ))}
      </div>
      <FieldMessages id={id} hint={hint} warning={warning} error={error} />
    </fieldset>
  );
}

interface CheckboxProps {
  id: string;
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
  disabled?: boolean;
}

export function Checkbox({ id, label, checked, onChange, hint, disabled }: CheckboxProps) {
  return (
    <label className={`checkbox${checked ? ' is-checked' : ''}`} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="checkbox__body">
        <span>{label}</span>
        {hint ? <em>{hint}</em> : null}
      </span>
    </label>
  );
}
