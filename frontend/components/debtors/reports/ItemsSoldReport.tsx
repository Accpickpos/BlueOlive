'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import DebtorSearch, { type DebtorLookup } from '@/components/debtors/enquiries/DebtorSearch';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, fmtPct, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';

type Kind = 'mtd' | 'history';
type Sort = 'supplier' | 'department' | 'qty' | 'value' | 'profit';
type Num = string | number;

interface Department {
  id: number;
  number: number;
  name: string;
}
interface Supplier {
  id: number;
  name: string;
  supplier_number?: string;
}
interface AccountInfo {
  dno: number;
  name: string;
  salesman: string;
}

interface MtdRow {
  stock_code: string;
  description: string;
  department: string;
  supplier: string;
  supplier_number: string;
  qty: Num;
  value: Num;
  gp: Num;
  gp_pct: number;
}
interface MtdData {
  rows: MtdRow[];
  count: number;
  totals: { qty: Num; value: Num; gp: Num; gp_pct: number };
  account: AccountInfo | null;
}

interface HistoryRow {
  stock_code: string;
  description: string;
  department: string;
  months: Num[];
  total: Num;
  average: Num;
  current: Num;
}
interface HistoryData {
  months: { label: string }[];
  rows: HistoryRow[];
  count: number;
  totals: { months: Num[]; total: Num; average: Num; current: Num };
  account: AccountInfo | null;
}

type Result = { kind: 'mtd'; data: MtdData } | { kind: 'history'; data: HistoryData };

interface RanWith {
  includeGp: boolean;
  includeSupplier: boolean;
  filters: [string, string][];
}

const SORT_LABELS: Record<Sort, string> = {
  supplier: 'Supplier',
  department: 'Department',
  qty: 'Qty sold',
  value: 'Sales value',
  profit: 'Profit value',
};

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const listOf = <T,>(res: unknown): T[] => {
  const body = unwrap<T[] | { results?: T[] }>(res);
  return Array.isArray(body) ? body : body?.results ?? [];
};
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const fmtDate = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');
const qty = (v: Num) => fmtNum(v, Number(v) % 1 ? 2 : 0);

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const right = 'right' as const;

function buildTable(result: Result, ran: RanWith) {
  if (result.kind === 'mtd') {
    const { data } = result;
    const columns: ReportColumn[] = [
      { label: 'Item Code' },
      { label: 'Details' },
      { label: 'Department' },
      ...(ran.includeSupplier ? [{ label: 'Supplier' }] : []),
      { label: 'Qty Sold', align: right },
      { label: 'Sales Value', align: right },
      ...(ran.includeGp ? [{ label: 'Profit', align: right }, { label: 'GP %', align: right }] : []),
    ];
    const figures = (r: { qty: Num; value: Num; gp: Num; gp_pct: number }): CellValue[] => [
      qty(r.qty),
      fmtMoney(r.value),
      ...(ran.includeGp ? [fmtMoney(r.gp), fmtPct(r.gp_pct)] : []),
    ];
    return {
      columns,
      rows: data.rows.map((r) => [
        r.stock_code,
        r.description,
        r.department,
        ...(ran.includeSupplier ? [r.supplier ? `${r.supplier_number} ${r.supplier}`.trim() : ''] : []),
        ...figures(r),
      ]),
      totals: ['', `Total (${data.count} items)`, '', ...(ran.includeSupplier ? [''] : []), ...figures(data.totals)],
    };
  }
  const { data } = result;
  const figures = (r: { months: Num[]; total: Num; average: Num; current: Num }): CellValue[] => [
    qty(r.total),
    fmtNum(r.average),
    qty(r.current),
    ...r.months.map(qty),
  ];
  return {
    columns: [
      { label: 'Item Code' },
      { label: 'Details' },
      { label: 'Department' },
      { label: 'Total', align: right },
      { label: 'Average', align: right },
      { label: 'Current Qty', align: right },
      ...data.months.map((m) => ({ label: m.label, align: right })),
    ] as ReportColumn[],
    rows: data.rows.map((r) => [r.stock_code, r.description, r.department, ...figures(r)]),
    totals: ['', `Total (${data.count} items)`, '', ...figures(data.totals)],
  };
}

