'use client';

import { useMemo, useState } from 'react';
import { ArrowLeft, Save, X, ChevronUp, ChevronDown, CheckCircle, Plus, Play, Trash2, Loader } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { stockControlApi } from '@/lib/stockControlApi';
import type { StockItem, StockTake, StockTakeItem } from '@/lib/types/stockControl';
import { num, fixed } from '@/lib/format';

interface StockCountProps {
  onBack: () => void;
}

/** Follow DRF pagination until every page is loaded. */
async function fetchAllPages<T>(url: string, params: Record<string, unknown> = {}): Promise<T[]> {
  const out: T[] = [];
  let page = 1;
  for (;;) {
    const { data } = await api.get(url, { params: { ...params, page, page_size: 100 } });
    if (Array.isArray(data)) return data as T[];
    out.push(...((data?.results ?? []) as T[]));
    if (!data?.next) return out;
    page += 1;
  }
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const errorMessage = (err: unknown) => {
  const e = err as { response?: { data?: { error?: string; detail?: string } }; message?: string };
  return e?.response?.data?.error ?? e?.response?.data?.detail ?? e?.message ?? 'Unknown error';
};

export default function StockCount({ onBack }: StockCountProps) {
  const [stockTakeId, setStockTakeId] = useState<number | null>(null);
  const [completed, setCompleted] = useState(false);

  if (completed) {
    return <CountCompleted onBack={onBack} />;
  }
  if (!stockTakeId) {
    return <SelectStockTake onBack={onBack} onSelect={setStockTakeId} />;
  }
  return (
    <CountScreen
      stockTakeId={stockTakeId}
      onBack={() => setStockTakeId(null)}
      onCompleted={() => setCompleted(true)}
    />
  );
}

// ─── Step 1: resume an in-progress take or start a new one ───────────────

function SelectStockTake({ onBack, onSelect }: { onBack: () => void; onSelect: (id: number) => void }) {
  const queryClient = useQueryClient();

  const { data: takes = [], isLoading } = useQuery({
    queryKey: ['stock-takes', 'in-progress'],
    queryFn: async () => {
      const res = await stockControlApi.stockTakes.list({ status: 'IN_PROGRESS', page_size: 100 });
      return res.results ?? [];
    },
    staleTime: 0,
  });

  const createTake = useMutation({
    mutationFn: () =>
      stockControlApi.stockTakes.create({
        stock_take_date: today(),
        status: 'IN_PROGRESS',
        description: 'Physical stock count session',
      }),
    onSuccess: (take) => {
      queryClient.invalidateQueries({ queryKey: ['stock-takes'] });
      onSelect(take.id);
    },
    onError: (err) => alert(`Could not start a stock take: ${errorMessage(err)}`),
  });

  const deleteTake = useMutation({
    mutationFn: (id: number) => stockControlApi.stockTakes.delete(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['stock-takes'] }),
    onError: (err) => alert(`Could not delete the stock take: ${errorMessage(err)}`),
  });

  return (
    <div className="bg-white rounded-lg shadow-lg p-6">
      <div className="flex items-center gap-4 mb-6">
        <button onClick={onBack} className="flex items-center gap-2 px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">
          <ArrowLeft size={20} />
          Back
        </button>
        <h3 className="text-2xl font-bold">Stock Count</h3>
      </div>

      <div className="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-900">
        <p className="font-semibold mb-1">How a stock take works</p>
        <ol className="list-decimal ml-5 space-y-1">
          <li><strong>B. Stock Count</strong>: start (or resume) a count and enter the quantity counted for each item.</li>
          <li>Click <strong>Complete Count</strong> when everything has been counted.</li>
          <li><strong>C. Variance Report</strong>: review the differences.</li>
          <li><strong>F. Stock Take Update</strong>: apply the counted quantities to stock on hand.</li>
        </ol>
      </div>

      <div className="flex items-center justify-between mb-3">
        <h4 className="font-semibold">In-progress stock takes</h4>
        <button
          onClick={() => createTake.mutate()}
          disabled={createTake.isPending}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          <Plus size={18} />
          {createTake.isPending ? 'Starting...' : 'Start New Count'}
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><Loader className="w-6 h-6 animate-spin text-blue-600" /></div>
      ) : takes.length === 0 ? (
        <p className="text-gray-500 text-center py-8">No count in progress. Start a new count to begin.</p>
      ) : (
        <div className="divide-y border rounded-lg">
          {takes.map((t: StockTake) => (
            <div key={t.id} className="flex items-center justify-between p-4">
              <div>
                <p className="font-medium">Stock Take #{t.id}</p>
                <p className="text-sm text-gray-500">
                  {t.stock_take_date} · {t.item_count ?? 0} item{t.item_count === 1 ? '' : 's'} counted
                  {t.description ? ` · ${t.description}` : ''}
                </p>
              </div>
              <div className="flex gap-2">
                {(t.item_count ?? 0) === 0 && (
                  <button
                    onClick={() => {
                      if (confirm(`Delete empty stock take #${t.id}?`)) deleteTake.mutate(t.id);
                    }}
                    disabled={deleteTake.isPending}
                    className="flex items-center gap-1 px-3 py-2 text-red-600 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50"
                    title="Delete this empty stock take"
                  >
                    <Trash2 size={16} />
                    Delete
                  </button>
                )}
                <button
                  onClick={() => onSelect(t.id)}
                  className="flex items-center gap-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700"
                >
                  <Play size={16} />
                  Resume
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Step 2: count items ────────────────────────────────────────────────

function CountScreen({
  stockTakeId,
  onBack,
  onCompleted,
}: {
  stockTakeId: number;
  onBack: () => void;
  onCompleted: () => void;
}) {
  const queryClient = useQueryClient();
  const [currentItemIndex, setCurrentItemIndex] = useState(0);
  // Typed-but-unsaved input per stock code (string so an empty box isn't "0").
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [jumpCode, setJumpCode] = useState('');

  const { data: stockItems = [], isLoading: itemsLoading, isError: itemsError } = useQuery({
    queryKey: ['stock-count', 'items'],
    queryFn: async () =>
      (await fetchAllPages<StockItem>(ENDPOINTS.STOCK_CONTROL.STOCK_ITEMS, { is_active: true, ordering: 'stock_code' }))
        .filter((i) => i.is_active),
    staleTime: 5 * 60 * 1000,
  });

  // Lines already saved on this take (resume support).
  const { data: takeLines = [], isLoading: linesLoading } = useQuery({
    queryKey: ['stock-count', 'lines', stockTakeId],
    queryFn: () => fetchAllPages<StockTakeItem>(ENDPOINTS.STOCK_CONTROL.STOCK_TAKE_ITEMS, { stock_take: stockTakeId }),
    staleTime: 0,
  });

  const linesByCode = useMemo(() => {
    const map: Record<string, StockTakeItem> = {};
    for (const line of takeLines) map[line.stock_item] = line;
    return map;
  }, [takeLines]);

  const countedCount = takeLines.filter((l) => l.is_counted).length;

  const saveQuantity = useMutation({
    mutationFn: async ({ item, quantity }: { item: StockItem; quantity: number }) => {
      const existing = linesByCode[item.stock_code];
      const lineId =
        existing?.id ??
        (
          await stockControlApi.stockTakeItems.create({
            stock_take: stockTakeId,
            stock_item: item.stock_code,
            quantity_on_hand: item.quantity_on_hand,
          })
        ).id;
      return stockControlApi.stockTakeItems.recordCount(lineId, quantity);
    },
    onSuccess: (saved: StockTakeItem, { item }) => {
      queryClient.setQueryData<StockTakeItem[]>(['stock-count', 'lines', stockTakeId], (old = []) => [
        ...old.filter((l) => l.stock_item !== item.stock_code),
        saved,
      ]);
      setDrafts((d) => {
        const next = { ...d };
        delete next[item.stock_code];
        return next;
      });
      if (currentItemIndex < stockItems.length - 1) setCurrentItemIndex(currentItemIndex + 1);
    },
    onError: (err) => alert(`Could not save the count: ${errorMessage(err)}`),
  });

  const completeTake = useMutation({
    mutationFn: () => stockControlApi.stockTakes.complete(stockTakeId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stock-takes'] });
      queryClient.invalidateQueries({ queryKey: ['stock-takes-for-variance'] });
      onCompleted();
    },
    onError: (err) => alert(`Could not complete the stock take: ${errorMessage(err)}`),
  });

  if (itemsLoading || linesLoading) {
    return (
      <div className="bg-white rounded-lg shadow-lg p-6 text-center">
        <p className="text-gray-600">Loading stock items...</p>
      </div>
    );
  }
  if (itemsError) {
    return (
      <div className="bg-white rounded-lg shadow-lg p-6 text-center text-red-600">
        Failed to load stock items.
        <button onClick={onBack} className="block mx-auto mt-4 px-4 py-2 border rounded-lg text-gray-700">Back</button>
      </div>
    );
  }
  if (!stockItems.length) {
    return (
      <div className="bg-white rounded-lg shadow-lg p-6 text-center">
        <p className="text-gray-600">There are no active stock items to count.</p>
        <button onClick={onBack} className="mt-4 px-4 py-2 border rounded-lg">Back</button>
      </div>
    );
  }

  const currentItem = stockItems[Math.min(currentItemIndex, stockItems.length - 1)];
  const savedLine = linesByCode[currentItem.stock_code];
  const savedCount = savedLine?.is_counted ? fixed(savedLine.quantity_counted, 2) : '';
  const inputValue = drafts[currentItem.stock_code] ?? savedCount;
  const systemQuantity = num(currentItem.quantity_on_hand);
  const salesMtdQuantity = num(currentItem.sales_mtd_quantity);
  const hasInput = inputValue.trim() !== '';
  const enteredQuantity = num(inputValue);

  const handleSave = () => {
    if (!hasInput) {
      alert('Enter the quantity counted (enter 0 if there are none).');
      return;
    }
    saveQuantity.mutate({ item: currentItem, quantity: enteredQuantity });
  };

  const handleComplete = () => {
    const uncounted = stockItems.length - countedCount;
    const msg =
      uncounted > 0
        ? `${uncounted} of ${stockItems.length} items have not been counted. Uncounted items keep their system quantity unless you choose "Set uncounted items to zero" in Stock Take Update.\n\nComplete stock take #${stockTakeId}?`
        : `Complete stock take #${stockTakeId}? You won't be able to enter more counts.`;
    if (confirm(msg)) completeTake.mutate();
  };

  const jumpTo = () => {
    const code = jumpCode.trim().toLowerCase();
    if (!code) return;
    const idx = stockItems.findIndex(
      (i) => i.stock_code.toLowerCase() === code || i.barcode?.toLowerCase() === code
    );
    const fallback = idx >= 0 ? idx : stockItems.findIndex((i) => i.stock_code.toLowerCase().startsWith(code));
    if (fallback >= 0) {
      setCurrentItemIndex(fallback);
      setJumpCode('');
    } else {
      alert(`No active stock item matches "${jumpCode}".`);
    }
  };

  return (
    <div className="bg-white rounded-lg shadow-lg p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-4">
          <button onClick={onBack} className="flex items-center gap-2 px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg">
            <ArrowLeft size={20} />
            Back
          </button>
          <h3 className="text-2xl font-bold">Stock Count · Take #{stockTakeId}</h3>
        </div>
        <button
          onClick={handleComplete}
          disabled={completeTake.isPending || countedCount === 0}
          className="flex items-center gap-2 px-5 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50"
          title={countedCount === 0 ? 'Count at least one item first' : 'Finish counting'}
        >
          <CheckCircle size={20} />
          {completeTake.isPending ? 'Completing...' : 'Complete Count'}
        </button>
      </div>

      <div className="mb-6 p-4 bg-gray-100 rounded-lg">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-600">
            Item <strong>{currentItemIndex + 1}</strong> of <strong>{stockItems.length}</strong> ·{' '}
            <strong>{countedCount}</strong> counted
          </p>
          <div className="flex gap-2">
            <input
              value={jumpCode}
              onChange={(e) => setJumpCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && jumpTo()}
              placeholder="Go to code / barcode"
              className="px-3 py-1 border rounded text-sm"
            />
            <button onClick={jumpTo} className="px-3 py-1 border rounded text-sm bg-white hover:bg-gray-50">Go</button>
          </div>
        </div>
        <div className="w-full bg-gray-300 rounded-full h-2 mt-2">
          <div
            className="bg-green-600 h-2 rounded-full transition-all duration-300"
            style={{ width: `${(countedCount / stockItems.length) * 100}%` }}
          />
        </div>
      </div>

      <div className="bg-gray-50 rounded-lg p-8 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h4 className="text-lg font-semibold text-gray-700">Item Information</h4>
          {savedLine?.is_counted && (
            <span className="px-2 py-1 rounded text-xs bg-green-100 text-green-800">
              Counted: {fixed(savedLine.quantity_counted, 2)}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4 mb-6">
          <div>
            <p className="text-sm text-gray-600">Stock Code</p>
            <p className="text-2xl font-bold">{currentItem.stock_code}</p>
          </div>
          <div>
            <p className="text-sm text-gray-600">Description</p>
            <p className="text-lg">{currentItem.description}</p>
          </div>
          <div>
            <p className="text-sm text-gray-600">System Quantity on Hand</p>
            <p className="text-2xl font-bold text-green-600">{systemQuantity.toFixed(2)}</p>
          </div>
          <div>
            <p className="text-sm text-gray-600">Monthly Sales to Date</p>
            <p className="text-lg">{salesMtdQuantity.toFixed(2)}</p>
          </div>
        </div>

        <div className="bg-white rounded-lg p-6 border-2 border-blue-500">
          <label className="block text-sm font-medium mb-4">Quantity Counted</label>
          <input
            key={currentItem.stock_code}
            type="number"
            inputMode="decimal"
            value={inputValue}
            onChange={(e) => setDrafts({ ...drafts, [currentItem.stock_code]: e.target.value })}
            step="0.01"
            min="0"
            autoFocus
            placeholder="Enter count"
            className="w-full px-6 py-4 text-3xl font-bold border-2 border-blue-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSave();
            }}
          />
          <p className="text-xs text-gray-500 mt-2">Press [Enter] to save and move to the next item, or click Save &amp; Next</p>
        </div>

        {hasInput && enteredQuantity !== systemQuantity && (
          <div className="mt-4 p-4 bg-yellow-50 border-l-4 border-yellow-600 rounded">
            <p className="text-sm text-yellow-800">
              <strong>Variance:</strong> Counted {enteredQuantity.toFixed(2)} vs System {systemQuantity.toFixed(2)} (
              {(enteredQuantity - systemQuantity > 0 ? '+' : '') + (enteredQuantity - systemQuantity).toFixed(2)})
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-4 justify-center">
        <button
          onClick={onBack}
          className="flex items-center gap-2 px-6 py-2 bg-gray-300 text-gray-800 rounded-lg hover:bg-gray-400 transition"
          title="Leave this count in progress; you can resume it later"
        >
          <X size={20} />
          Pause Count
        </button>
        <button
          onClick={() => setCurrentItemIndex(Math.max(0, currentItemIndex - 1))}
          disabled={currentItemIndex === 0}
          className="flex items-center gap-2 px-6 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 disabled:opacity-50 transition"
        >
          <ChevronUp size={20} />
          Previous
        </button>
        <button
          onClick={handleSave}
          disabled={saveQuantity.isPending}
          className="flex items-center gap-2 px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 transition"
        >
          <Save size={20} />
          {saveQuantity.isPending ? 'Saving...' : 'Save & Next'}
        </button>
        <button
          onClick={() => setCurrentItemIndex(Math.min(stockItems.length - 1, currentItemIndex + 1))}
          disabled={currentItemIndex === stockItems.length - 1}
          className="flex items-center gap-2 px-6 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 disabled:opacity-50 transition"
        >
          <ChevronDown size={20} />
          Skip
        </button>
      </div>
    </div>
  );
}

// ─── Step 3: done ─────────────────────────────────────────────────────────

function CountCompleted({ onBack }: { onBack: () => void }) {
  return (
    <div className="bg-white rounded-lg shadow-lg p-8 text-center">
      <CheckCircle className="w-16 h-16 text-green-600 mx-auto mb-4" />
      <h3 className="text-2xl font-bold mb-2">Count completed</h3>
      <p className="text-gray-600 mb-6">
        Stock on hand has <strong>not</strong> changed yet. Review the variances, then apply the count with{' '}
        <strong>F. Stock Take Update</strong>.
      </p>
      <div className="flex flex-wrap gap-4 justify-center">
        <Link
          href="/dashboard/admin/stock-control/reports/variance"
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          View Variance Report
        </Link>
        <button onClick={onBack} className="px-6 py-2 bg-gray-300 text-gray-800 rounded-lg hover:bg-gray-400">
          Back to Stock Take Menu
        </button>
      </div>
    </div>
  );
}
