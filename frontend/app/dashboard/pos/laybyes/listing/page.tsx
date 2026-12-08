'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Eye, Plus } from 'lucide-react';
import { useAuth } from '@/lib/useAuth';
import { usePOSAPI } from '@/lib/posApi';

const PAGE_SIZE = 50;

interface LaybyeRow {
  id: number;
  laybye_number: string;
  laybye_date: string;
  expiry_date: string;
  customer_name: string;
  telephone: string;
  total_amount: number;
  amount_paid: number;
  balance_due: number;
  status: string;
  status_display: string;
}

type ListAction = 'modify' | 'cancel' | 'payment';

const ACTIONS: Record<ListAction, { title: string; hint: string; button: string; href: (id: number) => string }> = {
  modify: {
    title: 'Modify Laybye',
    hint: 'Choose the active laybye to modify.',
    button: 'Modify',
    href: (id) => `/dashboard/pos/laybyes/${id}/edit`,
  },
  cancel: {
    title: 'Cancel Laybye',
    hint: 'Choose the active laybye to cancel.',
    button: 'Cancel',
    href: (id) => `/dashboard/pos/laybyes/${id}?action=cancel`,
  },
  payment: {
    title: 'Receive Laybye Payment',
    hint: 'Choose the active laybye the customer is paying on.',
    button: 'Receive payment',
    href: (id) => `/dashboard/pos/laybyes/${id}?action=payment`,
  },
};

