'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/useAuth';
import { usePOSAPI } from '@/lib/posApi';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Search } from 'lucide-react';
import type { MaybeAxiosError } from '@/lib/types/errors';

/* eslint-disable @typescript-eslint/no-explicit-any */

const money = (v: unknown) => `R${Number(v ?? 0).toFixed(2)}`;

function daysUntil(dateStr: string): number | null {
  if (!dateStr) return null;
  const target = new Date(`${dateStr}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export default function LaybyeStatusPage() {
  const { user } = useAuth();
  const posAPI = usePOSAPI(user?.tenant?.slug);

  const [number, setNumber] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<any[] | null>(null);
  const [laybye, setLaybye] = useState<any>(null);

  const loadDetail = async (id: number) => {
    setLoading(true);
    setError(null);
    try {
      setLaybye(await posAPI.getLaybye(id));
    } catch (err) {
      setError((err as MaybeAxiosError).message || 'Failed to load laybye');
    } finally {
      setLoading(false);
    }
  };

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    const term = number.trim();
    if (!term) return;
    setLoading(true);
    setError(null);
    setLaybye(null);
    setMatches(null);
    try {
      const response: any = await posAPI.listLaybyes({ laybye_number: term, page_size: 20 });
      const results: any[] = Array.isArray(response) ? response : response?.results ?? [];
      const exact = results.find((r) => String(r.laybye_number).toLowerCase() === term.toLowerCase());
      if (exact || results.length === 1) {
        await loadDetail((exact ?? results[0]).id);
        return;
      }
      setMatches(results);
    } catch (err) {
      setError((err as MaybeAxiosError).message || 'Search failed');
    } finally {
      setLoading(false);
    }
  };

  const lines = (laybye?.lines ?? []).filter((l: any) => l.transaction_type === 'SP');
  const payments = laybye?.payments ?? [];
  const days = laybye ? daysUntil(laybye.expiry_date) : null;

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-3xl font-bold">Specific Laybye Status</h1>
        <p className="text-slate-600 mt-1">Enter a laybye number to see where it stands.</p>
      </div>

      <form onSubmit={search} className="flex gap-2">
        <Input
          placeholder="Laybye number, e.g. LAY-1712345678901"
          value={number}
          onChange={(e) => setNumber(e.target.value)}
          className="max-w-md"
          autoFocus
        />
        <Button type="submit" disabled={loading || !number.trim()}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 mr-1" />}
          Look up
        </Button>
      </form>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>
      )}

      {matches && (
        <Card>
          <CardHeader>
            <CardTitle>{matches.length ? 'Several laybyes match — pick one' : 'No laybye found with that number'}</CardTitle>
          </CardHeader>
          {matches.length > 0 && (
            <CardContent className="space-y-2">
              {matches.map((m) => (
                <button
                  key={m.id}
                  onClick={() => { setMatches(null); loadDetail(m.id); }}
                  className="w-full flex justify-between rounded-md border px-3 py-2 text-left text-sm hover:bg-slate-50"
                >
                  <span className="font-medium">{m.laybye_number}</span>
                  <span className="text-slate-600">{m.customer_name} · {m.status_display ?? m.status}</span>
                </button>
              ))}
            </CardContent>
          )}
        </Card>
      )}

      {laybye && (
        <>
          <Card>
            <CardHeader className="flex flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle>Laybye {laybye.laybye_number}</CardTitle>
                <p className="text-sm text-slate-600 mt-1">
                  {laybye.customer_name}
                  {laybye.telephone ? ` · ${laybye.telephone}` : ''}
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium">
                {laybye.status_display ?? laybye.status}
              </span>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                <div><p className="text-slate-500">Laybye date</p><p className="font-medium">{laybye.laybye_date}</p></div>
                <div>
                  <p className="text-slate-500">Expiry date</p>
                  <p className="font-medium">{laybye.expiry_date}</p>
                  {laybye.status === 'ACTIVE' && days !== null && (
                    <p className={`text-xs ${days < 0 ? 'text-red-600' : days <= 14 ? 'text-orange-600' : 'text-slate-500'}`}>
                      {days < 0 ? `${-days} days overdue` : `${days} days left`}
                    </p>
                  )}
                </div>
                <div><p className="text-slate-500">Last paid</p><p className="font-medium">{laybye.date_last_paid || '—'}</p></div>
                <div><p className="text-slate-500">Deposit</p><p className="font-medium">{money(laybye.deposit_amount)}</p></div>
                <div><p className="text-slate-500">Total</p><p className="text-lg font-bold">{money(laybye.total_amount)}</p></div>
                <div><p className="text-slate-500">Paid</p><p className="text-lg font-bold text-green-700">{money(laybye.amount_paid)}</p></div>
                <div><p className="text-slate-500">Balance due</p><p className="text-lg font-bold text-red-700">{money(laybye.balance_due)}</p></div>
                {laybye.status === 'CANCELLED' && (
                  <div><p className="text-slate-500">Refund</p><p className="text-lg font-bold">{money(laybye.refund_amount)}</p></div>
                )}
              </div>
              <div className="mt-6 flex flex-wrap gap-2">
                <Link href={`/dashboard/pos/laybyes/${laybye.id}`}><Button variant="outline" size="sm">Open laybye</Button></Link>
                {laybye.status === 'ACTIVE' && (
                  <>
                    <Link href={`/dashboard/pos/laybyes/${laybye.id}?action=payment`}><Button size="sm">Receive payment</Button></Link>
                    <Link href={`/dashboard/pos/laybyes/${laybye.id}/edit`}><Button variant="outline" size="sm">Modify</Button></Link>
                  </>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Items ({lines.length})</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-slate-600">
                  <th className="text-left py-2">Code</th><th className="text-left py-2">Description</th>
                  <th className="text-right py-2">Qty</th><th className="text-right py-2">Line total</th>
                </tr></thead>
                <tbody>
                  {lines.map((l: any) => (
                    <tr key={l.id} className="border-b">
                      <td className="py-2 font-mono">{l.stock_code}</td><td className="py-2">{l.description}</td>
                      <td className="py-2 text-right">{l.quantity}</td><td className="py-2 text-right">{money(l.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Payments</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-b"><td className="py-2">{laybye.laybye_date}</td><td className="py-2">Deposit</td><td className="py-2 text-right">{money(laybye.deposit_amount)}</td></tr>
                  {payments.map((p: any) => (
                    <tr key={p.id} className="border-b"><td className="py-2">{p.payment_date}</td><td className="py-2">Payment</td><td className="py-2 text-right">{money(p.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
