'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clock, Loader } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import {
  DateRangeFields,
  EnquiryHeader,
  Field,
  Toggle,
  money,
  pct,
  shareOf,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

/** Manual §3.3 [339.htm] — Hourly Analysis. */
export default function HourlyAnalysisPage() {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [view, setView] = useState<'table' | 'graph'>('table');

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['hourly-analysis', dateFrom, dateTo],
    queryFn: () =>
      stockControlApi.enquiries.hourlyAnalysis({
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      }),
    staleTime: 30 * 1000,
  });

  const totalValue = rows.reduce((s, r) => s + toNum(r.total_value), 0);
  const totalProfit = rows.reduce((s, r) => s + toNum(r.gross_profit), 0);
  const maxValue = Math.max(1, ...rows.map((r) => toNum(r.total_value)));

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Hourly Analysis" subtitle="Stock sales value and profit by hour of day" />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <DateRangeFields
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f);
              setDateTo(t);
            }}
          />
          <Field label="Display">
            <Toggle
              value={view}
              onChange={setView}
              options={[
                { value: 'table', label: 'Table' },
                { value: 'graph', label: 'Graph' },
              ]}
            />
          </Field>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <Card className="p-6 lg:col-span-3">
          <h2 className="text-xl font-semibold mb-4 flex items-center">
            <Clock className="w-5 h-5 mr-2" />
            Sales by Hour
          </h2>
          {isLoading ? (
            <div className="flex items-center justify-center h-32">
              <Loader className="w-6 h-6 animate-spin text-blue-600" />
            </div>
          ) : rows.length === 0 ? (
            <p className="text-gray-500 text-center py-12">
              No sales with a recorded time in this period
            </p>
          ) : view === 'graph' ? (
            <div className="space-y-2">
              {rows.map((r) => (
                <div key={r.hour} className="flex items-center gap-3">
                  <span className="w-14 text-sm text-gray-600 font-mono">{String(r.hour).padStart(2, '0')}:00</span>
                  <div className="flex-1 h-6 bg-gray-100 rounded overflow-hidden">
                    <div className="h-full bg-blue-600" style={{ width: `${(toNum(r.total_value) / maxValue) * 100}%` }} />
                  </div>
                  <span className="w-28 text-sm text-right">{money(r.total_value)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Hour</th>
                    <th className={`text-right ${th}`}>Sales Value</th>
                    <th className={`text-right ${th}`}>% of Total Sales</th>
                    <th className={`text-right ${th}`}>Profit</th>
                    <th className={`text-right ${th}`}>% of Total Profit</th>
                    <th className={`text-right ${th}`}>Lines</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.hour} className="border-b hover:bg-gray-50">
                      <td className={`${td} font-mono`}>
                        {String(r.hour).padStart(2, '0')}:00 - {String(r.hour).padStart(2, '0')}:59
                      </td>
                      <td className={`text-right ${td} font-medium`}>{money(r.total_value)}</td>
                      <td className={`text-right ${td}`}>{pct(shareOf(r.total_value, totalValue))}</td>
                      <td className={`text-right ${td}`}>{money(r.gross_profit)}</td>
                      <td className={`text-right ${td}`}>{pct(shareOf(r.gross_profit, totalProfit))}</td>
                      <td className={`text-right ${td} text-gray-500`}>{r.transaction_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="p-6 space-y-4 h-fit">
          <div>
            <p className="text-xs text-gray-600 uppercase">Total Sales Value</p>
            <p className="text-2xl font-bold">{money(totalValue)}</p>
          </div>
          <div>
            <p className="text-xs text-gray-600 uppercase">Total Profit</p>
            <p className="text-2xl font-bold text-green-700">{money(totalProfit)}</p>
          </div>
          <div>
            <p className="text-xs text-gray-600 uppercase">Gross Profit</p>
            <p className="text-2xl font-bold">{pct(shareOf(totalProfit, totalValue))}</p>
          </div>
        </Card>
      </div>
    </div>
  );
}
