'use client';

import { Suspense, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Loader,
  Package,
  ShoppingCart,
  Truck,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { getStockItem, getStockItemPricing } from '@/lib/stockApi';
import { stockControlApi } from '@/lib/stockControlApi';
import {
  EnquiryHeader,
  MONTHS,
  StockCodePicker,
  Toggle,
  fmtDate,
  money,
  pct,
  qty,
  shareOf,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

const ITEM_URL = '/dashboard/admin/stock-control/enquiries/item';

/** Fields read from the stock item detail response (StockItemSerializer). */
interface ItemDetail {
  stock_code: string;
  description: string;
  is_active?: boolean;
  department?: number;
  department_detail?: { number: number; name: string } | null;
  supplier_name?: string | null;
  last_supplier_name?: string | null;
  supplier_code?: string | null;
  tax_rate?: number | string | null;
  bin_number?: number | null;
  barcode?: string | null;
  cost_price?: number | string;
  average_cost?: number | string;
  selling_price_1?: number | string;
  selling_price_2?: number | string;
  selling_price_3?: number | string;
  markup_1?: number | string;
  markup_2?: number | string;
  markup_3?: number | string;
  quantity_on_hand?: number | string;
  quantity_allocated?: number | string;
  quantity_sale_order?: number | string;
  quantity_on_order?: number | string;
  reorder_quantity?: number | string;
  sales_mtd_quantity?: number | string;
  sales_mtd_value?: number | string;
  sales_ytd_quantity?: number | string;
  sales_ytd_value?: number | string;
  gross_profit_mtd?: number | string;
  gross_profit_ytd?: number | string;
  date_last_purchased?: string | null;
  date_last_sold?: string | null;
}

interface PricingDetail {
  gross_profit_pct_1?: number | string;
  gross_profit_pct_2?: number | string;
  gross_profit_pct_3?: number | string;
  active_special_deal?: { special_selling_price_1?: number | string; end_date?: string } | null;
  future_prices?: {
    id?: number;
    effective_date?: string;
    future_cost_price?: number | string;
    future_selling_price_1?: number | string;
    future_selling_price_2?: number | string;
    future_selling_price_3?: number | string;
  }[];
}

function Row({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 border-b last:border-0">
      <span className="text-sm text-gray-500">{label}</span>
      <span className={`text-right ${strong ? 'font-bold' : 'font-medium'}`}>{children}</span>
    </div>
  );
}

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-6">
      <h3 className="font-semibold text-lg mb-3 flex items-center gap-2">
        {icon}
        {title}
      </h3>
      {children}
    </Card>
  );
}

const Spinner = () => (
  <div className="flex justify-center py-8">
    <Loader className="w-6 h-6 animate-spin text-blue-600" />
  </div>
);

