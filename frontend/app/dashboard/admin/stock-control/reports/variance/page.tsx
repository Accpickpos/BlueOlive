'use client';

import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { stockControlApi } from '@/lib/stockControlApi';
import type { StockTake } from '@/lib/types/stockControl';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import {
  Loader, ArrowLeft, Activity, CheckCircle, XCircle, ArrowRight
} from 'lucide-react';
import Link from 'next/link';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, type ReportDocument } from '@/lib/reportExport';
import { num, fixed, money } from '@/lib/format';

const LATEST = 'latest';

const STATUS_LABEL: Record<StockTake['status'], string> = {
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  UPDATED: 'Updated to stock',
};

const STATUS_BADGE: Record<StockTake['status'], string> = {
  IN_PROGRESS: 'bg-blue-100 text-blue-800',
  COMPLETED: 'bg-amber-100 text-amber-800',
  UPDATED: 'bg-green-100 text-green-800',
};

/** "2026-11-28" -> "2026/11/28" without the UTC shift new Date() applies to date-only strings. */
const formatDate = (d?: string) => {
  if (!d) return 'N/A';
  const [y, m, day] = d.slice(0, 10).split('-');
  return y && m && day ? `${y}/${m}/${day}` : d;
};


const isFinished = (t: StockTake) => t.status === 'COMPLETED' || t.status === 'UPDATED';

