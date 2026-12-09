'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader, Package, Search, X } from 'lucide-react';
import { stockControlApi } from '@/lib/stockControlApi';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import type { StockItem } from '@/lib/types/stockControl';
import { fixed } from '@/lib/format';

interface ItemSearchInputProps {
  /** Free-text search value (code, description, barcode...). */
  value: string;
  onChange: (value: string) => void;
  /** Called when a suggestion is picked; the input is set to its stock code first. */
  onPick?: (item: StockItem) => void;
  placeholder?: string;
  className?: string;
}

/**
 * Search box for report filters that suggests stock items as soon as it is
 * focused (and narrows them as you type), while still allowing free-text
 * partial searches. Suggestions come from StockItemViewSet.lookup.
 */
export function ItemSearchInput({
  value,
  onChange,
  onPick,
  placeholder = 'Code, description or barcode...',
  className = '',
}: ItemSearchInputProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const query = useDebouncedValue(value.trim(), 250);

  const { data, isFetching, isError } = useQuery({
    queryKey: ['item-search-suggestions', query],
    queryFn: () => stockControlApi.stockItems.lookup(query, 10, 0),
    enabled: open,
    staleTime: 30 * 1000,
  });
  const suggestions = data?.results ?? [];

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const pick = (item: StockItem) => {
    onChange(item.stock_code);
    onPick?.(item);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, -1));
    } else if (e.key === 'Enter') {
      if (open && active >= 0 && suggestions[active]) {
        e.preventDefault();
        pick(suggestions[active]);
      } else {
        setOpen(false); // keep the typed text as a partial search
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div ref={wrapperRef} className={`relative ${className}`}>
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4 pointer-events-none" />
      <input
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        className="w-full h-10 pl-10 pr-9 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            onChange('');
            setOpen(true);
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-700"
          aria-label="Clear search"
        >
          <X className="w-4 h-4" />
        </button>
      )}

      {open && (
        <div id={listId} className="absolute z-50 mt-1 w-full min-w-[320px] bg-white border border-gray-200 rounded-md shadow-lg max-h-80 overflow-y-auto">
          {isFetching && !data ? (
            <div className="flex items-center gap-2 px-3 py-3 text-sm text-gray-500">
              <Loader className="w-4 h-4 animate-spin" /> Loading items...
            </div>
          ) : isError ? (
            <div className="px-3 py-3 text-sm text-red-600">Could not load suggestions.</div>
          ) : suggestions.length === 0 ? (
            <div className="px-3 py-3 text-sm text-gray-500">
              {query ? `No stock items match "${query}"` : 'No stock items found'}
            </div>
          ) : (
            <ul role="listbox">
              {!query && (
                <li className="px-3 pt-2 pb-1 text-xs uppercase text-gray-400">Stock items</li>
              )}
              {suggestions.map((item, i) => (
                <li
                  key={item.stock_code}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(item);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={`flex items-center justify-between gap-3 px-3 py-2 cursor-pointer ${
                    i === active ? 'bg-blue-50' : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Package className="w-4 h-4 text-gray-400 flex-shrink-0" />
                      <span className="font-mono font-medium text-gray-900">{item.stock_code}</span>
                      {item.barcode && <span className="text-xs text-gray-400">{item.barcode}</span>}
                    </div>
                    <p className="text-sm text-gray-500 truncate ml-6">{item.description}</p>
                  </div>
                  <span className="text-xs text-gray-500 flex-shrink-0">{fixed(item.quantity_on_hand, 0)} on hand</span>
                </li>
              ))}
              {(data?.count ?? 0) > suggestions.length && (
                <li className="px-3 py-2 text-xs text-gray-400 border-t">
                  Showing {suggestions.length} of {data?.count}. Keep typing to narrow down.
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default ItemSearchInput;