const STATUSES = [
  { value: '', label: 'All statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'CONVERTED_TO_INVOICE', label: 'Converted to invoice' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'EXPIRED', label: 'Expired' },
];

const STATUS_STYLES: Record<string, string> = {
  ACTIVE: 'bg-blue-100 text-blue-800',
  COMPLETED: 'bg-green-100 text-green-800',
  CONVERTED_TO_INVOICE: 'bg-purple-100 text-purple-800',
  CANCELLED: 'bg-slate-200 text-slate-700',
  EXPIRED: 'bg-red-100 text-red-800',
};

const money = (n: number) => `R${n.toFixed(2)}`;

function LaybyeListing() {
  const { user, isLoading: authLoading } = useAuth();
  const posAPI = usePOSAPI(user?.tenant?.slug);
  const searchParams = useSearchParams();
  const actionParam = searchParams?.get('action');
  const action = actionParam && actionParam in ACTIONS ? ACTIONS[actionParam as ListAction] : null;

  const [rows, setRows] = useState<LaybyeRow[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);

  const [number, setNumber] = useState('');
  const [customer, setCustomer] = useState('');
  const [status, setStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  // Filters are applied on submit so each keystroke doesn't hit the API.
  const [applied, setApplied] = useState({ number: '', customer: '', status: '', dateFrom: '', dateTo: '' });

  useEffect(() => {
    if (authLoading || !user) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      try {
        const response = await posAPI.listLaybyes({
          page,
          page_size: PAGE_SIZE,
          laybye_number: applied.number,
          customer_name: applied.customer,
          // Transaction modes only make sense on open laybyes.
          status: action ? 'ACTIVE' : applied.status,
          date_from: applied.dateFrom,
          date_to: applied.dateTo,
        });
        if (cancelled) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const raw: any[] = Array.isArray(response) ? response : response?.results ?? [];
        setCount(Array.isArray(response) ? raw.length : Number(response?.count ?? raw.length));
        setRows(
          raw.map((lb) => ({
            id: lb.id,
            laybye_number: lb.laybye_number ?? String(lb.id),
            laybye_date: lb.laybye_date ?? '',
            expiry_date: lb.expiry_date ?? '',
            customer_name: lb.customer_name || 'Unknown',
            telephone: lb.telephone ?? '',
            total_amount: Number(lb.total_amount ?? 0),
            amount_paid: Number(lb.amount_paid ?? 0),
            balance_due: Number(lb.balance_due ?? 0),
            status: String(lb.status ?? ''),
            status_display: lb.status_display ?? String(lb.status ?? ''),
          })),
        );
      } catch (error) {
        if (!cancelled) {
          console.error('Error fetching laybyes:', error);
          setRows([]);
          setCount(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading, page, applied, actionParam]);

  const applyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setApplied({ number, customer, status, dateFrom, dateTo });
  };

  const totals = rows.reduce(
    (t, r) => ({ total: t.total + r.total_amount, paid: t.paid + r.amount_paid, balance: t.balance + r.balance_due }),
    { total: 0, paid: 0, balance: 0 },
  );
  const pageCount = Math.max(1, Math.ceil(count / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-3xl font-bold">{action ? action.title : 'Laybye Listing'}</h1>
          <p className="text-slate-600 mt-1">
            {action ? action.hint : 'Every laybye with what has been paid and what is still owed.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/dashboard/pos/laybyes">
            <Button variant="outline">Laybye options</Button>
          </Link>
          <Link href="/dashboard/pos/laybyes/create">
            <Button className="bg-blue-600 hover:bg-blue-700">
              <Plus className="h-4 w-4 mr-1" /> New Laybye
            </Button>
          </Link>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {loading ? 'Loading…' : `${count} laybye${count === 1 ? '' : 's'}`}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={applyFilters} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <Input placeholder="Laybye number" value={number} onChange={(e) => setNumber(e.target.value)} />
            <Input placeholder="Customer name" value={customer} onChange={(e) => setCustomer(e.target.value)} />
            {!action && (
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
                aria-label="Status"
              >
                {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            )}
            <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="Laybye date from" />
            <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="Laybye date to" />
            <Button type="submit" variant="secondary">Search</Button>
          </form>

          {!loading && rows.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-slate-600">
                    <th className="text-left py-2 px-2">Laybye #</th>
                    <th className="text-left py-2 px-2">Date</th>
                    <th className="text-left py-2 px-2">Customer</th>
                    <th className="text-left py-2 px-2">Expiry</th>
                    <th className="text-right py-2 px-2">Total</th>
                    <th className="text-right py-2 px-2">Paid</th>
                    <th className="text-right py-2 px-2">Balance</th>
                    <th className="text-left py-2 px-2">Status</th>
                    <th className="text-center py-2 px-2">{action ? '' : 'View'}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b hover:bg-slate-50">
                      <td className="py-3 px-2 font-medium">{r.laybye_number}</td>
                      <td className="py-3 px-2">{r.laybye_date}</td>
                      <td className="py-3 px-2">
                        {r.customer_name}
                        {r.telephone && <div className="text-xs text-slate-500">{r.telephone}</div>}
                      </td>
                      <td className="py-3 px-2">{r.expiry_date}</td>
                      <td className="py-3 px-2 text-right">{money(r.total_amount)}</td>
                      <td className="py-3 px-2 text-right text-green-700">{money(r.amount_paid)}</td>
                      <td className="py-3 px-2 text-right text-red-700">{money(r.balance_due)}</td>
                      <td className="py-3 px-2">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_STYLES[r.status] ?? 'bg-slate-100 text-slate-700'}`}>
                          {r.status_display}
                        </span>
                      </td>
                      <td className="py-3 px-2 text-center">
                        {action ? (
                          <Link href={action.href(r.id)}>
                            <Button size="sm">{action.button}</Button>
                          </Link>
                        ) : (
                          <Link
                            href={`/dashboard/pos/laybyes/${r.id}`}
                            className="inline-flex items-center justify-center w-8 h-8 rounded-md border border-slate-200 text-slate-500 hover:border-blue-400 hover:text-blue-600"
                            aria-label={`View laybye ${r.laybye_number}`}
                          >
                            <Eye className="h-4 w-4" />
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="font-semibold">
                    <td className="py-3 px-2" colSpan={4}>Totals (this page)</td>
                    <td className="py-3 px-2 text-right">{money(totals.total)}</td>
                    <td className="py-3 px-2 text-right text-green-700">{money(totals.paid)}</td>
                    <td className="py-3 px-2 text-right text-red-700">{money(totals.balance)}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : !loading ? (
            <div className="text-center py-8 text-slate-500">No laybyes found</div>
          ) : null}

          {pageCount > 1 && (
            <div className="flex items-center justify-end gap-3 text-sm">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <span>Page {page} of {pageCount}</span>
              <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function LaybyeListingPage() {
  return (
    <Suspense fallback={<div className="p-6 text-slate-500">Loading…</div>}>
      <LaybyeListing />
    </Suspense>
  );
}
