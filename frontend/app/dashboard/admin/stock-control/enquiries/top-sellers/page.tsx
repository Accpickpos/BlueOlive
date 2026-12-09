'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader, Trophy } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import {
  DateRangeFields,
  DepartmentSelect,
  EnquiryHeader,
  Field,
  SupplierSelect,
  Toggle,
  money,
  pct,
  qty,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

type Period = 'day' | 'month' | 'year' | 'custom';
type Scope = 'all' | 'department' | 'supplier';

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function periodRange(period: Period, from: string, to: string) {
  const now = new Date();
  if (period === 'day') return { date_from: iso(now), date_to: iso(now) };
  if (period === 'month') return { date_from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), date_to: iso(now) };
  if (period === 'year') return { date_from: iso(new Date(now.getFullYear(), 0, 1)), date_to: iso(now) };
  return { date_from: from || undefined, date_to: to || undefined };
}

/** Manual §3.3 [3311.htm] — Top Sellers. */
export default function TopSellersPage() {
  const [period, setPeriod] = useState<Period>('month');
  const [by, setBy] = useState<'quantity' | 'value'>('value');
  const [scope, setScope] = useState<Scope>('all');
  const [department, setDepartment] = useState('');
  const [supplier, setSupplier] = useState('');
  const [showQoh, setShowQoh] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [limit, setLimit] = useState(20);

  const range = periodRange(period, dateFrom, dateTo);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['top-sellers', range.date_from, range.date_to, by, scope, department, supplier, limit],
    queryFn: () =>
      stockControlApi.enquiries.topSellers({
        ...range,
        by,
        limit,
        department: scope === 'department' && department ? Number(department) : undefined,
        item_supplier: scope === 'supplier' && supplier ? Number(supplier) : undefined,
      }),
    staleTime: 30 * 1000,
  });

  const totalValue = rows.reduce((s, r) => s + toNum(r.total_value), 0);
  const totalProfit = rows.reduce((s, r) => s + toNum(r.gross_profit), 0);
  const totalQty = rows.reduce((s, r) => s + toNum(r.total_quantity), 0);

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Top Sellers" subtitle="Best-selling stock items in descending order" />

      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Period">
            <Toggle
              value={period}
              onChange={setPeriod}
              options={[
                { value: 'day', label: 'Day' },
                { value: 'month', label: 'Month' },
                { value: 'year', label: 'Year' },
                { value: 'custom', label: 'Custom' },
              ]}
            />
          </Field>
          {period === 'custom' && (
            <DateRangeFields
              from={dateFrom}
              to={dateTo}
              onChange={(f, t) => {
                setDateFrom(f);
                setDateTo(t);
              }}
            />
          )}
          <Field label="Rank by">
            <Toggle
              value={by}
              onChange={setBy}
              options={[
                { value: 'value', label: 'Value' },
                { value: 'quantity', label: 'Quantity' },
              ]}
            />
          </Field>
          <Field label="Show Top">
            <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className="px-3 py-2 border rounded-lg bg-white">
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Items">
            <Toggle
              value={scope}
              onChange={setScope}
              options={[
                { value: 'all', label: 'All items' },
                { value: 'department', label: 'Department' },
                { value: 'supplier', label: 'Supplier' },
              ]}
            />
          </Field>
          {scope === 'department' && <DepartmentSelect value={department} onChange={setDepartment} />}
          {scope === 'supplier' && <SupplierSelect value={supplier} onChange={setSupplier} />}
          <label className="flex items-center gap-2 text-sm text-gray-700 pb-2">
            <input type="checkbox" checked={showQoh} onChange={(e) => setShowQoh(e.target.checked)} />
            Show quantity on hand
          </label>
        </div>
      </Card>

      <Card className="p-6">
        <h2 className="text-xl font-semibold mb-4 flex items-center">
          <Trophy className="w-5 h-5 mr-2 text-amber-600" />
          Top {limit} by {by}
          {range.date_from && (
            <span className="text-sm font-normal text-gray-500 ml-2">
              {range.date_from} to {range.date_to || 'today'}
            </span>
          )}
        </h2>
        {isLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : rows.length === 0 ? (
          <p className="text-gray-500 text-center py-12">No sales in this period</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className={`text-left ${th}`}>Rank</th>
                  <th className={`text-left ${th}`}>Stock Code</th>
                  <th className={`text-left ${th}`}>Description</th>
                  <th className={`text-right ${th}`}>Qty Sold</th>
                  <th className={`text-right ${th}`}>Sales Value</th>
                  <th className={`text-right ${th}`}>Gross Profit</th>
                  <th className={`text-right ${th}`}>GP %</th>
                  {showQoh && <th className={`text-right ${th}`}>QOH</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => (
                  <tr key={row.stock_item_id} className="border-b hover:bg-gray-50">
                    <td className={`${td} text-gray-500`}>#{idx + 1}</td>
                    <td className={`${td} font-mono`}>{row.stock_item_id}</td>
                    <td className={td}>{row.stock_item__description}</td>
                    <td className={`text-right ${td} ${by === 'quantity' ? 'font-medium' : ''}`}>{qty(row.total_quantity)}</td>
                    <td className={`text-right ${td} ${by === 'value' ? 'font-medium' : ''}`}>{money(row.total_value)}</td>
                    <td className={`text-right ${td}`}>{money(row.gross_profit)}</td>
                    <td className={`text-right ${td}`}>{pct(row.gross_profit_pct)}</td>
                    {showQoh && (
                      <td className={`text-right ${td} ${toNum(row.quantity_on_hand) <= 0 ? 'text-red-600' : ''}`}>
                        {qty(row.quantity_on_hand)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-gray-100 font-bold">
                  <td className={td} colSpan={3}>
                    TOTAL (listed items)
                  </td>
                  <td className={`text-right ${td}`}>{qty(totalQty)}</td>
                  <td className={`text-right ${td}`}>{money(totalValue)}</td>
                  <td className={`text-right ${td}`}>{money(totalProfit)}</td>
                  <td className={`text-right ${td}`}>{pct(totalValue ? (totalProfit / totalValue) * 100 : 0)}</td>
                  {showQoh && <td />}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
