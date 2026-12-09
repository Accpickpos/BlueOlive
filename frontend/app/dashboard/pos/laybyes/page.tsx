'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/useAuth';
import { usePOSAPI, type POSSummary } from '@/lib/posApi';
import { Card, CardContent } from '@/components/ui/card';
import {
  Plus,
  Pencil,
  Ban,
  CircleDollarSign,
  Search,
  List,
  ArrowLeftRight,
  Boxes,
  ChevronRight,
  type LucideIcon,
} from 'lucide-react';

interface Option {
  title: string;
  description: string;
  href: string;
  icon: LucideIcon;
}

const TRANSACTIONS: Option[] = [
  { title: 'New Laybye', description: 'Put goods on laybye and take a deposit', href: '/dashboard/pos/laybyes/create', icon: Plus },
  { title: 'Modify Laybye', description: 'Change customer details, expiry or comments', href: '/dashboard/pos/laybyes/listing?action=modify', icon: Pencil },
  { title: 'Cancel Laybye', description: 'Cancel, return goods to stock and refund', href: '/dashboard/pos/laybyes/listing?action=cancel', icon: Ban },
  { title: 'Receive Laybye Payment', description: 'Record a payment against a laybye', href: '/dashboard/pos/laybyes/listing?action=payment', icon: CircleDollarSign },
];

const ENQUIRIES: Option[] = [
  { title: 'Specific Laybye Status', description: 'Look up one laybye by number', href: '/dashboard/pos/laybyes/status', icon: Search },
  { title: 'Laybye Listing', description: 'All laybyes, filtered by status and date', href: '/dashboard/pos/laybyes/listing', icon: List },
  { title: 'Transactions', description: 'Deposits, payments and refunds by date', href: '/dashboard/pos/laybyes/transactions', icon: ArrowLeftRight },
  { title: 'Stock on Laybye', description: 'Items currently reserved on active laybyes', href: '/dashboard/pos/laybyes/stock', icon: Boxes },
];

function OptionGrid({ options, accent }: { options: Option[]; accent: string }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {options.map((opt) => {
        const Icon = opt.icon;
        return (
          <Link key={opt.title} href={opt.href} className="group">
            <Card className="h-full transition-all hover:shadow-md hover:border-slate-300">
              <CardContent className="pt-6 pb-4 flex flex-col h-full">
                <div className={`mb-4 inline-flex w-fit rounded-lg p-3 ${accent}`}>
                  <Icon className="h-6 w-6" />
                </div>
                <h3 className="font-semibold text-slate-900">{opt.title}</h3>
                <p className="text-sm text-slate-600 mt-1 flex-1">{opt.description}</p>
                <div className="mt-4 flex items-center gap-1 text-sm font-medium text-slate-700">
                  Open
                  <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
                </div>
              </CardContent>
            </Card>
          </Link>
        );
      })}
    </div>
  );
}

export default function LaybyeHubPage() {
  const { user, isLoading: authLoading } = useAuth();
  const posAPI = usePOSAPI(user?.tenant?.slug);
  const [summary, setSummary] = useState<POSSummary | null>(null);

  useEffect(() => {
    if (authLoading || !user) return;
    let cancelled = false;
    posAPI
      .getPOSSummary()
      .then((s) => { if (!cancelled) setSummary(s); })
      .catch(() => { /* stats are optional on this page */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100 p-6">
      <div className="max-w-7xl mx-auto space-y-8">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-3xl font-bold text-slate-900">Laybyes</h1>
            <p className="text-slate-600 mt-1">Laybye transactions, enquiries and reports</p>
          </div>
          {summary && (
            <div className="flex gap-6 text-right">
              <div>
                <p className="text-xs uppercase tracking-wide text-slate-500">Active laybyes</p>
                <p className="text-2xl font-bold text-slate-900">{summary.active_laybye_count}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-slate-500">New today</p>
                <p className="text-2xl font-bold text-slate-900">{summary.laybye_count}</p>
              </div>
            </div>
          )}
        </div>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Transactions</h2>
          <OptionGrid options={TRANSACTIONS} accent="bg-orange-50 text-orange-600" />
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Enquiry / Reports</h2>
          <OptionGrid options={ENQUIRIES} accent="bg-blue-50 text-blue-600" />
        </section>
      </div>
    </div>
  );
}
