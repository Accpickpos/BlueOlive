'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type ReportDocument } from '@/lib/reportExport';
import { toLocalISODate } from '@/lib/localDate';

type Tab = 'weekly' | 'monthly' | 'control';
type Amount = string | number;

interface WeeklyRow {
  dno: number;
  name: string;
  total_due: Amount;
  week1: Amount;
  week2: Amount;
  week3: Amount;
  week4: Amount;
  older: Amount;
}
interface WeeklyData {
  as_of: string;
  weeks: { label: string; start: string; end: string }[];
  rows: WeeklyRow[];
  totals: Omit<WeeklyRow, 'dno' | 'name'>;
  count: number;
}

interface MonthlyRow {
  dno: number;
  name: string;
  salesman: number | null;
  total_due: Amount;
  bbf: Amount;
  current: Amount;
  d30: Amount;
  d60: Amount;
  d90: Amount;
  d120: Amount;
  d150: Amount;
  d180: Amount;
}
interface MonthlyData {
  rows: MonthlyRow[];
  totals: Omit<MonthlyRow, 'dno' | 'name' | 'salesman'>;
  count: number;
  has_bbf: boolean;
}

interface ControlLine {
  key: string;
  label: string;
  sign: 1 | -1;
  total: Amount;
  entries: number;
}
interface ControlData {
  start_date: string;
  end_date: string;
  opening_balance: Amount;
  lines: ControlLine[];
  total_entries: number;
  net_movement: Amount;
  closing_balance: Amount;
}

interface SalesArea {
  number: number;
  name: string;
  accounts: number;
}

interface SalesmanUser {
  id: number;
  username: string;
  name: string;
  accounts: number;
}

const today = () => toLocalISODate();
const firstOfMonth = () => {
  const d = new Date();
  return toLocalISODate(new Date(d.getFullYear(), d.getMonth(), 1));
};
const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const errorText = (err: unknown, fallback: string) => {
  const e = err as { response?: { data?: { message?: string; detail?: string } } };
  return e?.response?.data?.message || e?.response?.data?.detail || fallback;
};

const inputCls =
  'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-2';
const thCls = 'px-3 py-2 font-semibold whitespace-nowrap';
const tdCls = 'px-3 py-2 whitespace-nowrap';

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
  return (
    <span className={`${n < 0 ? 'text-red-600' : ''} ${bold ? 'font-bold' : ''}`}>{fmtMoney(n)}</span>
  );
}

// ---------------------------------------------------------------- Weekly

