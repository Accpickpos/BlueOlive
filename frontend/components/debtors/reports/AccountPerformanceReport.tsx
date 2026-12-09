'use client';

import { useState } from 'react';
import { apiRequest } from '@/lib/api';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtPct, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';
import {
  SalesmanChecklist,
  SalesmanSelect,
  appendSalesmanParams,
  salesmanKeys,
  useSalesmen,
} from './SalesmanSelect';

type Kind = 'sales_gp' | 'ytd_sales';
type Num = string | number;

interface GpRow {
  dno: number;
  name: string;
  sales_mtd: Num;
  profit_mtd: Num;
  gp_pct_mtd: number;
  sales_ytd: Num;
  profit_ytd: Num;
  gp_pct_ytd: number;
}
interface GpData {
  rows: GpRow[];
  count: number;
  totals: Omit<GpRow, 'dno' | 'name'>;
}

interface YtdRow {
  dno: number;
  name: string;
  current: Num;
  total_past: Num;
  ave_past: Num;
  months: Num[];
}
interface YtdData {
  year: number;
  current_month: number;
  month_labels: string[];
  rows: YtdRow[];
  count: number;
  totals: { current: Num; total_past: Num; ave_past: Num; months: Num[] };
}

type Result = { kind: 'sales_gp'; data: GpData } | { kind: 'ytd_sales'; data: YtdData };

interface RanWith {
  reportDate: string;
  filters: [string, string][];
}

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const fmtDate = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const right = 'right' as const;

function buildTable(result: Result): { columns: ReportColumn[]; rows: CellValue[][]; totals: CellValue[] } {
  if (result.kind === 'sales_gp') {
    const { data } = result;
    const figures = (r: Omit<GpRow, 'dno' | 'name'>): CellValue[] => [
      fmtMoney(r.sales_mtd),
      fmtMoney(r.profit_mtd),
      fmtPct(r.gp_pct_mtd),
      fmtMoney(r.sales_ytd),
      fmtMoney(r.profit_ytd),
      fmtPct(r.gp_pct_ytd),
    ];
    return {
      columns: [
        { label: 'Acc #' },
        { label: 'Name' },
        { label: 'Sales MTD', align: right },
        { label: 'Profit MTD', align: right },
        { label: 'GP% MTD', align: right },
        { label: 'Sales YTD', align: right },
        { label: 'Profit YTD', align: right },
        { label: 'GP% YTD', align: right },
      ],
      rows: data.rows.map((r) => [r.dno, r.name, ...figures(r)]),
      totals: ['', `Total (${data.count} accounts)`, ...figures(data.totals)],
    };
  }
  const { data } = result;
  const figures = (r: Omit<YtdRow, 'dno' | 'name'>): CellValue[] => [
    fmtMoney(r.current),
    fmtMoney(r.total_past),
    fmtMoney(r.ave_past),
    ...r.months.map((m, i) => (i < data.current_month ? fmtMoney(m) : '')),
  ];
  return {
    columns: [
      { label: 'Acc' },
      { label: 'Name' },
      { label: 'Current', align: right },
      { label: 'Total Past', align: right },
      { label: 'Ave Past', align: right },
      ...data.month_labels.map((m) => ({ label: m, align: right })),
    ],
    rows: data.rows.map((r) => [r.dno, r.name, ...figures(r)]),
    totals: ['', `Total (${data.count} accounts)`, ...figures(data.totals)],
  };
}

