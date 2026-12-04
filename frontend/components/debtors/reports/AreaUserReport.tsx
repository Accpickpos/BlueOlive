'use client';

import { Fragment, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, fmtPct, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';
import { useSalesmen } from './SalesmanSelect';

type Kind = 'ytd' | 'detailed' | 'masterfile';
type Num = string | number;
type Values = 'both' | 'cash' | 'account';

interface YtdData {
  start_date: string;
  end_date: string;
  months: { month: number; label: string }[];
  rows: { username: string; salesman: string; months: Num[]; total: Num }[];
  month_totals: Num[];
  grand_total: Num;
}

interface Sums {
  qty: Num;
  value: Num;
  gp: Num;
  gp_pct: number;
}
interface LineRow extends Sums {
  stock_code: string;
  description: string;
  date?: string;
  time?: string;
  doc?: string;
  kind?: string;
  account?: string;
}
interface DetailedData {
  start_date: string;
  end_date: string;
  mode: 'detailed' | 'totals';
  by_dept: boolean;
  salesmen: {
    username: string;
    salesman: string;
    sections: { department: string | null; rows: LineRow[]; totals: Sums }[];
    totals: Sums;
  }[];
  totals: Sums;
  count: number;
}

interface MasterRow {
  key?: string;
  salesman?: string;
  accounts: number;
  sales_mtd: Num;
  profit_mtd: Num;
  gp_pct_mtd: number;
  sales_ytd: Num;
  profit_ytd: Num;
  gp_pct_ytd: number;
  pct_of_ytd?: number;
}
interface MasterData {
  rows: MasterRow[];
  totals: MasterRow;
}

interface Supplier {
  id: number;
  name: string;
  supplier_number?: string;
}

interface RanWith {
  reportDate: string;
  includeZero: boolean;
  startUser: string;
  endUser: string;
  includeGp: boolean;
  values: Values;
  supplier: string;
  masterKeys: string[] | null;
}

type Result =
  | { kind: 'ytd'; data: YtdData }
  | { kind: 'detailed'; data: DetailedData }
  | { kind: 'masterfile'; data: MasterData };

const KIND_LABELS: Record<Kind, string> = {
  ytd: 'Year to date',
  detailed: 'Detailed analysis',
  masterfile: 'Masterfile (area month & YTD)',
};
const VALUE_LABELS: Record<Values, string> = { both: 'Cash and accounts', cash: 'Cash', account: 'Accounts' };

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const fmtDate = (d?: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');
const qty = (v: Num) => fmtNum(v, Number(v) % 1 ? 2 : 0);

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const th = 'px-3 py-2 font-semibold whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap';
const R = 'text-right';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className={labelCls}>{label}</label>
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

function Money({ v, bold = false }: { v: Num | undefined; bold?: boolean }) {
  const n = Number(v) || 0;
  return <span className={`${n < 0 ? 'text-red-600' : ''} ${bold ? 'font-semibold' : ''}`}>{fmtMoney(n)}</span>;
}

export default function AreaUserReport() {
  const salesmen = useSalesmen();
  const [kind, setKind] = useState<Kind>('ytd');
  const [reportDate, setReportDate] = useState(todayIso);
  const [includeZero, setIncludeZero] = useState(false);
  const [startUser, setStartUser] = useState('');
  const [endUser, setEndUser] = useState('');
  const [startDate, setStartDate] = useState(() => `${todayIso().slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(todayIso);
  const [mode, setMode] = useState<'detailed' | 'totals'>('detailed');
  const [byDept, setByDept] = useState(false);
  const [includeGp, setIncludeGp] = useState(true);
  const [values, setValues] = useState<Values>('both');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplier, setSupplier] = useState('');
  const [allSalesmen, setAllSalesmen] = useState(true);
  const [masterKeys, setMasterKeys] = useState<Set<string>>(new Set());

  const [result, setResult] = useState<Result | null>(null);
  const [ran, setRan] = useState<RanWith | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest(`${ENDPOINTS.CREDITORS.ACCOUNTS}?page_size=1000`)
      .then((res) => {
        const body = unwrap<Supplier[] | { results?: Supplier[] }>(res);
        const list = Array.isArray(body) ? body : body?.results ?? [];
        setSuppliers([...list].sort((a, b) => (a.name || '').localeCompare(b.name || '')));
      })
      .catch(() => setSuppliers([]));
  }, []);

  // Users in name order, as the backend orders the salesman range.
  const users = [...salesmen.users].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const userLabel = (username: string) => users.find((u) => u.username === username)?.name || username;
  const masterOptions: [string, string][] = [
    ...salesmen.users.map((u) => [`u:${u.id}`, salesmen.label(`u:${u.id}`)] as [string, string]),
    ...salesmen.areas.map((a) => [`a:${a.number}`, salesmen.label(`a:${a.number}`)] as [string, string]),
    ['none', 'Unallocated'],
  ];

  const userRangeError =
    kind === 'detailed' && startUser && endUser && userLabel(startUser).toLowerCase() > userLabel(endUser).toLowerCase()
      ? 'Start salesman must come before the end salesman (by name).'
      : '';
  const dateRangeError = kind === 'detailed' && startDate > endDate ? 'Start date must be on or before the end date.' : '';
  const needsMaster = kind === 'masterfile' && !allSalesmen && masterKeys.size === 0;
  const blocked = !!userRangeError || !!dateRangeError || needsMaster;

  const toggleMaster = (k: string) =>
    setMasterKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const run = async () => {
    if (blocked) return setError(userRangeError || dateRangeError || 'Select at least one salesman.');
    setLoading(true);
    setError('');
    const p = new URLSearchParams({ type: kind });
    if (kind === 'ytd') {
      p.set('report_date', reportDate);
      p.set('include_zero', includeZero ? 'yes' : 'no');
    }
    if (kind === 'detailed') {
      p.set('start_date', startDate);
      p.set('end_date', endDate);
      p.set('mode', mode);
      p.set('by_dept', byDept ? 'yes' : 'no');
      p.set('values', values);
      if (startUser) p.set('start_user', startUser);
      if (endUser) p.set('end_user', endUser);
      if (supplier) p.set('supplier', supplier);
    }
    const keys = allSalesmen ? null : Array.from(masterKeys);
    if (kind === 'masterfile' && keys) p.set('salesmen', keys.join(','));
    try {
      const data = unwrap<unknown>(await apiRequest(`/api/v1/debtors/area-user-report/?${p}`));
      setResult({ kind, data } as Result);
      setRan({ reportDate, includeZero, startUser, endUser, includeGp, values, supplier, masterKeys: keys });
    } catch (err) {
      setError(apiErrorText(err, 'Failed to generate the area/user report'));
    } finally {
      setLoading(false);
    }
  };

  const supplierName = (id: string) => suppliers.find((s) => String(s.id) === id)?.name || id;

  // ---------- print / CSV ----------
  const getReport = (): ReportDocument => {
    if (!result || !ran) throw new Error('No report');

    if (result.kind === 'ytd') {
      const d = result.data;
      return {
        title: 'Area/User Report – Year to Date',
        fileName: 'debtors-area-user-ytd',
        filters: [
          ['Date on report', fmtDate(ran.reportDate)],
          ['Period', `${fmtDate(d.start_date)} to ${fmtDate(d.end_date)}`],
          ['Report on zero sales', ran.includeZero ? 'Yes' : 'No'],
        ],
        columns: [
          { label: 'User / Salesman' },
          ...d.months.map((m) => ({ label: m.label, align: 'right' as const })),
          { label: 'Total YTD', align: 'right' },
        ],
        rows: d.rows.map((r) => [r.salesman, ...r.months.map(fmtMoney), fmtMoney(r.total)]),
        totals: ['Grand total', ...d.month_totals.map(fmtMoney), fmtMoney(d.grand_total)],
      };
    }

    if (result.kind === 'detailed') {
      const d = result.data;
      const detailed = d.mode === 'detailed';
      const gp = ran.includeGp;
      const columns: ReportColumn[] = [
        ...(detailed ? [{ label: 'Date' }, { label: 'Time' }] : []),
        { label: 'Stock Item' },
        { label: 'Description' },
        { label: 'Qty', align: 'right' },
        { label: 'Value', align: 'right' },
        ...(gp ? [{ label: 'GP', align: 'right' as const }, { label: 'GP %', align: 'right' as const }] : []),
        ...(detailed ? [{ label: 'Trans' }, { label: 'Account' }] : []),
      ];
      const width = columns.length;
      const lead = detailed ? 3 : 1; // columns before the label in subtotal rows
      const nums = (s: Sums): CellValue[] => [qty(s.qty), fmtMoney(s.value), ...(gp ? [fmtMoney(s.gp), fmtPct(s.gp_pct)] : [])];
      const labelRow = (label: string, s?: Sums): CellValue[] => {
        const row: CellValue[] = [...Array(lead).fill(''), label];
        if (s) row.push(...nums(s));
        return [...row, ...Array(width - row.length).fill('')];
      };
      const rows: CellValue[][] = [];
      for (const sm of d.salesmen) {
        rows.push(labelRow(`Salesman: ${sm.salesman}`));
        for (const sec of sm.sections) {
          if (sec.department) rows.push(labelRow(`Department ${sec.department}`));
          for (const r of sec.rows) {
            rows.push([
              ...(detailed ? [fmtDate(r.date), r.time] : []),
              r.stock_code,
              r.description,
              ...nums(r),
              ...(detailed ? [r.doc, r.account] : []),
            ]);
          }
          if (sec.department) rows.push(labelRow(`Subtotal ${sec.department}`, sec.totals));
        }
        rows.push(labelRow(`Total ${sm.salesman}`, sm.totals));
      }
      return {
        title: `Area/User Report – ${detailed ? 'Detailed' : 'Totals'}`,
        fileName: 'debtors-area-user-detailed',
        filters: [
          ['Period', `${fmtDate(d.start_date)} to ${fmtDate(d.end_date)}`],
          ['Salesmen', `${ran.startUser ? userLabel(ran.startUser) : 'First'} to ${ran.endUser ? userLabel(ran.endUser) : 'Last'}`],
          ['Values', VALUE_LABELS[ran.values]],
          ['Supplier', ran.supplier ? supplierName(ran.supplier) : 'All'],
          ['Totals by department', d.by_dept ? 'Yes' : 'No'],
        ],
        columns,
        rows,
        totals: labelRow('Grand total', d.totals),
      };
    }

    const d = result.data;
    const cells = (r: MasterRow): CellValue[] => [
      r.accounts,
      fmtMoney(r.sales_mtd),
      fmtMoney(r.profit_mtd),
      fmtPct(r.gp_pct_mtd),
      fmtMoney(r.sales_ytd),
      fmtMoney(r.profit_ytd),
      fmtPct(r.gp_pct_ytd),
    ];
    return {
      title: 'Area/User Report – Masterfile',
      fileName: 'debtors-area-user-masterfile',
      filters: [
        ['Date on report', fmtDate(ran.reportDate)],
        [
          'Salesmen',
          ran.masterKeys
            ? ran.masterKeys.map((k) => (k === 'none' ? 'Unallocated' : salesmen.label(k))).join(', ')
            : 'All',
        ],
      ],
      columns: [
        { label: 'Area / Salesman' },
        { label: 'Accounts', align: 'right' },
        { label: 'Sales MTD', align: 'right' },
        { label: 'Profit MTD', align: 'right' },
        { label: 'GP % MTD', align: 'right' },
        { label: 'Sales YTD', align: 'right' },
        { label: 'Profit YTD', align: 'right' },
        { label: 'GP % YTD', align: 'right' },
      ],
      rows: d.rows.map((r) => [r.salesman, ...cells(r)]),
      totals: ['Total', ...cells(d.totals)],
    };
  };

  const isEmpty =
    !result ||
    (result.kind === 'detailed' ? result.data.count === 0 : result.data.rows.length === 0);

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div>
        <label className={labelCls}>Report</label>
        <div className="flex flex-wrap gap-6 py-1">
          {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="radio" checked={kind === k} onChange={() => setKind(k)} />
              {KIND_LABELS[k]}
            </label>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 border-t pt-4">
        {kind !== 'detailed' && (
          <Field label="Date on report">
            <input type="date" className={inputCls} value={reportDate} max={todayIso()} onChange={(e) => setReportDate(e.target.value)} />
          </Field>
        )}
        {kind === 'ytd' && (
          <Field label="Report on zero sales">
            <YesNo value={includeZero} onChange={setIncludeZero} />
          </Field>
        )}
        {kind === 'detailed' && (
          <>
            <Field label="Start salesman">
              <select className={inputCls} value={startUser} onChange={(e) => setStartUser(e.target.value)}>
                <option value="">First salesman</option>
                {users.map((u) => (
                  <option key={u.id} value={u.username}>{u.name}</option>
                ))}
              </select>
            </Field>
            <Field label="End salesman">
              <select className={inputCls} value={endUser} onChange={(e) => setEndUser(e.target.value)}>
                <option value="">Last salesman</option>
                {users.map((u) => (
                  <option key={u.id} value={u.username}>{u.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Report type">
              <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="detailed">Detailed (who sold it)</option>
                <option value="totals">Totals (per stock item)</option>
              </select>
            </Field>
            <Field label="Start date">
              <input type="date" className={inputCls} value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="End date">
              <input type="date" className={inputCls} value={endDate} min={startDate} max={todayIso()} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <Field label="Sort totals by department">
              <YesNo value={byDept} onChange={setByDept} />
            </Field>
            <Field label="Include GP">
              <YesNo value={includeGp} onChange={setIncludeGp} />
            </Field>
            <Field label="Which values">
              <select className={inputCls} value={values} onChange={(e) => setValues(e.target.value as Values)}>
                <option value="both">Cash and accounts</option>
                <option value="cash">Cash</option>
                <option value="account">Accounts</option>
              </select>
            </Field>
            <Field label="Suppliers">
              <select className={inputCls} value={supplier} onChange={(e) => setSupplier(e.target.value)}>
                <option value="">All suppliers</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.supplier_number ? `${s.supplier_number} – ` : ''}
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {kind === 'masterfile' && (
          <div className="sm:col-span-2">
            <div className="flex items-center gap-4 mb-1">
              <span className="text-sm font-medium text-gray-700">Salesmen</span>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={allSalesmen} onChange={() => setAllSalesmen(!allSalesmen)} />
                All
              </label>
            </div>
            {!allSalesmen && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-48 overflow-y-auto border rounded p-2">
                {masterOptions.map(([k, label]) => (
                  <label key={k} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={masterKeys.has(k)} onChange={() => toggleMaster(k)} />
                    {label}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {(userRangeError || dateRangeError) && <p className="text-sm text-red-600">{userRangeError || dateRangeError}</p>}

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || blocked}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Generating…' : 'Generate Report'}
        </button>
        {result && <ReportActions className="ml-auto" getReport={getReport} disabled={isEmpty} />}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {result && ran && (
        <div className="overflow-x-auto max-h-128 overflow-y-auto border rounded-lg">
          {isEmpty ? (
            <p className="px-3 py-8 text-center text-gray-500 text-sm">No sales match these options</p>
          ) : (
            <ResultTable result={result} includeGp={ran.includeGp} />
          )}
        </div>
      )}
    </div>
  );
}

function ResultTable({ result, includeGp }: { result: Result; includeGp: boolean }) {
  const foot = 'bg-gray-100 font-bold border-t-2';
  const headRow = (labels: [string, boolean][]) => (
    <thead className="bg-gray-50 border-b sticky top-0">
      <tr>
        {labels.map(([l, right]) => (
          <th key={l} className={`${th} ${right ? R : 'text-left'}`}>{l}</th>
        ))}
      </tr>
    </thead>
  );

  if (result.kind === 'ytd') {
    const d = result.data;
    return (
      <table className="w-full text-sm">
        {headRow([['User / Salesman', false], ...d.months.map((m) => [m.label, true] as [string, boolean]), ['Total YTD', true]])}
        <tbody>
          {d.rows.map((r) => (
            <tr key={r.username || '-'} className="border-b hover:bg-gray-50">
              <td className={td}>{r.salesman}</td>
              {r.months.map((v, i) => (
                <td key={i} className={`${td} ${R}`}><Money v={v} /></td>
              ))}
              <td className={`${td} ${R}`}><Money v={r.total} bold /></td>
            </tr>
          ))}
        </tbody>
        <tfoot className={foot}>
          <tr>
            <td className={td}>Grand total</td>
            {d.month_totals.map((v, i) => (
              <td key={i} className={`${td} ${R}`}><Money v={v} /></td>
            ))}
            <td className={`${td} ${R}`}><Money v={d.grand_total} /></td>
          </tr>
        </tfoot>
      </table>
    );
  }

  if (result.kind === 'detailed') {
    const d = result.data;
    const detailed = d.mode === 'detailed';
    const lead = detailed ? 4 : 2;
    const cols = lead + 2 + (includeGp ? 2 : 0) + (detailed ? 2 : 0);
    const sumCells = (s: Sums) => (
      <>
        <td className={`${td} ${R}`}>{qty(s.qty)}</td>
        <td className={`${td} ${R}`}><Money v={s.value} /></td>
        {includeGp && <td className={`${td} ${R}`}><Money v={s.gp} /></td>}
        {includeGp && <td className={`${td} ${R}`}>{fmtPct(s.gp_pct)}</td>}
        {detailed && <td className={td} colSpan={2} />}
      </>
    );
    return (
      <table className="w-full text-sm">
        {headRow([
          ...(detailed ? ([['Date', false], ['Time', false]] as [string, boolean][]) : []),
          ['Stock Item', false], ['Description', false], ['Qty', true], ['Value', true],
          ...(includeGp ? ([['GP', true], ['GP %', true]] as [string, boolean][]) : []),
          ...(detailed ? ([['Trans', false], ['Account', false]] as [string, boolean][]) : []),
        ])}
        <tbody>
          {d.salesmen.map((sm) => (
            <Fragment key={sm.username || '-'}>
              <tr className="bg-blue-50 border-b">
                <td colSpan={cols} className={`${td} font-semibold text-blue-900`}>Salesman: {sm.salesman}</td>
              </tr>
              {sm.sections.map((sec, si) => (
                <Fragment key={sec.department ?? si}>
                  {sec.department && (
                    <tr className="border-b">
                      <td colSpan={cols} className={`${td} font-medium text-gray-700`}>Department {sec.department}</td>
                    </tr>
                  )}
                  {sec.rows.map((r, i) => (
                    <tr key={i} className="border-b hover:bg-gray-50">
                      {detailed && <td className={td}>{fmtDate(r.date)}</td>}
                      {detailed && <td className={td}>{r.time}</td>}
                      <td className={td}>{r.stock_code}</td>
                      <td className={td}>{r.description}</td>
                      <td className={`${td} ${R}`}>{qty(r.qty)}</td>
                      <td className={`${td} ${R}`}><Money v={r.value} /></td>
                      {includeGp && <td className={`${td} ${R}`}><Money v={r.gp} /></td>}
                      {includeGp && <td className={`${td} ${R}`}>{fmtPct(r.gp_pct)}</td>}
                      {detailed && <td className={td}>{r.doc}</td>}
                      {detailed && <td className={td}>{r.account}</td>}
                    </tr>
                  ))}
                  {sec.department && (
                    <tr className="bg-gray-50 border-b font-medium">
                      <td colSpan={lead} className={td}>Subtotal {sec.department}</td>
                      {sumCells(sec.totals)}
                    </tr>
                  )}
                </Fragment>
              ))}
              <tr className="bg-gray-50 border-b-2 font-semibold">
                <td colSpan={lead} className={td}>Total {sm.salesman}</td>
                {sumCells(sm.totals)}
              </tr>
            </Fragment>
          ))}
        </tbody>
        <tfoot className={foot}>
          <tr>
            <td colSpan={lead} className={td}>Grand total</td>
            {sumCells(d.totals)}
          </tr>
        </tfoot>
      </table>
    );
  }

  const d = result.data;
  const cells = (r: MasterRow) => (
    <>
      <td className={`${td} ${R}`}>{r.accounts}</td>
      <td className={`${td} ${R}`}><Money v={r.sales_mtd} /></td>
      <td className={`${td} ${R}`}><Money v={r.profit_mtd} /></td>
      <td className={`${td} ${R}`}>{fmtPct(r.gp_pct_mtd)}</td>
      <td className={`${td} ${R}`}><Money v={r.sales_ytd} bold /></td>
      <td className={`${td} ${R}`}><Money v={r.profit_ytd} /></td>
      <td className={`${td} ${R}`}>{fmtPct(r.gp_pct_ytd)}</td>
    </>
  );
  return (
    <table className="w-full text-sm">
      {headRow([
        ['Area / Salesman', false], ['Accounts', true], ['Sales MTD', true], ['Profit MTD', true], ['GP % MTD', true],
        ['Sales YTD', true], ['Profit YTD', true], ['GP % YTD', true],
      ])}
      <tbody>
        {d.rows.map((r) => (
          <tr key={r.key || '-'} className="border-b hover:bg-gray-50">
            <td className={td}>{r.salesman}</td>
            {cells(r)}
          </tr>
        ))}
      </tbody>
      <tfoot className={foot}>
        <tr>
          <td className={td}>Total</td>
          {cells(d.totals)}
        </tr>
      </tfoot>
    </table>
  );
}
