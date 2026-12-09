'use client';

import { Fragment, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';

type Num = string | number;
type Mode = 'detailed' | 'totals';

interface TxnRow {
  date: string;
  time: string;
  number: string;
  dno: number;
  name: string;
  reference: string;
  excl: Num;
  vat: Num;
  total: Num;
}

interface Totals {
  excl: Num;
  vat: Num;
  total: Num;
}

interface Section {
  kind: string;
  label: string;
  count: number;
  totals: Totals;
  rows: TxnRow[];
}

interface ReportData {
  start_date: string;
  end_date: string;
  mode: Mode;
  sections: Section[];
  count: number;
}

const KINDS: [string, string][] = [
  ['invoices', 'Invoices'],
  ['credit_notes', 'Credit notes'],
  ['cash_sales', 'Cash sales'],
  ['cash_returns', 'Cash returns'],
  ['receipts', 'Receipts'],
  ['settle_discount', 'Settle discount'],
  ['interest', 'Interest charges'],
  ['debit_journals', 'Debit journals'],
  ['credit_journals', 'Credit journals'],
  ['laybye_sales', 'Laybye sales'],
  ['refunds', 'Refunds'],
];
const ALL = KINDS.map(([k]) => k);

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const fmtDate = (d?: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const th = 'px-3 py-2 font-semibold whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap';

export default function TransactionsReport() {
  const [startDate, setStartDate] = useState(() => `${todayIso().slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(todayIso);
  const [mode, setMode] = useState<Mode>('detailed');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(ALL));
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const allSelected = selected.size === ALL.length;
  const rangeError = startDate > endDate ? 'Start date must be on or before the end date.' : '';
  const blocked = !startDate || !endDate || !!rangeError || selected.size === 0;

  const toggle = (k: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const run = async () => {
    if (blocked) return setError(rangeError || 'Choose at least one transaction type.');
    setLoading(true);
    setError('');
    try {
      const p = new URLSearchParams({ start_date: startDate, end_date: endDate, mode });
      if (!allSelected) p.set('kinds', ALL.filter((k) => selected.has(k)).join(','));
      setData(unwrap<ReportData>(await apiRequest(`/api/v1/debtors/transactions-report/?${p}`)));
    } catch (err) {
      setError(apiErrorText(err, 'Failed to generate the transactions report'));
    } finally {
      setLoading(false);
    }
  };

  const detailed = data?.mode === 'detailed';
  const money = (t: Totals): CellValue[] => [fmtMoney(t.excl), fmtMoney(t.vat), fmtMoney(t.total)];

  const getReport = (): ReportDocument => {
    if (!data) throw new Error('No report');
    const typesLabel =
      data.sections.length === ALL.length ? 'All' : data.sections.map((s) => s.label).join(', ');
    const filters: [string, string][] = [
      ['Period', `${fmtDate(data.start_date)} to ${fmtDate(data.end_date)}`],
      ['Report type', detailed ? 'Detailed' : 'Totals'],
      ['Transactions', typesLabel],
    ];
    if (!detailed) {
      return {
        title: 'Debtors Transactions – Totals',
        fileName: 'debtors-transactions-totals',
        filters,
        columns: [
          { label: 'Transaction type' },
          { label: 'Count', align: 'right' },
          { label: 'Excl VAT', align: 'right' },
          { label: 'VAT', align: 'right' },
          { label: 'Total', align: 'right' },
        ],
        rows: data.sections.map((s) => [s.label, s.count, ...money(s.totals)]),
      };
    }
    const columns: ReportColumn[] = [
      { label: 'Date' },
      { label: 'Time' },
      { label: 'Trans No' },
      { label: 'Account' },
      { label: 'Name' },
      { label: 'Reference' },
      { label: 'Excl VAT', align: 'right' },
      { label: 'VAT', align: 'right' },
      { label: 'Total', align: 'right' },
    ];
    const rows: CellValue[][] = [];
    for (const s of data.sections) {
      if (!s.count) continue;
      rows.push([s.label, '', '', '', '', '', '', '', '']);
      for (const r of s.rows) {
        rows.push([fmtDate(r.date), r.time, r.number, r.dno, r.name, r.reference, ...money(r)]);
      }
      rows.push(['', '', '', '', `Total ${s.label} (${s.count})`, '', ...money(s.totals)]);
    }
    return {
      title: 'Debtors Transactions – Detailed',
      fileName: 'debtors-transactions-detailed',
      filters,
      summary: data.sections.filter((s) => s.count).map((s) => [s.label, fmtMoney(s.totals.total)]),
      columns,
      rows,
    };
  };

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label className={labelCls}>Start date</label>
          <input type="date" className={inputCls} value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>End date</label>
          <input type="date" className={inputCls} value={endDate} min={startDate} max={todayIso()} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>Report type</label>
          <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="detailed">Detailed (each transaction)</option>
            <option value="totals">Totals (per transaction type)</option>
          </select>
        </div>
      </div>
      {rangeError && <p className="text-sm text-red-600">{rangeError}</p>}

      <div className="border-t pt-4">
        <div className="flex items-center gap-4 mb-2">
          <label className="text-sm font-medium text-gray-700">Transactions</label>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(ALL))} />
            All
          </label>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {KINDS.map(([k, label]) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={selected.has(k)} onChange={() => toggle(k)} />
              {label}
            </label>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || blocked}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Generating…' : 'Generate Report'}
        </button>
        {data && (
          <>
            <p className="text-sm text-gray-600">{data.count} transaction(s)</p>
            <ReportActions className="ml-auto" getReport={getReport} disabled={data.count === 0} />
          </>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {data && (
        <div className="overflow-x-auto max-h-128 overflow-y-auto border rounded-lg">
          {data.count === 0 ? (
            <p className="px-3 py-8 text-center text-gray-500 text-sm">No transactions match these options</p>
          ) : detailed ? (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b sticky top-0">
                <tr>
                  {['Date', 'Time', 'Trans No', 'Account', 'Name', 'Reference'].map((h) => (
                    <th key={h} className={`${th} text-left`}>{h}</th>
                  ))}
                  {['Excl VAT', 'VAT', 'Total'].map((h) => (
                    <th key={h} className={`${th} text-right`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.sections
                  .filter((s) => s.count)
                  .map((s) => (
                    <Fragment key={s.kind}>
                      <tr className="bg-blue-50 border-b">
                        <td colSpan={9} className={`${td} font-semibold text-blue-900`}>{s.label}</td>
                      </tr>
                      {s.rows.map((r, i) => (
                        <tr key={`${s.kind}-${i}`} className="border-b hover:bg-gray-50">
                          <td className={td}>{fmtDate(r.date)}</td>
                          <td className={td}>{r.time}</td>
                          <td className={td}>{r.number}</td>
                          <td className={td}>{r.dno}</td>
                          <td className={td}>{r.name}</td>
                          <td className={td}>{r.reference}</td>
                          <td className={`${td} text-right`}>{fmtMoney(r.excl)}</td>
                          <td className={`${td} text-right`}>{fmtMoney(r.vat)}</td>
                          <td className={`${td} text-right`}>{fmtMoney(r.total)}</td>
                        </tr>
                      ))}
                      <tr className="bg-gray-50 border-b-2 font-semibold">
                        <td colSpan={6} className={td}>Total {s.label} ({s.count})</td>
                        <td className={`${td} text-right`}>{fmtMoney(s.totals.excl)}</td>
                        <td className={`${td} text-right`}>{fmtMoney(s.totals.vat)}</td>
                        <td className={`${td} text-right`}>{fmtMoney(s.totals.total)}</td>
                      </tr>
                    </Fragment>
                  ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b sticky top-0">
                <tr>
                  <th className={`${th} text-left`}>Transaction type</th>
                  {['Count', 'Excl VAT', 'VAT', 'Total'].map((h) => (
                    <th key={h} className={`${th} text-right`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.sections.map((s) => (
                  <tr key={s.kind} className="border-b hover:bg-gray-50">
                    <td className={td}>{s.label}</td>
                    <td className={`${td} text-right`}>{s.count}</td>
                    <td className={`${td} text-right`}>{fmtMoney(s.totals.excl)}</td>
                    <td className={`${td} text-right`}>{fmtMoney(s.totals.vat)}</td>
                    <td className={`${td} text-right`}>{fmtMoney(s.totals.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
