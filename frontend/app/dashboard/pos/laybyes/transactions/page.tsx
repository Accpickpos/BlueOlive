'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/useAuth';
import { usePOSAPI, type LaybyeTransactionsReport } from '@/lib/posApi';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { MaybeAxiosError } from '@/lib/types/errors';
import { toLocalISODate } from '@/lib/localDate';

const money = (v: unknown) => `R${Number(v ?? 0).toFixed(2)}`;
const iso = (d: Date) => toLocalISODate(d);

const TYPE_STYLES: Record<string, string> = {
  NEW: 'bg-blue-100 text-blue-800',
  PAYMENT: 'bg-green-100 text-green-800',
  CANCEL: 'bg-red-100 text-red-800',
};

export default function LaybyeTransactionsPage() {
  const { user, isLoading: authLoading } = useAuth();
  const posAPI = usePOSAPI(user?.tenant?.slug);

  const today = new Date();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const [dateFrom, setDateFrom] = useState(iso(monthStart));
  const [dateTo, setDateTo] = useState(iso(today));
  const [number, setNumber] = useState('');
  const [applied, setApplied] = useState({ dateFrom: iso(monthStart), dateTo: iso(today), number: '' });

  const [report, setReport] = useState<LaybyeTransactionsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading || !user) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const r = await posAPI.getLaybyeTransactions({
          date_from: applied.dateFrom,
          date_to: applied.dateTo,
          laybye_number: applied.number,
        });
        if (!cancelled) setReport(r);
      } catch (err) {
        if (!cancelled) setError((err as MaybeAxiosError).message || 'Failed to load transactions');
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
        <h1 className="text-3xl font-bold">Laybye Transactions</h1>
        <p className="text-slate-600 mt-1">Deposits on new laybyes, payments received and refunds on cancellation.</p>
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); setApplied({ dateFrom, dateTo, number }); }}
        className="grid grid-cols-1 gap-3 sm:grid-cols-4"
      >
        <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="From" />
        <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="To" />
        <Input placeholder="Laybye number (optional)" value={number} onChange={(e) => setNumber(e.target.value)} />
        <Button type="submit" variant="secondary">Run report</Button>
      </form>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>}

      {report && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            ['Deposits', report.totals.deposits, 'text-blue-700'],
            ['Payments', report.totals.payments, 'text-green-700'],
            ['Refunds', report.totals.refunds, 'text-red-700'],
            ['Net cash in', report.totals.net, 'text-slate-900'],
          ].map(([label, value, cls]) => (
            <Card key={label}>
              <CardContent className="pt-5">
                <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
                <p className={`mt-1 text-2xl font-bold ${cls}`}>{money(value)}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle>{loading ? 'Loading…' : `${rows.length} transaction${rows.length === 1 ? '' : 's'}`}</CardTitle></CardHeader>
        <CardContent>
          {!loading && rows.length === 0 ? (
            <p className="py-8 text-center text-slate-500">No laybye transactions in this period</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-slate-600">
                    <th className="text-left py-2 px-2">Date</th>
                    <th className="text-left py-2 px-2">Type</th>
                    <th className="text-left py-2 px-2">Laybye #</th>
                    <th className="text-left py-2 px-2">Customer</th>
                    <th className="text-right py-2 px-2">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={`${r.type}-${r.laybye_id}-${i}`} className="border-b hover:bg-slate-50">
                      <td className="py-2 px-2">{r.date}</td>
                      <td className="py-2 px-2">
                        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${TYPE_STYLES[r.type] ?? ''}`}>{r.type_display}</span>
                      </td>
                      <td className="py-2 px-2">
                        <Link href={`/dashboard/pos/laybyes/${r.laybye_id}`} className="font-medium text-blue-700 hover:underline">
                          {r.laybye_number}
                        </Link>
                      </td>
                      <td className="py-2 px-2">{r.customer_name}</td>
                      <td className={`py-2 px-2 text-right font-medium ${Number(r.amount) < 0 ? 'text-red-700' : ''}`}>{money(r.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
