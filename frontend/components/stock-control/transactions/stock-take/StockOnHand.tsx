'use client';

import { useMemo, useState } from 'react';
import { ArrowLeft, Printer, RefreshCw, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { stockControlApi } from '@/lib/stockControlApi';
import type { StockItem } from '@/lib/types/stockControl';

interface StockOnHandProps {
  onBack: () => void;
}

type StockFilter = 'all' | 'in-stock' | 'zero' | 'negative';
type SortBy = 'code' | 'description' | 'department';

interface Row {
  code: string;
  description: string;
  departmentId: string;
  department: string;
  qoh: number;
  cost: number;
  value: number;
}

interface DepartmentGroup {
  id: string;
  name: string;
  rows: Row[];
  qoh: number;
  value: number;
}

const STOCK_FILTER_LABELS: Record<StockFilter, string> = {
  all: 'All items',
  'in-stock': 'In stock (> 0)',
  zero: 'Zero stock',
  negative: 'Negative stock',
};

// Stock codes are alphanumeric strings; compare them so "2" sorts before
// "10" and the From/To range behaves the way people type it.
const compareCodes = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Escape a value for safe interpolation into the print window's HTML
 * (written via document.write, so unescaped data could inject markup).
 */
function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const fmt = (n: number) => n.toFixed(2);

// Backend caps page_size at 100, so walk every page to show the full list.
async function fetchAllActiveStockItems(): Promise<StockItem[]> {
  const items: StockItem[] = [];
  let page = 1;
  let hasNext = true;
  while (hasNext) {
    const data = await stockControlApi.stockItems.list({
      is_active: true,
      ordering: 'stock_code',
      page,
      page_size: 100,
    });
    const results = data?.results ?? [];
    items.push(...results);
    hasNext = Boolean(data?.next) && results.length > 0;
    page += 1;
  }
  return items;
}

function groupByDepartment(rows: Row[]): DepartmentGroup[] {
  const groups = new Map<string, DepartmentGroup>();
  for (const r of rows) {
    let g = groups.get(r.departmentId);
    if (!g) {
      g = { id: r.departmentId, name: r.department, rows: [], qoh: 0, value: 0 };
      groups.set(r.departmentId, g);
    }
    g.rows.push(r);
    g.qoh += r.qoh;
    g.value += r.value;
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export default function StockOnHand({ onBack }: StockOnHandProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StockFilter>('all');
  const [departmentId, setDepartmentId] = useState('');
  const [codeFrom, setCodeFrom] = useState('');
  const [codeTo, setCodeTo] = useState('');
  const [sortBy, setSortBy] = useState<SortBy>('code');
  const [groupByDept, setGroupByDept] = useState(true);
  const [printError, setPrintError] = useState<string | null>(null);

  // Live view: poll while the tab is visible (React Query pauses polling in
  // background tabs by default), refetch on focus, and keep showing the
  // current table during a refetch so it updates in place without flicker.
  // Same polling approach as lib/hooks/useMessaging.ts — the backend has no
  // push channel. Cash sales also invalidate this key for an instant update
  // in the same browser.
  const { data: items = [], isLoading, isFetching, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['stock-on-hand'],
    queryFn: fetchAllActiveStockItems,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
    placeholderData: (previous) => previous,
  });

  // DRF DecimalFields arrive as strings — normalise once.
  const rows = useMemo<Row[]>(
    () =>
      items.map((item) => {
        const qoh = Number(item.quantity_on_hand) || 0;
        const cost = Number(item.cost_price) || 0;
        const deptId = String(item.department_detail?.id ?? item.department ?? '');
        return {
          code: item.stock_code,
          description: item.description ?? '',
          departmentId: deptId,
          department: item.department_detail?.name ?? (deptId ? `Department ${deptId}` : 'Unassigned'),
          qoh,
          cost,
          value: qoh * cost,
        };
      }),
    [items]
  );

  // Department choices come from the stock itself, so the list only offers
  // departments that actually have active items.
  const departments = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) if (!seen.has(r.departmentId)) seen.set(r.departmentId, r.department);
    return [...seen.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const sortedCodes = useMemo(() => rows.map((r) => r.code).sort(compareCodes), [rows]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const from = codeFrom.trim();
    const to = codeTo.trim();
    const filtered = rows.filter((r) => {
      if (filter === 'in-stock' && r.qoh <= 0) return false;
      if (filter === 'zero' && r.qoh !== 0) return false;
      if (filter === 'negative' && r.qoh >= 0) return false;
      if (departmentId && r.departmentId !== departmentId) return false;
      if (from && compareCodes(r.code, from) < 0) return false;
      if (to && compareCodes(r.code, to) > 0) return false;
      if (!term) return true;
      return (
        r.code.toLowerCase().includes(term) ||
        r.description.toLowerCase().includes(term) ||
        r.department.toLowerCase().includes(term)
      );
    });
    const sorters: Record<SortBy, (a: Row, b: Row) => number> = {
      code: (a, b) => compareCodes(a.code, b.code),
      description: (a, b) => a.description.localeCompare(b.description) || compareCodes(a.code, b.code),
      department: (a, b) => a.department.localeCompare(b.department) || compareCodes(a.code, b.code),
    };
    return filtered.sort(sorters[sortBy]);
  }, [rows, search, filter, departmentId, codeFrom, codeTo, sortBy]);

  const totals = useMemo(
    () => visible.reduce((t, r) => ({ qoh: t.qoh + r.qoh, value: t.value + r.value }), { qoh: 0, value: 0 }),
    [visible]
  );

  const groups = useMemo(() => (groupByDept ? groupByDepartment(visible) : null), [groupByDept, visible]);

  const hasCriteria = Boolean(departmentId || codeFrom || codeTo || search || filter !== 'all');

  const clearCriteria = () => {
    setDepartmentId('');
    setCodeFrom('');
    setCodeTo('');
    setSearch('');
    setFilter('all');
  };

  const criteriaText = () => {
    const parts: string[] = [];
    parts.push(
      `Department: ${departmentId ? departments.find((d) => d.id === departmentId)?.name ?? departmentId : 'All'}`
    );
    if (codeFrom || codeTo) parts.push(`Stock code: ${codeFrom || '(first)'} to ${codeTo || '(last)'}`);
    if (filter !== 'all') parts.push(`Show: ${STOCK_FILTER_LABELS[filter]}`);
    if (search.trim()) parts.push(`Search: "${search.trim()}"`);
    parts.push(`Sorted by: ${sortBy}`);
    return parts.join(' · ');
  };

  const handlePrint = () => {
    setPrintError(null);
    const printWindow = window.open('', '', 'width=900,height=700');
    if (!printWindow) {
      setPrintError('The print window was blocked. Allow pop-ups for this site and try again.');
      return;
    }

    const row = (r: Row) => `
      <tr>
        <td>${escapeHtml(r.code)}</td>
        <td>${escapeHtml(r.description)}</td>
        ${groups ? '' : `<td>${escapeHtml(r.department)}</td>`}
        <td class="num${r.qoh < 0 ? ' neg' : ''}">${fmt(r.qoh)}</td>
        <td class="num">${fmt(r.cost)}</td>
        <td class="num">${fmt(r.value)}</td>
      </tr>`;
    const cols = groups ? 5 : 6;

    const body = groups
      ? groups
          .map(
            (g) => `
        <tr class="dept"><td colspan="${cols}">${escapeHtml(g.name)}</td></tr>
        ${g.rows.map(row).join('')}
        <tr class="subtotal">
          <td colspan="2">Subtotal ${escapeHtml(g.name)} (${g.rows.length} items)</td>
          <td class="num">${fmt(g.qoh)}</td>
          <td></td>
          <td class="num">${fmt(g.value)}</td>
        </tr>`
          )
          .join('')
      : visible.map(row).join('');

    const html = `
      <html>
        <head>
          <title>Stock on Hand</title>
          <style>
            body { font-family: Arial, sans-serif; margin: 20px; font-size: 12px; color: #000; }
            h1 { font-size: 18px; margin: 0 0 4px; }
            .meta { color: #444; margin-bottom: 12px; }
            table { width: 100%; border-collapse: collapse; }
            th, td { border-bottom: 1px solid #ccc; padding: 4px 6px; text-align: left; }
            th { background: #f0f0f0; border-bottom: 2px solid #999; }
            thead { display: table-header-group; }
            tr { page-break-inside: avoid; }
            .num { text-align: right; white-space: nowrap; }
            .neg { color: #b00; }
            .dept td { background: #e8e8e8; font-weight: bold; padding-top: 8px; }
            .subtotal td { font-weight: bold; border-bottom: 2px solid #999; }
            .grand td { font-weight: bold; font-size: 13px; border-top: 2px solid #000; border-bottom: none; }
          </style>
        </head>
        <body>
          <h1>Stock on Hand</h1>
          <div class="meta">
            Printed ${escapeHtml(new Date().toLocaleString())}<br />
            ${escapeHtml(criteriaText())}
          </div>
          <table>
            <thead>
              <tr>
                <th>Stock Code</th>
                <th>Description</th>
                ${groups ? '' : '<th>Department</th>'}
                <th class="num">Qty on Hand</th>
                <th class="num">Cost Price</th>
                <th class="num">Cost Value</th>
              </tr>
            </thead>
            <tbody>
              ${visible.length ? body : `<tr><td colspan="${cols}">No stock items match.</td></tr>`}
              <tr class="grand">
                <td colspan="${groups ? 2 : 3}">Grand total (${visible.length} items)</td>
                <td class="num">${fmt(totals.qoh)}</td>
                <td></td>
                <td class="num">${fmt(totals.value)}</td>
              </tr>
            </tbody>
          </table>
        </body>
      </html>`;

    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
  };

  const inputClass =
    'w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';

  const renderRow = (r: Row, showDept: boolean) => (
    <tr key={r.code} className="border-b hover:bg-gray-50">
      <td className="px-4 py-2 font-medium">{r.code}</td>
      <td className="px-4 py-2">{r.description}</td>
      {showDept && <td className="px-4 py-2">{r.department}</td>}
      <td
        className={`text-right px-4 py-2 font-semibold ${
          r.qoh < 0 ? 'text-red-600' : r.qoh === 0 ? 'text-gray-400' : 'text-green-700'
        }`}
      >
        {fmt(r.qoh)}
      </td>
      <td className="text-right px-4 py-2">R {fmt(r.cost)}</td>
      <td className="text-right px-4 py-2">R {fmt(r.value)}</td>
    </tr>
  );

  return (
    <div className="bg-white rounded-lg shadow-lg p-6">
      <div className="flex flex-wrap items-center gap-4 mb-6">
        <button
          onClick={onBack}
          className="flex items-center gap-2 px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg"
        >
          <ArrowLeft size={20} />
          Back
        </button>
        <h3 className="text-2xl font-bold">Stock on Hand</h3>
        {dataUpdatedAt > 0 && (
          <span className="flex items-center gap-2 text-xs text-gray-500">
            <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Live · updated {new Date(dataUpdatedAt).toLocaleTimeString()}
          </span>
        )}
        <div className="ml-auto flex gap-2">
          <button
            onClick={() => refetch()}
            disabled={isFetching}
            className="flex items-center gap-2 px-4 py-2 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50"
          >
            <RefreshCw size={18} className={isFetching ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            onClick={handlePrint}
            disabled={isLoading || !!error}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            <Printer size={18} />
            Print
          </button>
        </div>
      </div>

      {/* Selection criteria — applies to both the screen and the printout */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4 p-4 bg-gray-50 rounded-lg">
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Department</label>
          <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={inputClass}>
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Start from stock code</label>
          <input
            type="text"
            list="soh-stock-codes"
            value={codeFrom}
            onChange={(e) => setCodeFrom(e.target.value)}
            placeholder="First code"
            className={inputClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">End on stock code</label>
          <input
            type="text"
            list="soh-stock-codes"
            value={codeTo}
            onChange={(e) => setCodeTo(e.target.value)}
            placeholder="Last code"
            className={inputClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Show</label>
          <select value={filter} onChange={(e) => setFilter(e.target.value as StockFilter)} className={inputClass}>
            {(Object.keys(STOCK_FILTER_LABELS) as StockFilter[]).map((k) => (
              <option key={k} value={k}>
                {STOCK_FILTER_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-gray-600 mb-1">Search</label>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Code, description or department..."
            className={inputClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Sort by</label>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} className={inputClass}>
            <option value="code">Stock code</option>
            <option value="description">Description</option>
            <option value="department">Department</option>
          </select>
        </div>
        <div className="flex items-end gap-4">
          <label className="flex items-center gap-2 text-sm py-2">
            <input
              type="checkbox"
              checked={groupByDept}
              onChange={(e) => setGroupByDept(e.target.checked)}
              className="h-4 w-4"
            />
            Group by department
          </label>
          {hasCriteria && (
            <button
              onClick={clearCriteria}
              className="flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900 py-2"
            >
              <X size={14} />
              Clear
            </button>
          )}
        </div>
        <datalist id="soh-stock-codes">
          {sortedCodes.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>

      {printError && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-sm">
          {printError}
        </div>
      )}

      {isLoading ? (
        <p className="text-center text-gray-600 py-8">Loading stock on hand...</p>
      ) : error ? (
        <p className="text-center text-red-600 py-8">
          Could not load stock items: {error instanceof Error ? error.message : 'Unknown error'}
        </p>
      ) : (
        <>
          <div className="overflow-x-auto mb-4">
            <table className="w-full text-sm">
              <thead className="bg-gray-100 border-b">
                <tr>
                  <th className="text-left px-4 py-2">Stock Code</th>
                  <th className="text-left px-4 py-2">Description</th>
                  {!groups && <th className="text-left px-4 py-2">Department</th>}
                  <th className="text-right px-4 py-2">Qty on Hand</th>
                  <th className="text-right px-4 py-2">Cost Price</th>
                  <th className="text-right px-4 py-2">Cost Value</th>
                </tr>
              </thead>
              <tbody>
                {groups
                  ? groups.map((g) => (
                      <GroupRows key={g.id} group={g} renderRow={(r) => renderRow(r, false)} />
                    ))
                  : visible.map((r) => renderRow(r, true))}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={groups ? 5 : 6} className="text-center text-gray-500 py-6">
                      No stock items match.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap justify-end gap-8 text-sm border-t pt-3">
            <span>
              Items: <strong>{visible.length}</strong>
            </span>
            <span>
              Total Qty: <strong>{fmt(totals.qoh)}</strong>
            </span>
            <span>
              Total Cost Value: <strong>R {fmt(totals.value)}</strong>
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function GroupRows({ group, renderRow }: { group: DepartmentGroup; renderRow: (r: Row) => React.ReactNode }) {
  return (
    <>
      <tr className="bg-gray-200">
        <td colSpan={5} className="px-4 py-2 font-semibold">
          {group.name}
        </td>
      </tr>
      {group.rows.map(renderRow)}
      <tr className="border-b-2 border-gray-300 bg-gray-50 font-semibold">
        <td colSpan={2} className="px-4 py-2">
          Subtotal ({group.rows.length} items)
        </td>
        <td className="text-right px-4 py-2">{fmt(group.qoh)}</td>
        <td />
        <td className="text-right px-4 py-2">R {fmt(group.value)}</td>
      </tr>
    </>
  );
}
