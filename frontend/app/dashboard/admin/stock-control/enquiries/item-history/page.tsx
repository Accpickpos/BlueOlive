'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader, History, X } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { DebtorPicker } from '@/components/pos/DebtorPicker';
import { stockControlApi } from '@/lib/stockControlApi';
import type { StockTransaction } from '@/lib/types/stockControl';
import {
  DateRangeFields,
  EnquiryHeader,
  Field,
  SalesmanSelect,
  StockCodePicker,
  Toggle,
  fmtDate,
  money,
  qty,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

const PAGE_SIZE = 25;

/** Sales returns reduce quantity and profit. */
const signedSale = (tx: StockTransaction) => {
  const isReturn = tx.transaction_type === 'SALE_RETURN';
  const quantity = isReturn ? -toNum(tx.quantity_in) : toNum(tx.quantity_out);
  const value = isReturn ? -toNum(tx.value) : toNum(tx.value);
  const profit = value - toNum(tx.unit_cost) * quantity;
  return { quantity, value, profit };
};

/** Manual §3.3 [332.htm] — Stock Item History (Sales or Purchases). */
export default function StockItemHistoryPage() {
  const [item, setItem] = useState<{ stock_code: string; description: string } | null>(null);
  const [mode, setMode] = useState<'S' | 'P'>('S');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [debtor, setDebtor] = useState<{ number: string; name: string } | null>(null);
  const [debtorPickerKey, setDebtorPickerKey] = useState(0);
  // Salesman = the logged-in user who processed the sale ('me' = current user, '' = all).
  const [salesman, setSalesman] = useState('');
  const [page, setPage] = useState(1);

  const types = mode === 'S' ? 'SALE,SALE_RETURN' : 'INCOMING,RETURN';
  const { data, isLoading } = useQuery({
    queryKey: ['stock-item-history', item?.stock_code, types, dateFrom, dateTo, debtor?.number, salesman, page],
    queryFn: () =>
      stockControlApi.enquiries.itemHistory(item!.stock_code, {
        types,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        debtor_no: mode === 'S' && debtor ? Number(debtor.number) : undefined,
        salesman: mode === 'S' && salesman ? salesman : undefined,
        page,
        page_size: PAGE_SIZE,
      }),
    enabled: Boolean(item),
    staleTime: 30 * 1000,
  });

  const rows = data?.results || [];
  const totalPages = data ? Math.ceil(data.count / PAGE_SIZE) : 1;
  const resetPage = () => setPage(1);

  const pageTotals = rows.reduce(
    (acc, tx) => {
      if (mode === 'S') {
        const s = signedSale(tx);
        acc.quantity += s.quantity;
        acc.value += s.value;
        acc.profit += s.profit;
      } else {
        const q = tx.transaction_type === 'RETURN' ? -toNum(tx.quantity_out) : toNum(tx.quantity_in);
        acc.quantity += q;
        acc.value += q * toNum(tx.unit_cost);
      }
      return acc;
    },
    { quantity: 0, value: 0, profit: 0 }
  );

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Stock Item History" subtitle="Sales or purchase history for one stock item" />

      <Card className="p-4 space-y-4">
        <div className="max-w-xl">
          <StockCodePicker
            onSelect={(i) => {
              setItem({ stock_code: i.stock_code, description: i.description });
              resetPage();
            }}
          />
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="History">
            <Toggle
              value={mode}
              onChange={(v) => {
                setMode(v);
                resetPage();
              }}
              options={[
                { value: 'S', label: 'Sales' },
                { value: 'P', label: 'Purchases' },
              ]}
            />
          </Field>
          <DateRangeFields
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f);
              setDateTo(t);
              resetPage();
            }}
          />
          {mode === 'S' && (
            <>
              <div className="w-72">
                {debtor ? (
                  <Field label="Debtor">
                    <div className="flex items-center justify-between gap-2 px-3 py-2 border rounded-lg bg-blue-50">
                      <span className="truncate">
                        <span className="font-medium">{debtor.number}</span> {debtor.name}
                      </span>
                      <button
                        type="button"
                        title="All debtors"
                        onClick={() => {
                          setDebtor(null);
                          setDebtorPickerKey((k) => k + 1);
                          resetPage();
                        }}
                      >
                        <X className="w-4 h-4 text-gray-500 hover:text-gray-700" />
                      </button>
                    </div>
                  </Field>
                ) : (
                  <DebtorPicker
                    key={debtorPickerKey}
                    label="Debtor"
                    placeholder="All debtors — search no. or name..."
                    onSelect={(d) => {
                      setDebtor({ number: d.account_number, name: d.name });
                      resetPage();
                    }}
                  />
                )}
              </div>
              <SalesmanSelect
                value={salesman}
                onChange={(v) => {
                  setSalesman(v);
                  resetPage();
                }}
              />
            </>
          )}
        </div>
      </Card>

      <Card className="p-6">
        <h2 className="text-xl font-semibold mb-4 flex items-center">
          <History className="w-5 h-5 mr-2" />
          {item ? `${item.stock_code} - ${item.description}` : 'Select a stock item'}
        </h2>
        {!item ? (
          <p className="text-gray-500 text-center py-12">Search for a stock item above to view its history.</p>
        ) : isLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : rows.length === 0 ? (
          <p className="text-gray-500 text-center py-12">
            No {mode === 'S' ? 'sales' : 'purchases'} found for these filters.
            {mode === 'S' && salesman && (
              <>
                {' '}
                <button type="button" className="text-blue-600 hover:underline" onClick={() => {
                    setSalesman('');
                    resetPage();
                  }}
                >
                  Show all salesmen
                </button>
              </>
            )}
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Date</th>
                    <th className={`text-left ${th}`}>Transaction</th>
                    <th className={`text-left ${th}`}>{mode === 'S' ? 'Customer' : 'Supplier'}</th>
                    <th className={`text-right ${th}`}>Quantity</th>
                    {mode === 'S' ? (
                      <>
                        <th className={`text-right ${th}`}>Value</th>
                        <th className={`text-right ${th}`}>Total Profit</th>
                      </>
                    ) : (
                      <th className={`text-right ${th}`}>Unit Cost</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((tx) => {
                    const isReturn = tx.transaction_type === 'SALE_RETURN' || tx.transaction_type === 'RETURN';
                    const sale = signedSale(tx);
                    const purchaseQty = tx.transaction_type === 'RETURN' ? -toNum(tx.quantity_out) : toNum(tx.quantity_in);
                    return (
                      <tr key={tx.id} className="border-b hover:bg-gray-50">
                        <td className={td}>{fmtDate(tx.transaction_date)}</td>
                        <td className={td}>
                          <span className={isReturn ? 'text-red-600' : ''}>
                            {tx.transaction_type.replace('_', ' ')}
                          </span>
                          {tx.transaction_number ? <span className="text-gray-500"> #{tx.transaction_number}</span> : null}
                        </td>
                        <td className={td}>
                          {mode === 'S'
                            ? tx.debtor_name
                              ? `${tx.debtor_number ?? ''} ${tx.debtor_name}`.trim()
                              : 'Cash sale'
                            : tx.supplier_name || '-'}
                        </td>
                        <td className={`text-right ${td} ${isReturn ? 'text-red-600' : ''}`}>
                          {qty(mode === 'S' ? sale.quantity : purchaseQty)}
                        </td>
                        {mode === 'S' ? (
                          <>
                            <td className={`text-right ${td}`}>{money(sale.value)}</td>
                            <td className={`text-right ${td} ${sale.profit < 0 ? 'text-red-600' : 'text-green-700'}`}>
                              {money(sale.profit)}
                            </td>
                          </>
                        ) : (
                          <td className={`text-right ${td}`}>{money(tx.unit_cost)}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td} colSpan={3}>
                      Page total
                    </td>
                    <td className={`text-right ${td}`}>{qty(pageTotals.quantity)}</td>
                    {mode === 'S' ? (
                      <>
                        <td className={`text-right ${td}`}>{money(pageTotals.value)}</td>
                        <td className={`text-right ${td}`}>{money(pageTotals.profit)}</td>
                      </>
                    ) : (
                      <td className={`text-right ${td}`}>{money(pageTotals.value)}</td>
                    )}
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
    </div>
  );
}
