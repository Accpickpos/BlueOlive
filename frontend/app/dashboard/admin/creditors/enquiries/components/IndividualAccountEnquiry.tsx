'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  ArrowLeft,
  AlertCircle,
  Printer,
  ShoppingCart,
  FileText,
  ListChecks,
  History,
  Loader2,
} from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { CreditorPicker } from '@/components/creditors/CreditorPicker';

type Num = number | string;

interface SupplierDetails {
  id: number;
  account_number: string;
  name: string;
  account_type: string;
  account_type_display: string;
  our_account_number: string;
  contact_person: string;
  email: string;
  telephone: string;
  fax: string;
  address: string[];
  terms_days: number;
  terms_description: string;
  discount_percent: Num;
  is_active: boolean;
}

interface Balances {
  current: Num;
  '30_days': Num;
  '60_days': Num;
  '90_days': Num;
  '120_days': Num;
  '150_days': Num;
  '180_days': Num;
  total: Num;
}

interface IndividualAccountData {
  supplier: SupplierDetails;
  balances: Balances;
  statistics: {
    amount_last_paid: Num;
    date_last_paid: string | null;
    purchases_mtd: Num;
    purchases_ytd: Num;
  };
  recent_transactions: {
    transaction_date: string;
    transaction_number: string;
    transaction_type: string;
    amount_exclusive: Num;
    vat_amount: Num;
    amount_inclusive: Num;
  }[];
  open_items: {
    transaction_date: string;
    transaction_number: string;
    transaction_type: string;
    amount_inclusive: Num;
    balance_due: Num;
  }[];
}

interface PurchaseHistoryMonth {
  month: number;
  month_name: string;
  purchases_net: Num;
  purchases_vat: Num;
  purchases_total: Num;
  returns_total: Num;
  net_purchases: Num;
  invoice_count: number;
  prior_year_net_purchases: Num;
}

interface PurchaseHistoryData {
  year: number;
  months: PurchaseHistoryMonth[];
  totals: Omit<PurchaseHistoryMonth, 'month' | 'month_name'>;
  available_years: number[];
}

interface StatementLine {
  date: string;
  transaction_type: string;
  type_label: string;
  transaction_number: string;
  reference: string;
  charges: Num;
  credits: Num;
  balance: Num;
}

interface StatementData {
  supplier: {
    account_number: string;
    name: string;
    our_account_number: string;
    address: string[];
  };
  start_date: string;
  end_date: string;
  opening_balance: Num;
  lines: StatementLine[];
  total_charges: Num;
  total_credits: Num;
  closing_balance: Num;
  account_balance: Num;
}

type Panel = 'purchases' | 'statement' | 'openitems' | 'recent';

const BASE = '/api/creditors/enquiries/individual_account/';

const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const fmt = (v: Num | null | undefined) => currency.format(Number(v ?? 0));
const fmtDate = (d: string | null | undefined) =>
  d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA') : '—';

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function defaultStatementRange() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth() - 2, 1);
  return { start: toIso(start), end: toIso(today) };
}

function errorMessage(err: unknown, fallback: string) {
  const e = err as { response?: { data?: { detail?: string } }; message?: string };
  return e?.response?.data?.detail || e?.message || fallback;
}

