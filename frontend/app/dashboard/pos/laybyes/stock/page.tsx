'use client';

import { Fragment, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/useAuth';
import { usePOSAPI, type StockOnLaybyeReport } from '@/lib/posApi';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { MaybeAxiosError } from '@/lib/types/errors';

const money = (v: unknown) => `R${Number(v ?? 0).toFixed(2)}`;
const qty = (v: unknown) => Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

export default function StockOnLaybyePage() {
  const { user, isLoading: authLoading } = useAuth();
  const posAPI = usePOSAPI(user?.tenant?.slug);

  const [code, setCode] = useState('');
  const [applied, setApplied] = useState('');
  const [report, setReport] = useState<StockOnLaybyeReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (authLoading || !user) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const r = await posAPI.getStockOnLaybye({ stock_code: applied });
        if (!cancelled) setReport(r);
      } catch (err) {
        if (!cancelled) setError((err as MaybeAxiosError).message || 'Failed to load stock on laybye');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading, applied]);

  const rows = report?.results ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Stock on Laybye</h1>
        <p className="text-slate-600 mt-1">
          Goods reserved on active laybyes. These have left general stock and are held until the laybye is paid or cancelled.
        </p>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); setApplied(code.trim()); }} className="flex gap-2">
        <Input placeholder="Stock code (optional)" value={code} onChange={(e) => setCode(e.target.value)} className="max-w-xs" />
        <Button type="submit" variant="secondary">Filter</Button>
      </form>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>}

      {report && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            ['Stock lines', String(report.totals.items)],
            ['Units on laybye', qty(report.totals.quantity)],
            ['Cost value', money(report.totals.cost_value)],
            ['Selling value (excl. VAT)', money(report.totals.selling_value)],
          ].map(([label, value]) => (
            <Card key={label}>
              <CardContent className="pt-5">
                <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle>{loading ? 'Loading…' : 'Items'}</CardTitle></CardHeader>
        <CardContent>
          {!loading && rows.length === 0 ? (
            <p className="py-8 text-center text-slate-500">No stock is currently on laybye</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-slate-600">
                    <th className="w-8" />
                    <th className="text-left py-2 px-2">Stock code</th>
                    <th className="text-left py-2 px-2">Description</th>
                    <th className="text-right py-2 px-2">Qty</th>
                    <th className="text-right py-2 px-2">Laybyes</th>
                    <th className="text-right py-2 px-2">Cost value</th>
                    <th className="text-right py-2 px-2">Selling value</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const key = r.stock_code || r.description;
                    const isOpen = !!open[key];
                    return (
                      <Fragment key={key}>
                        <tr
                          className="border-b cursor-pointer hover:bg-slate-50"
                          onClick={() => setOpen((o) => ({ ...o, [key]: !o[key] }))}
                        >
                          <td className="py-2 px-2 text-slate-400">
                            {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </td>
                          <td className="py-2 px-2 font-mono">{r.stock_code || '(manual)'}</td>
                          <td className="py-2 px-2">{r.description}</td>
                          <td className="py-2 px-2 text-right font-medium">{qty(r.quantity)}</td>
                          <td className="py-2 px-2 text-right">{r.laybyes.length}</td>
                          <td className="py-2 px-2 text-right">{money(r.cost_value)}</td>
                          <td className="py-2 px-2 text-right">{money(r.selling_value)}</td>
                        </tr>
                        {isOpen && r.laybyes.map((lb, i) => (
                          <tr key={`${key}-${lb.laybye_id}-${i}`} className="border-b bg-slate-50 text-slate-600">
                            <td />
                            <td className="py-1.5 px-2" colSpan={2}>
                              <Link href={`/dashboard/pos/laybyes/${lb.laybye_id}`} className="text-blue-700 hover:underline">
                                {lb.laybye_number}
                              </Link>{' '}
                              · {lb.customer_name}
                            </td>
                            <td className="py-1.5 px-2 text-right">{qty(lb.quantity)}</td>
                            <td className="py-1.5 px-2 text-right" colSpan={3}>expires {lb.expiry_date}</td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
