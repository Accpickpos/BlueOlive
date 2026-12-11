'use client';

import { Package } from 'lucide-react';
import { stockControlApi } from '@/lib/stockControlApi';
import type { StockItem } from '@/lib/types/stockControl';
import { SearchCombobox } from '@/components/ui/search-combobox';
import { searchCatalog } from '@/lib/offline/catalog';
import { browserReportsOffline, isConnectivityError } from '@/lib/offline/connectivity';

/** Past this, a typeahead lookup is treated as offline and served locally. */
const ONLINE_LOOKUP_TIMEOUT_MS = 5_000;

/**
 * Server lookup with the offline catalogue as fallback, so the till can keep
 * ringing up items during an outage. The catalogue rows carry the same field
 * names as StockItemListSerializer for everything this picker reads.
 */
async function searchStockItems(query: string, offset: number) {
  const offline = () =>
    searchCatalog(query, 20, offset) as unknown as Promise<{
      results: StockItem[];
      count: number;
      hasMore: boolean;
    }>;
  if (browserReportsOffline()) return offline();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      stockControlApi.stockItems.lookup(query, 20, offset),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' })),
          ONLINE_LOOKUP_TIMEOUT_MS
        );
      }),
    ]);
  } catch (error) {
    if (isConnectivityError(error)) return offline();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface StockItemPickerProps {
  onSelect: (item: {
    stock_code: string;
    description: string;
    selling_price: number;
    cost_price: number;
    tax_code: string | number;
    tax_code_detail?: { code: string; rate?: number };
    /**
     * Admin tax code number for the document line (Settings > Tax Codes), or
     * null when the item has none — use the admin default code then.
     */
    tax_code_number: number | null;
    quantity_on_hand: number;
    sales_mtd_quantity: number;
  }) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}

/**
 * Thin wrapper around SearchCombobox for stock-item/line-item lookup — see
 * StockItemViewSet.lookup (backend/core/apps/stock_control/views.py) for
 * the endpoint (StockItemListSerializer response shape).
 */
export function StockItemPicker({
  onSelect,
  label = 'Stock Item',
  placeholder = 'Search stock items...',
  disabled = false,
}: StockItemPickerProps) {
  return (
    <SearchCombobox<StockItem>
      queryKeyPrefix="stock-item-lookup"
      searchFn={searchStockItems}
      getId={(item) => item.stock_code}
      getLabel={(item) => item.stock_code}
      renderOption={(item) => {
        const qty = Number(item.available_quantity ?? item.quantity_on_hand ?? 0);
        const outOfStock = qty <= 0 && !item.allow_negative_quantities;
        return (
          <div className="flex items-center justify-between">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-gray-400 flex-shrink-0" />
                <span className="font-medium text-gray-900">{item.stock_code}</span>
                {item.barcode && <span className="text-xs text-gray-400">({item.barcode})</span>}
              </div>
              <p className="text-sm text-gray-500 truncate ml-6">{item.description}</p>
            </div>
            <div className="text-right ml-4 flex-shrink-0">
              <div className="font-medium text-green-600">R{Number(item.selling_price_1 || 0).toFixed(2)}</div>
              <div className="text-xs text-gray-400">
                Cost: R{(Number(item.average_cost) || Number(item.cost_price) || 0).toFixed(2)}
              </div>
              <div className={`text-xs font-medium ${outOfStock ? 'text-red-600' : 'text-gray-500'}`}>
                {qty} on hand{outOfStock ? ' — out of stock' : ''}
              </div>
            </div>
          </div>
        );
      }}
      onSelect={(item) =>
        onSelect({
          stock_code: item.stock_code,
          description: item.description,
          selling_price: Number(item.selling_price_1 || 0),
          // average_cost arrives as "0.00" (a truthy string) when unset, so compare
          // numbers - otherwise the real cost_price is skipped and sales post at R0 cost.
          cost_price: Number(item.average_cost) || Number(item.cost_price) || 0,
          tax_code: String(item.tax_code),
          tax_code_detail: item.tax_code_detail,
          tax_code_number: item.tax_code_number ?? null,
          quantity_on_hand: Number(item.available_quantity ?? item.quantity_on_hand ?? 0),
          sales_mtd_quantity: Number(item.sales_mtd_quantity ?? 0),
        })
      }
      label={label}
      placeholder={placeholder}
      disabled={disabled}
    />
  );
}

export default StockItemPicker;