export default function IndividualAccountEnquiry({ onBack }: { onBack: () => void }) {
  const [creditorId, setCreditorId] = useState<number | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);

  const {
    data,
    isLoading,
    error,
  } = useQuery<IndividualAccountData>({
    queryKey: ['creditor-individual-enquiry', creditorId, showArchive],
    queryFn: async () =>
      (await apiRequest(`${BASE}?supplier_id=${creditorId}&show_archive=${showArchive}`)).data,
    enabled: creditorId !== null,
  });

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Individual Account Enquiry</h1>
          <p className="text-gray-600">Select a supplier to view their account</p>
        </div>
      </div>

      {/* Supplier selection */}
      <Card>
        <CardContent className="pt-6">
          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-4 items-end">
            <CreditorPicker
              label="Supplier"
              placeholder="Search by supplier number or name..."
              onSelect={(c) => {
                setCreditorId(c.id);
                setPanel(null);
              }}
            />
            <label className="flex items-center gap-2 pb-2">
              <input
                type="checkbox"
                checked={showArchive}
                onChange={(e) => setShowArchive(e.target.checked)}
                className="w-4 h-4"
              />
              <span className="text-sm">Include settled open items</span>
            </label>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-red-800">{errorMessage(error, 'Failed to load supplier account')}</p>
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-12 text-gray-600">
          <Loader2 className="w-5 h-5 mr-2 animate-spin" /> Loading account...
        </div>
      )}

      {!creditorId && !isLoading && (
        <Card>
          <CardContent className="py-10 text-center text-gray-500">
            Search for and select a supplier above to view their account details.
          </CardContent>
        </Card>
      )}

      {data && !isLoading && (
        <>
          <SupplierDetailsCard data={data} />
          <AgeingCard balances={data.balances} />

          {/* Views */}
          <div className="flex flex-wrap gap-2">
            <PanelButton
              active={panel === 'purchases'}
              onClick={() => setPanel(panel === 'purchases' ? null : 'purchases')}
              icon={<ShoppingCart className="w-4 h-4 mr-2" />}
              label="View Purchase History"
            />
            <PanelButton
              active={panel === 'statement'}
              onClick={() => setPanel(panel === 'statement' ? null : 'statement')}
              icon={<FileText className="w-4 h-4 mr-2" />}
              label="View Transactions / Statement"
            />
            <PanelButton
              active={panel === 'openitems'}
              onClick={() => setPanel(panel === 'openitems' ? null : 'openitems')}
              icon={<ListChecks className="w-4 h-4 mr-2" />}
              label={`Open Items (${data.open_items.length})`}
            />
            <PanelButton
              active={panel === 'recent'}
              onClick={() => setPanel(panel === 'recent' ? null : 'recent')}
              icon={<History className="w-4 h-4 mr-2" />}
              label="Recent Transactions"
            />
          </div>

          {panel === 'purchases' && <PurchaseHistoryPanel creditorId={data.supplier.id} />}
          {panel === 'statement' && <StatementPanel creditorId={data.supplier.id} />}
          {panel === 'openitems' && <OpenItemsPanel items={data.open_items} />}
          {panel === 'recent' && <RecentTransactionsPanel rows={data.recent_transactions} />}
        </>
      )}
    </div>
  );
}

function PanelButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <Button variant={active ? 'default' : 'outline'} onClick={onClick}>
      {icon}
      {label}
    </Button>
  );
}

function Field({ label, value, className = '' }: { label: string; value: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>
      <p className="text-sm font-semibold text-gray-900 mt-0.5 break-words">{value || '—'}</p>
    </div>
  );
}

