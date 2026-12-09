'use client';

import { BarChart3 } from 'lucide-react';
import { Card } from '@/components/ui/card';
import type { MonthlySalesRow, SalesAggregate } from '@/lib/types/stockControl';
import { MONTHS, money, pct, qty, shareOf, td, th, toNum } from './EnquiryKit';

/**
 * Calendar-month sales table + bar graph, with each month's share of total
 * sales and a YTD footer. Shared by Sales Departments and Salesman / Area.
 * `showPctOfYtd` adds each month's share of this series' own YTD value.
 */
export function MonthlySalesTable({
  title,
  months,
  ytd,
  showPctOfYtd = false,
}: {
  title: string;
  months: MonthlySalesRow[];
  ytd: SalesAggregate & { pct_of_total_sales: number };
  showPctOfYtd?: boolean;
}) {
  const maxValue = Math.max(1, ...months.map((m) => toNum(m.total_value)));

  return (
    <Card className="p-6 space-y-6">
      <h2 className="text-xl font-semibold flex items-center">
        <BarChart3 className="w-5 h-5 mr-2" />
        {title}
      </h2>

      <div className="flex items-end gap-2 h-40" aria-label="Monthly sales graph">
        {months.map((m) => (
          <div key={m.month} className="flex-1 flex flex-col items-center justify-end h-full">
            <div
              className="w-full bg-blue-600 rounded-t"
              style={{ height: `${(toNum(m.total_value) / maxValue) * 100}%` }}
              title={`${MONTHS[m.month - 1]}: ${money(m.total_value)}`}
            />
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
              <th className={`text-right ${th}`}>Sales Value</th>
              <th className={`text-right ${th}`}>Gross Profit</th>
              <th className={`text-right ${th}`}>GP %</th>
              <th className={`text-right ${th}`}>% of Total Sales</th>
              {showPctOfYtd && <th className={`text-right ${th}`}>% of YTD</th>}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month} className="border-b hover:bg-gray-50">
                <td className={td}>{MONTHS[m.month - 1]}</td>
                <td className={`text-right ${td}`}>{qty(m.total_quantity)}</td>
                <td className={`text-right ${td} font-medium`}>{money(m.total_value)}</td>
                <td className={`text-right ${td}`}>{money(m.gross_profit)}</td>
                <td className={`text-right ${td}`}>{pct(m.gross_profit_pct)}</td>
                <td className={`text-right ${td}`}>{pct(m.pct_of_total_sales)}</td>
                {showPctOfYtd && (
                  <td className={`text-right ${td}`}>{pct(shareOf(m.total_value, ytd.total_value))}</td>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-100 font-bold">
              <td className={td}>Year to date</td>
              <td className={`text-right ${td}`}>{qty(ytd.total_quantity)}</td>
              <td className={`text-right ${td}`}>{money(ytd.total_value)}</td>
              <td className={`text-right ${td}`}>{money(ytd.gross_profit)}</td>
              <td className={`text-right ${td}`}>{pct(ytd.gross_profit_pct)}</td>
              <td className={`text-right ${td}`}>{pct(ytd.pct_of_total_sales)}</td>
              {showPctOfYtd && <td className={`text-right ${td}`}>{pct(toNum(ytd.total_value) ? 100 : 0)}</td>}
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
