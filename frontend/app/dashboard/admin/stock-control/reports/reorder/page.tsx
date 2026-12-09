'use client';

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { stockControlApi } from '@/lib/stockControlApi';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import {
  Loader, Search, ArrowLeft, Download, AlertTriangle,
  Package, ArrowRight
} from 'lucide-react';
import Link from 'next/link';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, type ReportDocument } from '@/lib/reportExport';
import { ItemSearchInput } from '@/components/stock-control/ItemSearchInput';
import { num, fixed, money } from '@/lib/format';
import type { StockItem } from '@/lib/types/stockControl';
import { Pagination } from '@/components/ui/pagination';

const PAGE_SIZE = 25;

/** Qty still needed to reach the reorder level (same basis as the list: available qty). */
const shortageOf = (item: StockItem) =>
  Math.max(0, num(item.reorder_quantity) - num(item.available_quantity ?? item.quantity_on_hand));


export default function ReorderReportPage() {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [level, setLevel] = useState<'all' | 'critical' | 'low'>('all');

  // Debounce typing so each keystroke doesn't fire a request.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const levelParam = level === 'all' ? undefined : level;

  // Filtered, server-paginated table. The response also carries `summary`
  // for the whole (unfiltered) reorder list, used by the cards.
  const { data: lowStockItems, isLoading, isFetching, isError } = useQuery({
    queryKey: ['low-stock-items', { search, level }, page],
    queryFn: () => stockControlApi.stockItems.getLowStock({
      search: search || undefined,
      level: levelParam,
      page,
      page_size: PAGE_SIZE,
    }),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchInterval: 30 * 1000,
    refetchOnWindowFocus: true,
  });

  const summary = lowStockItems?.summary;
  const items = lowStockItems?.results || [];
  const count = lowStockItems?.count || 0;


  const getReport = async (): Promise<ReportDocument> => {
    const all = await stockControlApi.stockItems.getLowStockAll({ search: search || undefined, level: levelParam });
    const totalValue = all.reduce((sum, i) => sum + shortageOf(i) * num(i.cost_price), 0);
    return {
      title: 'Re-Order Report',
      fileName: 'reorder-report',
      filters: [
        ['Stock level', level === 'all' ? 'All items' : level === 'critical' ? 'Out of stock only' : 'Low stock only'],
        ...(search ? [['Search', search] as [string, string]] : []),
      ],
      summary: [
        ['Out of stock', String(summary?.out_of_stock_count ?? 0)],
        ['Low stock', String(summary?.low_stock_count ?? 0)],
        ['Items listed', String(all.length)],
        ['Reorder value', fmtMoney(totalValue)],
      ],
      columns: [
        { label: 'Stock Code' }, { label: 'Description' }, { label: 'QOH', align: 'right' }, { label: 'Available', align: 'right' },
        { label: 'Reorder Qty', align: 'right' }, { label: 'Shortage', align: 'right' }, { label: 'Cost', align: 'right' },
        { label: 'Reorder Value', align: 'right' }, { label: 'Status' },
      ],
      rows: all.map((i) => {
        const shortage = shortageOf(i);
        return [
          i.stock_code, i.description, fmtNum(i.quantity_on_hand), fmtNum(i.available_quantity), fmtNum(i.reorder_quantity),
          fmtNum(shortage), fmtMoney(i.cost_price), fmtMoney(shortage * num(i.cost_price)),
          num(i.quantity_on_hand) <= 0 ? 'OUT OF STOCK' : 'LOW STOCK',
        ];
      }),
      totals: ['TOTAL', '', '', '', '', '', '', fmtMoney(totalValue), ''],
    };
  };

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
          <h1 className="text-3xl font-bold">Re-Order Report</h1>
          <p className="text-gray-600 mt-1">Items at or below reorder level</p>
        </div>
        <ReportActions className="ml-auto" getReport={getReport} disabled={count === 0} />
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card className="p-6 border-l-4 border-l-red-500">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-gray-600 uppercase">Out of Stock</p>
              <p className="text-2xl font-bold text-red-600 mt-1">{summary?.out_of_stock_count ?? 0}</p>
            </div>
            <Package className="w-8 h-8 text-red-200" />
          </div>
        </Card>

        <Card className="p-6 border-l-4 border-l-amber-500">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-gray-600 uppercase">Low Stock</p>
              <p className="text-2xl font-bold text-amber-600 mt-1">{summary?.low_stock_count ?? 0}</p>
            </div>
            <AlertTriangle className="w-8 h-8 text-amber-200" />
          </div>
        </Card>

        <Card className="p-6 border-l-4 border-l-blue-500">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-gray-600 uppercase">Total Items</p>
              <p className="text-2xl font-bold text-blue-600 mt-1">{summary?.total_items ?? 0}</p>
            </div>
            <Package className="w-8 h-8 text-blue-200" />
          </div>
        </Card>

        <Card className="p-6 border-l-4 border-l-purple-500">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-gray-600 uppercase">Reorder Value</p>
              <p className="text-2xl font-bold text-purple-600 mt-1">
                R {money(summary?.reorder_value)}
              </p>
            </div>
            <Download className="w-8 h-8 text-purple-200" />
          </div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="p-6">
        <div className="flex items-center gap-2 mb-4">
          <Search className="w-5 h-5 text-gray-600" />
          <h2 className="text-lg font-semibold">Filters</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="text-sm font-medium text-gray-700 mb-1 block">Search</label>
            <ItemSearchInput
              value={searchInput}
              onChange={setSearchInput}
              placeholder="Code, description, barcode, supplier code..."
            />
          </div>

          <div>
            <label className="text-sm font-medium text-gray-700 mb-1 block">Stock Level</label>
            <Select
              value={level}
              onValueChange={(value) => { setLevel(value as 'all' | 'critical' | 'low'); setPage(1); }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Items</SelectItem>
                <SelectItem value="critical">Out of Stock Only</SelectItem>
                <SelectItem value="low">Low Stock Only</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </Card>

      {/* Data Table */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">Items Requiring Reorder</h3>
          {isFetching && !isLoading && <Loader className="w-4 h-4 animate-spin text-gray-400" />}
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center h-64">
            <Loader className="w-8 h-8 animate-spin text-blue-600" />
          </div>
        ) : isError ? (
          <p className="text-center py-12 text-red-600">Failed to load the reorder list.</p>
        ) : items.length > 0 ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className="text-left py-3 px-3 font-medium text-gray-600">Stock Code</th>
                    <th className="text-left py-3 px-3 font-medium text-gray-600">Description</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">QOH</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Reorder Qty</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Shortage</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Cost</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Reorder Value</th>
                    <th className="text-center py-3 px-3 font-medium text-gray-600">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const shortage = shortageOf(item);
                    const reorderValue = shortage * num(item.cost_price);

                    return (
                      <tr key={item.stock_code} className="border-b hover:bg-gray-50">
                        <td className="py-3 px-3 font-mono">{item.stock_code}</td>
                        <td className="py-3 px-3 max-w-xs truncate">{item.description}</td>
                        <td className={`py-3 px-3 text-right font-medium ${
                          num(item.quantity_on_hand) <= 0 ? 'text-red-600' : 'text-amber-600'
                        }`}>
                          {fixed(item.quantity_on_hand, 2)}
                        </td>
                        <td className="py-3 px-3 text-right">{fixed(item.reorder_quantity, 2)}</td>
                        <td className="py-3 px-3 text-right font-medium text-red-600">
                          {shortage.toFixed(2)}
                        </td>
                        <td className="py-3 px-3 text-right">
                          R {fixed(item.cost_price, 2)}
                        </td>
                        <td className="py-3 px-3 text-right font-medium">
                          R {reorderValue.toFixed(2)}
                        </td>
                        <td className="py-3 px-3 text-center">
                          {num(item.quantity_on_hand) <= 0 ? (
                            <span className="inline-flex items-center px-2 py-1 rounded text-xs bg-red-100 text-red-800">
                              OUT OF STOCK
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-1 rounded text-xs bg-amber-100 text-amber-800">
                              LOW STOCK
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {count > PAGE_SIZE && (
              <div className="flex items-center justify-between mt-4 pt-4 border-t">
                <p className="text-sm text-gray-600">
                  Showing {((page - 1) * PAGE_SIZE) + 1} to {Math.min(page * PAGE_SIZE, count)} of {count} items
                </p>
                <Pagination
                  currentPage={page}
                  totalPages={Math.ceil(count / PAGE_SIZE)}
                  onPageChange={setPage}
                />
              </div>
            )}
          </>
        ) : (
          <div className="text-center py-12">
            <Package className="w-16 h-16 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-600 text-lg">
              {search || level !== 'all' ? 'No items match your filters' : 'No items requiring reorder'}
            </p>
          </div>
        )}
      </Card>

      {/* Quick Actions */}
      <Card className="p-6 bg-blue-50">
        <h3 className="font-semibold mb-3">Quick Actions</h3>
        <div className="flex gap-4">
          <Link href="/dashboard/admin/stock-control/maintenance/items">
            <Button variant="outline">
              Create Purchase Order
              <ArrowRight className="w-4 h-4 ml-2" />
            </Button>
          </Link>
        </div>
      </Card>
    </div>
  );
}
