'use client';

import { Fragment, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type CellValue, type ReportDocument } from '@/lib/reportExport';

type Amount = string | number;

interface Totals {
  sales_mtd: Amount;
  profit_mtd: Amount;
  sales_ytd: Amount;
  profit_ytd: Amount;
}

interface TopAccountRow extends Totals {
  id: number;
  dno: number;
  name: string;
  salesman: string;
  rank: number;
}

interface TopAccountGroup {
  key: string;
  salesman: string | null;
  rows: TopAccountRow[];
  totals: Totals;
  count: number;
}

interface TopAccountsData {
  by_salesman: boolean;
  groups: TopAccountGroup[];
  totals: Totals;
  count: number;
}

interface SalesmanUser {
  id: number;
  username: string;
  name: string;
  accounts: number;
}

interface SalesArea {
  number: number;
  name: string;
  accounts: number;
}

const AMOUNTS: { key: keyof Totals; label: string }[] = [
  { key: 'sales_mtd', label: 'Sales MTD' },
  { key: 'profit_mtd', label: 'Profit MTD' },
  { key: 'sales_ytd', label: 'Sales YTD' },
  { key: 'profit_ytd', label: 'Profit YTD' },
];

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const errorText = (err: unknown, fallback: string) => {
  const e = err as { response?: { data?: { message?: string; detail?: string } } };
  return e?.response?.data?.message || e?.response?.data?.detail || fallback;
};

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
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
  return <span className={`${n < 0 ? 'text-red-600' : ''} ${bold ? 'font-bold' : ''}`}>{fmtMoney(n)}</span>;
}

