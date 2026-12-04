'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Calendar, Loader, Package, TrendingDown, TrendingUp, X } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import type { SalesTrendsMonth } from '@/lib/types/stockControl';
import {
  EnquiryHeader,
  Field,
  MONTHS,
  StockCodePicker,
  YearField,
  money,
  pct,
  qty,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

/** "+12.5%" / "-3.0%" / "-" (no sales in the previous year to compare with). */
function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="text-gray-400">-</span>;
  const up = value >= 0;
  return (
    <span className={`inline-flex items-center gap-1 ${up ? 'text-green-700' : 'text-red-600'}`}>
      {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
      {up ? '+' : ''}
      {value.toFixed(1)}%
    </span>
  );
}

const changePct = (current: unknown, previous: unknown) =>
  toNum(previous) ? ((toNum(current) - toNum(previous)) / toNum(previous)) * 100 : null;

/** Month with the highest value of `key`, or null when every month is zero. */
const bestBy = (months: SalesTrendsMonth[], key: 'total_value' | 'gross_profit') => {
  const best = months.reduce((a, b) => (toNum(b[key]) > toNum(a[key]) ? b : a), months[0]);
  return best && toNum(best[key]) > 0 ? best : null;
};

/**
 * Manual §3.3 — Sales Trends: month-by-month net sales (returns netted) for
 * one stock item or all items, compared with the previous year. Built live
 * from stock transactions (GET stock-transactions/sales-trends/).
 */
function SalesTrendsEnquiry() {
  const router = useRouter();
  const params = useSearchParams();
  // The selected item lives in the URL (?code=) so it survives reloads and can be linked to.
  const stockCode = params.get('code') || '';
  const [year, setYear] = useState(new Date().getFullYear());

  const setItem = (code: string) =>
    router.replace(code ? `?code=${encodeURIComponent(code)}` : '?', { scroll: false });

  const { data, isLoading, error } = useQuery({
    queryKey: ['sales-trends', year, stockCode],
    queryFn: () => stockControlApi.enquiries.salesTrends({ year, stock_item: stockCode || undefined }),
    staleTime: 30 * 1000,
  });

  const months = data?.months ?? [];
  const maxValue = Math.max(1, ...months.flatMap((m) => [toNum(m.total_value), toNum(m.previous_value)]));
  const bestSales = bestBy(months, 'total_value');
  const bestProfit = bestBy(months, 'gross_profit');
  // Average over the months elapsed so far for the current year, else all 12.
  const now = new Date();
  const monthsElapsed = year === now.getFullYear() ? now.getMonth() + 1 : 12;

  return (
    <div className="space-y-6">
      <EnquiryHeader
        title="Sales Trends"
        subtitle="Monthly sales for a stock item or all items, compared with the previous year"
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <YearField value={year} onChange={setYear} />
          <div className="flex-1 min-w-72 max-w-xl">
            {stockCode ? (
              <Field label="Stock Item">
                <div className="flex items-center justify-between gap-2 px-3 py-2 border rounded-lg bg-blue-50">
                  <span className="truncate">
                    <span className="font-medium font-mono">{stockCode}</span>
                    {data?.description && <span className="text-gray-600 ml-2">{data.description}</span>}
                  </span>
                  <button type="button" title="All items" onClick={() => setItem('')}>
                    <X className="w-4 h-4 text-gray-500 hover:text-gray-700" />
                  </button>
                </div>
              </Field>
            ) : (
              <StockCodePicker
                label="Stock Item (optional - all items when blank)"
                onSelect={(i) => setItem(i.stock_code)}
              />
            )}
          </div>
        </div>
        <p className="text-xs text-gray-500 mt-3">
          Net sales: customer returns are deducted. Values exclude VAT.
        </p>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <Loader className="w-8 h-8 animate-spin text-blue-600" />
        </div>
      ) : error || !data ? (
        <Card className="p-6">
          <p className="text-red-600 text-center py-12">Could not load sales trends.</p>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <SummaryCard
              label="Quantity Sold"
              value={qty(data.ytd.total_quantity)}
              note={<Change value={changePct(data.ytd.total_quantity, data.previous_ytd.total_quantity)} />}
              Icon={Package}
              tone="blue"
            />
            <SummaryCard
              label="Sales Value"
              value={money(data.ytd.total_value)}
              note={
                <>
                  <Change value={changePct(data.ytd.total_value, data.previous_ytd.total_value)} />
                  <span className="text-gray-500 ml-1">vs {money(data.previous_ytd.total_value)}</span>
                </>
              }
              Icon={TrendingUp}
              tone="green"
            />
            <SummaryCard
              label="Gross Profit"
              value={money(data.ytd.gross_profit)}
              note={<span className="text-gray-500">GP {pct(data.ytd.gross_profit_pct)}</span>}
              Icon={BarChart3}
              tone="purple"
            />
            {data.stock_item ? (
              <SummaryCard
                label="Quantity on Hand"
                value={qty(data.quantity_on_hand)}
                note={<span className="text-gray-500">Avg {qty(toNum(data.ytd.total_quantity) / monthsElapsed)} sold / month</span>}
                Icon={Calendar}
                tone="amber"
              />
            ) : (
              <SummaryCard
                label="Avg Monthly Sales"
                value={money(toNum(data.ytd.total_value) / monthsElapsed)}
                note={<span className="text-gray-500">over {monthsElapsed} month(s)</span>}
                Icon={Calendar}
                tone="amber"
              />
            )}
          </div>

          <Card className="p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-semibold flex items-center">
                <BarChart3 className="w-5 h-5 mr-2" />
                {data.stock_item ? `${data.stock_item} - ${data.description}` : 'All items'} — {data.year}
              </h2>
              <div className="flex items-center gap-4 text-xs text-gray-600">
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-sm bg-blue-600" /> {data.year}
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-sm bg-gray-300" /> {data.year - 1}
                </span>
              </div>
            </div>

            <div className="flex items-end gap-2 h-44" aria-label="Monthly sales value, this year vs last year">
              {months.map((m) => (
                <div key={m.month} className="flex-1 flex flex-col items-center justify-end h-full">
                  <div className="w-full flex items-end justify-center gap-0.5 h-full">
                    <div
                      className="w-1/2 bg-blue-600 rounded-t"
                      style={{ height: `${(toNum(m.total_value) / maxValue) * 100}%` }}
                      title={`${MONTHS[m.month - 1]} ${data.year}: ${money(m.total_value)}`}
                    />
                    <div
                      className="w-1/2 bg-gray-300 rounded-t"
                      style={{ height: `${(toNum(m.previous_value) / maxValue) * 100}%` }}
                      title={`${MONTHS[m.month - 1]} ${data.year - 1}: ${money(m.previous_value)}`}
                    />
                  </div>
                  <span className="text-xs text-gray-500 mt-1">{MONTHS[m.month - 1]}</span>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Month</th>
                    <th className={`text-right ${th}`}>Qty Sold</th>
                    <th className={`text-right ${th}`}>Qty {data.year - 1}</th>
                    <th className={`text-right ${th}`}>Sales Value</th>
                    <th className={`text-right ${th}`}>Value {data.year - 1}</th>
                    <th className={`text-right ${th}`}>Change</th>
                    <th className={`text-right ${th}`}>Gross Profit</th>
                    <th className={`text-right ${th}`}>GP %</th>
                  </tr>
                </thead>
                <tbody>
                  {months.map((m) => (
                    <tr key={m.month} className="border-b hover:bg-gray-50">
                      <td className={`${td} font-medium`}>
                        {MONTHS[m.month - 1]}
                        {bestSales?.month === m.month && (
                          <span className="ml-2 px-2 py-0.5 text-xs bg-blue-100 text-blue-800 rounded">Top Sales</span>
                        )}
                        {bestProfit?.month === m.month && (
                          <span className="ml-2 px-2 py-0.5 text-xs bg-green-100 text-green-800 rounded">Top Profit</span>
                        )}
                      </td>
                      <td className={`text-right ${td}`}>{qty(m.total_quantity)}</td>
                      <td className={`text-right ${td} text-gray-500`}>{qty(m.previous_quantity)}</td>
                      <td className={`text-right ${td} font-medium`}>{money(m.total_value)}</td>
                      <td className={`text-right ${td} text-gray-500`}>{money(m.previous_value)}</td>
                      <td className={`text-right ${td} text-sm`}>
                        <Change value={m.value_change_pct} />
                      </td>
                      <td className={`text-right ${td} ${toNum(m.gross_profit) < 0 ? 'text-red-600' : ''}`}>
                        {money(m.gross_profit)}
                      </td>
                      <td className={`text-right ${td}`}>{pct(m.gross_profit_pct)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td}>Year to date</td>
                    <td className={`text-right ${td}`}>{qty(data.ytd.total_quantity)}</td>
                    <td className={`text-right ${td}`}>{qty(data.previous_ytd.total_quantity)}</td>
                    <td className={`text-right ${td}`}>{money(data.ytd.total_value)}</td>
                    <td className={`text-right ${td}`}>{money(data.previous_ytd.total_value)}</td>
                    <td className={`text-right ${td} text-sm`}>
                      <Change value={changePct(data.ytd.total_value, data.previous_ytd.total_value)} />
                    </td>
                    <td className={`text-right ${td}`}>{money(data.ytd.gross_profit)}</td>
                    <td className={`text-right ${td}`}>{pct(data.ytd.gross_profit_pct)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {!toNum(data.ytd.total_quantity) && !toNum(data.ytd.total_value) && (
              <p className="text-gray-500 text-center">
                No sales {data.stock_item ? `of ${data.stock_item} ` : ''}in {data.year}.
              </p>
            )}
          </Card>

          {(bestSales || bestProfit) && (
            <Card className="p-6 bg-blue-50 print:hidden">
              <h3 className="font-semibold mb-4">Key Insights</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                {bestSales && (
                  <p>
                    <span className="font-medium">Best selling month:</span> {MONTHS[bestSales.month - 1]} —{' '}
                    {money(bestSales.total_value)} ({qty(bestSales.total_quantity)} units)
                  </p>
                )}
                {bestProfit && (
                  <p>
                    <span className="font-medium">Highest profit month:</span> {MONTHS[bestProfit.month - 1]} —{' '}
                    {money(bestProfit.gross_profit)}
                  </p>
                )}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

const TONES = {
  blue: 'border-l-blue-500 text-blue-600',
  green: 'border-l-green-500 text-green-600',
  purple: 'border-l-purple-500 text-purple-600',
  amber: 'border-l-amber-500 text-amber-600',
};

function SummaryCard({
  label,
  value,
  note,
  Icon,
  tone,
}: {
  label: string;
  value: string;
  note: React.ReactNode;
  Icon: typeof Package;
  tone: keyof typeof TONES;
}) {
  const [border, text] = TONES[tone].split(' ');
  return (
    <Card className={`p-6 border-l-4 ${border}`}>
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-gray-600 uppercase">{label}</p>
          <p className={`text-2xl font-bold mt-1 ${text}`}>{value}</p>
          <p className="text-xs mt-1">{note}</p>
        </div>
        <Icon className="w-8 h-8 text-gray-200" />
      </div>
    </Card>
  );
}

export default function SalesTrendsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center h-32">
          <Loader className="w-6 h-6 animate-spin text-blue-600" />
        </div>
      }
    >
      <SalesTrendsEnquiry />
    </Suspense>
  );
}