export default function VarianceReportPage() {
  const [selectedTakeId, setSelectedTakeId] = useState<string>(LATEST);
  const [includeExact, setIncludeExact] = useState(false);

  const { data: stockTakes, isLoading: takesLoading, isError: takesError } = useQuery({
    queryKey: ['stock-takes-for-variance'],
    queryFn: () => stockControlApi.stockTakes.list({ page_size: 100 }),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  // Newest first (backend orders by -stock_take_date; id breaks same-day ties).
  const takes = [...(stockTakes?.results || [])].sort(
    (a, b) => b.stock_take_date.localeCompare(a.stock_take_date) || b.id - a.id
  );
  // "Latest" = newest finished take; fall back to newest in-progress one.
  const latestTake = takes.find(isFinished) ?? takes[0];
  const resolvedTake =
    selectedTakeId === LATEST ? latestTake : takes.find((t) => String(t.id) === selectedTakeId);

  const {
    data: varianceItems = [],
    isLoading: varianceLoading,
    isFetching: varianceFetching,
    isError: varianceError,
  } = useQuery({
    queryKey: ['variance-report', resolvedTake?.id, includeExact],
    queryFn: () => stockControlApi.stockTakes.getVarianceReport(resolvedTake!.id, { includeZero: includeExact }),
    enabled: !!resolvedTake,
    placeholderData: keepPreviousData,
    staleTime: 0,
    // Counts change while a take is in progress; finished takes are fixed.
    refetchInterval: resolvedTake?.status === 'IN_PROGRESS' ? 15 * 1000 : false,
    refetchOnWindowFocus: true,
  });

  const positive = varianceItems.filter((item) => num(item.variance_quantity) > 0);
  const negative = varianceItems.filter((item) => num(item.variance_quantity) < 0);
  const exact = varianceItems.filter((item) => num(item.variance_quantity) === 0);
  const surplusValue = positive.reduce((sum, item) => sum + num(item.variance_value), 0);
  const shortageValue = Math.abs(negative.reduce((sum, item) => sum + num(item.variance_value), 0));
  const netValue = surplusValue - shortageValue;

  const takeLabel = (t: StockTake) =>
    `#${t.id} - ${formatDate(t.stock_take_date)} - ${STATUS_LABEL[t.status] ?? t.status}` +
    (t.item_count != null ? ` (${t.item_count} items)` : '');


  const getReport = (): ReportDocument => ({
    title: 'Stock Variance Report',
    fileName: `variance-take-${resolvedTake?.id ?? 'none'}`,
    filters: resolvedTake
      ? [['Stock take', takeLabel(resolvedTake)], ['Exact matches', includeExact ? 'Included' : 'Hidden']]
      : [],
    summary: [
      ['Items with variance', String(positive.length + negative.length)],
      ['Surplus', `${positive.length} · ${fmtMoney(surplusValue)}`],
      ['Shortage', `${negative.length} · ${fmtMoney(shortageValue)}`],
      ['Net variance', fmtMoney(netValue)],
    ],
    columns: [
      { label: 'Stock Code' }, { label: 'Description' }, { label: 'System Qty', align: 'right' },
      { label: 'Counted Qty', align: 'right' }, { label: 'Variance', align: 'right' }, { label: 'Unit Cost', align: 'right' },
      { label: 'Value Impact', align: 'right' }, { label: 'Status' },
    ],
    rows: varianceItems.map((item) => {
      const qty = num(item.variance_quantity);
      return [
        item.stock_item_detail?.stock_code ?? item.stock_item,
        item.stock_item_detail?.description ?? '',
        fmtNum(item.quantity_on_hand), fmtNum(item.quantity_counted), (qty > 0 ? '+' : '') + fmtNum(qty),
        fmtMoney(item.cost_price_at_count), fmtMoney(item.variance_value),
        qty > 0 ? 'Surplus' : qty < 0 ? 'Shortage' : 'Exact',
      ];
    }),
    totals: ['NET VARIANCE', '', '', '', '', '', fmtMoney(netValue), ''],
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/dashboard/admin/stock-control/reports">
          <Button variant="outline" size="sm">
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back
          </Button>
        </Link>
        <div>
          <h1 className="text-3xl font-bold">Stock Variance Report</h1>
          <p className="text-gray-600 mt-1">Stock take count discrepancies</p>
        </div>
        <ReportActions className="ml-auto" getReport={getReport} disabled={!resolvedTake || varianceItems.length === 0} />
      </div>

      {/* Stock Take Selection */}
      <Card className="p-6">
        <h2 className="text-lg font-semibold mb-4">Select Stock Take</h2>

        {takesLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : takesError ? (
          <p className="text-center py-8 text-red-600">Failed to load stock takes.</p>
        ) : takes.length > 0 ? (
          <div className="flex flex-wrap gap-4 items-end">
            <div className="flex-1 min-w-[260px]">
              <label className="text-sm font-medium text-gray-700 mb-1 block">Stock Take</label>
              <Select value={selectedTakeId} onValueChange={setSelectedTakeId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a stock take" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={LATEST}>
                    Latest{latestTake ? ` (${takeLabel(latestTake)})` : ''}
                  </SelectItem>
                  {takes.map((take) => (
                    <SelectItem key={take.id} value={String(take.id)}>
                      {takeLabel(take)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-700 pb-2">
              <input
                type="checkbox"
                checked={includeExact}
                onChange={(e) => setIncludeExact(e.target.checked)}
              />
              Show exact matches
            </label>
          </div>
        ) : (
          <div className="text-center py-8">
            <Activity className="w-12 h-12 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-600">No stock takes found</p>
            <Link href="/dashboard/admin/stock-control/transactions/stocktake">
              <Button variant="outline" className="mt-4">
                Go to Stock Take
                <ArrowRight className="w-4 h-4 ml-2" />
              </Button>
            </Link>
          </div>
        )}

        {resolvedTake && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-gray-600">
            <span className={`px-2 py-1 rounded text-xs font-medium ${STATUS_BADGE[resolvedTake.status] ?? 'bg-gray-100 text-gray-800'}`}>
              {STATUS_LABEL[resolvedTake.status] ?? resolvedTake.status}
            </span>
            {resolvedTake.description && <span>{resolvedTake.description}</span>}
            {resolvedTake.status === 'IN_PROGRESS' && (
              <span>Counting is still in progress, so these figures update live.</span>
            )}
          </div>
        )}
      </Card>

      {/* Summary Stats */}
      {resolvedTake && !varianceError && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <Card className="p-4">
            <p className="text-xs text-gray-600 uppercase">Items with variance</p>
            <p className="text-xl font-bold">{positive.length + negative.length}</p>
            {includeExact && <p className="text-xs text-gray-500 mt-1">{exact.length} exact</p>}
          </Card>
          <Card className="p-4 border-l-4 border-l-green-500">
            <div className="flex items-center gap-2">
              <CheckCircle className="w-5 h-5 text-green-600" />
              <div>
                <p className="text-xs text-gray-600 uppercase">Surplus (found)</p>
                <p className="text-xl font-bold text-green-600">{positive.length}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4 border-l-4 border-l-red-500">
            <div className="flex items-center gap-2">
              <XCircle className="w-5 h-5 text-red-600" />
              <div>
                <p className="text-xs text-gray-600 uppercase">Shortage (missing)</p>
                <p className="text-xl font-bold text-red-600">{negative.length}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4 border-l-4 border-l-blue-500">
            <p className="text-xs text-gray-600 uppercase">Surplus / Shortage value</p>
            <p className="text-lg font-bold">
              <span className="text-green-600">R {money(surplusValue, 2)}</span>
              <span className="text-gray-400"> / </span>
              <span className="text-red-600">R {money(shortageValue, 2)}</span>
            </p>
          </Card>
          <Card className="p-4 border-l-4 border-l-amber-500">
            <p className="text-xs text-gray-600 uppercase">Net variance value</p>
            <p className={`text-xl font-bold ${netValue > 0 ? 'text-green-600' : netValue < 0 ? 'text-red-600' : ''}`}>
              {netValue < 0 ? '-' : ''}R {money(Math.abs(netValue), 2)}
            </p>
          </Card>
        </div>
      )}

      {/* Variance Table */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">Variance Details</h3>
          {varianceFetching && !varianceLoading && <Loader className="w-4 h-4 animate-spin text-gray-400" />}
        </div>

        {!resolvedTake ? (
          <div className="text-center py-12">
            <Activity className="w-16 h-16 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-600 text-lg">Select a stock take to view variance</p>
          </div>
        ) : varianceLoading ? (
          <div className="flex items-center justify-center h-64">
            <Loader className="w-8 h-8 animate-spin text-blue-600" />
          </div>
        ) : varianceError ? (
          <p className="text-center py-12 text-red-600">Failed to load the variance report.</p>
        ) : varianceItems.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className="text-left py-3 px-3 font-medium text-gray-600">Stock Code</th>
                  <th className="text-left py-3 px-3 font-medium text-gray-600">Description</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">System Qty</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Counted Qty</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Variance</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Unit Cost</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Value Impact</th>
                  <th className="text-center py-3 px-3 font-medium text-gray-600">Status</th>
                </tr>
              </thead>
              <tbody>
                {varianceItems.map((item) => {
                  const qty = num(item.variance_quantity);
                  const value = num(item.variance_value);
                  return (
                    <tr key={item.id} className="border-b hover:bg-gray-50">
                      <td className="py-3 px-3 font-mono">{item.stock_item_detail?.stock_code ?? item.stock_item}</td>
                      <td className="py-3 px-3 max-w-xs truncate">
                        {item.stock_item_detail?.description || '-'}
                      </td>
                      <td className="py-3 px-3 text-right">{fixed(item.quantity_on_hand, 2)}</td>
                      <td className="py-3 px-3 text-right">{fixed(item.quantity_counted, 2)}</td>
                      <td className={`py-3 px-3 text-right font-medium ${
                        qty > 0 ? 'text-green-600' : qty < 0 ? 'text-red-600' : 'text-gray-600'
                      }`}>
                        {qty > 0 ? '+' : ''}{fixed(qty, 2)}
                      </td>
                      <td className="py-3 px-3 text-right">R {fixed(item.cost_price_at_count, 2)}</td>
                      <td className={`py-3 px-3 text-right font-medium ${
                        value > 0 ? 'text-green-600' : value < 0 ? 'text-red-600' : 'text-gray-600'
                      }`}>
                        R {fixed(value, 2)}
                      </td>
                      <td className="py-3 px-3 text-center">
                        {qty > 0 ? (
                          <span className="inline-flex items-center px-2 py-1 rounded text-xs bg-green-100 text-green-800">Surplus</span>
                        ) : qty < 0 ? (
                          <span className="inline-flex items-center px-2 py-1 rounded text-xs bg-red-100 text-red-800">Shortage</span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-1 rounded text-xs bg-gray-100 text-gray-800">Exact</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-bold bg-gray-50">
                  <td className="py-3 px-3" colSpan={6}>NET VARIANCE</td>
                  <td className={`py-3 px-3 text-right ${netValue > 0 ? 'text-green-600' : netValue < 0 ? 'text-red-600' : ''}`}>
                    R {fixed(netValue, 2)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="text-center py-12">
            <CheckCircle className="w-16 h-16 text-green-300 mx-auto mb-4" />
            <p className="text-gray-600 text-lg">
              {resolvedTake.item_count === 0
                ? 'This stock take has no items yet'
                : includeExact
                  ? 'No items have been counted in this stock take'
                  : 'No variances recorded for this stock take'}
            </p>
            {!includeExact && resolvedTake.item_count !== 0 && (
              <p className="text-sm text-gray-500 mt-2">
                Tick &quot;Show exact matches&quot; to see counted items that matched the system quantity.
              </p>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
