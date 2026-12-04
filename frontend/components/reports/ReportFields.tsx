'use client';

/** Labelled option fields shared by the report screens. */

const inputCls =
  'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-2';

interface FieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}

export function TextField({
  id,
  label,
  value,
  onChange,
  ...input
}: FieldProps & { type?: string; min?: string; max?: string; placeholder?: string; maxLength?: number }) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      <input id={id} className={inputCls} value={value} onChange={(e) => onChange(e.target.value)} {...input} />
    </div>
  );
}

export function SelectField({ id, label, value, onChange, options }: FieldProps & { options: [string, string][] }) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      <select id={id} className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

export const YES_NO: [string, string][] = [
  ['yes', 'Yes'],
  ['no', 'No'],
];
