'use client';

import { useDeferredValue, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader } from 'lucide-react';
import { stockControlApi } from '@/lib/stockControlApi';
import type { SalesmanItemsResponse, SalesmanSummary } from '@/lib/types/stockControl';
import { MonthlySalesTable } from '@/components/stock-control/enquiries/MonthlySalesTable';
import {
  DepartmentSelect,
  Field,
  MONTHS,
  SalesmanSelect,
  ShareBar,
  YearField,
  money,
  pct,
  qty,
  shareOf,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

/**
 * Debtors' Enquiry → Salesman Performance. The salesman on a sale is the
 * logged-in user who processed it (see the stock-control salesman enquiry).
 *
 * Options:
 *  - Monthly Sales Values: Jan–Dec value per salesman, total, % of year to date.
 *  - Items Sold per Salesman: value of each stock item sold by a salesman.
 *  - Quantities per User: quantity of each stock item sold by each user.
 */
type Option = 'monthly' | 'item-values' | 'item-quantities';

const OPTIONS: { id: Option; title: string; description: string }[] = [
  { id: 'monthly', title: 'Monthly Sales Values', description: 'January to December, total and % of year to date' },
  { id: 'item-values', title: 'Items Sold per Salesman', description: 'Sales value for each stock item' },
  { id: 'item-quantities', title: 'Quantities per User', description: 'Quantity of each stock item sold per user' },
];

const inputCls = 'px-3 py-2 border rounded-lg bg-white';
const stickyCell = 'sticky left-0 bg-white z-10';
const stickyHead = 'sticky left-0 bg-gray-50 z-10';

function Spinner() {
  return (
    <div className="flex items-center justify-center h-32">
      <Loader className="w-6 h-6 animate-spin text-blue-600" />
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-gray-500 text-center py-12">{children}</p>;
}

export default function SalesmanEnquiry() {
  const [option, setOption] = useState<Option>('monthly');
  const [year, setYear] = useState(new Date().getFullYear());
  const [salesman, setSalesman] = useState('');
  const [month, setMonth] = useState('');
  const [department, setDepartment] = useState('');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());

  const isItems = option !== 'monthly';

  return (
    <div className="space-y-6 p-6">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Salesman Performance</h2>
        <p className="text-sm text-gray-600 mt-1">
          A sale belongs to the user who was logged in when it was processed. Sales without a recorded user show as
          &quot;Unassigned&quot;.
        </p>
      </div>

      {/* Options */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {OPTIONS.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => setOption(o.id)}
            className={`p-3 rounded-lg border-2 text-left transition-all ${
              option === o.id ? 'border-blue-500 bg-blue-50' : 'border-gray-200 bg-white hover:border-blue-300'
            }`}
          >
            <h3 className="font-semibold text-gray-900 text-sm">{o.title}</h3>
            <p className="text-xs text-gray-600 mt-1">{o.description}</p>
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 flex flex-wrap items-end gap-4">
        <YearField value={year} onChange={setYear} />
        <SalesmanSelect value={salesman} onChange={setSalesman} allLabel="All salesmen" />
        {isItems && (
          <>
            <Field label="Month">
              <select value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls}>
                <option value="">Whole year</option>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            <DepartmentSelect value={department} onChange={setDepartment} />
            <Field label="Stock item">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Code or description"
                className={inputCls}
              />
            </Field>
          </>
        )}
      </div>

      {option === 'monthly' ? (
        <MonthlyValues year={year} salesman={salesman} onPickSalesman={setSalesman} />
      ) : (
        <ItemBreakdown
          mode={option === 'item-values' ? 'value' : 'quantity'}
          year={year}
          salesman={salesman}
          month={month ? Number(month) : undefined}
          department={department ? Number(department) : undefined}
          search={deferredSearch || undefined}
        />
      )}
    </div>
  );
}

/* ─────────────────────────── Monthly Sales Values ─────────────────────────── */

function MonthlyValues({
  year,
  salesman,
  onPickSalesman,
}: {
  year: number;
  salesman: string;
  onPickSalesman: (s: string) => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['salesman-analysis', year, salesman],
    queryFn: () => stockControlApi.enquiries.salesmanAnalysis({ year, salesman: salesman || undefined }),
    staleTime: 30 * 1000,
  });

  if (isLoading) return <Spinner />;
  if (isError || !data) return <Empty>Could not load salesman performance.</Empty>;

  if (salesman && data.months && data.ytd) {
    return (
      <MonthlySalesTable
        title={`${data.salesman_name || data.salesman} — ${data.year}`}
        months={data.months}
        ytd={data.ytd}
        showPctOfYtd
      />
    );
  }

  if (data.salesmen.length === 0) return <Empty>No sales in {data.year}</Empty>;
  return <MonthlyGrid year={data.year} salesmen={data.salesmen} onPickSalesman={onPickSalesman} />;
}

