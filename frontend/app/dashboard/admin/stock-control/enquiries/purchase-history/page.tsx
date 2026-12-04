'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, Loader, X } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { stockControlApi } from '@/lib/stockControlApi';
import type { PurchaseHistoryTotals } from '@/lib/types/stockControl';
import {
  DateRangeFields,
  EnquiryHeader,
  Field,
  StockCodePicker,
  SupplierSelect,
  Toggle,
  fmtDate,
  money,
  qty,
  td,
  th,
} from '@/components/stock-control/enquiries/EnquiryKit';

const PAGE_SIZE = 25;

function TotalsGrid({ totals }: { totals: PurchaseHistoryTotals }) {
  const tiles = [
    { label: 'Transactions', value: String(totals.transaction_count) },
    { label: 'Quantity Received', value: qty(totals.quantity) },
    { label: 'Exclusive Value', value: money(totals.value_excl) },
    { label: 'Tax', value: money(totals.tax_value) },
    { label: 'Inclusive Value', value: money(totals.value_incl) },
  ];
  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
      {tiles.map((t) => (
        <Card key={t.label} className="p-4">
          <p className="text-xs text-gray-600 uppercase">{t.label}</p>
          <p className="text-xl font-bold mt-1">{t.value}</p>
        </Card>
      ))}
    </div>
  );
}

/** Manual §3.3 [3310.htm] — Purchase History. */
export default function PurchaseHistoryPage() {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [stockItem, setStockItem] = useState<{ stock_code: string; description: string } | null>(null);
  const [supplier, setSupplier] = useState('');
  const [mode, setMode] = useState<'S' | 'T'>('S');
  const [page, setPage] = useState(1);

  const { data, isLoading } = useQuery({
    queryKey: ['purchase-history', dateFrom, dateTo, stockItem?.stock_code, supplier, mode, page],
    queryFn: () =>
      stockControlApi.enquiries.purchaseHistory({
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        stock_item: stockItem?.stock_code || undefined,
        supplier: supplier ? Number(supplier) : undefined,
        totals_only: mode === 'T' ? 1 : undefined,
        page: mode === 'S' ? page : undefined,
        page_size: mode === 'S' ? PAGE_SIZE : undefined,
      }),
    staleTime: 30 * 1000,
  });

  const rows = data?.results || [];
  const totalPages = data?.count ? Math.ceil(data.count / PAGE_SIZE) : 1;
  const reset = () => setPage(1);

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Purchase History" subtitle="Stock purchases with exclusive, tax and inclusive values" />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Display">
            <Toggle
              value={mode}
              onChange={(v) => {
                setMode(v);
                reset();
              }}
              options={[
                { value: 'S', label: 'Scroll' },
                { value: 'T', label: 'Totals only' },
              ]}
            />
          </Field>
          <DateRangeFields
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f);
              setDateTo(t);
              reset();
            }}
          />
          <div className="w-80">
            {stockItem ? (
              <Field label="Stock Code">
                <div className="flex items-center justify-between gap-2 px-3 py-2 border rounded-lg bg-blue-50">
                  <span className="truncate">
                    <span className="font-medium font-mono">{stockItem.stock_code}</span>
                    <span className="text-gray-600 ml-2">{stockItem.description}</span>
                  </span>
                  <button
                    type="button"
                    title="All items"
                    onClick={() => {
                      setStockItem(null);
                      reset();
                    }}
                  >
                    <X className="w-4 h-4 text-gray-500 hover:text-gray-700" />
                  </button>
                </div>
              </Field>
            ) : (
              <StockCodePicker
                label="Stock Code"
                placeholder="All items - search code or description..."
                onSelect={(i) => {
                  setStockItem({ stock_code: i.stock_code, description: i.description });
                  reset();
                }}
              />
            )}
          </div>
          <SupplierSelect
            value={supplier}
            onChange={(v) => {
              setSupplier(v);
              reset();
            }}
          />
        </div>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center h-32">
          <Loader className="w-6 h-6 animate-spin text-blue-600" />
        </div>
      ) : !data ? null : (
        <>
          <TotalsGrid totals={data.totals} />

          {mode === 'S' && (
            <Card className="p-6">
              <h2 className="text-xl font-semibold mb-4 flex items-center">
                <ArrowDown className="w-5 h-5 mr-2 text-green-600" />
                Stock Purchases
              </h2>
              {rows.length === 0 ? (
                <p className="text-gray-500 text-center py-12">No stock purchases found</p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b bg-gray-50">
                          <th className={`text-left ${th}`}>Date</th>
                          <th className={`text-left ${th}`}>Trans No.</th>
                          <th className={`text-left ${th}`}>Stock Item</th>
                          <th className={`text-left ${th}`}>Supplier</th>
                          <th className={`text-right ${th}`}>Qty</th>
                          <th className={`text-right ${th}`}>Unit Cost</th>
                          <th className={`text-right ${th}`}>Exclusive</th>
                          <th className={`text-right ${th}`}>Tax</th>
                          <th className={`text-right ${th}`}>Inclusive</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((tx) => (
                          <tr key={tx.id} className="border-b hover:bg-gray-50">
                            <td className={td}>{fmtDate(tx.transaction_date)}</td>
                            <td className={`${td} font-mono`}>{tx.transaction_number ?? '-'}</td>
                            <td className={td}>
                              <span className="font-mono">{tx.stock_item}</span>
                              <span className="text-gray-500 ml-2">{tx.stock_item_detail?.description}</span>
                            </td>
                            <td className={td}>{tx.supplier_name || '-'}</td>
                            <td className={`text-right ${td} text-green-600 font-medium`}>{qty(tx.quantity_in)}</td>
                            <td className={`text-right ${td}`}>{money(tx.unit_cost)}</td>
                            <td className={`text-right ${td}`}>{money(tx.value_excl)}</td>
                            <td className={`text-right ${td}`}>{money(tx.tax_value)}</td>
                            <td className={`text-right ${td} font-medium`}>{money(tx.value_incl)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-gray-100 font-bold">
                          <td className={td} colSpan={4}>
                            Period total
                          </td>
                          <td className={`text-right ${td}`}>{qty(data.totals.quantity)}</td>
                          <td />
                          <td className={`text-right ${td}`}>{money(data.totals.value_excl)}</td>
                          <td className={`text-right ${td}`}>{money(data.totals.tax_value)}</td>
                          <td className={`text-right ${td}`}>{money(data.totals.value_incl)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {totalPages > 1 && (
                    <div className="mt-4 flex justify-center print:hidden">
                      <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
                    </div>
                  )}
                </>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
