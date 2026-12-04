'use client';

import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ReportActions } from '@/components/reports/ReportActions';
import { apiRequest } from '@/lib/api';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { fmtMoney, type ReportColumn, type ReportDocument } from '@/lib/reportExport';

type Amount = string | number;
type ReportChoice = 'balances' | 'transactions';
type SortChoice = 'alpha' | 'numeric';

const BUCKETS = [
  ['current', 'Current'],
  ['30_days', '30 Days'],
  ['60_days', '60 Days'],
  ['90_days', '90 Days'],
  ['120_days', '120 Days'],
  ['150_days', '150 Days'],
  ['180_days', '180+ Days'],
  ['total', 'Total'],
] as const;
type Balances = Record<(typeof BUCKETS)[number][0], Amount>;

interface Transaction {
  date: string | null;
  due_date: string | null;
  type_label: string;
  transaction_number: string;
  reference: string;
  amount: Amount;
}

interface Account {
  id: number;
  account_number: string;
  name: string;
  balances: Balances;
  last_paid_amount?: Amount;
  last_paid_date?: string | null;
  terms_days?: number;
  our_account_number?: string;
  banking_details?: { bank_name: string; branch_code: string; account_number: string };
  transactions?: Transaction[];
}

interface ReportData {
  report: ReportChoice;
  report_date: string;
  balances_as_at: string;
  sort: SortChoice;
  include_zero: boolean;
  include_last_paid: boolean;
  include_banking: boolean;
  start_account: string;
  stop_account: string;
  count: number;
  accounts: Account[];
  totals: Balances;
}

interface TableRow {
  key: string;
  kind: 'account' | 'transaction';
  cells: string[];
}

const REPORT_LABELS: Record<ReportChoice, string> = {
  balances: 'Account balances only',
  transactions: 'Include transactions',
};
const SORT_LABELS: Record<SortChoice, string> = { alpha: 'Alphabetic', numeric: 'Numeric' };

const inputCls =
  'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-2';
const cellCls = 'px-3 py-2 whitespace-nowrap';

const yesNo = (v: boolean) => (v ? 'Yes' : 'No');
const fmtDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '';
/** Local calendar date as YYYY-MM-DD. */
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const alignCls = (c: ReportColumn) => (c.align === 'right' ? 'text-right' : 'text-left');

/** Columns follow the options the report was generated with, not the current selections. */
function buildTable(data: ReportData) {
  const withTransactions = data.report === 'transactions';
  const columns: ReportColumn[] = [
    { label: 'Account' },
    { label: withTransactions ? 'Name / Transaction' : 'Name' },
    ...(withTransactions ? [{ label: 'Date' }, { label: 'Due' }] : []),
    ...BUCKETS.map(([, label]) => ({ label, align: 'right' as const })),
    ...(data.include_last_paid ? [{ label: 'Last Paid' }, { label: 'Terms' }] : []),
    ...(data.include_banking ? [{ label: 'Our Account' }, { label: 'Supplier Banking' }] : []),
  ];

  const rows = data.accounts.flatMap((a): TableRow[] => {
    const bank = a.banking_details;
    const bankText = [
      bank?.bank_name,
      bank?.branch_code && `Branch ${bank.branch_code}`,
      bank?.account_number && `Acc ${bank.account_number}`,
    ]
      .filter(Boolean)
      .join(', ');
    const lastPaid = a.last_paid_date
      ? `${fmtMoney(a.last_paid_amount)} on ${fmtDate(a.last_paid_date)}`
      : '';
    return [
      {
        key: `${a.id}`,
        kind: 'account',
        cells: [
          a.account_number,
          a.name,
          ...(withTransactions ? ['', ''] : []),
          ...BUCKETS.map(([key]) => fmtMoney(a.balances[key])),
          ...(data.include_last_paid ? [lastPaid, a.terms_days ? `${a.terms_days} days` : 'COD'] : []),
          ...(data.include_banking ? [a.our_account_number ?? '', bankText] : []),
        ],
      },
      ...(a.transactions ?? []).map((t, i) => ({
        key: `${a.id}-${i}`,
        kind: 'transaction' as const,
        cells: [
          '',
          [t.type_label, t.transaction_number, t.reference && `(${t.reference})`].filter(Boolean).join(' '),
          fmtDate(t.date),
          fmtDate(t.due_date),
          // The amount goes under Total; the account line carries the ageing.
          ...BUCKETS.map(([key]) => (key === 'total' ? fmtMoney(t.amount) : '')),
        ],
      })),
    ];
  });

  const totals = [
    '',
    'Total',
    ...(withTransactions ? ['', ''] : []),
    ...BUCKETS.map(([key]) => fmtMoney(data.totals[key])),
    ...(data.include_last_paid ? ['', ''] : []),
    ...(data.include_banking ? ['', ''] : []),
  ];

  return { columns, rows, totals };
}

interface YesNoProps {
  id: string;
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}

function YesNo({ id, label, value, onChange }: YesNoProps) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      <select
        id={id}
        className={inputCls}
        value={value ? 'yes' : 'no'}
        onChange={(e) => onChange(e.target.value === 'yes')}
      >
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    </div>
  );
}