export default function TopAccountsEnquiry() {
  const [bySalesman, setBySalesman] = useState(false);
  const [skipNoSales, setSkipNoSales] = useState(true);
  // '' = not chosen yet, 'all' = every salesman, 'u:<id>' = user, 'a:<n>' = legacy number
  const [salesman, setSalesman] = useState('');
  const [salesmanUsers, setSalesmanUsers] = useState<SalesmanUser[]>([]);
  const [salesAreas, setSalesAreas] = useState<SalesArea[]>([]);
  const [data, setData] = useState<TopAccountsData | null>(null);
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

  const salesmanLabel = (value: string) => {
    if (value.startsWith('u:')) {
      const u = salesmanUsers.find((x) => String(x.id) === value.slice(2));
      return u ? (u.name !== u.username ? `${u.name} (${u.username})` : u.name) : value;
    }
    if (value.startsWith('a:')) {
      const a = salesAreas.find((x) => String(x.number) === value.slice(2));
      return a ? `${a.number} – ${a.name}` : value;
    }
    return 'All salesmen';
  };
  const accountsLabel = (n: number) => ` (${n} account${n === 1 ? '' : 's'})`;
  const needsSalesman = bySalesman && !salesman;

  const run = async () => {
    if (needsSalesman) {
      setError('Select a salesman, or choose All salesmen.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        by_salesman: bySalesman ? 'yes' : 'no',
        skip_no_sales: skipNoSales ? 'yes' : 'no',
      });
      if (bySalesman && salesman.startsWith('u:')) params.append('salesman_user', salesman.slice(2));
      if (bySalesman && salesman.startsWith('a:')) params.append('salesman', salesman.slice(2));
      setData(unwrap<TopAccountsData>(await apiRequest(`/api/v1/debtors/top-accounts/?${params}`)));
    } catch (err) {
      setError(errorText(err, 'Failed to load top accounts'));
    } finally {
      setLoading(false);
    }
  };

  const grouped = !!data?.by_salesman;
  const amountCells = (t: Totals) => AMOUNTS.map((a) => fmtMoney(t[a.key]));

  const getReport = (): ReportDocument => {
    const rows: CellValue[][] = [];
    for (const g of data?.groups ?? []) {
      if (grouped) rows.push(['', '', `Salesman/Area: ${g.salesman}`, '', '', '', '']);
      for (const r of g.rows) rows.push([r.rank, r.dno, r.name, ...amountCells(r)]);
      if (grouped) rows.push(['', '', `Subtotal – ${g.salesman} (${g.count})`, ...amountCells(g.totals)]);
    }
    return {
      title: 'Debtors Account Performance – Top Accounts',
      fileName: 'debtors-top-accounts',
      filters: [
        ['By salesman/area', grouped ? 'Yes' : 'No'],
        ...(grouped ? [['Salesman', salesmanLabel(salesman)] as [string, string]] : []),
        ['Skip accounts with no sales', skipNoSales ? 'Yes' : 'No'],
      ],
      summary: [
        ['Accounts', String(data?.count ?? 0)],
        ['Sales YTD', fmtMoney(data?.totals.sales_ytd)],
        ['Profit YTD', fmtMoney(data?.totals.profit_ytd)],
      ],
      columns: [
        { label: 'Rank', align: 'right' },
        { label: 'Account' },
        { label: 'Name' },
        ...AMOUNTS.map((a) => ({ label: a.label, align: 'right' as const })),
      ],
      rows,
      totals: data ? ['', '', 'Grand Total', ...amountCells(data.totals)] : undefined,
      note: 'Accounts are ranked by Sales YTD.',
    };
  };

  const cols = 3 + AMOUNTS.length;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Top Accounts – Account Performance</h2>
        <p className="text-sm text-gray-600 mt-1">All accounts ranked by Sales YTD, with month and year sales and profit.</p>
      </div>

      <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>By salesman/area</label>
          <YesNo
            value={bySalesman}
            onChange={(v) => {
              setBySalesman(v);
              if (!v) setSalesman('');
            }}
          />
        </div>
        {bySalesman && (
          <div>
            <label className={labelCls}>Salesman</label>
            <select
              className={`${inputCls} ${needsSalesman ? 'border-amber-400' : ''}`}
              value={salesman}
              onChange={(e) => setSalesman(e.target.value)}
            >
              <option value="" disabled>
                Select salesman…
              </option>
              <option value="all">All salesmen</option>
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
        )}
        <div>
          <label className={labelCls}>Skip accounts with no sales</label>
          <YesNo value={skipNoSales} onChange={setSkipNoSales} />
        </div>
        <div className="flex items-end">
          <button
            onClick={run}
            disabled={loading || needsSalesman}
            className="w-full px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
          >
            {loading ? 'Loading…' : 'Generate Report'}
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {data && (
        <>
          <div className="flex items-center gap-3">
            <p className="text-sm text-gray-600">{data.count} account(s)</p>
            <ReportActions className="ml-auto" getReport={getReport} disabled={data.count === 0} />
          </div>
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className={`${thCls} text-right`}>Rank</th>
                  <th className={`${thCls} text-left`}>Account</th>
                  <th className={`${thCls} text-left`}>Name</th>
                  {AMOUNTS.map((a) => (
                    <th key={a.key} className={`${thCls} text-right`}>{a.label}</th>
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
                  data.groups.map((g) => (
                    <Fragment key={g.key}>
                      {grouped && (
                        <tr className="bg-blue-50 border-b">
                          <td colSpan={cols} className={`${tdCls} font-semibold text-blue-900`}>
                            Salesman/Area: {g.salesman}
                          </td>
                        </tr>
                      )}
                      {g.rows.map((r) => (
                        <tr key={r.id} className="border-b hover:bg-gray-50">
                          <td className={`${tdCls} text-right`}>{r.rank}</td>
                          <td className={tdCls}>{r.dno}</td>
                          <td className={tdCls}>{r.name}</td>
                          {AMOUNTS.map((a) => (
                            <td key={a.key} className={`${tdCls} text-right`}>
                              <Money v={r[a.key]} bold={a.key === 'sales_ytd'} />
                            </td>
                          ))}
                        </tr>
                      ))}
                      {grouped && (
                        <tr className="bg-gray-50 border-b-2 font-semibold">
                          <td colSpan={3} className={tdCls}>
                            Subtotal – {g.salesman} ({g.count})
                          </td>
                          {AMOUNTS.map((a) => (
                            <td key={a.key} className={`${tdCls} text-right`}>
                              <Money v={g.totals[a.key]} />
                            </td>
                          ))}
                        </tr>
                      )}
                    </Fragment>
                  ))
                )}
              </tbody>
              {data.count > 0 && (
                <tfoot className="bg-gray-100 font-bold border-t-2">
                  <tr>
                    <td className={tdCls} colSpan={3}>Grand Total</td>
                    {AMOUNTS.map((a) => (
                      <td key={a.key} className={`${tdCls} text-right`}>
                        <Money v={data.totals[a.key]} />
                      </td>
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