function WeeklySummary() {
  const [asOf, setAsOf] = useState(today());
  const [sort, setSort] = useState<'alpha' | 'numeric'>('alpha');
  const [includeNoTxn, setIncludeNoTxn] = useState(true);
  const [data, setData] = useState<WeeklyData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        as_of: asOf,
        sort,
        include_no_transactions: includeNoTxn ? 'yes' : 'no',
      });
      setData(unwrap<WeeklyData>(await apiRequest(`/api/v1/debtors/summary/weekly/?${params}`)));
    } catch (err) {
      setError(errorText(err, 'Failed to load weekly summary'));
    } finally {
      setLoading(false);
    }
  };

  const weekLabel = (i: number) => {
    const w = data?.weeks[i];
    return w ? `${w.label} (${w.start.slice(5)} – ${w.end.slice(5)})` : `Week ${i + 1}`;
  };

  const getReport = (): ReportDocument => ({
    title: 'Debtors Summary – Weekly',
    fileName: 'debtors-summary-weekly',
    filters: [
      ['As at', asOf],
      ['Order', sort === 'alpha' ? 'Alphabetic' : 'Numeric'],
      ['List if no transactions', includeNoTxn ? 'Yes' : 'No'],
    ],
    summary: [
      ['Accounts', String(data?.count ?? 0)],
      ['Total due', fmtMoney(data?.totals.total_due)],
    ],
    columns: [
      { label: 'Account' },
      { label: 'Name' },
      { label: 'Total Due', align: 'right' },
      ...[0, 1, 2, 3].map((i) => ({ label: weekLabel(i), align: 'right' as const })),
      { label: 'Older', align: 'right' },
    ],
    rows: (data?.rows ?? []).map((r) => [
      r.dno,
      r.name,
      fmtMoney(r.total_due),
      fmtMoney(r.week1),
      fmtMoney(r.week2),
      fmtMoney(r.week3),
      fmtMoney(r.week4),
      fmtMoney(r.older),
    ]),
    totals: data
      ? [
          'Total',
          '',
          fmtMoney(data.totals.total_due),
          fmtMoney(data.totals.week1),
          fmtMoney(data.totals.week2),
          fmtMoney(data.totals.week3),
          fmtMoney(data.totals.week4),
          fmtMoney(data.totals.older),
        ]
      : undefined,
    note: 'Balances are aged balance-forward: payments settle the oldest debt first.',
  });

  return (
    <div className="space-y-4">
      <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>As at</label>
          <input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>Extract by</label>
          <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as 'alpha' | 'numeric')}>
            <option value="alpha">Alphabetic</option>
            <option value="numeric">Numeric</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>List if no transactions</label>
          <YesNo value={includeNoTxn} onChange={setIncludeNoTxn} />
        </div>
        <div className="flex items-end">
          <button
            onClick={run}
            disabled={loading}
            className="w-full px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? 'Loading…' : 'Extract'}
          </button>
        </div>
      </div>

      {error && <ErrorBox text={error} />}

      {data && (
        <>
          <div className="flex items-center gap-3">
            <p className="text-sm text-gray-600">{data.count} account(s)</p>
            <ReportActions className="ml-auto" getReport={getReport} disabled={data.rows.length === 0} />
          </div>
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className={`${thCls} text-left`}>Account</th>
                  <th className={`${thCls} text-left`}>Name</th>
                  <th className={`${thCls} text-right`}>Total Due</th>
                  {[0, 1, 2, 3].map((i) => (
                    <th key={i} className={`${thCls} text-right`}>
                      {weekLabel(i)}
                    </th>
                  ))}
                  <th className={`${thCls} text-right`}>Older</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.length === 0 ? (
                  <EmptyRow cols={8} />
                ) : (
                  data.rows.map((r) => (
                    <tr key={r.dno} className="border-b hover:bg-gray-50">
                      <td className={tdCls}>{r.dno}</td>
                      <td className={tdCls}>{r.name}</td>
                      <td className={`${tdCls} text-right`}><Money v={r.total_due} bold /></td>
                      <td className={`${tdCls} text-right`}><Money v={r.week1} /></td>
                      <td className={`${tdCls} text-right`}><Money v={r.week2} /></td>
                      <td className={`${tdCls} text-right`}><Money v={r.week3} /></td>
                      <td className={`${tdCls} text-right`}><Money v={r.week4} /></td>
                      <td className={`${tdCls} text-right`}><Money v={r.older} /></td>
                    </tr>
                  ))
                )}
              </tbody>
              {data.rows.length > 0 && (
                <tfoot className="bg-gray-100 font-bold border-t-2">
                  <tr>
                    <td className={tdCls} colSpan={2}>Total</td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.total_due} /></td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.week1} /></td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.week2} /></td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.week3} /></td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.week4} /></td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.older} /></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Monthly

const MONTHLY_BUCKETS: { key: keyof MonthlyData['totals']; label: string }[] = [
  { key: 'current', label: 'Current' },
  { key: 'd30', label: '30 Days' },
  { key: 'd60', label: '60 Days' },
  { key: 'd90', label: '90 Days' },
  { key: 'd120', label: '120 Days' },
  { key: 'd150', label: '150 Days' },
  { key: 'd180', label: '180 Days' },
];

