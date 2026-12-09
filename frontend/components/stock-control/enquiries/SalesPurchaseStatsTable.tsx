'use client';

import { Card } from '@/components/ui/card';
import type { SalesPurchaseStatRow, SalesPurchaseStatSeries } from '@/lib/types/stockControl';
import { MONTHS, money, pct, qty, td, th, toNum } from './EnquiryKit';

/**
 * Sales + purchase statistics for one department (or all departments):
 * January–December rows plus a year total.
 */
export function SalesPurchaseStatsTable({
  title,
  series,
  highlight = false,
}: {
  title: string;
  series: SalesPurchaseStatSeries;
  highlight?: boolean;
}) {
  const cells = (r: SalesPurchaseStatRow) => (
    <>
      <td className={`text-right ${td}`}>{qty(r.sales_quantity)}</td>
      <td className={`text-right ${td} font-medium`}>{money(r.sales_value)}</td>
      <td className={`text-right ${td}`}>{pct(r.pct_of_total_sales)}</td>
      <td className={`text-right ${td}`}>{qty(r.purchase_quantity)}</td>
      <td className={`text-right ${td}`}>{money(r.purchase_value)}</td>
      <td className={`text-right ${td} ${toNum(r.opening_quantity) < 0 ? 'text-red-600' : ''}`}>
        {qty(r.opening_quantity)}
      </td>
      <td className={`text-right ${td} ${toNum(r.opening_stock) < 0 ? 'text-red-600' : ''}`}>
        {money(r.opening_stock)}
      </td>
      <td className={`text-right ${td}`}>{pct(r.sales_pct_opening_stock)}</td>
    </>
  );

  return (
    <Card className={`p-6 break-inside-avoid ${highlight ? 'border-2 border-blue-200' : ''}`}>
      <h2 className="text-lg font-semibold mb-3">{title}</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50">
              <th className={`text-left ${th}`}>Month</th>
              <th className={`text-right ${th}`}>Sales Qty</th>
              <th className={`text-right ${th}`}>Sales Value</th>
              <th className={`text-right ${th}`}>Sales % of Total</th>
              <th className={`text-right ${th}`}>Purch Qty</th>
              <th className={`text-right ${th}`}>Purchase Value</th>
              <th className={`text-right ${th}`}>Op. Stock Qty</th>
              <th className={`text-right ${th}`}>Opening Stock</th>
              <th className={`text-right ${th}`}>Sales % Op. Stock</th>
            </tr>
          </thead>
          <tbody>
            {series.months.map((m) => (
              <tr key={m.month} className="border-b hover:bg-gray-50">
                <td className={td}>{MONTHS[m.month - 1]}</td>
                {cells(m)}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-100 font-bold">
              <td className={td}>Total</td>
              {cells(series.totals)}
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