function SupplierDetailsCard({ data }: { data: IndividualAccountData }) {
  const s = data.supplier;
  const st = data.statistics;
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between space-y-0">
        <div>
          <CardTitle className="text-xl">
            {s.account_number} — {s.name}
          </CardTitle>
          <p className="text-sm text-gray-500 mt-1">
            {s.account_type_display || 'Balance Brought Forward'}
            {!s.is_active && <span className="ml-2 text-red-600 font-medium">(Inactive)</span>}
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-4">
          <Field label="Our Account Number" value={s.our_account_number} />
          <Field label="Standard Terms" value={s.terms_description} />
          <Field label="Discount %" value={`${Number(s.discount_percent).toFixed(2)}%`} />
          <Field label="Contact" value={s.contact_person} />
          <Field label="Telephone" value={s.telephone} />
          <Field label="Fax" value={s.fax} />
          <Field label="Email" value={s.email} />
          <Field label="Address" value={s.address.join(', ')} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-lg border bg-gray-50 p-4">
            <p className="text-xs uppercase tracking-wide text-gray-500">Date Last Paid</p>
            <p className="text-lg font-bold mt-1">
              {st.date_last_paid ? fmtDate(st.date_last_paid) : 'No payment recorded'}
            </p>
            {st.date_last_paid && (
              <p className="text-xs text-gray-500 mt-1">Amount: {fmt(st.amount_last_paid)}</p>
            )}
          </div>
          <div className="rounded-lg border bg-gray-50 p-4">
            <p className="text-xs uppercase tracking-wide text-gray-500">Purchases MTD</p>
            <p className="text-lg font-bold mt-1 tabular-nums">{fmt(st.purchases_mtd)}</p>
          </div>
          <div className="rounded-lg border bg-gray-50 p-4">
            <p className="text-xs uppercase tracking-wide text-gray-500">Purchases YTD</p>
            <p className="text-lg font-bold mt-1 tabular-nums">{fmt(st.purchases_ytd)}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function AgeingCard({ balances }: { balances: Balances }) {
  // DBF ageing stops at 150 days; anything in the 180+ bucket is shown with 150.
  const cols: [string, number][] = [
    ['Current', Number(balances.current)],
    ['30 Days', Number(balances['30_days'])],
    ['60 Days', Number(balances['60_days'])],
    ['90 Days', Number(balances['90_days'])],
    ['120 Days', Number(balances['120_days'])],
    ['150 Days', Number(balances['150_days']) + Number(balances['180_days'])],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account Balance</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-gray-600">
                {cols.map(([label]) => (
                  <th key={label} className="text-right py-2 px-3 font-semibold">
                    {label}
                  </th>
                ))}
                <th className="text-right py-2 px-3 font-semibold text-gray-900">Total</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {cols.map(([label, value]) => (
                  <td
                    key={label}
                    className={`text-right py-3 px-3 tabular-nums ${
                      value !== 0 && label !== 'Current' ? 'text-red-600' : ''
                    }`}
                  >
                    {fmt(value)}
                  </td>
                ))}
                <td className="text-right py-3 px-3 tabular-nums font-bold text-base">
                  {fmt(balances.total)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function PurchaseHistoryPanel({ creditorId }: { creditorId: number }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const { data, isLoading, error } = useQuery<PurchaseHistoryData>({
    queryKey: ['creditor-purchase-history', creditorId, year],
    queryFn: async () =>
      (await apiRequest(`${BASE}purchase_history/?supplier_id=${creditorId}&year=${year}`)).data,
  });

  const years = data?.available_years ?? [year];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 gap-4">
        <CardTitle>Purchase History</CardTitle>
        <div className="w-32">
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
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-gray-500 text-center py-8">Loading purchase history...</p>
        ) : error ? (
          <p className="text-red-600 text-center py-8">
            {errorMessage(error, 'Failed to load purchase history')}
          </p>
        ) : data ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-gray-600">
                  <th className="text-left py-2 px-3 font-semibold">Month</th>
                  <th className="text-right py-2 px-3 font-semibold">Docs</th>
                  <th className="text-right py-2 px-3 font-semibold">Purchases (Excl)</th>
                  <th className="text-right py-2 px-3 font-semibold">VAT</th>
                  <th className="text-right py-2 px-3 font-semibold">Purchases (Incl)</th>
                  <th className="text-right py-2 px-3 font-semibold">Returns</th>
                  <th className="text-right py-2 px-3 font-semibold">Net Purchases</th>
                  <th className="text-right py-2 px-3 font-semibold">{data.year - 1}</th>
                </tr>
              </thead>
              <tbody>
                {data.months.map((m) => (
                  <tr key={m.month} className="border-b hover:bg-gray-50">
                    <td className="py-2 px-3">{m.month_name}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{m.invoice_count || ''}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmt(m.purchases_net)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmt(m.purchases_vat)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmt(m.purchases_total)}</td>
                    <td className="py-2 px-3 text-right tabular-nums text-red-600">
                      {Number(m.returns_total) ? fmt(m.returns_total) : ''}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums font-semibold">
                      {fmt(m.net_purchases)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-gray-500">
                      {fmt(m.prior_year_net_purchases)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 font-bold">
                  <td className="py-2 px-3">Total</td>
                  <td className="py-2 px-3 text-right tabular-nums">{data.totals.invoice_count}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.totals.purchases_net)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.totals.purchases_vat)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.totals.purchases_total)}</td>
                  <td className="py-2 px-3 text-right tabular-nums text-red-600">
                    {fmt(data.totals.returns_total)}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.totals.net_purchases)}</td>
                  <td className="py-2 px-3 text-right tabular-nums text-gray-500">
                    {fmt(data.totals.prior_year_net_purchases)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function StatementPanel({ creditorId }: { creditorId: number }) {
  const initial = defaultStatementRange();
  const [startDate, setStartDate] = useState(initial.start);
  const [endDate, setEndDate] = useState(initial.end);
  const [range, setRange] = useState(initial);

  const { data, isLoading, error, isFetching } = useQuery<StatementData>({
    queryKey: ['creditor-statement', creditorId, range.start, range.end],
    queryFn: async () =>
      (
        await apiRequest(
          `${BASE}statement/?supplier_id=${creditorId}&start_date=${range.start}&end_date=${range.end}`
        )
      ).data,
  });

  return (
    <Card>
      <CardHeader className="space-y-4">
        <div className="flex flex-row items-center justify-between gap-4">
          <CardTitle>Transactions / Statement</CardTitle>
          <Button variant="outline" size="sm" disabled={!data} onClick={() => data && printStatement(data)}>
            <Printer className="w-4 h-4 mr-2" />
            Print Statement
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-xs text-gray-600 block mb-1">From</label>
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <label className="text-xs text-gray-600 block mb-1">To</label>
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          <Button
            onClick={() => setRange({ start: startDate, end: endDate })}
            disabled={!startDate || !endDate || isFetching}
          >
            {isFetching ? 'Loading...' : 'View'}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-gray-500 text-center py-8">Loading statement...</p>
        ) : error ? (
          <p className="text-red-600 text-center py-8">{errorMessage(error, 'Failed to load statement')}</p>
        ) : data ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-gray-600">
                  <th className="text-left py-2 px-3 font-semibold">Date</th>
                  <th className="text-left py-2 px-3 font-semibold">Type</th>
                  <th className="text-left py-2 px-3 font-semibold">Transaction No</th>
                  <th className="text-left py-2 px-3 font-semibold">Reference</th>
                  <th className="text-right py-2 px-3 font-semibold">Invoices / Debits</th>
                  <th className="text-right py-2 px-3 font-semibold">Payments / Credits</th>
                  <th className="text-right py-2 px-3 font-semibold">Balance</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b bg-gray-50 font-medium">
                  <td className="py-2 px-3">{fmtDate(data.start_date)}</td>
                  <td className="py-2 px-3" colSpan={5}>
                    Opening balance
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.opening_balance)}</td>
                </tr>
                {data.lines.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-gray-500">
                      No transactions in this period
                    </td>
                  </tr>
                )}
                {data.lines.map((l, i) => (
                  <tr key={`${l.transaction_type}-${l.transaction_number}-${i}`} className="border-b hover:bg-gray-50">
                    <td className="py-2 px-3">{fmtDate(l.date)}</td>
                    <td className="py-2 px-3 text-xs">{l.type_label}</td>
                    <td className="py-2 px-3">{l.transaction_number}</td>
                    <td className="py-2 px-3 text-gray-600">{l.reference}</td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {Number(l.charges) ? fmt(l.charges) : ''}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-green-700">
                      {Number(l.credits) ? fmt(l.credits) : ''}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums font-medium">{fmt(l.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 font-bold">
                  <td className="py-2 px-3" colSpan={4}>
                    Closing balance at {fmtDate(data.end_date)}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.total_charges)}</td>
                  <td className="py-2 px-3 text-right tabular-nums text-green-700">{fmt(data.total_credits)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{fmt(data.closing_balance)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function OpenItemsPanel({ items }: { items: IndividualAccountData['open_items'] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Open Items</CardTitle>
      </CardHeader>
      <CardContent>
        {items.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-gray-600">
                  <th className="text-left py-2 px-3 font-semibold">Date</th>
                  <th className="text-left py-2 px-3 font-semibold">Transaction No</th>
                  <th className="text-left py-2 px-3 font-semibold">Type</th>
                  <th className="text-right py-2 px-3 font-semibold">Amount</th>
                  <th className="text-right py-2 px-3 font-semibold">Balance Due</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, idx) => (
                  <tr key={idx} className="border-b hover:bg-gray-50">
                    <td className="py-2 px-3">{fmtDate(item.transaction_date)}</td>
                    <td className="py-2 px-3">{item.transaction_number}</td>
                    <td className="py-2 px-3 text-xs">{item.transaction_type}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmt(item.amount_inclusive)}</td>
                    <td className="py-2 px-3 text-right tabular-nums font-semibold text-red-600">
                      {fmt(item.balance_due)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-gray-500 text-center py-8">No open items</p>
        )}
      </CardContent>
    </Card>
  );
}

function RecentTransactionsPanel({ rows }: { rows: IndividualAccountData['recent_transactions'] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent Transactions</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-gray-600">
                  <th className="text-left py-2 px-3 font-semibold">Date</th>
                  <th className="text-left py-2 px-3 font-semibold">Transaction No</th>
                  <th className="text-left py-2 px-3 font-semibold">Type</th>
                  <th className="text-right py-2 px-3 font-semibold">Net Amount</th>
                  <th className="text-right py-2 px-3 font-semibold">VAT</th>
                  <th className="text-right py-2 px-3 font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((txn, idx) => (
                  <tr key={idx} className="border-b hover:bg-gray-50">
                    <td className="py-2 px-3">{fmtDate(txn.transaction_date)}</td>
                    <td className="py-2 px-3">{txn.transaction_number}</td>
                    <td className="py-2 px-3 text-xs">{txn.transaction_type}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmt(txn.amount_exclusive)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{fmt(txn.vat_amount)}</td>
                    <td className="py-2 px-3 text-right tabular-nums font-semibold">
                      {fmt(txn.amount_inclusive)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-gray-500 text-center py-8">No transactions found</p>
        )}
      </CardContent>
    </Card>
  );
}

function escapeHtml(value: unknown) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  );
}