export default function AgeAnalysisReport({ onBack }: { onBack: () => void }) {
  const [report, setReport] = useState<ReportChoice>('balances');
  const [sort, setSort] = useState<SortChoice>('alpha');
  const [includeZero, setIncludeZero] = useState(false);
  const [reportDate, setReportDate] = useState(today);
  const [lastPaid, setLastPaid] = useState(false);
  const [banking, setBanking] = useState(false);
  const [startAccount, setStartAccount] = useState('');
  const [stopAccount, setStopAccount] = useState('');
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ report, sort, include_zero: includeZero ? 'yes' : 'no' });
      if (report === 'balances') {
        params.set('report_date', reportDate);
        params.set('last_paid', lastPaid ? 'yes' : 'no');
        params.set('banking', banking ? 'yes' : 'no');
      } else {
        params.set('start_account', startAccount.trim());
        params.set('stop_account', stopAccount.trim());
      }
      const response = await apiRequest(`/api/creditors/reports/age_analysis/?${params}`);
      setData(response.data);
    } catch (err) {
      setData(null);
      setError(apiErrorText(err, 'Failed to load the age analysis'));
    } finally {
      setLoading(false);
    }
  };

  const table = data && buildTable(data);
  const asAtNote = data ? `Balances are as at ${fmtDate(data.balances_as_at)}.` : '';

  const getReport = (): ReportDocument => {
    if (!data || !table) throw new Error('Report has not been generated');
    const optionFilters: [string, string][] =
      data.report === 'balances'
        ? [['Date', fmtDate(data.report_date)]]
        : [
            ['Start account', data.start_account || 'First'],
            ['Stop account', data.stop_account || 'Last'],
          ];
    return {
      title: 'Creditors – Age Analysis',
      fileName: 'creditors-age-analysis',
      filters: [
        ['Report', REPORT_LABELS[data.report]],
        ...optionFilters,
        ['Order', SORT_LABELS[data.sort]],
        ['Include zero balances', yesNo(data.include_zero)],
      ],
      summary: [
        ['Accounts', String(data.count)],
        ['Total owing', fmtMoney(data.totals.total)],
      ],
      columns: table.columns,
      rows: table.rows.map((r) => r.cells),
      totals: table.totals,
      note: asAtNote,
    };
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Age Analysis Report</h1>
          <p className="text-gray-600">Outstanding supplier balances by age period</p>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label htmlFor="report" className={labelCls}>
              Report option
            </label>
            <select
              id="report"
              className={inputCls}
              value={report}
              onChange={(e) => setReport(e.target.value as ReportChoice)}
            >
              <option value="balances">{REPORT_LABELS.balances}</option>
              <option value="transactions">{REPORT_LABELS.transactions}</option>
            </select>
          </div>
          {report === 'balances' && (
            <div>
              <label htmlFor="report-date" className={labelCls}>
                Date on report
              </label>
              <input
                id="report-date"
                type="date"
                className={inputCls}
                value={reportDate}
                onChange={(e) => setReportDate(e.target.value)}
              />
            </div>
          )}
          <div>
            <label htmlFor="sort" className={labelCls}>
              Order
            </label>
            <select
              id="sort"
              className={inputCls}
              value={sort}
              onChange={(e) => setSort(e.target.value as SortChoice)}
            >
              <option value="alpha">Alphabetic</option>
              <option value="numeric">Numeric</option>
            </select>
          </div>
          <YesNo id="include-zero" label="Include zero balances" value={includeZero} onChange={setIncludeZero} />
          {report === 'balances' ? (
            <>
              <YesNo id="last-paid" label="Include last paid / terms" value={lastPaid} onChange={setLastPaid} />
              <YesNo
                id="banking"
                label="Include our account and supplier banking details"
                value={banking}
                onChange={setBanking}
              />
            </>
          ) : (
            <>
              <div>
                <label htmlFor="start-account" className={labelCls}>
                  Start account
                </label>
                <input
                  id="start-account"
                  className={inputCls}
                  placeholder="First"
                  maxLength={4}
                  value={startAccount}
                  onChange={(e) => setStartAccount(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="stop-account" className={labelCls}>
                  Stop account
                </label>
                <input
                  id="stop-account"
                  className={inputCls}
                  placeholder="Last"
                  maxLength={4}
                  value={stopAccount}
                  onChange={(e) => setStopAccount(e.target.value)}
                />
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
          <Button onClick={run} disabled={loading || (report === 'balances' && !reportDate)}>
            {loading ? 'Loading…' : 'Generate Report'}
          </Button>
          {data && (
            <>
              <p className="text-sm text-gray-600">
                {data.count} account(s). {asAtNote}
              </p>
              <ReportActions className="ml-auto" getReport={getReport} disabled={data.count === 0} />
            </>
          )}
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
            <p className="text-red-800 text-sm">{error}</p>
          </div>
        )}

        {data && table && (
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  {table.columns.map((c) => (
                    <th key={c.label} className={`${cellCls} font-semibold ${alignCls(c)}`}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.count === 0 && (
                  <tr>
                    <td colSpan={table.columns.length} className="px-3 py-8 text-center text-gray-500">
                      No accounts match these options
                    </td>
                  </tr>
                )}
                {table.rows.map((row) => (
                  <tr
                    key={row.key}
                    className={
                      row.kind === 'transaction'
                        ? 'text-gray-600'
                        : `border-t hover:bg-gray-50 ${data.report === 'transactions' ? 'font-semibold' : ''}`
                    }
                  >
                    {row.cells.map((cell, i) => (
                      <td key={table.columns[i].label} className={`${cellCls} ${alignCls(table.columns[i])}`}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {data.count > 0 && (
                <tfoot className="bg-gray-100 font-bold border-t-2">
                  <tr>
                    {table.totals.map((cell, i) => (
                      <td key={table.columns[i].label} className={`${cellCls} ${alignCls(table.columns[i])}`}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