/** Salesmen × Jan–Dec value grid with year total and % of total year to date. */
function MonthlyGrid({
  year,
  salesmen,
  onPickSalesman,
}: {
  year: number;
  salesmen: SalesmanSummary[];
  onPickSalesman: (s: string) => void;
}) {
  const series = (s: SalesmanSummary) => Array.from({ length: 12 }, (_, i) => toNum(s.monthly_values?.[i]));
  const monthTotals = Array.from({ length: 12 }, (_, i) =>
    salesmen.reduce((sum, s) => sum + toNum(s.monthly_values?.[i]), 0)
  );
  const grandTotal = salesmen.reduce((sum, s) => sum + toNum(s.total_value), 0);
  const cell = 'py-2 px-3 text-right whitespace-nowrap';

  return (
    <div className="bg-white border border-gray-200 rounded-lg">
      <h3 className="text-lg font-semibold px-4 pt-4">Monthly sales values — {year}</h3>
      <div className="overflow-x-auto p-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50">
              <th className={`text-left py-2 px-3 font-medium text-gray-600 ${stickyHead}`}>Salesman</th>
              {MONTHS.map((m) => (
                <th key={m} className="text-right py-2 px-3 font-medium text-gray-600">
                  {m}
                </th>
              ))}
              <th className="text-right py-2 px-3 font-medium text-gray-600">Total</th>
              <th className="text-right py-2 px-3 font-medium text-gray-600">% of Total YTD</th>
            </tr>
          </thead>
          <tbody>
            {salesmen.map((s) => (
              <tr
                key={s.salesman ?? 'none'}
                className={`border-b hover:bg-gray-50 ${s.salesman ? 'cursor-pointer' : ''}`}
                onClick={() => s.salesman && onPickSalesman(s.salesman)}
              >
                <td className={`py-2 px-3 font-medium whitespace-nowrap ${stickyCell}`}>{s.name}</td>
                {series(s).map((v, i) => (
                  <td key={i} className={cell}>
                    {v ? money(v) : '-'}
                  </td>
                ))}
                <td className={`${cell} font-semibold`}>{money(s.total_value)}</td>
                <td className={cell}>{pct(s.pct_of_total_sales)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-100 font-bold">
              <td className={`py-2 px-3 ${stickyHead} bg-gray-100`}>Total</td>
              {monthTotals.map((v, i) => (
                <td key={i} className={cell}>
                  {money(v)}
                </td>
              ))}
              <td className={cell}>{money(grandTotal)}</td>
              <td className={cell}>{pct(grandTotal ? 100 : 0)}</td>
            </tr>
            <tr className="bg-gray-50 text-gray-600">
              <td className={`py-2 px-3 ${stickyHead}`}>% of YTD</td>
              {monthTotals.map((v, i) => (
                <td key={i} className={cell}>
                  {pct(shareOf(v, grandTotal))}
                </td>
              ))}
              <td className={cell}>{pct(grandTotal ? 100 : 0)}</td>
              <td className={cell} />
            </tr>
          </tfoot>
        </table>
        <p className="text-xs text-gray-500 mt-3 print:hidden">
          Click a salesman for their month-by-month breakdown with gross profit.
        </p>
      </div>
    </div>
  );
}

/* ───────────────────── Items per Salesman (value / quantity) ───────────────────── */

function ItemBreakdown({
  mode,
  year,
  salesman,
  month,
  department,
  search,
}: {
  mode: 'value' | 'quantity';
  year: number;
  salesman: string;
  month?: number;
  department?: number;
  search?: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['salesman-items', year, salesman, month, department, search],
    queryFn: () =>
      stockControlApi.enquiries.salesmanItems({
        year,
        salesman: salesman || undefined,
        month,
        department,
        search,
      }),
    staleTime: 30 * 1000,
  });

  if (isLoading) return <Spinner />;
  if (isError || !data) return <Empty>Could not load item sales.</Empty>;

  const period = `${month ? `${MONTHS[month - 1]} ` : ''}${data.year}`;
  if (data.rows.length === 0) return <Empty>No item sales for {period}</Empty>;

  // One salesman: a single item list. All salesmen: an item × salesman matrix.
  return data.salesman ? (
    <SingleSalesmanItems data={data} mode={mode} period={period} />
  ) : (
    <ItemMatrix data={data} mode={mode} period={period} />
  );
}

function SingleSalesmanItems({
  data,
  mode,
  period,
}: {
  data: SalesmanItemsResponse;
  mode: 'value' | 'quantity';
  period: string;
}) {
  const totalQty = toNum(data.totals.total_quantity);
  const title = `${mode === 'value' ? 'Items sold' : 'Quantities sold'} — ${data.salesman_name || data.salesman} — ${period}`;

  return (
    <div className="bg-white border border-gray-200 rounded-lg">
      <h3 className="text-lg font-semibold px-4 pt-4">{title}</h3>
      <div className="overflow-x-auto p-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50">
              <th className={`text-left ${th}`}>Stock Code</th>
              <th className={`text-left ${th}`}>Description</th>
              <th className={`text-right ${th}`}>Qty Sold</th>
              <th className={`text-right ${th}`}>Sales Value</th>
              <th className={`text-right ${th}`}>Gross Profit</th>
              <th className={`text-right ${th}`}>GP %</th>
              <th className={`text-right ${th}`}>{mode === 'value' ? '% of Sales' : '% of Qty'}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.stock_item_id} className="border-b hover:bg-gray-50">
                <td className={`${td} font-mono`}>{r.stock_item_id}</td>
                <td className={td}>{r.description}</td>
                <td className={`text-right ${td} ${mode === 'quantity' ? 'font-medium' : ''}`}>
                  {qty(r.total_quantity)}
                </td>
                <td className={`text-right ${td} ${mode === 'value' ? 'font-medium' : ''}`}>{money(r.total_value)}</td>
                <td className={`text-right ${td}`}>{money(r.gross_profit)}</td>
                <td className={`text-right ${td}`}>{pct(r.gross_profit_pct)}</td>
                <td className={`text-right ${td}`}>
                  <ShareBar
                    value={mode === 'value' ? r.pct_of_total_sales : shareOf(r.total_quantity, totalQty)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-100 font-bold">
              <td className={td} colSpan={2}>
                Total ({data.rows.length} items)
              </td>
              <td className={`text-right ${td}`}>{qty(data.totals.total_quantity)}</td>
              <td className={`text-right ${td}`}>{money(data.totals.total_value)}</td>
              <td className={`text-right ${td}`}>{money(data.totals.gross_profit)}</td>
              <td className={`text-right ${td}`}>{pct(data.totals.gross_profit_pct)}</td>
              <td className={`text-right ${td}`}>{pct(100)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function ItemMatrix({
  data,
  mode,
  period,
}: {
  data: SalesmanItemsResponse;
  mode: 'value' | 'quantity';
  period: string;
}) {
  const fmt = mode === 'value' ? money : qty;
  const pick = (c?: { quantity: number | string; value: number | string }) =>
    c ? toNum(mode === 'value' ? c.value : c.quantity) : 0;
  const cell = 'py-2 px-3 text-right whitespace-nowrap';
  const title = `${mode === 'value' ? 'Sales value' : 'Quantity sold'} per stock item by salesman — ${period}`;

  return (
    <div className="bg-white border border-gray-200 rounded-lg">
      <h3 className="text-lg font-semibold px-4 pt-4">{title}</h3>
      <div className="overflow-x-auto p-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50">
              <th className={`text-left py-2 px-3 font-medium text-gray-600 ${stickyHead}`}>Stock Item</th>
              {data.salesmen.map((s) => (
                <th key={s.key} className="text-right py-2 px-3 font-medium text-gray-600 whitespace-nowrap">
                  {s.name}
                </th>
              ))}
              <th className="text-right py-2 px-3 font-medium text-gray-600">Total</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.stock_item_id} className="border-b hover:bg-gray-50">
                <td className={`py-2 px-3 ${stickyCell}`}>
                  <span className="font-mono">{r.stock_item_id}</span>
                  <span className="text-gray-600 ml-2">{r.description}</span>
                </td>
                {data.salesmen.map((s) => {
                  const v = pick(r.by_salesman[s.key]);
                  return (
                    <td key={s.key} className={cell}>
                      {v ? fmt(v) : '-'}
                    </td>
                  );
                })}
                <td className={`${cell} font-semibold`}>
                  {fmt(mode === 'value' ? r.total_value : r.total_quantity)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-100 font-bold">
              <td className={`py-2 px-3 ${stickyHead} bg-gray-100`}>Total ({data.rows.length} items)</td>
              {data.salesmen.map((s) => (
                <td key={s.key} className={cell}>
                  {fmt(mode === 'value' ? s.total_value : s.total_quantity)}
                </td>
              ))}
              <td className={cell}>
                {fmt(mode === 'value' ? data.totals.total_value : data.totals.total_quantity)}
              </td>
            </tr>
            {mode === 'value' && (
              <tr className="bg-gray-50 text-gray-600">
                <td className={`py-2 px-3 ${stickyHead}`}>% of Total Sales</td>
                {data.salesmen.map((s) => (
                  <td key={s.key} className={cell}>
                    {pct(s.pct_of_total_sales)}
                  </td>
                ))}
                <td className={cell}>{pct(100)}</td>
              </tr>
            )}
          </tfoot>
        </table>
        <p className="text-xs text-gray-500 mt-3 print:hidden">
          Pick a salesman above to see their items with gross profit.
        </p>
      </div>
    </div>
  );
}
