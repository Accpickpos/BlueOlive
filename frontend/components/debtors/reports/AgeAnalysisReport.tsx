'use client';

import { Fragment, useState } from 'react';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { apiRequest } from '@/lib/api';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';
import { SalesmanSelect, appendSalesmanParams, useSalesmen } from './SalesmanSelect';
import { toLocalISODate } from '@/lib/localDate';

type Amount = string | number;
type SortChoice = 'alpha' | 'numeric';

const AMOUNT_KEYS = ['total_due', 'week1', 'week2', 'week3', 'week4', 'older'] as const;
type AmountKey = (typeof AMOUNT_KEYS)[number];

interface WeeklyRow extends Record<AmountKey, Amount> {
  dno: number;
  name: string;
  contact: string;
  telephone: string;
  credit_limit: Amount;
  last_payment_amount: Amount;
  last_payment_date: string | null;
}

interface WeeklyData {
  as_of: string;
  weeks: { label: string; start: string; end: string }[];
  rows: WeeklyRow[];
  totals: Record<AmountKey, Amount>;
  count: number;
}

interface RanWith {
  asOf: string;
  salesman: string;
  sort: SortChoice;
  includeNoTransactions: boolean;
}

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const errorText = apiErrorText;
const today = () => toLocalISODate();
const fmtDate = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-2';
const thCls = 'px-3 py-2 font-semibold whitespace-nowrap';
const tdCls = 'px-3 py-2 whitespace-nowrap';

function Step({ n, label, children }: { n: number; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className={labelCls}>
        <span className="inline-flex items-center justify-center w-5 h-5 mr-2 rounded-full bg-blue-600 text-white text-xs">
          {n}
        </span>
        {label}
      </label>
      {children}
    </div>
  );
}

function YesNo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <select className={inputCls} value={value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === 'yes')}>
      <option value="yes">Yes</option>
      <option value="no">No</option>
    </select>
  );
}

function Money({ v, bold = false }: { v: Amount; bold?: boolean }) {
  const n = Number(v) || 0;
  return <span className={`${n < 0 ? 'text-red-600' : ''} ${bold ? 'font-bold' : ''}`}>{fmtMoney(n)}</span>;
}

/** Second line printed under an account when "double line" is on. */
const secondLine = (r: WeeklyRow) =>
  [
    r.contact && `Contact: ${r.contact}`,
    r.telephone && `Tel: ${r.telephone}`,
    `Credit limit: ${fmtMoney(r.credit_limit)}`,
    r.last_payment_date
      ? `Last paid: ${fmtMoney(r.last_payment_amount)} on ${fmtDate(r.last_payment_date)}`
      : 'Last paid: none',
  ]
    .filter(Boolean)
    .join('   ');

