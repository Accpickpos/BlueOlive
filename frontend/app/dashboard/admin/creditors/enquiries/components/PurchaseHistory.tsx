'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ArrowLeft, Printer, Loader2, AlertCircle, Package, Receipt } from 'lucide-react';
import { apiRequest } from '@/lib/api';

type Num = number | string;
type PurchaseType = 'stock' | 'all';
type SortBy = 'supplier_number' | 'name' | 'total_purchases';

interface PurchaseRow {
  creditor_id: number;
  supplier_number: string;
  supplier_name: string;
  total_purchases: Num;
  months: Num[];
}

interface PurchaseData {
  year: number;
  purchase_type: PurchaseType;
  purchase_type_label: string;
  sorted_by: SortBy;
  month_names: string[];
  purchases: PurchaseRow[];
  summary: { total_purchases: Num; months: Num[] };
  supplier_count: number;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SORT_LABELS: Record<SortBy, string> = {
  supplier_number: 'Supplier Number',
  name: 'Supplier Name',
  total_purchases: 'Total Purchases (High to Low)',
};

const money = new Intl.NumberFormat('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const fmt = (v: Num) => money.format(Number(v));
const fmtCell = (v: Num) => (Number(v) ? money.format(Number(v)) : '');

function errorMessage(err: unknown, fallback: string) {
  const e = err as { response?: { data?: { detail?: string } }; message?: string };
  return e?.response?.data?.detail || e?.message || fallback;
}

export default function PurchaseHistory({ onBack }: { onBack: () => void }) {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => currentYear - i);

  const [purchaseType, setPurchaseType] = useState<PurchaseType>('stock');
  const [year, setYear] = useState(currentYear);
  const [sortBy, setSortBy] = useState<SortBy>('supplier_number');

  const { data, isLoading, isFetching, error } = useQuery<PurchaseData>({
    queryKey: ['creditors-purchase-history', purchaseType, year, sortBy],
    queryFn: async () =>
      (
        await apiRequest(
          `/api/creditors/enquiries/purchase_history/?purchase_type=${purchaseType}&year=${year}&sort_by=${sortBy}`
        )
      ).data,
  });

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Purchase History</h1>
          <p className="text-gray-600">Purchases per supplier, total and January to December</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Options</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-6 items-end">
            <div>
              <p className="text-sm font-medium mb-2">Extract</p>
              <div className="inline-flex rounded-md border overflow-hidden">
                {(
                  [
                    { value: 'stock', label: 'Stock Items (net, excl VAT)', icon: Package },
                    { value: 'all', label: 'All Purchases (incl VAT)', icon: Receipt },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => setPurchaseType(o.value)}
                    className={`flex items-center px-3 py-2 text-sm border-r last:border-r-0 transition-colors ${
                      purchaseType === o.value
                        ? 'bg-blue-600 text-white'
                        : 'bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <o.icon className="w-4 h-4 mr-2" />
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="w-32">
              <p className="text-sm font-medium mb-2">Year</p>
              <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {years.map((y) => (
                    <SelectItem key={y} value={String(y)}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-60">
              <p className="text-sm font-medium mb-2">Sort By</p>
              <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortBy)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(SORT_LABELS) as SortBy[]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {SORT_LABELS[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button variant="outline" disabled={!data} onClick={() => data && printPurchaseHistory(data)}>
              <Printer className="w-4 h-4 mr-2" />
              Print
            </Button>
            {isFetching && !isLoading && <Loader2 className="w-4 h-4 animate-spin text-gray-400 mb-3" />}
          </div>
          <p className="text-xs text-gray-500 mt-4">
            {purchaseType === 'stock'
              ? 'Stock items: goods received (excl VAT) less stock returned on credit notes.'
              : 'All purchases: goods received and expense invoices (incl VAT) less credit notes.'}
          </p>
        </CardContent>
      </Card>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-red-800">{errorMessage(error, 'Failed to load purchase history')}</p>
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-12 text-gray-600">
          <Loader2 className="w-5 h-5 mr-2 animate-spin" /> Loading purchase history...
        </div>
      )}

      {data && !isLoading && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card>
              <CardContent className="pt-6">
                <p className="text-sm text-gray-600">Suppliers</p>
                <p className="text-3xl font-bold">{data.supplier_count}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-sm text-gray-600">Total Purchases {data.year}</p>
                <p className="text-3xl font-bold tabular-nums">
                  {currency.format(Number(data.summary.total_purchases))}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>
                {data.purchase_type_label} — {data.year}
              </CardTitle>
              <p className="text-sm text-gray-600">Sorted by {SORT_LABELS[data.sorted_by]}</p>
            </CardHeader>
            <CardContent>
              {data.purchases.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b bg-gray-50 text-gray-600">
                        <th className="text-left py-2 px-2 font-semibold">Acc No</th>
                        <th className="text-left py-2 px-2 font-semibold min-w-[10rem]">Supplier</th>
                        <th className="text-right py-2 px-2 font-semibold text-gray-900">Total Purch</th>
                        {SHORT_MONTHS.map((m) => (
                          <th key={m} className="text-right py-2 px-2 font-semibold">
                            {m}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.purchases.map((p) => (
                        <tr key={p.creditor_id} className="border-b hover:bg-gray-50">
                          <td className="py-2 px-2 font-medium">{p.supplier_number}</td>
                          <td className="py-2 px-2">{p.supplier_name}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-semibold">
                            {fmt(p.total_purchases)}
                          </td>
                          {p.months.map((m, i) => (
                            <td
                              key={i}
                              className={`py-2 px-2 text-right tabular-nums ${Number(m) < 0 ? 'text-red-600' : ''}`}
                            >
                              {fmtCell(m)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 bg-gray-100 font-bold">
                        <td colSpan={2} className="py-2 px-2">
                          Totals
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">{fmt(data.summary.total_purchases)}</td>
                        {data.summary.months.map((m, i) => (
                          <td key={i} className="py-2 px-2 text-right tabular-nums">
                            {fmt(m)}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <p className="text-gray-500 text-center py-8">No purchases found for {data.year}</p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function escapeHtml(value: unknown) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  );
}

function printPurchaseHistory(data: PurchaseData) {
  const w = window.open('', '_blank', 'width=1200,height=800');
  if (!w) return;
  const head = SHORT_MONTHS.map((m) => `<th class="r">${m}</th>`).join('');
  const rows = data.purchases
    .map(
      (p) => `<tr><td>${escapeHtml(p.supplier_number)}</td><td>${escapeHtml(p.supplier_name)}</td>
        <td class="r"><strong>${fmt(p.total_purchases)}</strong></td>
        ${p.months.map((m) => `<td class="r">${fmtCell(m)}</td>`).join('')}</tr>`
    )
    .join('');
  w.document.write(`<!doctype html><html><head><title>Purchase History ${data.year}</title>
    <style>
      @page{size:landscape}
      body{font-family:Arial,sans-serif;font-size:10px;margin:16px;color:#111}
      h1{font-size:16px;margin:0 0 4px} .muted{color:#555;margin-bottom:10px}
      table{width:100%;border-collapse:collapse}
      th,td{padding:3px 4px;border-bottom:1px solid #ddd;text-align:left;white-space:nowrap}
      th{border-bottom:2px solid #111} .r{text-align:right}
      tfoot td{font-weight:bold;border-top:2px solid #111}
    </style></head><body>
    <h1>Purchase History — ${escapeHtml(data.purchase_type_label)} — ${data.year}</h1>
    <div class="muted">Sorted by ${SORT_LABELS[data.sorted_by]} · ${data.supplier_count} suppliers · Printed ${new Date().toLocaleDateString('en-ZA')}</div>
    <table><thead><tr><th>Acc No</th><th>Supplier</th><th class="r">Total Purch</th>${head}</tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="2">Totals</td><td class="r">${fmt(data.summary.total_purchases)}</td>
      ${data.summary.months.map((m) => `<td class="r">${fmt(m)}</td>`).join('')}</tr></tfoot></table>
    </body></html>`);
  w.document.close();
  w.focus();
  w.print();
}
