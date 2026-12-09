'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Loader, TrendingUp, X } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import {
  DateRangeFields,
  EnquiryHeader,
  StockCodePicker,
  fmtDate,
  money,
  qty,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

/** YYYY-MM-DD in local time (toISOString would shift the day in UTC+ zones). */
const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Manual §3.3 [334.htm] — Stock Movements for one stock item. */
function StockMovementsEnquiry() {
  const params = useSearchParams();
  const [stockCode, setStockCode] = useState(params.get('code') || '');
  // Same defaults the backend applies, shown in the fields: 1st of this month to today.
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    return isoDate(new Date(d.getFullYear(), d.getMonth(), 1));
  });
  const [dateTo, setDateTo] = useState(() => isoDate(new Date()));
  // "Find stock movement by date": when set, only that day's movements are shown.
  const [findDate, setFindDate] = useState('');
  const rangeInvalid = !findDate && Boolean(dateFrom && dateTo && dateFrom > dateTo);
  const from = findDate || dateFrom;
  const to = findDate || dateTo;

  const { data, isLoading, error } = useQuery({
    queryKey: ['stock-item-movements', stockCode, from, to],
    queryFn: () =>
      stockControlApi.enquiries.itemMovements(stockCode, {
        date_from: from || undefined,
        date_to: to || undefined,
      }),
    enabled: Boolean(stockCode) && !rangeInvalid,
    staleTime: 30 * 1000,
  });

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Stock Movements" subtitle="Quantity in, out and running balance for a stock item" />

      <Card className="p-4 space-y-4">
        <div className="max-w-xl">
          <StockCodePicker onSelect={(i) => setStockCode(i.stock_code)} />
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <DateRangeFields
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f);
              setDateTo(t);
              setFindDate('');
            }}
          />
          {stockCode && (
            <div className="print:hidden">
              <label className="block text-sm font-medium text-gray-700 mb-1">Find by date</label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={findDate}
                  onChange={(e) => setFindDate(e.target.value)}
                  className="px-3 py-2 border rounded-lg bg-white"
                />
                {findDate && (
                  <button
                    type="button"
                    onClick={() => setFindDate('')}
                    className="flex items-center gap-1 text-sm text-blue-600 hover:underline"
                  >
                    <X className="w-4 h-4" />
                    Back to period
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
        {rangeInvalid ? (
          <p className="text-xs text-red-600">The From date must be on or before the To date.</p>
        ) : findDate ? (
          <p className="text-xs text-blue-700">Showing movements on {fmtDate(findDate)} only.</p>
        ) : (
          <p className="text-xs text-gray-500">
            Start date defaults to the 1st of the current month; end date to today.
          </p>
        )}
      </Card>

      <Card className="p-6">
        <h2 className="text-xl font-semibold mb-4 flex items-center">
          <TrendingUp className="w-5 h-5 mr-2" />
          {data ? `${data.stock_code} - ${data.description}` : 'Select a stock item'}
          {data && (
            <span className="text-sm font-normal text-gray-500 ml-2">
              {fmtDate(data.date_from)} to {fmtDate(data.date_to)}
            </span>
          )}
        </h2>

        {!stockCode ? (
          <p className="text-gray-500 text-center py-12">Search for a stock item above to view its movements.</p>
        ) : rangeInvalid ? (
          <p className="text-gray-500 text-center py-12">Choose a valid date range.</p>
        ) : isLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : error || !data ? (
          <p className="text-red-600 text-center py-12">Could not load movements for {stockCode}.</p>
        ) : (
          <>
            {data.truncated && (
              <div className="mb-4 flex items-center gap-2 text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm">
                <AlertTriangle className="w-4 h-4" />
                Showing the first {data.rows.length} movements. Narrow the date range to see the rest.
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Date</th>
                    <th className={`text-left ${th}`}>Movement Details</th>
                    <th className={`text-left ${th}`}>Trans No.</th>
                    <th className={`text-right ${th}`}>Qty In</th>
                    <th className={`text-right ${th}`}>Qty Out</th>
                    <th className={`text-right ${th}`}>Balance</th>
                    <th className={`text-right ${th}`}>Value / Unit</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b bg-blue-50 font-medium">
                    <td className={td}>{fmtDate(data.date_from)}</td>
                    <td className={td} colSpan={4}>
                      Balance brought forward
                    </td>
                    <td className={`text-right ${td}`}>{qty(data.balance_bfwd)}</td>
                    <td />
                  </tr>
                  {data.rows.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b hover:bg-gray-50"
                    >
                      <td className={td}>
                        {fmtDate(r.transaction_date)}
                        {r.transaction_time && <span className="text-xs text-gray-500 ml-1">{r.transaction_time.slice(0, 5)}</span>}
                      </td>
                      <td className={td}>{r.details}</td>
                      <td className={`${td} font-mono`}>{r.transaction_number ?? '-'}</td>
                      <td className={`text-right ${td} text-green-600`}>{toNum(r.quantity_in) ? qty(r.quantity_in) : ''}</td>
                      <td className={`text-right ${td} text-red-600`}>{toNum(r.quantity_out) ? qty(r.quantity_out) : ''}</td>
                      <td className={`text-right ${td} font-medium ${toNum(r.balance) < 0 ? 'text-red-600' : ''}`}>
                        {qty(r.balance)}
                      </td>
                      <td className={`text-right ${td}`}>
                        {money(r.transaction_type === 'SALE' || r.transaction_type === 'SALE_RETURN' ? r.unit_price : r.unit_cost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td} colSpan={3}>
                      Totals / balance carried forward
                    </td>
                    <td className={`text-right ${td}`}>{qty(data.total_in)}</td>
                    <td className={`text-right ${td}`}>{qty(data.total_out)}</td>
                    <td className={`text-right ${td}`}>{qty(data.balance_cfwd)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            {data.rows.length === 0 && (
              <p className="text-gray-500 text-center py-6">
                {findDate ? `No movements on ${fmtDate(findDate)}.` : 'No movements in this period.'}
              </p>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

export default function StockMovementsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center h-32">
          <Loader className="w-6 h-6 animate-spin text-blue-600" />
        </div>
      }
    >
      <StockMovementsEnquiry />
    </Suspense>
  );
}
