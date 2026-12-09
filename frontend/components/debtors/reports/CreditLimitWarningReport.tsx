'use client';

import { useState } from 'react';
import { apiRequest } from '@/lib/api';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';
import { SalesmanSelect, appendSalesmanParams, useSalesmen } from './SalesmanSelect';

type Basis = 'limit' | 'terms';
type Num = string | number;

interface WarningRow {
  dno: number;
  name: string;
  contact: string;
  telephone: string;
  balance: Num;
  credit_limit: Num;
  terms: number;
  last_payment_amount: Num;
  last_payment_date: string | null;
  blocked: boolean;
  over_by?: Num;
  overdue?: Num;
  oldest?: string;
}

interface WarningData {
  basis: Basis;
  rows: WarningRow[];
  count: number;
  totals: { balance: Num; over_by?: Num; overdue?: Num };
}

interface RanWith {
  reportDate: string;
  sort: 'alpha' | 'numeric';
  salesman: string;
}

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const fmtDate = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');
const lastPaid = (r: WarningRow) => (r.last_payment_date ? `${fmtMoney(r.last_payment_amount)} on ${fmtDate(r.last_payment_date)}` : 'None');

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const th = 'px-3 py-2 font-semibold whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap';

export default function CreditLimitWarningReport() {
  const salesmen = useSalesmen();
  const [reportDate, setReportDate] = useState(todayIso);
  const [sort, setSort] = useState<'alpha' | 'numeric'>('alpha');
  const [basis, setBasis] = useState<Basis>('limit');
  const [salesman, setSalesman] = useState('all');
  const [data, setData] = useState<WarningData | null>(null);
  const [ran, setRan] = useState<RanWith | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const p = new URLSearchParams({ basis, sort });
      appendSalesmanParams(p, salesman);
      setData(unwrap<WarningData>(await apiRequest(`/api/v1/debtors/credit-limit-warning/?${p}`)));
      setRan({ reportDate, sort, salesman });
    } catch (err) {
      setError(apiErrorText(err, 'Failed to generate the credit limit warning'));
    } finally {
      setLoading(false);
    }
  };

  const byLimit = data?.basis === 'limit';

  const columns: ReportColumn[] = [
    { label: 'Account' },
    { label: 'Name' },
    { label: 'Contact' },
    { label: 'Telephone' },
    ...(byLimit
      ? [
          { label: 'Credit Limit', align: 'right' as const },
          { label: 'Balance', align: 'right' as const },
          { label: 'Over Limit By', align: 'right' as const },
        ]
      : [
          { label: 'Terms (days)', align: 'right' as const },
          { label: 'Balance', align: 'right' as const },
          { label: 'Overdue', align: 'right' as const },
          { label: 'Oldest' },
        ]),
    { label: 'Last Payment' },
  ];

  const cells = (r: WarningRow): CellValue[] => [
    r.dno,
    r.name + (r.blocked ? ' (blocked)' : ''),
    r.contact,
    r.telephone,
    ...(byLimit
      ? [fmtMoney(r.credit_limit), fmtMoney(r.balance), fmtMoney(r.over_by)]
      : [r.terms, fmtMoney(r.balance), fmtMoney(r.overdue), r.oldest]),
    lastPaid(r),
  ];
  const totalCells = (): CellValue[] => {
    if (!data) return [];
    const blank = Array(columns.length).fill('') as CellValue[];
    blank[1] = `Total (${data.count} accounts)`;
    blank[5] = fmtMoney(data.totals.balance);
    blank[6] = fmtMoney(byLimit ? data.totals.over_by : data.totals.overdue);
    return blank;
  };

  const getReport = (): ReportDocument => ({
    title: `Credit Limit Warning – ${byLimit ? 'Over Credit Limit' : 'Over Terms'}`,
    fileName: `debtors-credit-warning-${data?.basis ?? basis}`,
    filters: [
      ['Date on report', fmtDate(ran?.reportDate)],
      ['Based on', byLimit ? 'Credit limit' : 'Terms'],
      ['Sequence', ran?.sort === 'numeric' ? 'Numeric' : 'Alphabetic'],
      ['Salesman', salesmen.label(ran?.salesman ?? 'all')],
    ],
    columns,
    rows: (data?.rows ?? []).map(cells),
    totals: totalCells(),
    note: byLimit
      ? 'Accounts whose balance is over their credit limit. Accounts without a credit limit are not listed.'
      : 'Overdue = balance in ageing periods older than the account’s payment terms.',
  });

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>Date for report</label>
          <input type="date" className={inputCls} value={reportDate} max={todayIso()} onChange={(e) => setReportDate(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>Sequence</label>
          <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="alpha">Alphabetic</option>
            <option value="numeric">Numeric</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Based on</label>
          <select className={inputCls} value={basis} onChange={(e) => setBasis(e.target.value as Basis)}>
            <option value="limit">Credit limit</option>
            <option value="terms">Terms</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Salesman</label>
          <SalesmanSelect className={inputCls} value={salesman} onChange={setSalesman} salesmen={salesmen} />
        </div>
      </div>
      <p className="text-xs text-gray-500">
        {basis === 'limit'
          ? 'Lists accounts whose balance is over their credit limit.'
          : 'Lists accounts with money older than their payment terms (e.g. 30-day terms: 60 days and older is overdue).'}{' '}
        Balances are as currently aged; the date is printed on the report.
      </p>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Generating…' : 'Generate Report'}
        </button>
        {data && (
          <>
            <p className="text-sm text-gray-600">{data.count} account(s)</p>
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
            <p className="px-3 py-8 text-center text-gray-500 text-sm">
              No accounts are {byLimit ? 'over their credit limit' : 'over their terms'}
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b sticky top-0">
                <tr>
                  {columns.map((c) => (
                    <th key={c.label} className={`${th} ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.dno} className="border-b hover:bg-gray-50">
                    {cells(r).map((c, i) => (
                      <td
                        key={i}
                        className={`${td} ${columns[i].align === 'right' ? 'text-right' : ''} ${i === 6 ? 'text-red-600 font-semibold' : ''}`}
                      >
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-gray-100 font-bold border-t-2">
                <tr>
                  {totalCells().map((c, i) => (
                    <td key={i} className={`${td} ${columns[i].align === 'right' ? 'text-right' : ''}`}>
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
