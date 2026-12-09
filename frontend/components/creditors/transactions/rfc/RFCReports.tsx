'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, Loader, Printer } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import { settingsApi, type Department } from '@/lib/settingsApi';
import type { CreditorAccount, RFCLineRow, RFCStatusReport, RFCValueReport } from '@/lib/types/creditors';
import type { StockItem } from '@/lib/types/stockControl';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, { money, useSupplierLedger } from '../SupplierAccountStep';
import StockItemSearch from '../StockItemSearch';
import { StatusBadge, SupplierBar, errorText, num } from './rfcShared';

function ErrorBox({ message }: { message: string }) {
  return (
    <div className="p-4 bg-red-50 border border-red-200 rounded flex items-start gap-3">
      <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
      <p className="text-red-800 break-all">{message}</p>
    </div>
  );
}

function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 print:hidden"
    >
      <Printer className="w-4 h-4" /> Print
    </button>
  );
}

// ============================================================================
// View RFC status — by stock item or per supplier
// ============================================================================

function StatusTable({ rows, showSupplier, showItem }: { rows: RFCLineRow[]; showSupplier: boolean; showItem: boolean }) {
  if (rows.length === 0) {
    return <p className="text-sm text-gray-500 border rounded-lg p-4 text-center">No RFC records found.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-gray-50 text-left text-gray-700">
            <th className="px-2 py-2 font-medium">RFC</th>
            <th className="px-2 py-2 font-medium">Sent</th>
            {showSupplier && <th className="px-2 py-2 font-medium">Supplier</th>}
            {showItem && <th className="px-2 py-2 font-medium">Item</th>}
            <th className="px-2 py-2 font-medium">Comment</th>
            <th className="px-2 py-2 font-medium text-right">Sent Qty</th>
            <th className="px-2 py-2 font-medium text-right">Credited</th>
            <th className="px-2 py-2 font-medium text-right">Replaced</th>
            <th className="px-2 py-2 font-medium text-right">Outstanding</th>
            <th className="px-2 py-2 font-medium text-right">Value O/S</th>
            <th className="px-2 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.rfc_line} className="border-b">
              <td className="px-2 py-2 font-mono">{r.rfc_number}</td>
              <td className="px-2 py-2">{r.date_sent || '-'}</td>
              {showSupplier && (
                <td className="px-2 py-2">
                  <span className="font-mono">{r.supplier_number}</span> {r.supplier_name}
                </td>
              )}
              {showItem && (
                <td className="px-2 py-2">
                  <span className="font-mono">{r.stock_code}</span>
                  <span className="block text-xs text-gray-600">{r.description}</span>
                </td>
              )}
              <td className="px-2 py-2 text-gray-600">{r.reason}</td>
              <td className="px-2 py-2 text-right">{num(r.quantity_returned)}</td>
              <td className="px-2 py-2 text-right">{num(r.quantity_credited)}</td>
              <td className="px-2 py-2 text-right">{num(r.quantity_replaced)}</td>
              <td className="px-2 py-2 text-right font-medium">{num(r.quantity_outstanding)}</td>
              <td className="px-2 py-2 text-right">{money(r.value_outstanding)}</td>
              <td className="px-2 py-2">
                <StatusBadge status={r.status} label={r.status_display} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RFCStatusView({ onDone }: { onDone: () => void }) {
  const [by, setBy] = useState<'item' | 'supplier'>('item');
  const { suppliers, loading: suppliersLoading } = useSupplierLedger();
  const [item, setItem] = useState<StockItem | null>(null);
  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [report, setReport] = useState<RFCStatusReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async (params: { stock_code?: string; creditor?: number }) => {
    setLoading(true);
    setError('');
    try {
      setReport(await creditorsApi.rfc.statusReport(params));
    } catch (err) {
      setError(errorText(err as MaybeAxiosError));
    } finally {
      setLoading(false);
    }
  };

  const switchMode = (m: 'item' | 'supplier') => {
    setBy(m);
    setReport(null);
    setItem(null);
    setSupplier(null);
    setConfirmed(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <span className="text-sm font-medium text-gray-700">View RFC status</span>
        <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
          {(
            [
              ['item', 'By Stock Item'],
              ['supplier', 'Per Supplier'],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => switchMode(v)}
              className={`px-4 py-2 text-sm font-medium ${by === v ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && <ErrorBox message={error} />}

      {by === 'item' && (
        <>
          {!item ? (
            <StockItemSearch
              title="Select Stock Code"
              onSelect={i => {
                setItem(i);
                run({ stock_code: i.stock_code });
              }}
            />
          ) : (
            <div className="flex items-center justify-between p-3 bg-blue-50 border border-blue-200 rounded-lg">
              <p className="font-semibold">
                <span className="font-mono">{item.stock_code}</span> - {item.description}
              </p>
              <div className="flex gap-3 items-center">
                <PrintButton />
                <button
                  type="button"
                  onClick={() => {
                    setItem(null);
                    setReport(null);
                  }}
                  className="text-sm text-blue-600 hover:text-blue-800 print:hidden"
                >
                  Change
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {by === 'supplier' && (
        <>
          {!confirmed || !supplier ? (
            <SupplierAccountStep
              key={supplier?.id ?? 'none'}
              suppliers={suppliers}
              loading={suppliersLoading}
              initialSupplierId={supplier?.id}
              onConfirm={s => {
                setSupplier(s);
                setConfirmed(true);
                run({ creditor: s.id });
              }}
              onCancel={onDone}
            />
          ) : (
            <div className="flex items-center gap-3">
              <div className="flex-1">
                <SupplierBar supplier={supplier} onChange={() => setConfirmed(false)} />
              </div>
              <PrintButton />
            </div>
          )}
        </>
      )}

      {loading && (
        <div className="flex justify-center p-6 text-gray-500">
          <Loader className="w-5 h-5 animate-spin" />
        </div>
      )}
      {report && !loading && (
        <div className="space-y-3">
          <StatusTable rows={report.rows} showSupplier={by === 'item'} showItem={by === 'supplier'} />
          <div className="flex justify-end gap-8 text-sm font-medium">
            <span>Outstanding qty: {num(report.totals.quantity_outstanding)}</span>
            <span>Value outstanding: {money(report.totals.value_outstanding)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Value of stock on RFC — current or a month, all / one department
// ============================================================================

export function RFCValueView() {
  const [periodType, setPeriodType] = useState<'current' | 'month'>('current');
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [departments, setDepartments] = useState<Department[]>([]);
  const [department, setDepartment] = useState<number | ''>('');
  const [report, setReport] = useState<RFCValueReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    settingsApi.departments
      .list({ page_size: 100 })
      .then(d => setDepartments(d?.results || []))
      .catch(err => console.error('Failed to load departments:', err));
  }, []);

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      setReport(
        await creditorsApi.rfc.valueReport({
          period: periodType === 'current' ? 'current' : month,
          department: department === '' ? undefined : department,
        })
      );
    } catch (err) {
      setError(errorText(err as MaybeAxiosError));
    } finally {
      setLoading(false);
    }
  };

  const isMonth = report && report.period !== 'current';

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end print:hidden">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Period</label>
          <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
            {(
              [
                ['current', 'Current'],
                ['month', 'Month'],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => setPeriodType(v)}
                className={`px-4 py-2 text-sm font-medium ${periodType === v ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {periodType === 'month' && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Which Month</label>
            <input
              type="month"
              value={month}
              onChange={e => setMonth(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            />
          </div>
        )}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Department</label>
          <select
            value={department}
            onChange={e => setDepartment(e.target.value ? Number(e.target.value) : '')}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          >
            <option value="">All departments</option>
            {departments.map(d => (
              <option key={d.id} value={d.id}>
                {(d.number as number | undefined) ?? d.code} - {d.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={run}
            disabled={loading}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400"
          >
            {loading ? 'Loading...' : 'Get Report'}
          </button>
          {report && <PrintButton />}
        </div>
      </div>

      <p className="text-xs text-gray-500 print:hidden">
        Current = stock with suppliers right now (not yet credited or replaced). Month = stock sent for credit during that
        month, with what is still outstanding from it.
      </p>

      {error && <ErrorBox message={error} />}

      {report && !loading && (
        <div className="space-y-4">
          <h3 className="font-semibold">
            Stock Returned for Credit - {report.period === 'current' ? 'Currently Outstanding' : `Sent in ${report.period}`}
          </h3>
          {report.departments.length === 0 ? (
            <p className="text-sm text-gray-500 border rounded-lg p-4 text-center">No stock on RFC for this selection.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 text-left text-gray-700">
                    <th className="px-2 py-2 font-medium">Item</th>
                    <th className="px-2 py-2 font-medium">Supplier</th>
                    <th className="px-2 py-2 font-medium">RFC / Sent</th>
                    {isMonth && <th className="px-2 py-2 font-medium text-right">Sent Qty</th>}
                    {isMonth && <th className="px-2 py-2 font-medium text-right">Sent Value</th>}
                    <th className="px-2 py-2 font-medium text-right">O/S Qty</th>
                    <th className="px-2 py-2 font-medium text-right">O/S Value</th>
                    {isMonth && <th className="px-2 py-2 font-medium">Status</th>}
                  </tr>
                </thead>
                <tbody>
                  {report.departments.map(g => (
                    <DepartmentRows key={String(g.department)} group={g} isMonth={!!isMonth} />
                  ))}
                  <tr className="bg-gray-800 text-white font-bold">
                    <td className="px-2 py-2" colSpan={3}>
                      Grand Total
                    </td>
                    {isMonth && <td className="px-2 py-2 text-right">{num(report.totals.quantity_returned)}</td>}
                    {isMonth && <td className="px-2 py-2 text-right">{money(report.totals.value_returned)}</td>}
                    <td className="px-2 py-2 text-right">{num(report.totals.quantity_outstanding)}</td>
                    <td className="px-2 py-2 text-right">{money(report.totals.value_outstanding)}</td>
                    {isMonth && <td />}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DepartmentRows({ group, isMonth }: { group: RFCValueReport['departments'][number]; isMonth: boolean }) {
  return (
    <>
      <tr className="bg-blue-50">
        <td className="px-2 py-1.5 font-semibold" colSpan={isMonth ? 8 : 5}>
          {group.department_name}
        </td>
      </tr>
      {group.rows.map(r => (
        <tr key={r.rfc_line} className="border-b">
          <td className="px-2 py-1.5">
            <span className="font-mono">{r.stock_code}</span> {r.description}
          </td>
          <td className="px-2 py-1.5">{r.supplier_name}</td>
          <td className="px-2 py-1.5 text-gray-600">
            {r.rfc_number} <span className="text-xs">{r.date_sent || ''}</span>
          </td>
          {isMonth && <td className="px-2 py-1.5 text-right">{num(r.quantity_returned)}</td>}
          {isMonth && <td className="px-2 py-1.5 text-right">{money(r.value_returned)}</td>}
          <td className="px-2 py-1.5 text-right">{num(r.quantity_outstanding)}</td>
          <td className="px-2 py-1.5 text-right">{money(r.value_outstanding)}</td>
          {isMonth && (
            <td className="px-2 py-1.5">
              <StatusBadge status={r.status} label={r.status_display} />
            </td>
          )}
        </tr>
      ))}
      <tr className="border-b-2 font-medium">
        <td className="px-2 py-1.5 text-right" colSpan={3}>
          {group.department_name} total
        </td>
        {isMonth && <td className="px-2 py-1.5 text-right">{num(group.quantity_returned)}</td>}
        {isMonth && <td className="px-2 py-1.5 text-right">{money(group.value_returned)}</td>}
        <td className="px-2 py-1.5 text-right">{num(group.quantity_outstanding)}</td>
        <td className="px-2 py-1.5 text-right">{money(group.value_outstanding)}</td>
        {isMonth && <td />}
      </tr>
    </>
  );
}
