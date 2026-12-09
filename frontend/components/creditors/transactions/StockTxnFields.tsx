'use client';

/** Small field components shared by the creditor stock transaction forms (Receiving / Returns). */

import type { TaxCode } from '@/lib/settingsApi';
import { money } from './SupplierAccountStep';

export function InclExclToggle({ value, onChange }: { value: 'INC' | 'EXC'; onChange: (v: 'INC' | 'EXC') => void }) {
  return (
    <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
      {(
        [
          ['INC', 'Inclusive of VAT'],
          ['EXC', 'Exclusive of VAT'],
        ] as const
      ).map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={`px-4 py-2 text-sm font-medium ${
            value === v ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function NumberCell({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <input
      type="number"
      value={value || ''}
      onChange={e => onChange(parseFloat(e.target.value) || 0)}
      step="0.01"
      className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
    />
  );
}

export function TaxSelect({
  taxCodes,
  value,
  onChange,
}: {
  taxCodes: TaxCode[];
  value: number | '';
  onChange: (v: number | '') => void;
}) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value ? parseInt(e.target.value, 10) : '')}
      className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
    >
      <option value="">Select</option>
      {taxCodes.map(t => {
        // API sends `description`; older typings call it `name`.
        const label = (t.description as string | undefined) || t.name || '';
        return (
          <option key={t.id} value={t.id}>
            {t.code}
            {label ? ` - ${label}` : ''} ({Number(t.rate)}%)
          </option>
        );
      })}
    </select>
  );
}

export function Totals({ rows, total }: { rows: [string, number][]; total: [string, number] }) {
  return (
    <div className="text-sm space-y-1">
      {rows.map(([label, v]) => (
        <div key={label} className="flex justify-between">
          <span>{label}</span>
          <span>{money(v)}</span>
        </div>
      ))}
      <div className="flex justify-between font-bold text-base border-t pt-1">
        <span>{total[0]}</span>
        <span>{money(total[1])}</span>
      </div>
    </div>
  );
}
