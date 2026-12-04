'use client';

import { Fragment, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import DebtorSearch, { type DebtorLookup } from '@/components/debtors/enquiries/DebtorSearch';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, fmtPct, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';

type Kind = 'current' | 'ytd' | 'detailed' | 'cash_account';
type Num = string | number;

interface Department {
  id: number;
  number: number;
  name: string;
}

interface CurrentRow {
  number: number | null;
  name: string;
  qty: Num;
  sales: Num;
  cost: Num;
  gp: Num;
  gp_pct: number;
  pct_of_total: number;
  vat?: Num;
  sales_incl?: Num;
}
interface CurrentData {
  start_date: string;
  end_date: string;
  include_vat: boolean;
  rows: CurrentRow[];
  totals: Omit<CurrentRow, 'number' | 'name' | 'pct_of_total'>;
}

interface YtdData {
  start_date: string;
  end_date: string;
  months: { month: number; label: string }[];
  rows: { number: number | null; name: string; months: Num[]; total: Num }[];
  month_totals: Num[];
  grand_total: Num;
}

interface DetailRow {
  stock_code: string;
  description: string;
  qty: Num;
  value: Num;
  gp: Num;
  gp_pct: number;
  doc_type?: string;
  doc?: string;
  customer?: string;
  date?: string;
}
interface DetailTotals {
  qty: Num;
  value: Num;
  gp: Num;
  gp_pct: number;
}
interface DetailedData {
  start_date: string;
  end_date: string;
  mode: 'detailed' | 'totals';
  departments: { number: number | null; name: string; rows: DetailRow[]; totals: DetailTotals }[];
  totals: DetailTotals;
}

interface CashAccountRow {
  number: number | null;
  name: string;
  cash: Num;
  account: Num;
  total: Num;
  gp: Num;
  gp_pct: number;
  pct_of_total: number;
  qty?: Num;
}
interface CashAccountData {
  start_date: string;
  end_date: string;
  include_qty: boolean;
  rows: CashAccountRow[];
  totals: Omit<CashAccountRow, 'number' | 'name' | 'pct_of_total'>;
}

type Result =
  | { kind: 'current'; data: CurrentData }
  | { kind: 'ytd'; data: YtdData }
  | { kind: 'detailed'; data: DetailedData; account: DebtorLookup | null }
  | { kind: 'cash_account'; data: CashAccountData };

const KIND_LABELS: Record<Kind, string> = {
  current: 'Current',
  ytd: 'Year to date',
  detailed: 'Detailed analysis',
  cash_account: 'Cash / account sales',
};
const DOC_LABELS: Record<string, string> = { IN: 'Invoice', CS: 'Cash sale', RT: 'Return', CN: 'Credit note' };

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const fmtDate = (d?: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');
const deptLabel = (number: number | null, name: string) => (number == null ? name : `${number} – ${name}`);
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

function DeptSelect({
  value,
  onChange,
  departments,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  departments: Department[];
  placeholder: string;
}) {
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {departments.map((d) => (
        <option key={d.id} value={String(d.number)}>
          {d.number} – {d.name}
        </option>
      ))}
    </select>
  );
}

export default function DepartmentAnalysisReport() {
  const [kind, setKind] = useState<Kind>('current');
  const [departments, setDepartments] = useState<Department[]>([]);
  const [reportDate, setReportDate] = useState(todayIso);
  const [includeZero, setIncludeZero] = useState(false);
  const [includeVat, setIncludeVat] = useState(false);
  const [startDept, setStartDept] = useState('');
  const [endDept, setEndDept] = useState('');
  const [mode, setMode] = useState<'detailed' | 'totals'>('detailed');
  const [specificAccount, setSpecificAccount] = useState(false);
  const [account, setAccount] = useState<DebtorLookup | null>(null);
  const [startDate, setStartDate] = useState(() => `${todayIso().slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(todayIso);
  const [includeQty, setIncludeQty] = useState(true);

  const [result, setResult] = useState<Result | null>(null);
  // Options the shown report was generated with (used in print/CSV headers).
  const [ran, setRan] = useState({ reportDate: '', includeZero: false, startDept: '', endDept: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest(`${ENDPOINTS.SETTINGS.DEPARTMENTS}?page_size=1000`)
      .then((res) => {
        const body = unwrap<Department[] | { results?: Department[] }>(res);
        const list = Array.isArray(body) ? body : body?.results ?? [];
        setDepartments([...list].sort((a, b) => a.number - b.number));
      })
      .catch(() => setDepartments([]));
  }, []);

  const deptRangeError =
    kind === 'detailed' && startDept && endDept && Number(startDept) > Number(endDept)
      ? 'Start department must not be after the end department.'
      : '';
  const dateRangeError = kind === 'cash_account' && startDate > endDate ? 'Start date must be on or before the end date.' : '';
  const needsAccount = kind === 'detailed' && specificAccount && !account;
  const blocked = !!deptRangeError || !!dateRangeError || needsAccount;

  const run = async () => {
    if (blocked) return setError(deptRangeError || dateRangeError || 'Select an account.');
    setLoading(true);
    setError('');
    const p = new URLSearchParams({ type: kind });
    if (kind !== 'cash_account') p.set('report_date', reportDate);
    if (kind === 'current') {
      p.set('include_zero', includeZero ? 'yes' : 'no');
      p.set('include_vat', includeVat ? 'yes' : 'no');
      if (startDept) p.set('start_dept', startDept);
    }
    if (kind === 'ytd') p.set('include_zero', includeZero ? 'yes' : 'no');
    if (kind === 'detailed') {
      p.set('mode', mode);
      if (startDept) p.set('start_dept', startDept);
      if (endDept) p.set('end_dept', endDept);
      if (specificAccount && account) p.set('account', String(account.account_number));
    }
    if (kind === 'cash_account') {
      p.set('start_date', startDate);
      p.set('end_date', endDate);
      p.set('include_qty', includeQty ? 'yes' : 'no');
    }
    try {
      const data = unwrap<unknown>(await apiRequest(`/api/v1/debtors/department-analysis/?${p}`));
      if (kind === 'detailed') setResult({ kind, data: data as DetailedData, account: specificAccount ? account : null });
      else setResult({ kind, data } as Result);
      setRan({ reportDate, includeZero, startDept, endDept });
    } catch (err) {
      setError(apiErrorText(err, 'Failed to generate the department analysis'));
    } finally {
      setLoading(false);
    }
  };

  // ---------- print / CSV ----------
  const getReport = (): ReportDocument => {
    if (!result) throw new Error('No report');
    const period = `${fmtDate(result.data.start_date)} to ${fmtDate(result.data.end_date)}`;
    const base = { fileName: `debtors-department-${result.kind}` };

    if (result.kind === 'current') {
      const d = result.data;
      const vat = d.include_vat;
      const columns: ReportColumn[] = [
        { label: 'Department' },
        { label: 'Qty', align: 'right' },
        { label: 'Sales (excl)', align: 'right' },
        ...(vat ? [{ label: 'VAT', align: 'right' as const }, { label: 'Sales (incl)', align: 'right' as const }] : []),
        { label: 'Cost', align: 'right' },
        { label: 'GP', align: 'right' },
        { label: 'GP %', align: 'right' },
        { label: '% of Total', align: 'right' },
      ];
      const cells = (r: Omit<CurrentRow, 'number' | 'name' | 'pct_of_total'>, pct: string): CellValue[] => [
        qty(r.qty),
        fmtMoney(r.sales),
        ...(vat ? [fmtMoney(r.vat), fmtMoney(r.sales_incl)] : []),
        fmtMoney(r.cost),
        fmtMoney(r.gp),
        fmtPct(r.gp_pct),
        pct,
      ];
      return {
        ...base,
        title: 'Department Analysis – Current',
        filters: [
          ['Date on report', fmtDate(ran.reportDate)],
          ['Period', period],
          ['Start department', ran.startDept || 'First'],
          ['Report on zero sales', ran.includeZero ? 'Yes' : 'No'],
          ['Include VAT', vat ? 'Yes' : 'No'],
        ],
        columns,
        rows: d.rows.map((r) => [deptLabel(r.number, r.name), ...cells(r, fmtPct(r.pct_of_total))]),
        totals: ['Total', ...cells(d.totals, fmtPct(100))],
      };
    }

    if (result.kind === 'ytd') {
      const d = result.data;
      return {
        ...base,
        title: 'Department Analysis – Year to Date',
        filters: [
          ['Date on report', fmtDate(ran.reportDate)],
          ['Period', period],
          ['Report on zero sales', ran.includeZero ? 'Yes' : 'No'],
        ],
        columns: [
          { label: 'Department' },
          ...d.months.map((m) => ({ label: m.label, align: 'right' as const })),
          { label: 'Total', align: 'right' },
        ],
        rows: d.rows.map((r) => [deptLabel(r.number, r.name), ...r.months.map(fmtMoney), fmtMoney(r.total)]),
        totals: ['Grand total', ...d.month_totals.map(fmtMoney), fmtMoney(d.grand_total)],
      };
    }

    if (result.kind === 'detailed') {
      const d = result.data;
      const detailed = d.mode === 'detailed';
      const width = detailed ? 10 : 6;
      const pad = (cells: CellValue[]) => [...cells, ...Array(width - cells.length).fill('')];
      const rows: CellValue[][] = [];
      for (const dept of d.departments) {
        rows.push(pad([`Department ${deptLabel(dept.number, dept.name)}`]));
        for (const r of dept.rows) {
          rows.push([
            r.stock_code,
            r.description,
            qty(r.qty),
            fmtMoney(r.value),
            fmtMoney(r.gp),
            fmtPct(r.gp_pct),
            ...(detailed ? [`${r.doc_type ?? ''} ${r.doc ?? ''}`.trim(), r.customer ?? '', fmtDate(r.date), DOC_LABELS[r.doc_type ?? ''] ?? ''] : []),
          ]);
        }
        rows.push(pad(['', `Subtotal – ${dept.name}`, qty(dept.totals.qty), fmtMoney(dept.totals.value), fmtMoney(dept.totals.gp), fmtPct(dept.totals.gp_pct)]));
      }
      return {
        ...base,
        title: `Department Analysis – ${detailed ? 'Detailed' : 'Totals'}`,
        filters: [
          ['Date on report', fmtDate(ran.reportDate)],
          ['Period', period],
          ['Departments', `${ran.startDept || 'First'} to ${ran.endDept || 'Last'}`],
          ['Account', result.account ? `${result.account.account_number} – ${result.account.name}` : 'All'],
        ],
        columns: [
          { label: 'Stock Item' },
          { label: 'Details' },
          { label: 'Qty Sold', align: 'right' },
          { label: 'Value', align: 'right' },
          { label: 'GP', align: 'right' },
          { label: 'GP %', align: 'right' },
          ...(detailed ? [{ label: 'Trans' }, { label: 'Customer' }, { label: 'Date' }, { label: 'Type' }] : []),
        ],
        rows,
        totals: pad(['', 'Grand total', qty(d.totals.qty), fmtMoney(d.totals.value), fmtMoney(d.totals.gp), fmtPct(d.totals.gp_pct)]),
      };
    }

    const d = result.data;
    const withQty = d.include_qty;
    const cells = (r: Omit<CashAccountRow, 'number' | 'name' | 'pct_of_total'>, pct: string): CellValue[] => [
      fmtMoney(r.cash),
      fmtMoney(r.account),
      fmtMoney(r.total),
      fmtMoney(r.gp),
      fmtPct(r.gp_pct),
      pct,
      ...(withQty ? [qty(r.qty ?? 0)] : []),
    ];
    return {
      ...base,
      title: 'Department Analysis – Cash / Account Sales',
      filters: [
        ['Period', period],
        ['Include quantities', withQty ? 'Yes' : 'No'],
      ],
      columns: [
        { label: 'Department' },
        { label: 'Cash Sales', align: 'right' },
        { label: 'Account Sales', align: 'right' },
        { label: 'Total Sales', align: 'right' },
        { label: 'GP', align: 'right' },
        { label: 'GP %', align: 'right' },
        { label: '% of Total', align: 'right' },
        ...(withQty ? [{ label: 'Total Qty', align: 'right' as const }] : []),
      ],
      rows: d.rows.map((r) => [deptLabel(r.number, r.name), ...cells(r, fmtPct(r.pct_of_total))]),
      totals: ['Total', ...cells(d.totals, fmtPct(100))],
    };
  };

  const isEmpty = (() => {
    if (!result) return true;
    if (result.kind === 'detailed') return result.data.departments.length === 0;
    return result.data.rows.length === 0;
  })();

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div>
        <label className={labelCls}>Analysis</label>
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
        {kind !== 'cash_account' && (
          <Field label="Date on report">
            <input type="date" className={inputCls} value={reportDate} max={todayIso()} onChange={(e) => setReportDate(e.target.value)} />
          </Field>
        )}
        {kind === 'current' && (
          <>
            <Field label="Start department">
              <DeptSelect value={startDept} onChange={setStartDept} departments={departments} placeholder="First department" />
            </Field>
            <Field label="Report on zero sales">
              <YesNo value={includeZero} onChange={setIncludeZero} />
            </Field>
            <Field label="Include VAT values per department">
              <YesNo value={includeVat} onChange={setIncludeVat} />
            </Field>
          </>
        )}
        {kind === 'ytd' && (
          <Field label="Report on zero sales">
            <YesNo value={includeZero} onChange={setIncludeZero} />
          </Field>
        )}
        {kind === 'detailed' && (
          <>
            <Field label="Start at department">
              <DeptSelect value={startDept} onChange={setStartDept} departments={departments} placeholder="First department" />
            </Field>
            <Field label="End at department">
              <DeptSelect value={endDept} onChange={setEndDept} departments={departments} placeholder="Last department" />
            </Field>
            <Field label="Detailed or totals">
              <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="detailed">Detailed (each transaction)</option>
                <option value="totals">Totals (per stock item)</option>
              </select>
            </Field>
            <Field label="Specific account">
              <YesNo
                value={specificAccount}
                onChange={(v) => {
                  setSpecificAccount(v);
                  if (!v) setAccount(null);
                }}
              />
            </Field>
            {specificAccount && (
              <div className="sm:col-span-2">
                <label className={labelCls}>Account</label>
                <DebtorSearch onSelect={setAccount} onClear={() => setAccount(null)} />
              </div>
            )}
          </>
        )}
        {kind === 'cash_account' && (
          <>
            <Field label="Start date">
              <input type="date" className={inputCls} value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="End date">
              <input type="date" className={inputCls} value={endDate} min={startDate} max={todayIso()} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <Field label="Include quantities per department">
              <YesNo value={includeQty} onChange={setIncludeQty} />
            </Field>
          </>
        )}
      </div>
      {(deptRangeError || dateRangeError) && <p className="text-sm text-red-600">{deptRangeError || dateRangeError}</p>}
      {kind !== 'cash_account' && kind !== 'ytd' && (
        <p className="text-xs text-gray-500">Covers the month to the date on report.</p>
      )}

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || blocked}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Generating…' : 'Generate Report'}
        </button>
        {result && (
          <>
            <p className="text-sm text-gray-600">
              {KIND_LABELS[result.kind]} · {fmtDate(result.data.start_date)} to {fmtDate(result.data.end_date)}
            </p>
            <ReportActions className="ml-auto" getReport={getReport} disabled={isEmpty} />
          </>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {result && (
        <div className="overflow-x-auto max-h-128 overflow-y-auto border rounded-lg">
          {isEmpty ? (
            <p className="px-3 py-8 text-center text-gray-500 text-sm">No sales match these options</p>
          ) : (
            <ResultTable result={result} />
          )}
        </div>
      )}
    </div>
  );
}

function ResultTable({ result }: { result: Result }) {
  const head = (labels: [string, boolean][]) => (
    <thead className="bg-gray-50 border-b sticky top-0">
      <tr>
        {labels.map(([l, right]) => (
          <th key={l} className={`${th} ${right ? R : 'text-left'}`}>
            {l}
          </th>
        ))}
      </tr>
    </thead>
  );
  const foot = 'bg-gray-100 font-bold border-t-2';

  if (result.kind === 'current') {
    const { rows, totals, include_vat: vat } = result.data;
    const nums = (r: Omit<CurrentRow, 'number' | 'name' | 'pct_of_total'>) => (
      <>
        <td className={`${td} ${R}`}>{qty(r.qty)}</td>
        <td className={`${td} ${R}`}><Money v={r.sales} /></td>
        {vat && <td className={`${td} ${R}`}><Money v={r.vat} /></td>}
        {vat && <td className={`${td} ${R}`}><Money v={r.sales_incl} /></td>}
        <td className={`${td} ${R}`}><Money v={r.cost} /></td>
        <td className={`${td} ${R}`}><Money v={r.gp} /></td>
        <td className={`${td} ${R}`}>{fmtPct(r.gp_pct)}</td>
      </>
    );
    return (
      <table className="w-full text-sm">
        {head([
          ['Department', false], ['Qty', true], ['Sales (excl)', true],
          ...(vat ? ([['VAT', true], ['Sales (incl)', true]] as [string, boolean][]) : []),
          ['Cost', true], ['GP', true], ['GP %', true], ['% of Total', true],
        ])}
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.number}-${r.name}`} className="border-b hover:bg-gray-50">
              <td className={td}>{deptLabel(r.number, r.name)}</td>
              {nums(r)}
              <td className={`${td} ${R}`}>{fmtPct(r.pct_of_total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className={foot}>
          <tr>
            <td className={td}>Total</td>
            {nums(totals)}
            <td className={`${td} ${R}`}>{fmtPct(100)}</td>
          </tr>
        </tfoot>
      </table>
    );
  }

  if (result.kind === 'ytd') {
    const d = result.data;
    return (
      <table className="w-full text-sm">
        {head([['Department', false], ...d.months.map((m) => [m.label, true] as [string, boolean]), ['Total', true]])}
        <tbody>
          {d.rows.map((r) => (
            <tr key={`${r.number}-${r.name}`} className="border-b hover:bg-gray-50">
              <td className={td}>{deptLabel(r.number, r.name)}</td>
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
    const cols = detailed ? 9 : 6;
    const totalCells = (t: DetailTotals) => (
      <>
        <td className={`${td} ${R}`}>{qty(t.qty)}</td>
        <td className={`${td} ${R}`}><Money v={t.value} /></td>
        <td className={`${td} ${R}`}><Money v={t.gp} /></td>
        <td className={`${td} ${R}`}>{fmtPct(t.gp_pct)}</td>
        {detailed && <td className={td} colSpan={3} />}
      </>
    );
    return (
      <table className="w-full text-sm">
        {head([
          ['Stock Item', false], ['Details', false], ['Qty Sold', true], ['Value', true], ['GP', true], ['GP %', true],
          ...(detailed ? ([['Trans', false], ['Customer', false], ['Date', false]] as [string, boolean][]) : []),
        ])}
        <tbody>
          {d.departments.map((dept) => (
            <Fragment key={`${dept.number}-${dept.name}`}>
              <tr className="bg-blue-50 border-b">
                <td colSpan={cols} className={`${td} font-semibold text-blue-900`}>
                  Department {deptLabel(dept.number, dept.name)}
                </td>
              </tr>
              {dept.rows.map((r, i) => (
                <tr key={i} className="border-b hover:bg-gray-50">
                  <td className={td}>{r.stock_code}</td>
                  <td className={td}>{r.description}</td>
                  <td className={`${td} ${R}`}>{qty(r.qty)}</td>
                  <td className={`${td} ${R}`}><Money v={r.value} /></td>
                  <td className={`${td} ${R}`}><Money v={r.gp} /></td>
                  <td className={`${td} ${R}`}>{fmtPct(r.gp_pct)}</td>
                  {detailed && (
                    <>
                      <td className={td} title={DOC_LABELS[r.doc_type ?? '']}>
                        {r.doc_type} {r.doc}
                      </td>
                      <td className={td}>{r.customer}</td>
                      <td className={td}>{fmtDate(r.date)}</td>
                    </>
                  )}
                </tr>
              ))}
              <tr className="bg-gray-50 border-b-2 font-semibold">
                <td className={td} colSpan={2}>Subtotal – {dept.name}</td>
                {totalCells(dept.totals)}
              </tr>
            </Fragment>
          ))}
        </tbody>
        <tfoot className={foot}>
          <tr>
            <td className={td} colSpan={2}>Grand total</td>
            {totalCells(d.totals)}
          </tr>
        </tfoot>
      </table>
    );
  }

  const d = result.data;
  const withQty = d.include_qty;
  const nums = (r: Omit<CashAccountRow, 'number' | 'name' | 'pct_of_total'>, pct: number) => (
    <>
      <td className={`${td} ${R}`}><Money v={r.cash} /></td>
      <td className={`${td} ${R}`}><Money v={r.account} /></td>
      <td className={`${td} ${R}`}><Money v={r.total} bold /></td>
      <td className={`${td} ${R}`}><Money v={r.gp} /></td>
      <td className={`${td} ${R}`}>{fmtPct(r.gp_pct)}</td>
      <td className={`${td} ${R}`}>{fmtPct(pct)}</td>
      {withQty && <td className={`${td} ${R}`}>{qty(r.qty ?? 0)}</td>}
    </>
  );
  return (
    <table className="w-full text-sm">
      {head([
        ['Department', false], ['Cash Sales', true], ['Account Sales', true], ['Total Sales', true],
        ['GP', true], ['GP %', true], ['% of Total', true],
        ...(withQty ? ([['Total Qty', true]] as [string, boolean][]) : []),
      ])}
      <tbody>
        {d.rows.map((r) => (
          <tr key={`${r.number}-${r.name}`} className="border-b hover:bg-gray-50">
            <td className={td}>{deptLabel(r.number, r.name)}</td>
            {nums(r, r.pct_of_total)}
          </tr>
        ))}
      </tbody>
      <tfoot className={foot}>
        <tr>
          <td className={td}>Total</td>
          {nums(d.totals, 100)}
        </tr>
      </tfoot>
    </table>
  );
}
