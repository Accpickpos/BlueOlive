'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getStockItems, getStockSummary } from '@/lib/stockApi';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Loader, Package, Search, TrendingUp, History,
  DollarSign, ArrowRight, Users, Boxes, Layers, Clock, Trophy, ArrowDown, BarChart3, ScrollText,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

const BASE = '/dashboard/admin/stock-control/enquiries';

const ENQUIRY_TYPES = [
  { key: '1', href: `${BASE}/item`, title: 'Individual Item', description: 'Pricing, quantities, MTD/YTD sales and last purchase/sale for one item', Icon: Package, color: 'text-blue-600' },
  { key: '2', href: `${BASE}/item-history`, title: 'Stock Item History', description: 'Sales (by debtor / salesman) or purchase history for one item', Icon: ScrollText, color: 'text-sky-600' },
  { key: '3', href: `${BASE}/valuation`, title: 'Stock Valuation', description: 'Value of quantity on hand or counted, by department', Icon: DollarSign, color: 'text-green-600' },
  { key: '4', href: `${BASE}/movements`, title: 'Stock Movements', description: 'Quantity in, out and running balance per item', Icon: TrendingUp, color: 'text-purple-600' },
  { key: '5', href: `${BASE}/contribution`, title: 'Stock Contribution', description: 'Department sales & stock holding, units by department or supplier', Icon: BarChart3, color: 'text-indigo-600' },
  { key: '6', href: `${BASE}/trends`, title: 'Sales Trends', description: 'Monthly sales for an item or all items vs last year', Icon: History, color: 'text-amber-600' },
  { key: '7', href: `${BASE}/sales-by-department`, title: 'Sales Departments', description: 'Monthly sales values, and sales + purchase statistics for all departments', Icon: Layers, color: 'text-teal-600' },
  { key: '8', href: `${BASE}/salesman`, title: 'Salesman', description: 'Month-by-month and YTD sales per salesman (logged-in user)', Icon: Users, color: 'text-orange-600' },
  { key: '9', href: `${BASE}/hourly-analysis`, title: 'Hourly Analysis', description: 'Sales value and profit by hour of day', Icon: Clock, color: 'text-cyan-600' },
  { key: 'A', href: `${BASE}/purchase-history`, title: 'Purchase History', description: 'Stock purchases with exclusive, tax and inclusive values', Icon: ArrowDown, color: 'text-emerald-600' },
  { key: 'B', href: `${BASE}/top-sellers`, title: 'Top Sellers', description: 'Best sellers by value or quantity, per department or supplier', Icon: Trophy, color: 'text-rose-600' },
  { key: 'C', href: `${BASE}/packs-bundles`, title: 'Packs / Bundles', description: 'Composition of a pack, or where an item is used', Icon: Boxes, color: 'text-fuchsia-600' },
  { key: 'D', href: `${BASE}/shrink-bulk`, title: 'Shrink Wrap / Bulk', description: 'Shrinks per bulk item and bulk item sales', Icon: Layers, color: 'text-lime-700' },
];