function printStatement(data: StatementData) {
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return;
  const rows = data.lines
    .map(
      (l) => `<tr>
        <td>${fmtDate(l.date)}</td><td>${escapeHtml(l.type_label)}</td>
        <td>${escapeHtml(l.transaction_number)}</td><td>${escapeHtml(l.reference)}</td>
        <td class="r">${Number(l.charges) ? fmt(l.charges) : ''}</td>
        <td class="r">${Number(l.credits) ? fmt(l.credits) : ''}</td>
        <td class="r">${fmt(l.balance)}</td></tr>`
    )
    .join('');
  const s = data.supplier;
  w.document.write(`<!doctype html><html><head><title>Statement ${escapeHtml(s.account_number)}</title>
    <style>
      body{font-family:Arial,sans-serif;font-size:12px;margin:24px;color:#111}
      h1{font-size:18px;margin:0 0 4px} .muted{color:#555}
      table{width:100%;border-collapse:collapse;margin-top:16px}
      th,td{padding:4px 6px;border-bottom:1px solid #ddd;text-align:left}
      th{border-bottom:2px solid #111} .r{text-align:right}
      tfoot td{font-weight:bold;border-top:2px solid #111}
    </style></head><body>
    <h1>Supplier Statement</h1>
    <div><strong>${escapeHtml(s.account_number)} — ${escapeHtml(s.name)}</strong></div>
    ${s.address.map((a) => `<div class="muted">${escapeHtml(a)}</div>`).join('')}
    ${s.our_account_number ? `<div class="muted">Our account no: ${escapeHtml(s.our_account_number)}</div>` : ''}
    <div class="muted">Period: ${fmtDate(data.start_date)} to ${fmtDate(data.end_date)}</div>
    <table><thead><tr><th>Date</th><th>Type</th><th>Transaction No</th><th>Reference</th>
      <th class="r">Invoices / Debits</th><th class="r">Payments / Credits</th><th class="r">Balance</th></tr></thead>
      <tbody><tr><td>${fmtDate(data.start_date)}</td><td colspan="5">Opening balance</td>
        <td class="r">${fmt(data.opening_balance)}</td></tr>${rows}</tbody>
      <tfoot><tr><td colspan="4">Closing balance</td><td class="r">${fmt(data.total_charges)}</td>
        <td class="r">${fmt(data.total_credits)}</td><td class="r">${fmt(data.closing_balance)}</td></tr></tfoot>
    </table></body></html>`);
  w.document.close();
  w.focus();
  w.print();
}
