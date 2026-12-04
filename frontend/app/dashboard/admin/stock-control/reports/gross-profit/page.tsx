'use client';

import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { stockControlApi } from '@/lib/stockControlApi';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import {
  Loader, ArrowLeft, TrendingUp, DollarSign, Percent
} from 'lucide-react';
import Link from 'next/link';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, fmtPct, type ReportDocument } from '@/lib/reportExport';
import { ItemSearchInput } from '@/components/stock-control/ItemSearchInput';
import { num, fixed, money } from '@/lib/format';
import { Pagination } from '@/components/ui/pagination';

export default function GrossProfitReportPage() {
  const [page, setPage] = useState(1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedStockCode, setSelectedStockCode] = useState('');

  const years = Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i);

  // Sales/cost/profit by item from live sales transactions (backend
  // monthly-statistics/by-item). The item list is always fetched for the
  // whole year so search works on it; the selected item's monthly trend is
  // a separate query.
  const liveOptions = {
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchInterval: 30 * 1000,
    refetchOnWindowFocus: true,
  } as const;

  // Search runs on the server (code, description, barcode, supplier code)
  // so the summary cards and CSV reflect exactly what's listed.
  const search = useDebouncedValue(searchTerm.trim(), 300);

  const { data: stats, isLoading: statsLoading, isFetching: statsFetching, isError: statsError } = useQuery({
    queryKey: ['stats-by-item', year, 'search', search],
    queryFn: () => stockControlApi.enquiries.statsByItem({ year, search: search || undefined }),
    ...liveOptions,
  });
  const unsoldMatches = stats?.unsold_matches || [];

  const { data: itemStats, isLoading: trendLoading } = useQuery({
    queryKey: ['stats-by-item', year, selectedStockCode],
    queryFn: () => stockControlApi.enquiries.statsByItem({ year, stock_item: selectedStockCode }),
    enabled: !!selectedStockCode,
    ...liveOptions,
  });

  const byItem = (stats?.by_item || []).map((r) => ({
    stock_code: r.stock_item_id,
    description: r.description || '',
    totalSales: Number(r.total_sales || 0),
    totalCost: Number(r.total_cost || 0),
    totalProfit: Number(r.total_profit || 0),
    quantitySold: Number(r.total_quantity || 0),
    margin: num(r.margin_pct),
  }));

  const totals = byItem.length
    ? byItem.reduce(
        (acc, item) => ({
          totalSales: acc.totalSales + item.totalSales,
          totalCost: acc.totalCost + item.totalCost,
          totalProfit: acc.totalProfit + item.totalProfit,
          quantitySold: acc.quantitySold + item.quantitySold,
          margin: 0,
        }),
        { totalSales: 0, totalCost: 0, totalProfit: 0, quantitySold: 0, margin: 0 }
      )
    : null;
  if (totals) totals.margin = totals.totalSales > 0 ? (totals.totalProfit / totals.totalSales) * 100 : 0;

  const byMonth = (itemStats?.by_month || []).map((m) => ({
    month: m.month,
    totalSales: Number(m.total_sales || 0),
    totalCost: Number(m.total_cost || 0),
    totalProfit: Number(m.total_profit || 0),
    quantitySold: Number(m.total_quantity || 0),
  }));

  const term = search;
  const filteredItems = byItem;

  const paginatedItems = filteredItems.slice((page - 1) * 25, page * 25);

  const handleStockSelect = (code: string) => {
    setSelectedStockCode((current) => (current === code ? '' : code));
  };


  const getReport = (): ReportDocument => ({
    title: 'Gross Profit Report',
    fileName: `gross-profit-${year}`,
    filters: [['Year', String(year)], ...(term ? [['Search', term] as [string, string]] : [])],
    summary: totals
      ? [
          ['Total sales', fmtMoney(totals.totalSales)],
          ['Total cost', fmtMoney(totals.totalCost)],
          ['Gross profit', fmtMoney(totals.totalProfit)],
          ['Margin', fmtPct(totals.margin)],
        ]
      : [],
    columns: [
      { label: 'Stock Code' }, { label: 'Description' }, { label: 'Qty Sold', align: 'right' },
      { label: 'Sales', align: 'right' }, { label: 'Cost', align: 'right' }, { label: 'Profit', align: 'right' },
      { label: 'Margin', align: 'right' },
    ],
    rows: filteredItems.map((i) => [
      i.stock_code, i.description, fmtNum(i.quantitySold), fmtMoney(i.totalSales), fmtMoney(i.totalCost), fmtMoney(i.totalProfit), fmtPct(i.margin),
    ]),
    totals: totals
      ? ['TOTAL', '', fmtNum(totals.quantitySold), fmtMoney(totals.totalSales), fmtMoney(totals.totalCost), fmtMoney(totals.totalProfit), fmtPct(totals.margin)]
      : undefined,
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
          <h1 className="text-3xl font-bold">Gross Profit Report</h1>
          <p className="text-gray-600 mt-1">Profitability analysis by item</p>
        </div>
        <ReportActions className="ml-auto" getReport={getReport} disabled={statsLoading || filteredItems.length === 0} />
      </div>

      {/* Filters */}
      <Card className="p-6">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="text-sm font-medium text-gray-700 mb-1 block">Year</label>
            <Select value={year.toString()} onValueChange={(v) => { setYear(parseInt(v)); setPage(1); setSelectedStockCode(''); }}>
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {years.map(y => (
                  <SelectItem key={y} value={y.toString()}>{y}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex-1 min-w-64">
            <label className="text-sm font-medium text-gray-700 mb-1 block">Search Items</label>
            <ItemSearchInput
              value={searchTerm}
              onChange={(v) => {
                setSearchTerm(v);
                setPage(1);
              }}
              onPick={(item) => setSelectedStockCode(item.stock_code)}
              placeholder="Code, description, barcode or supplier code..."
            />
          </div>

          {(searchTerm || selectedStockCode) && (
            <Button
              variant="ghost"
              onClick={() => { setSearchTerm(''); setSelectedStockCode(''); setPage(1); }}
              className="text-red-600"
            >
              Clear
            </Button>
          )}
        </div>
      </Card>

      {/* Summary Stats */}
      {totals && (
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
          <Card className="p-4">
            <p className="text-xs text-gray-600 uppercase">Total Sales{term ? ' (matching)' : ''}</p>
            <p className="text-xl font-bold">R {money(totals.totalSales, 2)}</p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-gray-600 uppercase">Total Cost</p>
            <p className="text-xl font-bold text-red-600">R {money(totals.totalCost, 2)}</p>
          </Card>
          <Card className="p-4 border-l-4 border-l-green-500">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-green-600" />
              <div>
                <p className="text-xs text-gray-600 uppercase">Gross Profit</p>
                <p className="text-xl font-bold text-green-600">R {money(totals.totalProfit, 2)}</p>
              </div>
            </div>
          </Card>
          <Card className="p-4 border-l-4 border-l-blue-500">
            <div className="flex items-center gap-2">
              <Percent className="w-5 h-5 text-blue-600" />
              <div>
                <p className="text-xs text-gray-600 uppercase">Avg Margin</p>
                <p className="text-xl font-bold text-blue-600">{totals.margin?.toFixed(1)}%</p>
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-gray-600 uppercase">Items Sold</p>
            <p className="text-xl font-bold">{fixed(totals.quantitySold, 2)}</p>
          </Card>
        </div>
      )}

      {/* Monthly Trend */}
      <Card className="p-6">
        <h3 className="text-lg font-semibold mb-4">
          Monthly Trend {selectedStockCode && `— ${selectedStockCode}`}
        </h3>
        {!selectedStockCode ? (
          <p className="text-gray-500 text-center py-8">Click an item below to see its monthly trend</p>
        ) : trendLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : byMonth.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className="text-left py-3 px-3 font-medium text-gray-600">Month</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Qty Sold</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Sales</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Cost</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Profit</th>
                  <th className="text-right py-3 px-3 font-medium text-gray-600">Margin</th>
                </tr>
              </thead>
              <tbody>
                {byMonth.map((month) => {
                  const margin = month.totalSales > 0 ? (month.totalProfit / month.totalSales) * 100 : 0;
                  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                  return (
                    <tr key={month.month} className="border-b hover:bg-gray-50">
                      <td className="py-3 px-3 font-medium">{monthNames[month.month - 1]}</td>
                      <td className="py-3 px-3 text-right">{fixed(month.quantitySold, 2)}</td>
                      <td className="py-3 px-3 text-right">R {money(month.totalSales, 2)}</td>
                      <td className="py-3 px-3 text-right text-red-600">R {money(month.totalCost, 2)}</td>
                      <td className="py-3 px-3 text-right font-medium text-green-600">R {money(month.totalProfit, 2)}</td>
                      <td className="py-3 px-3 text-right">
                        <span className={`px-2 py-1 rounded text-xs font-medium ${
                          margin >= 30 ? 'bg-green-100 text-green-800' :
                          margin >= 20 ? 'bg-amber-100 text-amber-800' :
                          'bg-red-100 text-red-800'
                        }`}>
                          {margin.toFixed(1)}%
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-gray-500 text-center py-8">No data available for {year}</p>
        )}
      </Card>

      {/* By Item Table */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">
            Profitability by Item
            {term && <span className="text-sm font-normal text-gray-500"> · {filteredItems.length} matching &quot;{term}&quot;</span>}
          </h3>
          {statsFetching && !statsLoading && <Loader className="w-4 h-4 animate-spin text-gray-400" />}
        </div>

        {statsLoading ? (
          <div className="flex items-center justify-center h-64">
            <Loader className="w-8 h-8 animate-spin text-blue-600" />
          </div>
        ) : statsError ? (
          <p className="text-center py-12 text-red-600">Failed to load gross profit data.</p>
        ) : paginatedItems.length > 0 ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className="text-left py-3 px-3 font-medium text-gray-600">Stock Code</th>
                    <th className="text-left py-3 px-3 font-medium text-gray-600">Description</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Qty Sold</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Sales</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Cost</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Profit</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedItems.map((item) => (
                    <tr
                      key={item.stock_code}
                      onClick={() => handleStockSelect(item.stock_code)}
                      className={`border-b hover:bg-gray-50 cursor-pointer ${selectedStockCode === item.stock_code ? 'bg-blue-50' : ''}`}
                      title="Click to view this item's monthly trend"
                    >
                      <td className="py-3 px-3 font-mono">{item.stock_code}</td>
                      <td className="py-3 px-3 max-w-xs truncate">{item.description}</td>
                      <td className="py-3 px-3 text-right">{fixed(item.quantitySold, 2)}</td>
                      <td className="py-3 px-3 text-right">R {money(item.totalSales, 2)}</td>
                      <td className="py-3 px-3 text-right text-red-600">R {money(item.totalCost, 2)}</td>
                      <td className="py-3 px-3 text-right font-medium text-green-600">
                        R {money(item.totalProfit, 2)}
                      </td>
                      <td className="py-3 px-3 text-right">
                        <span className={`px-2 py-1 rounded text-xs font-medium ${
                          item.margin >= 30 ? 'bg-green-100 text-green-800' :
                          item.margin >= 20 ? 'bg-amber-100 text-amber-800' :
                          'bg-red-100 text-red-800'
                        }`}>
                          {item.margin.toFixed(1)}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {filteredItems.length > 25 && (
              <div className="flex items-center justify-between mt-4 pt-4 border-t">
                <p className="text-sm text-gray-600">
                  Showing {((page - 1) * 25) + 1} to {Math.min(page * 25, filteredItems.length)} of {filteredItems.length} items
                </p>
                <Pagination
                  currentPage={page}
                  totalPages={Math.ceil(filteredItems.length / 25)}
                  onPageChange={setPage}
                />
              </div>
            )}
          </>
        ) : (
          <div className="text-center py-12">
            <DollarSign className="w-16 h-16 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-600 text-lg">
              {term ? `No sales in ${year} for items matching "${term}"` : `No sales recorded for ${year}`}
            </p>
            {term && (
              unsoldMatches.length > 0 ? (
                <p className="text-sm text-gray-500 mt-2">
                  Matching items with no sales: {unsoldMatches.map((m) => `${m.stock_item_id} (${m.description})`).join(', ')}
                </p>
              ) : (
                <p className="text-sm text-gray-500 mt-2">No active stock item matches that search.</p>
              )
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