export default function AgeAnalysisReport() {
  const salesmen = useSalesmen();
  const [asOf, setAsOf] = useState(today);
  const [salesman, setSalesman] = useState('all');
  const [sort, setSort] = useState<SortChoice>('alpha');
  const [includeNoTransactions, setIncludeNoTransactions] = useState(true);
  const [doubleLine, setDoubleLine] = useState(false);
  const [data, setData] = useState<WeeklyData | null>(null);
  const [ranWith, setRanWith] = useState<RanWith | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    if (!asOf) {
      setError('Enter the report date.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        as_of: asOf,
        sort,
        include_no_transactions: includeNoTransactions ? 'yes' : 'no',
      });
      appendSalesmanParams(params, salesman);
      setData(unwrap<WeeklyData>(await apiRequest(`/api/v1/debtors/summary/weekly/?${params}`)));
      setRanWith({ asOf, salesman, sort, includeNoTransactions });
    } catch (err) {
      setError(errorText(err, 'Failed to load the age analysis'));
    } finally {
      setLoading(false);
    }
  };

  // The double-line choice only changes the layout, so it applies straight away.
  const twoLines = doubleLine;

  const weekLabel = (i: number) => {
    const w = data?.weeks[i];
    return w ? `${w.label} (${fmtDate(w.start)}–${fmtDate(w.end)})` : `Week ${i + 1}`;
  };
  const amountLabels = ['Total Due', weekLabel(0), weekLabel(1), weekLabel(2), weekLabel(3), 'Older'];
  const cols = 2 + AMOUNT_KEYS.length;

  const getReport = (): ReportDocument => {
    const rows: CellValue[][] = [];
    for (const r of data?.rows ?? []) {
      rows.push([r.dno, r.name, ...AMOUNT_KEYS.map((k) => fmtMoney(r[k]))]);
      if (twoLines) rows.push(['', secondLine(r), ...AMOUNT_KEYS.map(() => '')]);
    }
    const columns: ReportColumn[] = [
      { label: 'Account' },
      { label: 'Name' },
      ...amountLabels.map((label) => ({ label, align: 'right' as const })),
    ];
    return {
      title: 'Debtors – Weekly Age Analysis',
      fileName: 'debtors-weekly-age-analysis',
      filters: [
        ['Report date', fmtDate(ranWith?.asOf)],
        ['Salesman', salesmen.label(ranWith?.salesman ?? 'all')],
        ['Order', ranWith?.sort === 'numeric' ? 'Numeric' : 'Alphabetic'],
        ['Print accounts with no current transactions', ranWith?.includeNoTransactions ? 'Yes' : 'No'],
        ['Double line per account', twoLines ? 'Yes' : 'No'],
      ],
      summary: [
        ['Accounts', String(data?.count ?? 0)],
        ['Total due', fmtMoney(data?.totals.total_due)],
      ],
      columns,
      rows,
      totals: data ? ['', 'Total', ...AMOUNT_KEYS.map((k) => fmtMoney(data.totals[k]))] : undefined,
      note: 'Week 1 is the 7 days ending on the report date. Balances fill the most recent weeks first.',
    };
  };

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <Step n={1} label="Report date">
          <input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        </Step>
        <Step n={2} label="Salesman">
          <SalesmanSelect className={inputCls} value={salesman} onChange={setSalesman} salesmen={salesmen} />
        </Step>
        <Step n={3} label="Print order">
          <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as SortChoice)}>
            <option value="alpha">Alphabetic</option>
            <option value="numeric">Numeric</option>
          </select>
        </Step>
        <Step n={4} label="Print if no current transactions">
          <YesNo value={includeNoTransactions} onChange={setIncludeNoTransactions} />
        </Step>
        <Step n={5} label="Double line per account">
          <YesNo value={doubleLine} onChange={setDoubleLine} />
        </Step>
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || !asOf}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Loading…' : 'Generate Report'}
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
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b sticky top-0">
              <tr>
                <th className={`${thCls} text-left`}>Account</th>
                <th className={`${thCls} text-left`}>Name</th>
                {amountLabels.map((label) => (
                  <th key={label} className={`${thCls} text-right`}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.count === 0 ? (
                <tr>
                  <td colSpan={cols} className="px-3 py-8 text-center text-gray-500">
                    No accounts match these options
                  </td>
                </tr>
              ) : (
                data.rows.map((r) => (
                  <Fragment key={r.dno}>
                    <tr className={`hover:bg-gray-50 ${twoLines ? '' : 'border-b'}`}>
                      <td className={tdCls}>{r.dno}</td>
                      <td className={tdCls}>{r.name}</td>
                      {AMOUNT_KEYS.map((k) => (
                        <td key={k} className={`${tdCls} text-right`}>
                          <Money v={r[k]} bold={k === 'total_due'} />
                        </td>
                      ))}
                    </tr>
                    {twoLines && (
                      <tr className="border-b">
                        <td />
                        <td colSpan={cols - 1} className="px-3 pb-2 text-xs text-gray-600">
                          {secondLine(r)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))
              )}
            </tbody>
            {data.count > 0 && (
              <tfoot className="bg-gray-100 font-bold border-t-2">
                <tr>
                  <td className={tdCls} colSpan={2}>
                    Total
                  </td>
                  {AMOUNT_KEYS.map((k) => (
                    <td key={k} className={`${tdCls} text-right`}>
                      <Money v={data.totals[k]} />
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