export default function AccountPerformanceReport() {
  const salesmen = useSalesmen();
  const [kind, setKind] = useState<Kind>('sales_gp');
  const [reportDate, setReportDate] = useState(todayIso);
  // Sales & GP
  const [specificSalesmen, setSpecificSalesmen] = useState(false);
  const [keys, setKeys] = useState<Set<string>>(new Set());
  const [startAccount, setStartAccount] = useState('');
  const [stopAccount, setStopAccount] = useState('');
  const [skipZero, setSkipZero] = useState(false);
  // YTD sales
  const [ignoreInactive, setIgnoreInactive] = useState(true);
  const [salesman, setSalesman] = useState('all');

  const [result, setResult] = useState<Result | null>(null);
  const [ran, setRan] = useState<RanWith | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const allTicked = keys.size === salesmanKeys(salesmen).length;
  const needsSalesman = kind === 'sales_gp' && specificSalesmen && keys.size === 0;

  const run = async () => {
    if (needsSalesman) return setError('Select at least one salesman.');
    setLoading(true);
    setError('');
    try {
      const p = new URLSearchParams({ type: kind, report_date: reportDate });
      let filters: [string, string][];
      if (kind === 'sales_gp') {
        const picked = specificSalesmen && !allTicked;
        if (picked) p.set('salesmen', Array.from(keys).join(','));
        if (startAccount) p.set('start_account', startAccount);
        if (stopAccount) p.set('stop_account', stopAccount);
        p.set('skip_zero_mtd', String(skipZero));
        filters = [
          [
            'Salesmen',
            picked
              ? Array.from(keys)
                  .map((k) => (k === 'none' ? 'Unallocated' : salesmen.label(k)))
                  .join(', ')
              : 'All',
          ],
          ['Accounts', `${startAccount || 'First'} to ${stopAccount || 'Last'}`],
          ['Skip zero MTD values', skipZero ? 'Yes' : 'No'],
        ];
      } else {
        p.set('ignore_inactive', String(ignoreInactive));
        appendSalesmanParams(p, salesman);
        filters = [
          ['Ignore inactive', ignoreInactive ? 'Yes' : 'No'],
          ['Salesman', salesmen.label(salesman)],
        ];
      }
      const res = await apiRequest(`/api/v1/debtors/account-performance/?${p}`);
      setResult(kind === 'sales_gp' ? { kind, data: unwrap<GpData>(res) } : { kind, data: unwrap<YtdData>(res) });
      setRan({ reportDate, filters });
    } catch (err) {
      setResult(null);
      setError(apiErrorText(err, 'Failed to generate the account performance report'));
    } finally {
      setLoading(false);
    }
  };

  const table = result ? buildTable(result) : null;
  const count = result?.data.count ?? 0;

  const getReport = (): ReportDocument => ({
    title: `Account Performance – ${result?.kind === 'ytd_sales' ? `Sales per Account ${result.data.year}` : 'Sales & GP (MTD / YTD)'}`,
    fileName: `debtors-account-performance-${result?.kind ?? kind}`,
    filters: [['Date on report', fmtDate(ran?.reportDate)], ...(ran?.filters ?? [])],
    columns: table?.columns ?? [],
    rows: table?.rows ?? [],
    totals: table?.totals,
    note:
      result?.kind === 'ytd_sales'
        ? 'Current = the report month. Total / Ave Past = the months of the year before it. Values excl. VAT.'
        : 'Account sales excl. VAT. MTD = 1st of the month to the report date; YTD = 1 January to the report date.',
  });

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['sales_gp', 'Sales & GP (MTD / YTD)'],
            ['ytd_sales', 'Year-to-date sales per account'],
          ] as [Kind, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => {
              setKind(k);
              setResult(null);
              setError('');
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium ${
              kind === k ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>Date on report</label>
          <input type="date" className={inputCls} value={reportDate} max={todayIso()} onChange={(e) => setReportDate(e.target.value)} />
        </div>
        {kind === 'sales_gp' ? (
          <>
            <div>
              <label className={labelCls}>Start account</label>
              <input
                className={inputCls}
                inputMode="numeric"
                value={startAccount}
                placeholder="First account"
                onChange={(e) => setStartAccount(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <div>
              <label className={labelCls}>Stop account</label>
              <input
                className={inputCls}
                inputMode="numeric"
                value={stopAccount}
                placeholder="Last account"
                onChange={(e) => setStopAccount(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <div>
              <label className={labelCls}>Skip zero MTD values</label>
              <select className={inputCls} value={skipZero ? 'yes' : 'no'} onChange={(e) => setSkipZero(e.target.value === 'yes')}>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Salesmen</label>
              <select
                className={inputCls}
                value={specificSalesmen ? 'select' : 'all'}
                onChange={(e) => setSpecificSalesmen(e.target.value === 'select')}
              >
                <option value="all">All</option>
                <option value="select">Select a few</option>
              </select>
            </div>
          </>
        ) : (
          <>
            <div>
              <label className={labelCls}>Ignore inactive</label>
              <select
                className={inputCls}
                value={ignoreInactive ? 'yes' : 'no'}
                onChange={(e) => setIgnoreInactive(e.target.value === 'yes')}
              >
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Salesman</label>
              <SalesmanSelect className={inputCls} value={salesman} onChange={setSalesman} salesmen={salesmen} />
            </div>
          </>
        )}
      </div>

      {kind === 'sales_gp' && specificSalesmen && (
        <SalesmanChecklist salesmen={salesmen} value={keys} onChange={setKeys} />
      )}
      <p className="text-xs text-gray-500">
        {kind === 'sales_gp'
          ? 'Sales and profit on account (excl. VAT) for the month and the year up to the report date, by account number.'
          : 'Sales on account (excl. VAT) for each month of the year. Current is the report month; Total and Ave Past cover the months before it.'}
      </p>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || needsSalesman}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Generating…' : 'Generate Report'}
        </button>
        {result && (
          <>
            <p className="text-sm text-gray-600">{count} account(s)</p>
            <ReportActions className="ml-auto" getReport={getReport} disabled={count === 0} />
          </>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {result && table && (
        <div className="overflow-x-auto max-h-128 overflow-y-auto border rounded-lg">
          {count === 0 ? (
            <p className="px-3 py-8 text-center text-gray-500 text-sm">No accounts match these options</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b sticky top-0">
                <tr>
                  {table.columns.map((c) => (
                    <th
                      key={c.label}
                      className={`px-3 py-2 font-semibold whitespace-nowrap ${c.align === 'right' ? 'text-right' : 'text-left'}`}
                    >
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((cells, r) => (
                  <tr key={r} className="border-b hover:bg-gray-50">
                    {cells.map((c, i) => (
                      <td key={i} className={`px-3 py-2 whitespace-nowrap ${table.columns[i].align === 'right' ? 'text-right' : ''}`}>
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-gray-100 font-bold border-t-2">
                <tr>
                  {table.totals.map((c, i) => (
                    <td key={i} className={`px-3 py-2 whitespace-nowrap ${table.columns[i].align === 'right' ? 'text-right' : ''}`}>
                      {c}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