export default function StockControlEnquiriesPage() {
  const router = useRouter();
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const { data: summary, isLoading: _summaryLoading } = useQuery({
    queryKey: ['stock-summary'],
    queryFn: getStockSummary,
    staleTime: 5 * 60 * 1000,
  });

  // Handle search when user types
  const handleSearch = async (value: string) => {
    setSearchTerm(value);
    if (value.length >= 2) {
      setIsSearching(true);
      try {
        const result = await getStockItems({ search: value, page_size: 10 });
        setSearchResults(result.results || []);
      } catch (error) {
        console.error('Search error:', error);
        setSearchResults([]);
      } finally {
        setIsSearching(false);
      }
    } else {
      setSearchResults([]);
    }
  };

  const handleItemClick = (stockCode: string) => {
    router.push(`/dashboard/admin/stock-control/enquiries/item?code=${stockCode}`);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold">Stock Control - Enquiries</h1>
        <p className="text-gray-600 mt-1">Search and enquire about stock items</p>
      </div>

      {/* Quick Search */}
      <Card className="p-6">
        <h2 className="text-lg font-semibold mb-4">Quick Item Search</h2>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
          <Input
            placeholder="Search by stock code or description..."
            value={searchTerm}
            onChange={(e) => handleSearch(e.target.value)}
            className="pl-10 h-12 text-lg"
          />
          {isSearching && (
            <Loader className="absolute right-3 top-1/2 transform -translate-y-1/2 w-5 h-5 animate-spin text-blue-600" />
          )}
        </div>

        {/* Search Results Dropdown */}
        {searchResults.length > 0 && (
          <div className="mt-2 border rounded-lg divide-y max-h-64 overflow-y-auto">
            {searchResults.map((item: any) => (
              <button
                key={item.stock_code}
                onClick={() => handleItemClick(item.stock_code)}
                className="w-full px-4 py-3 text-left hover:bg-gray-50 flex items-center justify-between"
              >
                <div>
                  <span className="font-mono font-medium">{item.stock_code}</span>
                  <span className="text-gray-500 ml-2">{item.description}</span>
                </div>
                <div className="text-right">
                  <span className="text-sm text-gray-600">QOH: </span>
                  <span className={`font-medium ${Number(item.quantity_on_hand) <= 0 ? 'text-red-600' : Number(item.quantity_on_hand) <= Number(item.reorder_quantity) ? 'text-amber-600' : 'text-green-600'}`}>
                    {Number(item.quantity_on_hand || 0).toFixed(2) || 0}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}

        {searchTerm.length >= 2 && searchResults.length === 0 && !isSearching && (
          <p className="mt-2 text-gray-500 text-sm">No items found matching &quot;{searchTerm}&quot;</p>
        )}
      </Card>

      {/* Summary Cards */}
      {summary && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Card className="p-6 border-l-4 border-l-green-500">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-600 uppercase">Total Stock Value</p>
                <p className="text-2xl font-bold text-green-600 mt-1">
                  R {summary.total_value?.toLocaleString('en-ZA', { maximumFractionDigits: 0 }) || 0}
                </p>
              </div>
              <DollarSign className="w-8 h-8 text-green-200" />
            </div>
          </Card>

          <Card className="p-6 border-l-4 border-l-amber-500">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-600 uppercase">Low Stock Items</p>
                <p className="text-2xl font-bold text-amber-600 mt-1">
                  {summary.low_stock_count || 0}
                </p>
              </div>
              <TrendingUp className="w-8 h-8 text-amber-200" />
            </div>
          </Card>

          <Card className="p-6 border-l-4 border-l-red-500">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-600 uppercase">Out of Stock</p>
                <p className="text-2xl font-bold text-red-600 mt-1">
                  {summary.out_of_stock_count || 0}
                </p>
              </div>
              <Package className="w-8 h-8 text-red-200" />
            </div>
          </Card>
        </div>
      )}

      {/* Enquiry Types — manual §3.3 menu order */}
      <div>
        <h2 className="text-xl font-semibold mb-4">Enquiry Types</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {ENQUIRY_TYPES.map(({ key, href, title, description, Icon, color }) => (
            <Link key={href} href={href}>
              <Card className="p-6 hover:shadow-lg transition-shadow cursor-pointer h-full">
                <div className="flex items-start justify-between">
                  <Icon className={`w-10 h-10 mb-3 ${color}`} />
                  <span className="text-xs font-mono text-gray-400">{key}</span>
                </div>
                <h3 className="font-bold text-lg">{title}</h3>
                <p className="text-sm text-gray-600 mt-1">{description}</p>
                <div className={`mt-4 flex items-center text-sm font-medium ${color}`}>
                  Go to enquiry <ArrowRight className="w-4 h-4 ml-1" />
                </div>
              </Card>
            </Link>
          ))}
        </div>
      </div>

      {/* Quick Tips */}
      <Card className="p-6 bg-gray-50">
        <h3 className="font-semibold mb-2">Quick Tips</h3>
        <ul className="text-sm text-gray-600 space-y-1">
          <li>• Use the search bar above to quickly find any stock item</li>
          <li>• Click on any item in the search results to view its full details</li>
          <li>• Individual Item enquiry shows pricing, transactions, and current stock levels</li>
          <li>• Stock Movements tracks all incoming and outgoing stock transactions</li>
        </ul>
      </Card>
    </div>
  );
}
