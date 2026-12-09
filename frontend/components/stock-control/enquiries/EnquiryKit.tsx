'use client';

/**
 * Shared building blocks for the Stock Control → Enquiries screens
 * (manual §3.3): page header with Back/Print, number formatters, filter
 * inputs and a stock-code picker.
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StockItemPicker } from '@/components/pos/StockItemPicker';
import { stockControlApi } from '@/lib/stockControlApi';

export const ENQUIRIES_HOME = '/dashboard/admin/stock-control/enquiries';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const money = (v: unknown) =>
  `R ${num(v).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const qty = (v: unknown) =>
  num(v).toLocaleString('en-ZA', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const pct = (v: unknown) => `${num(v).toFixed(1)}%`;
export const toNum = num;
export const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-ZA') : '-');

/** Share of a total, as a percentage (0 when the total is 0). */
export const shareOf = (part: unknown, whole: unknown) => (num(whole) ? (num(part) / num(whole)) * 100 : 0);

export function EnquiryHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-center gap-4">
        <Link href={ENQUIRIES_HOME} className="print:hidden">
          <Button variant="outline" size="sm">
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back
          </Button>
        </Link>
        <div>
          <h1 className="text-3xl font-bold">{title}</h1>
          {subtitle && <p className="text-gray-600 mt-1">{subtitle}</p>}
        </div>
      </div>
      <div className="flex items-center gap-2 print:hidden">
        {actions}
        <Button variant="outline" size="sm" onClick={() => window.print()}>
          <Printer className="w-4 h-4 mr-2" />
          Print
        </Button>
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      {children}
    </div>
  );
}

const inputCls = 'px-3 py-2 border rounded-lg bg-white';

export function DateRangeFields({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  return (
    <>
      <Field label="From">
        <input type="date" value={from} onChange={(e) => onChange(e.target.value, to)} className={inputCls} />
      </Field>
      <Field label="To">
        <input type="date" value={to} onChange={(e) => onChange(from, e.target.value)} className={inputCls} />
      </Field>
    </>
  );
}

export function YearField({ value, onChange }: { value: number; onChange: (y: number) => void }) {
  const current = new Date().getFullYear();
  return (
    <Field label="Year">
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} className={inputCls}>
        {Array.from({ length: 6 }, (_, i) => current - i).map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** Two-way segmented choice, e.g. Sales / Purchases or Cost / Selling. */
export function Toggle<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border overflow-hidden">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`px-3 py-2 text-sm ${value === o.value ? 'bg-blue-600 text-white' : 'bg-white hover:bg-gray-50'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function DepartmentSelect({
  value,
  onChange,
  allLabel = 'All departments',
}: {
  value: string;
  onChange: (v: string) => void;
  allLabel?: string;
}) {
  const { data = [] } = useQuery({
    queryKey: ['enquiry-departments'],
    queryFn: stockControlApi.enquiries.departments,
    staleTime: 10 * 60 * 1000,
  });
  return (
    <Field label="Department">
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        <option value="">{allLabel}</option>
        {data.map((d) => (
          <option key={d.id} value={d.id}>
            {d.number} - {d.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function SupplierSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data = [] } = useQuery({
    queryKey: ['enquiry-suppliers'],
    queryFn: stockControlApi.enquiries.suppliers,
    staleTime: 10 * 60 * 1000,
  });
  return (
    <Field label="Supplier">
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        <option value="">All suppliers</option>
        {data.map((s) => (
          <option key={s.id} value={s.id}>
            {s.supplier_number} - {s.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

/**
 * Salesman = the logged-in user who processed the sale. The value "me" means
 * the current user and is resolved by the backend; "" means all salesmen.
 */
export function SalesmanSelect({
  value,
  onChange,
  allLabel = 'All salesmen',
}: {
  value: string;
  onChange: (v: string) => void;
  allLabel?: string;
}) {
  const { data = [] } = useQuery({
    queryKey: ['enquiry-salesmen'],
    queryFn: stockControlApi.enquiries.salesmen,
    staleTime: 5 * 60 * 1000,
  });
  const me = data.find((s) => s.is_me);
  return (
    <Field label="Salesman">
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        <option value="me">Me{me ? ` (${me.name})` : ''}</option>
        <option value="">{allLabel}</option>
        {data
          .filter((s) => !s.is_me)
          .map((s) => (
            <option key={s.username} value={s.username}>
              {s.name}
              {s.name !== s.username ? ` (${s.username})` : ''}
            </option>
          ))}
      </select>
    </Field>
  );
}

/** Stock code search for enquiries; reuses the shared StockItemPicker typeahead. */
export function StockCodePicker({
  onSelect,
  label = 'Stock Code',
  placeholder = 'Search by stock code or description...',
}: {
  onSelect: (item: { stock_code: string; description: string }) => void;
  label?: string;
  placeholder?: string;
}) {
  return <StockItemPicker label={label} placeholder={placeholder} onSelect={onSelect} />;
}

/** Horizontal share bar used in percentage columns. */
export function ShareBar({ value, color = 'bg-blue-600' }: { value: number; color?: string }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="w-20 h-2 bg-gray-200 rounded-full overflow-hidden">
        <div className={`h-full ${color}`} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </div>
      <span className="text-sm w-14 text-right">{pct(value)}</span>
    </div>
  );
}

export const th = 'py-3 px-4 font-medium text-gray-600';
export const td = 'py-3 px-4';
