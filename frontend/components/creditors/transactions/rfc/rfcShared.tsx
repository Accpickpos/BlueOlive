'use client';

/** Small pieces shared by the RFC Controls screens. */

import type { CreditorAccount } from '@/lib/types/creditors';
import type { MaybeAxiosError } from '@/lib/types/errors';

export const num = (v: number | string | null | undefined) => Number(v) || 0;

export function errorText(err: MaybeAxiosError) {
  const data = err?.response?.data;
  if (!data) return err?.message || 'An error occurred';
  return typeof data === 'string' ? data : JSON.stringify(data);
}

export function SupplierBar({ supplier, onChange }: { supplier: CreditorAccount; onChange: () => void }) {
  return (
    <div className="flex items-center justify-between p-3 bg-blue-50 border border-blue-200 rounded-lg">
      <p className="font-semibold">
        <span className="font-mono">{supplier.supplier_number}</span> - {supplier.name}
      </p>
      <button type="button" onClick={onChange} className="text-sm text-blue-600 hover:text-blue-800">
        Change
      </button>
    </div>
  );
}

export function SuccessBar({
  message,
  againLabel,
  onAgain,
  onChangeSupplier,
  onDone,
}: {
  message: string;
  againLabel: string;
  onAgain: () => void;
  onChangeSupplier: () => void;
  onDone: () => void;
}) {
  return (
    <div className="p-4 bg-green-50 border border-green-200 rounded flex flex-wrap items-center justify-between gap-3">
      <p className="text-green-800">{message}</p>
      <div className="flex gap-2">
        <button type="button" onClick={onAgain} className="px-3 py-1 text-sm bg-green-600 text-white rounded hover:bg-green-700">
          {againLabel}
        </button>
        <button
          type="button"
          onClick={onChangeSupplier}
          className="px-3 py-1 text-sm border border-green-600 text-green-700 rounded hover:bg-green-100"
        >
          Change supplier
        </button>
        <button type="button" onClick={onDone} className="px-3 py-1 text-sm border border-gray-300 text-gray-700 rounded hover:bg-gray-50">
          Done
        </button>
      </div>
    </div>
  );
}

const STATUS_STYLES: Record<string, string> = {
  PE: 'bg-amber-100 text-amber-800',
  CR: 'bg-green-100 text-green-800',
  RE: 'bg-blue-100 text-blue-800',
  CA: 'bg-gray-200 text-gray-700',
};

export function StatusBadge({ status, label }: { status: string; label: string }) {
  return <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_STYLES[status] || 'bg-gray-100'}`}>{label}</span>;
}