/** Manual §3.3 [331.htm] — Individual Stock Item Enquiry. */
function ItemEnquiryContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The URL is the single source of the selected item, so links,
  // back/forward and Previous/Next all stay in step.
  const stockCode = searchParams.get('code') || '';

  const [typedCode, setTypedCode] = useState('');
  const [tab, setTab] = useState<'sales' | 'purchases' | 'debtors'>('sales');

  const openItem = (code: string) => {
    const clean = code.trim().toUpperCase();
    if (!clean) return;
    setTypedCode('');
    router.push(`${ITEM_URL}?code=${encodeURIComponent(clean)}`);
  };

  const enabled = Boolean(stockCode);
  const itemQ = useQuery({
    queryKey: ['stock-item', stockCode],
    queryFn: () => getStockItem(stockCode) as unknown as Promise<ItemDetail>,
    enabled,
    retry: false,
    staleTime: 30 * 1000,
  });
  const item = itemQ.data;
  const found = Boolean(item) && !itemQ.error;

  const pricingQ = useQuery({
    queryKey: ['stock-item-pricing', stockCode],
    queryFn: () => getStockItemPricing(stockCode) as unknown as Promise<PricingDetail>,
    enabled: enabled && found,
    staleTime: 30 * 1000,
  });
  const adjacentQ = useQuery({
    queryKey: ['stock-item-adjacent', stockCode],
    queryFn: () => stockControlApi.enquiries.itemAdjacent(stockCode),
    enabled: enabled && found,
    staleTime: 60 * 1000,
  });
  const salesQ = useQuery({
    queryKey: ['stock-item-current-sales', stockCode],
    queryFn: () => stockControlApi.enquiries.itemHistory(stockCode, { types: 'SALE,SALE_RETURN', page_size: 25 }),
    enabled: enabled && found && tab === 'sales',
    staleTime: 30 * 1000,
  });
  const purchasesQ = useQuery({
    queryKey: ['stock-item-purchases-by-month', stockCode],
    queryFn: () => stockControlApi.enquiries.itemPurchasesByMonth(stockCode),
    enabled: enabled && found && tab === 'purchases',
    staleTime: 30 * 1000,
  });
  const debtorsQ = useQuery({
    queryKey: ['stock-item-debtor-breakdown', stockCode],
    queryFn: () => stockControlApi.stockItems.debtorBreakdown(stockCode),
    enabled: enabled && found && tab === 'debtors',
    staleTime: 30 * 1000,
  });

  const pricing = pricingQ.data;
  const taxRate = toNum(item?.tax_rate);
  const incl = (v: unknown) => toNum(v) * (1 + taxRate / 100);
  const qoh = toNum(item?.quantity_on_hand);
  const avgCost = toNum(item?.average_cost) || toNum(item?.cost_price);

  const navButtons = (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={!adjacentQ.data?.previous}
        onClick={() => adjacentQ.data?.previous && openItem(adjacentQ.data.previous)}
        title={adjacentQ.data?.previous ? `Previous: ${adjacentQ.data.previous}` : 'No previous item'}
      >
        <ChevronLeft className="w-4 h-4 mr-1" />
        Previous
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!adjacentQ.data?.next}
        onClick={() => adjacentQ.data?.next && openItem(adjacentQ.data.next)}
        title={adjacentQ.data?.next ? `Next: ${adjacentQ.data.next}` : 'No next item'}
      >
        Next
        <ChevronRight className="w-4 h-4 ml-1" />
      </Button>
    </>
  );

  return (
    <div className="space-y-6">
      <EnquiryHeader
        title="Individual Item Enquiry"
        subtitle="Pricing, quantities and sales statistics for one stock item"
        actions={found ? navButtons : undefined}
      />

      {/* Find item: search, or type the exact code and press Enter */}
      <Card className="p-6 print:hidden">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div className="md:col-span-2">
            <StockCodePicker onSelect={(i) => openItem(i.stock_code)} />
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              openItem(typedCode);
            }}
          >
            <input
              value={typedCode}
              onChange={(e) => setTypedCode(e.target.value)}
              placeholder="Or type exact code"
              className="flex-1 px-3 py-2 border rounded-lg font-mono uppercase"
              aria-label="Exact stock code"
            />
            <Button type="submit" disabled={!typedCode.trim()}>
              Enquire
            </Button>
          </form>
        </div>
      </Card>

      {!stockCode ? (
        <Card className="p-12 text-center">
          <Package className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <p className="text-gray-600 text-lg">Search for a stock item, or type its code, to view its details</p>
        </Card>
      ) : itemQ.isLoading ? (
        <Spinner />
      ) : !found || !item ? (
        <Card className="p-6 border-red-200 bg-red-50">
          <div className="flex items-center text-red-600">
            <AlertTriangle className="w-5 h-5 mr-2" />
            <p>Stock item &quot;{stockCode}&quot; was not found. Check the code and try again.</p>
          </div>
        </Card>
      ) : (
        <>
          <Card className="p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-4">
              <div>
                <p className="font-mono text-2xl font-bold">{item.stock_code}</p>
                <p className="text-lg text-gray-700">{item.description}</p>
              </div>
              <div className="flex gap-2 text-sm">
                {item.is_active === false && <span className="px-2 py-1 rounded bg-gray-200 text-gray-700">Inactive</span>}
                {qoh <= 0 ? (
                  <span className="px-2 py-1 rounded bg-red-100 text-red-700">Out of stock</span>
                ) : qoh <= toNum(item.reorder_quantity) ? (
                  <span className="px-2 py-1 rounded bg-amber-100 text-amber-700">Low stock</span>
                ) : (
                  <span className="px-2 py-1 rounded bg-green-100 text-green-700">In stock</span>
                )}
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-4 gap-6">
            <Section title="Item" icon={<Package className="w-5 h-5 text-blue-600" />}>
              <Row label="Department">
                {item.department_detail ? `${item.department_detail.number} - ${item.department_detail.name}` : '-'}
              </Row>
              <Row label="Preferred Supplier">{item.supplier_name || '-'}</Row>
              <Row label="Last Supplier">{item.last_supplier_name || '-'}</Row>
              <Row label="Supplier Code">
                <span className="font-mono">{item.supplier_code || '-'}</span>
              </Row>
              <Row label="Bin">{item.bin_number ?? '-'}</Row>
              <Row label="Barcode">
                <span className="font-mono">{item.barcode || '-'}</span>
              </Row>
              <Row label="Last Purchased">{fmtDate(item.date_last_purchased)}</Row>
              <Row label="Last Sold">{fmtDate(item.date_last_sold)}</Row>
            </Section>

            <Section title="Cost" icon={<DollarSign className="w-5 h-5 text-purple-600" />}>
              <Row label="Average Cost">{money(item.average_cost)}</Row>
              <Row label="Current Cost Price">{money(item.cost_price)}</Row>
              <Row label="Standard Mark-up">{pct(item.markup_1)}</Row>
              <Row label="Tax Rate">{pct(taxRate)}</Row>
              {pricing?.active_special_deal && (
                <div className="mt-3 p-2 rounded bg-amber-50 text-sm">
                  <p className="font-medium text-amber-700">Special deal active</p>
                  <p>
                    {money(pricing.active_special_deal.special_selling_price_1)} until{' '}
                    {fmtDate(pricing.active_special_deal.end_date)}
                  </p>
                </div>
              )}
            </Section>

            <Section title="Quantities" icon={<ShoppingCart className="w-5 h-5 text-green-600" />}>
              <Row label="On Hand" strong>
                <span className={qoh < 0 ? 'text-red-600' : ''}>{qty(qoh)}</span>
              </Row>
              <Row label="Value on Hand (avg cost)">{money(qoh * avgCost)}</Row>
              <Row label="On Sales Order">{qty(item.quantity_sale_order)}</Row>
              <Row label="On Purchase Order">{qty(item.quantity_on_order)}</Row>
              <Row label="Allocated">{qty(item.quantity_allocated)}</Row>
              <Row label="Available">{qty(qoh - toNum(item.quantity_allocated))}</Row>
              <Row label="Reorder Quantity">{qty(item.reorder_quantity)}</Row>
            </Section>

            <Section title="Sales Statistics" icon={<BarChart3 className="w-5 h-5 text-amber-600" />}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-gray-500">
                    <th className="text-left font-normal pb-1" />
                    <th className="text-right font-normal pb-1">MTD</th>
                    <th className="text-right font-normal pb-1">YTD</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t">
                    <td className="py-1.5 text-gray-500">Sales Qty</td>
                    <td className="text-right font-medium">{qty(item.sales_mtd_quantity)}</td>
                    <td className="text-right font-medium">{qty(item.sales_ytd_quantity)}</td>
                  </tr>
                  <tr className="border-t">
                    <td className="py-1.5 text-gray-500">Sales Value</td>
                    <td className="text-right font-medium">{money(item.sales_mtd_value)}</td>
                    <td className="text-right font-medium">{money(item.sales_ytd_value)}</td>
                  </tr>
                  <tr className="border-t">
                    <td className="py-1.5 text-gray-500">Gross Profit</td>
                    <td className="text-right font-medium">{money(item.gross_profit_mtd)}</td>
                    <td className="text-right font-medium">{money(item.gross_profit_ytd)}</td>
                  </tr>
                  <tr className="border-t">
                    <td className="py-1.5 text-gray-500">GP %</td>
                    <td className="text-right font-medium">{pct(shareOf(item.gross_profit_mtd, item.sales_mtd_value))}</td>
                    <td className="text-right font-medium">{pct(shareOf(item.gross_profit_ytd, item.sales_ytd_value))}</td>
                  </tr>
                </tbody>
              </table>
            </Section>
          </div>

          <Section title="Selling Prices" icon={<DollarSign className="w-5 h-5 text-blue-600" />}>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Price Level</th>
                    <th className={`text-right ${th}`}>Mark-up</th>
                    <th className={`text-right ${th}`}>Exclusive</th>
                    <th className={`text-right ${th}`}>Inclusive</th>
                    <th className={`text-right ${th}`}>Projected GP %</th>
                  </tr>
                </thead>
                <tbody>
                  {([1, 2, 3] as const).map((n) => (
                    <tr key={n} className="border-b">
                      <td className={td}>Price {n}</td>
                      <td className={`text-right ${td}`}>{pct(item[`markup_${n}`])}</td>
                      <td className={`text-right ${td} font-medium`}>{money(item[`selling_price_${n}`])}</td>
                      <td className={`text-right ${td}`}>{money(incl(item[`selling_price_${n}`]))}</td>
                      <td className={`text-right ${td}`}>
                        {pricingQ.isLoading ? '…' : pct(pricing?.[`gross_profit_pct_${n}`])}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pricing?.future_prices && pricing.future_prices.length > 0 && (
              <div className="mt-4">
                <p className="text-sm font-medium text-gray-700 mb-2">Future pricing (pending)</p>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-gray-500">
                      <th className="text-left py-2">Effective</th>
                      <th className="text-right py-2">Cost</th>
                      <th className="text-right py-2">Price 1</th>
                      <th className="text-right py-2">Price 2</th>
                      <th className="text-right py-2">Price 3</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pricing.future_prices.map((fp, idx) => (
                      <tr key={fp.id ?? idx} className="border-b">
                        <td className="py-2">{fmtDate(fp.effective_date)}</td>
                        <td className="py-2 text-right">{money(fp.future_cost_price)}</td>
                        <td className="py-2 text-right">{money(fp.future_selling_price_1)}</td>
                        <td className="py-2 text-right">{money(fp.future_selling_price_2)}</td>
                        <td className="py-2 text-right">{money(fp.future_selling_price_3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          <Card className="p-6 space-y-4">
            <Toggle
              value={tab}
              onChange={setTab}
              options={[
                { value: 'sales', label: 'Current Sales Details' },
                { value: 'purchases', label: 'Purchase History by Month' },
                { value: 'debtors', label: 'Sales by Debtor' },
              ]}
            />

            {tab === 'sales' &&
              (salesQ.isLoading ? (
                <Spinner />
              ) : !salesQ.data?.results.length ? (
                <p className="text-gray-500 text-center py-8">No sales recorded for this item</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b bg-gray-50">
                        <th className={`text-left ${th}`}>Date</th>
                        <th className={`text-left ${th}`}>Time</th>
                        <th className={`text-left ${th}`}>Type</th>
                        <th className={`text-left ${th}`}>Debtor</th>
                        <th className={`text-right ${th}`}>Qty</th>
                        <th className={`text-right ${th}`}>Unit Cost</th>
                        <th className={`text-right ${th}`}>Unit Selling</th>
                      </tr>
                    </thead>
                    <tbody>
                      {salesQ.data.results.map((tx) => {
                        const isReturn = tx.transaction_type === 'SALE_RETURN';
                        return (
                          <tr key={tx.id} className="border-b hover:bg-gray-50">
                            <td className={td}>{fmtDate(tx.transaction_date)}</td>
                            <td className={`${td} text-gray-500`}>{tx.transaction_time?.slice(0, 5) || '-'}</td>
                            <td className={`${td} ${isReturn ? 'text-red-600' : ''}`}>
                              {isReturn ? 'Return' : 'Sale'}
                              {tx.transaction_number ? <span className="text-gray-500"> #{tx.transaction_number}</span> : null}
                            </td>
                            <td className={td}>{tx.debtor_name || 'Cash sale'}</td>
                            <td className={`text-right ${td} ${isReturn ? 'text-red-600' : ''}`}>
                              {qty(isReturn ? -toNum(tx.quantity_in) : tx.quantity_out)}
                            </td>
                            <td className={`text-right ${td}`}>{money(tx.unit_cost)}</td>
                            <td className={`text-right ${td}`}>{money(tx.unit_price)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {salesQ.data.count > salesQ.data.results.length && (
                    <p className="text-xs text-gray-500 mt-2">
                      Showing the latest {salesQ.data.results.length} of {salesQ.data.count}. Use Stock Item History for the full list.
                    </p>
                  )}
                </div>
              ))}

            {tab === 'purchases' &&
              (purchasesQ.isLoading ? (
                <Spinner />
              ) : !purchasesQ.data?.length ? (
                <p className="text-gray-500 text-center py-8">No purchases recorded for this item</p>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr className="border-b bg-gray-50">
                      <th className={`text-left ${th}`}>Month</th>
                      <th className={`text-right ${th}`}>Quantity</th>
                      <th className={`text-right ${th}`}>Total Value</th>
                      <th className={`text-right ${th}`}>Transactions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {purchasesQ.data.map((r) => (
                      <tr key={`${r.year}-${r.month}`} className="border-b hover:bg-gray-50">
                        <td className={td}>
                          {MONTHS[r.month - 1]} {r.year}
                        </td>
                        <td className={`text-right ${td}`}>{qty(r.quantity)}</td>
                        <td className={`text-right ${td} font-medium`}>{money(r.value)}</td>
                        <td className={`text-right ${td} text-gray-500`}>{r.transaction_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'debtors' &&
              (debtorsQ.isLoading ? (
                <Spinner />
              ) : !debtorsQ.data?.length ? (
                <p className="text-gray-500 text-center py-8">No debtor sales recorded for this item</p>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr className="border-b bg-gray-50">
                      <th className={`text-left ${th}`}>
                        <Users className="w-4 h-4 inline mr-1" />
                        Debtor
                      </th>
                      <th className={`text-right ${th}`}>Net Qty Sold</th>
                      <th className={`text-right ${th}`}>Net Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {debtorsQ.data.map((row) => (
                      <tr key={row.debtor_id} className="border-b hover:bg-gray-50">
                        <td className={td}>{row.debtor__dname}</td>
                        <td className={`text-right ${td}`}>{qty(row.total_quantity)}</td>
                        <td className={`text-right ${td}`}>{money(row.total_value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
          </Card>

          <p className="text-xs text-gray-500 flex items-center gap-1 print:hidden">
            <Truck className="w-3 h-3" />
            For a dated list of every sale or purchase use Stock Item History; for quantity balances use Stock Movements.
          </p>
        </>
      )}
    </div>
  );
}

export default function ItemEnquiryPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <ItemEnquiryContent />
    </Suspense>
  );
}