function MonthlySummary() {
  const [sort, setSort] = useState<'alpha' | 'numeric' | 'value'>('alpha');
  const [skipZero, setSkipZero] = useState(true);
  const [salesman, setSalesman] = useState('');
  const [salesAreas, setSalesAreas] = useState<SalesArea[]>([]);
  const [salesmanUsers, setSalesmanUsers] = useState<SalesmanUser[]>([]);
  const [data, setData] = useState<MonthlyData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest('/api/v1/debtors/salesman-users/')
      .then((res) => {
        const body = unwrap<SalesmanUser[]>(res);
        setSalesmanUsers(Array.isArray(body) ? body : []);
      })
      .catch(() => setSalesmanUsers([]));
    // Numbered salesmen from before salesmen were users; only those still
    // allocated to accounts are worth offering.
    apiRequest('/api/v1/debtors/summary/salesmen/')
      .then((res) => {
        const body = unwrap<SalesArea[]>(res);
        setSalesAreas(Array.isArray(body) ? body.filter((a) => a.accounts > 0) : []);
      })
      .catch(() => setSalesAreas([]));
  }, []);

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ sort, skip_zero: skipZero ? 'yes' : 'no' });
      if (salesman.startsWith('u:')) params.append('salesman_user', salesman.slice(2));
      if (salesman.startsWith('a:')) params.append('salesman', salesman.slice(2));
      setData(unwrap<MonthlyData>(await apiRequest(`/api/v1/debtors/summary/monthly/?${params}`)));
    } catch (err) {
      setError(errorText(err, 'Failed to load monthly summary'));
    } finally {
      setLoading(false);
    }
  };

  const salesmanLabel = (value: string) => {
    if (value.startsWith('u:')) {
      const u = salesmanUsers.find((s) => String(s.id) === value.slice(2));
      return u ? (u.name !== u.username ? `${u.name} (${u.username})` : u.name) : value;
    }
    if (value.startsWith('a:')) {
      const a = salesAreas.find((s) => String(s.number) === value.slice(2));
      return a ? `${a.number} – ${a.name}` : value;
    }
    return 'All';
  };
  const accountsLabel = (n: number) => ` (${n} account${n === 1 ? '' : 's'})`;

  const showBbf = !!data?.has_bbf;
  const buckets = [...(showBbf ? [{ key: 'bbf' as const, label: 'B/Fwd' }] : []), ...MONTHLY_BUCKETS];
  const sortLabel = { alpha: 'Alphabetic', numeric: 'Numeric', value: 'Value owing' }[sort];

  const getReport = (): ReportDocument => ({
    title: 'Debtors Summary – Monthly',
    fileName: 'debtors-summary-monthly',
    filters: [
      ['Order', sortLabel],
      ['Skip zero balances', skipZero ? 'Yes' : 'No'],
      ['Salesman', salesman ? salesmanLabel(salesman) : 'All'],
    ],
    summary: [
      ['Accounts', String(data?.count ?? 0)],
      ['Total due', fmtMoney(data?.totals.total_due)],
    ],
    columns: [
      { label: 'Account' },
      { label: 'Name' },
      { label: 'Total Due', align: 'right' },
      ...buckets.map((b) => ({ label: b.label, align: 'right' as const })),
    ],
    rows: (data?.rows ?? []).map((r) => [
      r.dno,
      r.name,
      fmtMoney(r.total_due),
      ...buckets.map((b) => fmtMoney(r[b.key])),
    ]),
    totals: data
      ? ['Total', '', fmtMoney(data.totals.total_due), ...buckets.map((b) => fmtMoney(data.totals[b.key]))]
      : undefined,
  });

  return (
    <div className="space-y-4">
      <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>Extract by</label>
          <select
            className={inputCls}
            value={sort}
            onChange={(e) => setSort(e.target.value as 'alpha' | 'numeric' | 'value')}
          >
            <option value="alpha">Alphabetic</option>
            <option value="numeric">Numeric</option>
            <option value="value">Value owing</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Skip zero balance</label>
          <YesNo value={skipZero} onChange={setSkipZero} />
        </div>
        <div>
          <label className={labelCls}>Specific salesman</label>
          <select className={inputCls} value={salesman} onChange={(e) => setSalesman(e.target.value)}>
            <option value="">All salesmen</option>
            {salesmanUsers.length > 0 && (
              <optgroup label="Users">
                {salesmanUsers.map((u) => (
                  <option key={`u${u.id}`} value={`u:${u.id}`}>
                    {salesmanLabel(`u:${u.id}`)}
                    {accountsLabel(u.accounts)}
                  </option>
                ))}
              </optgroup>
            )}
            {salesAreas.length > 0 && (
              <optgroup label="Salesman numbers (older accounts)">
                {salesAreas.map((a) => (
                  <option key={`a${a.number}`} value={`a:${a.number}`}>
                    {salesmanLabel(`a:${a.number}`)}
                    {accountsLabel(a.accounts)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          {salesmanUsers.length === 0 && salesAreas.length === 0 && (
            <p className="text-xs text-gray-500 mt-1">No salesmen found.</p>
          )}
        </div>
        <div className="flex items-end">
          <button
            onClick={run}
            disabled={loading}
            className="w-full px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? 'Loading…' : 'Extract'}
          </button>
        </div>
      </div>

      {error && <ErrorBox text={error} />}

      {data && (
        <>
          <div className="flex items-center gap-3">
            <p className="text-sm text-gray-600">{data.count} account(s)</p>
            <ReportActions className="ml-auto" getReport={getReport} disabled={data.rows.length === 0} />
          </div>
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className={`${thCls} text-left`}>Account</th>
                  <th className={`${thCls} text-left`}>Name</th>
                  <th className={`${thCls} text-right`}>Total Due</th>
                  {buckets.map((b) => (
                    <th key={b.key} className={`${thCls} text-right`}>{b.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.length === 0 ? (
                  <EmptyRow cols={3 + buckets.length} />
                ) : (
                  data.rows.map((r) => (
                    <tr key={r.dno} className="border-b hover:bg-gray-50">
                      <td className={tdCls}>{r.dno}</td>
                      <td className={tdCls}>{r.name}</td>
                      <td className={`${tdCls} text-right`}><Money v={r.total_due} bold /></td>
                      {buckets.map((b) => (
                        <td key={b.key} className={`${tdCls} text-right`}><Money v={r[b.key]} /></td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
              {data.rows.length > 0 && (
                <tfoot className="bg-gray-100 font-bold border-t-2">
                  <tr>
                    <td className={tdCls} colSpan={2}>Total</td>
                    <td className={`${tdCls} text-right`}><Money v={data.totals.total_due} /></td>
                    {buckets.map((b) => (
                      <td key={b.key} className={`${tdCls} text-right`}><Money v={data.totals[b.key]} /></td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Control

function ControlEnquiry() {
  const [startDate, setStartDate] = useState(firstOfMonth());
  const [endDate, setEndDate] = useState(today());
  const [data, setData] = useState<ControlData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate });
      setData(unwrap<ControlData>(await apiRequest(`/api/v1/debtors/summary/control/?${params}`)));
    } catch (err) {
      setError(errorText(err, 'Failed to load control enquiry'));
    } finally {
      setLoading(false);
    }
  };

  const signed = (l: ControlLine) => (l.sign < 0 ? -(Number(l.total) || 0) : Number(l.total) || 0);

  const getReport = (): ReportDocument => ({
    title: 'Debtors Control Enquiry',
    fileName: 'debtors-control-enquiry',
    filters: [
      ['From', data?.start_date ?? startDate],
      ['To', data?.end_date ?? endDate],
    ],
    columns: [{ label: 'Description' }, { label: 'Entries', align: 'right' }, { label: 'Amount', align: 'right' }],
    rows: data
      ? [
          ['Opening Balance', '', fmtMoney(data.opening_balance)],
          ...data.lines.map((l) => [l.label, l.entries, fmtMoney(signed(l))]),
        ]
      : [],
    totals: data ? ['Closing Balance', data.total_entries, fmtMoney(data.closing_balance)] : undefined,
    note: 'Settlement discount entries are the receipts on which discount was given; they are not counted twice in the total entries.',
  });

  return (
    <div className="space-y-4">
      <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>From</label>
          <input type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>To</label>
          <input type="date" className={inputCls} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <div className="flex items-end">
          <button
            onClick={run}
            disabled={loading}
            className="w-full px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? 'Loading…' : 'Show'}
          </button>
        </div>
      </div>

      {error && <ErrorBox text={error} />}

      {data && (
        <>
          <div className="flex items-center">
            <ReportActions className="ml-auto" getReport={getReport} />
          </div>
          <div className="overflow-x-auto border rounded-lg max-w-2xl">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className={`${thCls} text-left`}>Description</th>
                  <th className={`${thCls} text-right`}>Entries</th>
                  <th className={`${thCls} text-right`}>Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b bg-blue-50">
                  <td className={`${tdCls} font-semibold`}>Opening Balance</td>
                  <td className={tdCls}></td>
                  <td className={`${tdCls} text-right`}><Money v={data.opening_balance} bold /></td>
                </tr>
                {data.lines.map((l) => (
                  <tr key={l.key} className="border-b">
                    <td className={tdCls}>{l.label}</td>
                    <td className={`${tdCls} text-right`}>{l.entries}</td>
                    <td className={`${tdCls} text-right`}><Money v={signed(l)} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-gray-100 font-bold border-t-2">
                <tr>
                  <td className={tdCls}>Closing Balance</td>
                  <td className={`${tdCls} text-right`}>{data.total_entries}</td>
                  <td className={`${tdCls} text-right`}><Money v={data.closing_balance} /></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Shared

function ErrorBox({ text }: { text: string }) {
  return (
    <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
      <p className="text-red-800 text-sm">{text}</p>
    </div>
  );
}

function EmptyRow({ cols }: { cols: number }) {
  return (
    <tr>
      <td colSpan={cols} className="px-3 py-8 text-center text-gray-500">
        No accounts match these options
      </td>
    </tr>
  );
}

const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: 'weekly', label: 'Weekly', hint: 'Total due aged Week 1 – Week 4 and Older' },
  { id: 'monthly', label: 'Monthly', hint: 'Total due aged Current to 180 Days' },
  { id: 'control', label: 'Control Enquiry', hint: 'Opening balance and movement totals' },
];

export default function DebtorsSummaryEnquiry() {
  const [tab, setTab] = useState<Tab>('weekly');

  return (
    <div className="space-y-6 p-6">
      <h2 className="text-2xl font-bold text-gray-900">Total Debtors Summary</h2>

      <div className="flex flex-wrap gap-2 border-b">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 -mb-px border-b-2 text-sm font-medium ${
              tab === t.id ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-600 hover:text-gray-900'
            }`}
            title={t.hint}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="text-sm text-gray-600">{TABS.find((t) => t.id === tab)?.hint}</p>

      {tab === 'weekly' && <WeeklySummary />}
      {tab === 'monthly' && <MonthlySummary />}
      {tab === 'control' && <ControlEnquiry />}
    </div>
  );
}
