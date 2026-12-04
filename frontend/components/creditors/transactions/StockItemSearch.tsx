'use client';

/** Stock item search/picker shared by Returns, RFC send and RFC status-by-item. */

import { useRef, useState } from 'react';
import { Loader, Search } from 'lucide-react';
import { stockControlApi } from '@/lib/stockControlApi';
import type { StockItem } from '@/lib/types/stockControl';
import { money } from './SupplierAccountStep';

interface StockItemSearchProps {
  onSelect: (item: StockItem) => void;
  /** When given, offers a "This supplier's items only" filter (on by default). */
  supplierId?: number;
  title?: string;
  placeholder?: string;
}

export default function StockItemSearch({
  onSelect,
  supplierId,
  title = 'Select Item',
  placeholder = 'Search by stock code, supplier code, description or barcode...',
}: StockItemSearchProps) {
  const [term, setTerm] = useState('');
  const [supplierOnly, setSupplierOnly] = useState(!!supplierId);
  const [results, setResults] = useState<StockItem[]>([]);
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const run = async (q: string, onlySupplier: boolean) => {
    const mine = ++seq.current;
    const filterSupplier = onlySupplier && supplierId ? supplierId : undefined;
    if (!q.trim() && !filterSupplier) {
      setResults([]);
      return;
    }
    setLoading(true);
    try {
      const data = await stockControlApi.stockItems.list({
        search: q.trim() || undefined,
        supplier: filterSupplier,
        is_active: true,
        page_size: 25,
      });
      if (mine === seq.current) setResults(data.results || []);
    } catch (err) {
      console.error('Stock item search failed:', err);
      if (mine === seq.current) setResults([]);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  };

  const onChange = (q: string) => {
    setTerm(q);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => run(q, supplierOnly), 300);
  };

  const toggle = (only: boolean) => {
    setSupplierOnly(only);
    run(term, only);
  };

  return (
    <div className="border rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold text-gray-900">{title}</h3>
        {supplierId && (
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={supplierOnly} onChange={e => toggle(e.target.checked)} className="rounded" />
            This supplier&apos;s items only
          </label>
        )}
      </div>
      <div className="relative">
        <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
        <input
          type="text"
          value={term}
          onChange={e => onChange(e.target.value)}
          onFocus={() => results.length === 0 && run(term, supplierOnly)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (results.length > 0) onSelect(results[0]);
            }
          }}
          placeholder={placeholder}
          className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>
      {(loading || results.length > 0) && (
        <div className="border rounded max-h-64 overflow-y-auto divide-y">
          {loading ? (
            <div className="p-4 flex justify-center text-gray-500">
              <Loader className="w-4 h-4 animate-spin" />
            </div>
          ) : (
            results.map(item => (
              <button
                key={item.stock_code}
                type="button"
                onClick={() => onSelect(item)}
                className="w-full text-left px-3 py-2 hover:bg-blue-50 grid grid-cols-12 gap-2 text-sm"
              >
                <span className="col-span-2 font-mono">{item.stock_code}</span>
                <span className="col-span-5">{item.description}</span>
                <span className="col-span-2 font-mono text-gray-500">{item.supplier_code || ''}</span>
                <span className="col-span-1 text-right text-gray-600">{Number(item.quantity_on_hand) || 0}</span>
                <span className="col-span-2 text-right">{money(item.cost_price)}</span>
              </button>
            ))
          )}
        </div>
      )}
      {!loading && results.length === 0 && term.trim() && (
        <p className="text-sm text-gray-500">
          No items found{supplierId && supplierOnly ? " for this supplier - untick \"This supplier's items only\" to search all items" : ''}.
        </p>
      )}
    </div>
  );
}