export default function ItemsSoldReport() {
  const [kind, setKind] = useState<Kind>('mtd');
  const [departments, setDepartments] = useState<Department[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [account, setAccount] = useState<DebtorLookup | null>(null);
  // MTD
  const [startDate, setStartDate] = useState(() => `${todayIso().slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(todayIso);
  const [startDept, setStartDept] = useState('');
  const [endDept, setEndDept] = useState('');
  const [startSupplier, setStartSupplier] = useState('');
  const [endSupplier, setEndSupplier] = useState('');
  const [includeGp, setIncludeGp] = useState(true);
  const [includeSupplier, setIncludeSupplier] = useState(false);
  const [sort, setSort] = useState<Sort>('department');
  // History
  const [months, setMonths] = useState<3 | 12>(3);
  const [reportDate, setReportDate] = useState(todayIso);

  const [result, setResult] = useState<Result | null>(null);
  const [ran, setRan] = useState<RanWith | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest(`${ENDPOINTS.SETTINGS.DEPARTMENTS}?page_size=1000`)
      .then((res) => setDepartments(listOf<Department>(res).sort((a, b) => a.number - b.number)))
      .catch(() => setDepartments([]));
    apiRequest(`${ENDPOINTS.CREDITORS.ACCOUNTS}?page_size=1000`)
      .then((res) =>
        setSuppliers(
          listOf<Supplier>(res)
            .filter((s) => s.supplier_number)
            .sort((a, b) => (a.supplier_number! < b.supplier_number! ? -1 : a.supplier_number! > b.supplier_number! ? 1 : 0))
        )
      )
      .catch(() => setSuppliers([]));
  }, []);

  const rangeError =
    kind !== 'mtd'
      ? ''
      : startDate > endDate
        ? 'Start date must be on or before the end date.'
        : startDept && endDept && Number(startDept) > Number(endDept)
          ? 'Start department must not be after the end department.'
          : startSupplier && endSupplier && startSupplier > endSupplier
            ? 'Start supplier must not be after the end supplier.'
            : '';

  const deptLabel = (n: string) => {
    const d = departments.find((x) => String(x.number) === n);
    return d ? `${d.number} – ${d.name}` : n;
  };
  const supplierLabel = (n: string) => {
    const s = suppliers.find((x) => x.supplier_number === n);
    return s ? `${n} ${s.name}` : n;
  };

  const run = async () => {
    if (rangeError) return setError(rangeError);
    setLoading(true);
    setError('');
    try {
      const p = new URLSearchParams({ type: kind });
      if (account) p.set('account', String(account.account_number));
      const accountFilter: [string, string] = ['Account', account ? `${account.account_number} – ${account.name}` : 'All accounts'];
      let filters: [string, string][];
      if (kind === 'mtd') {
        p.set('start_date', startDate);
        p.set('end_date', endDate);
        if (startDept) p.set('start_dept', startDept);
        if (endDept) p.set('end_dept', endDept);
        if (startSupplier) p.set('start_supplier', startSupplier);
        if (endSupplier) p.set('end_supplier', endSupplier);
        p.set('sort', sort);
        filters = [
          ['Period', `${fmtDate(startDate)} to ${fmtDate(endDate)}`],
          accountFilter,
          ['Departments', `${startDept ? deptLabel(startDept) : 'First'} to ${endDept ? deptLabel(endDept) : 'Last'}`],
          ['Suppliers', `${startSupplier ? supplierLabel(startSupplier) : 'First'} to ${endSupplier ? supplierLabel(endSupplier) : 'Last'}`],
          ['Sorted by', SORT_LABELS[sort]],
        ];
      } else {
        p.set('report_date', reportDate);
        p.set('months', String(months));
        filters = [['Date on report', fmtDate(reportDate)], accountFilter, ['History', `${months} months`]];
      }
      const res = await apiRequest(`/api/v1/debtors/items-sold/?${p}`);
      const next: Result = kind === 'mtd' ? { kind, data: unwrap<MtdData>(res) } : { kind, data: unwrap<HistoryData>(res) };
      if (next.data.account) filters.push(['Area / salesman', next.data.account.salesman]);
      setResult(next);
      setRan({ includeGp, includeSupplier, filters });
    } catch (err) {
      setResult(null);
      setError(apiErrorText(err, 'Failed to generate the items sold report'));
    } finally {
      setLoading(false);
    }
  };

  const table = result && ran ? buildTable(result, ran) : null;
  const count = result?.data.count ?? 0;

  const getReport = (): ReportDocument => ({
    title: `Items Sold – ${result?.kind === 'history' ? `${result.data.months.length}-Month History` : 'Period'}`,
    fileName: `debtors-items-sold-${result?.kind ?? kind}`,
    filters: ran?.filters ?? [],
    columns: table?.columns ?? [],
    rows: table?.rows ?? [],
    totals: table?.totals,
    note:
      result?.kind === 'history'
        ? 'Quantities sold on account. Months are complete months before the report month; Current Qty is this month to the report date.'
        : 'Stock items sold on account. Values excl. VAT.',
  });

  const deptOptions = departments.map((d) => (
    <option key={d.id} value={String(d.number)}>
      {d.number} – {d.name}
    </option>
  ));
  const supplierOptions = suppliers.map((s) => (
    <option key={s.id} value={s.supplier_number}>
      {s.supplier_number} – {s.name}
    </option>
  ));

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['mtd', 'Period (MTD)'],
            ['history', 'Historical'],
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

      <div>
        <label className={labelCls}>Account number (leave blank for all accounts)</label>
        <div className="max-w-xl">
          <DebtorSearch onSelect={setAccount} onClear={() => setAccount(null)} />
        </div>
        {account && (
          <p className="text-xs text-gray-600 mt-1">
            {account.account_number} – {account.name}
          </p>
        )}
      </div>

      {kind === 'mtd' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className={labelCls}>Start date</label>
            <input type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>End date</label>
            <input type="date" className={inputCls} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Start department</label>
            <select className={inputCls} value={startDept} onChange={(e) => setStartDept(e.target.value)}>
              <option value="">First department</option>
              {deptOptions}
            </select>
          </div>
          <div>
            <label className={labelCls}>End department</label>
            <select className={inputCls} value={endDept} onChange={(e) => setEndDept(e.target.value)}>
              <option value="">Last department</option>
              {deptOptions}
            </select>
          </div>
          <div>
            <label className={labelCls}>Start supplier</label>
            <select className={inputCls} value={startSupplier} onChange={(e) => setStartSupplier(e.target.value)}>
              <option value="">First supplier</option>
              {supplierOptions}
            </select>
          </div>
          <div>
            <label className={labelCls}>End supplier</label>
            <select className={inputCls} value={endSupplier} onChange={(e) => setEndSupplier(e.target.value)}>
              <option value="">Last supplier</option>
              {supplierOptions}
            </select>
          </div>
          <div>
            <label className={labelCls}>Include GP</label>
            <select className={inputCls} value={includeGp ? 'yes' : 'no'} onChange={(e) => setIncludeGp(e.target.value === 'yes')}>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Include supplier name</label>
            <select
              className={inputCls}
              value={includeSupplier ? 'yes' : 'no'}
              onChange={(e) => setIncludeSupplier(e.target.value === 'yes')}
            >
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Sort by</label>
            <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {(Object.keys(SORT_LABELS) as Sort[]).map((s) => (
                <option key={s} value={s}>
                  {SORT_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className={labelCls}>Date on report</label>
            <input type="date" className={inputCls} value={reportDate} max={todayIso()} onChange={(e) => setReportDate(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>History</label>
            <select className={inputCls} value={months} onChange={(e) => setMonths(Number(e.target.value) as 3 | 12)}>
              <option value={3}>3 months history / average</option>
              <option value={12}>12 months history / average</option>
            </select>
          </div>
        </div>
      )}
      <p className="text-xs text-gray-500">
        {kind === 'mtd'
          ? 'Stock items sold on account between the dates (values excl. VAT). Qty, sales and profit sort largest first.'
          : 'Quantities sold on account in each complete month before the report month, their total and monthly average, and this month so far.'}
      </p>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || !!rangeError}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Generating…' : 'Generate Report'}
        </button>
        {rangeError && <p className="text-sm text-red-600">{rangeError}</p>}
        {result && (
          <>
            <p className="text-sm text-gray-600">{count} item(s)</p>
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
            <p className="px-3 py-8 text-center text-gray-500 text-sm">No items sold match these options</p>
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
