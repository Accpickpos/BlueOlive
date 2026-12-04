'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ArrowLeft, Printer, Loader2, AlertCircle, BarChart3, Scale } from 'lucide-react';
import { apiRequest } from '@/lib/api';

type Num = number | string;
type SortBy = 'A' | 'N' | 'V';
type Accounts = 'all' | 'over_terms';
type Mode = 'age' | 'control';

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

interface AgeRow {
  id: number;
  account_number: string;
  name: string;
  is_active: boolean;
  terms_days: number;
  balances: Balances;
  on_over_terms: Num;
  last_paid_date: string | null;
}

interface AgeAnalysisData {
  sort_by: SortBy;
  sort_label: string;
  skip_zero: boolean;
  accounts: Accounts;
  count: number;
  rows: AgeRow[];
  totals: Balances & { on_over_terms: Num };
}

interface ControlLine {
  key: string;
  label: string;
  count: number;
  amount: Num;
  effect: 'increase' | 'decrease';
}

interface ControlData {
  start_date: string;
  end_date: string;
  opening_balance: Num;
  lines: ControlLine[];
  net_movement: Num;
  closing_balance: Num;
  control_total_now: Num;
  ageing: Balances;
  statistics: { total_suppliers: number; active_suppliers: number; suppliers_with_balance: number };
}

const BASE = '/api/creditors/enquiries/summary/';
const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const fmt = (v: Num | null | undefined) => currency.format(Number(v ?? 0));
const fmtDate = (d: string | null | undefined) =>
  d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-ZA') : '—';
const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// DBF ageing stops at 150 days; any 180+ amount is shown in the 150 column.
const AGE_COLS: { label: string; value: (b: Balances) => number }[] = [
  { label: 'Current', value: (b) => Number(b.current) },
  { label: '30 Days', value: (b) => Number(b['30_days']) },
  { label: '60 Days', value: (b) => Number(b['60_days']) },
  { label: '90 Days', value: (b) => Number(b['90_days']) },
  { label: '120 Days', value: (b) => Number(b['120_days']) },
  { label: '150 Days', value: (b) => Number(b['150_days']) + Number(b['180_days']) },
];

function errorMessage(err: unknown, fallback: string) {
  const e = err as { response?: { data?: { detail?: string } }; message?: string };
  return e?.response?.data?.detail || e?.message || fallback;
}

function Toggle<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <p className="text-sm font-medium mb-2">{label}</p>
      <div className="inline-flex rounded-md border overflow-hidden">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className={`px-3 py-2 text-sm border-r last:border-r-0 transition-colors ${
              value === o.value ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function CreditorsSummaryEnquiry({ onBack }: { onBack: () => void }) {
  const [mode, setMode] = useState<Mode>('age');

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Total Creditors Summary</h1>
          <p className="text-gray-600">Age analysis and control enquiry for all creditors</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant={mode === 'age' ? 'default' : 'outline'} onClick={() => setMode('age')}>
          <BarChart3 className="w-4 h-4 mr-2" />
          Age Analysis
        </Button>
        <Button variant={mode === 'control' ? 'default' : 'outline'} onClick={() => setMode('control')}>
          <Scale className="w-4 h-4 mr-2" />
          Control Enquiry
        </Button>
      </div>

      {mode === 'age' ? <AgeAnalysis /> : <ControlEnquiry />}
    </div>
  );
}

// ─── Age Analysis ────────────────────────────────────────────────────────────

function AgeAnalysis() {
  const [sortBy, setSortBy] = useState<SortBy>('A');
  const [skipZero, setSkipZero] = useState<'yes' | 'no'>('yes');
  const [accounts, setAccounts] = useState<Accounts>('all');

  const { data, isLoading, isFetching, error } = useQuery<AgeAnalysisData>({
    queryKey: ['creditors-summary-age', sortBy, skipZero, accounts],
    queryFn: async () =>
      (
        await apiRequest(
          `${BASE}age_analysis/?sort_by=${sortBy}&skip_zero=${skipZero === 'yes'}&accounts=${accounts}`
        )
      ).data,
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Age Analysis Options</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-6 items-end">
            <Toggle
              label="Sort By"
              value={sortBy}
              onChange={setSortBy}
              options={[
                { value: 'A', label: 'Alphabetical' },
                { value: 'N', label: 'Account No' },
                { value: 'V', label: 'Value Owing' },
              ]}
            />
            <Toggle
              label="Skip Zero Balances"
              value={skipZero}
              onChange={setSkipZero}
              options={[
                { value: 'yes', label: 'Yes' },
                { value: 'no', label: 'No' },
              ]}
            />
            <Toggle
              label="Accounts to View"
              value={accounts}
              onChange={setAccounts}
              options={[
                { value: 'all', label: 'All' },
                { value: 'over_terms', label: 'On / Over Terms' },
              ]}
            />
            <Button variant="outline" disabled={!data} onClick={() => data && printAgeAnalysis(data)}>
              <Printer className="w-4 h-4 mr-2" />
              Print
            </Button>
            {isFetching && !isLoading && <Loader2 className="w-4 h-4 animate-spin text-gray-400 mb-3" />}
          </div>
        </CardContent>
      </Card>

      {error && <ErrorBox message={errorMessage(error, 'Failed to load age analysis')} />}
      {isLoading && <LoadingBox label="Loading age analysis..." />}

      {data && !isLoading && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Stat label="Accounts" value={String(data.count)} />
            <Stat label="Total Owing" value={fmt(data.totals.total)} />
            <Stat label="On / Over Terms" value={fmt(data.totals.on_over_terms)} tone="red" />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>
                Age Analysis — {data.sort_label}
                {data.accounts === 'over_terms' && ' (On / Over Terms)'}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-gray-600">
                      <th className="text-left py-2 px-2 font-semibold">Acc No</th>
                      <th className="text-left py-2 px-2 font-semibold">Name</th>
                      <th className="text-right py-2 px-2 font-semibold">Terms</th>
                      {AGE_COLS.map((c) => (
                        <th key={c.label} className="text-right py-2 px-2 font-semibold">
                          {c.label}
                        </th>
                      ))}
                      <th className="text-right py-2 px-2 font-semibold text-gray-900">Total</th>
                      <th className="text-right py-2 px-2 font-semibold">On/Over Terms</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.length === 0 && (
                      <tr>
                        <td colSpan={11} className="py-8 text-center text-gray-500">
                          No accounts match these options
                        </td>
                      </tr>
                    )}
                    {data.rows.map((r) => (
                      <tr key={r.id} className="border-b hover:bg-gray-50">
                        <td className="py-2 px-2 font-medium">{r.account_number}</td>
                        <td className="py-2 px-2">
                          {r.name}
                          {!r.is_active && <span className="ml-2 text-xs text-red-600">(Inactive)</span>}
                        </td>
                        <td className="py-2 px-2 text-right text-gray-500">
                          {r.terms_days === 0 ? 'COD' : `${r.terms_days}d`}
                        </td>
                        {AGE_COLS.map((c) => {
                          const v = c.value(r.balances);
                          return (
                            <td key={c.label} className="py-2 px-2 text-right tabular-nums">
                              {v ? fmt(v) : ''}
                            </td>
                          );
                        })}
                        <td className="py-2 px-2 text-right tabular-nums font-semibold">
                          {fmt(r.balances.total)}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-red-600">
                          {Number(r.on_over_terms) ? fmt(r.on_over_terms) : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 font-bold">
                      <td className="py-2 px-2" colSpan={3}>
                        Totals ({data.count})
                      </td>
                      {AGE_COLS.map((c) => (
                        <td key={c.label} className="py-2 px-2 text-right tabular-nums">
                          {fmt(c.value(data.totals))}
                        </td>
                      ))}
                      <td className="py-2 px-2 text-right tabular-nums">{fmt(data.totals.total)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-red-600">
                        {fmt(data.totals.on_over_terms)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}

// ─── Control Enquiry ─────────────────────────────────────────────────────────

function ControlEnquiry() {
  const today = new Date();
  const initial = {
    start: toIso(new Date(today.getFullYear(), today.getMonth(), 1)),
    end: toIso(today),
  };
  const [startDate, setStartDate] = useState(initial.start);
  const [endDate, setEndDate] = useState(initial.end);
  const [range, setRange] = useState(initial);

  const { data, isLoading, isFetching, error } = useQuery<ControlData>({
    queryKey: ['creditors-summary-control', range.start, range.end],
    queryFn: async () =>
      (await apiRequest(`${BASE}control/?start_date=${range.start}&end_date=${range.end}`)).data,
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Control Period</CardTitle>
        </CardHeader>
        <CardContent>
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
            <Button variant="outline" disabled={!data} onClick={() => data && printControl(data)}>
              <Printer className="w-4 h-4 mr-2" />
              Print
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && <ErrorBox message={errorMessage(error, 'Failed to load control enquiry')} />}
      {isLoading && <LoadingBox label="Loading control enquiry..." />}

      {data && !isLoading && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>
                Creditors Control — {fmtDate(data.start_date)} to {fmtDate(data.end_date)}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-gray-600">
                    <th className="text-left py-2 px-3 font-semibold">Description</th>
                    <th className="text-right py-2 px-3 font-semibold">Entries</th>
                    <th className="text-right py-2 px-3 font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b bg-gray-50 font-semibold">
                    <td className="py-3 px-3">Opening Balance</td>
                    <td />
                    <td className="py-3 px-3 text-right tabular-nums">{fmt(data.opening_balance)}</td>
                  </tr>
                  {data.lines.map((l) => (
                    <tr key={l.key} className="border-b">
                      <td className="py-2 px-3">
                        {l.effect === 'increase' ? '+ ' : '− '}
                        {l.label}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-gray-500">{l.count}</td>
                      <td
                        className={`py-2 px-3 text-right tabular-nums ${
                          l.effect === 'decrease' && Number(l.amount) ? 'text-green-700' : ''
                        }`}
                      >
                        {l.effect === 'decrease' && Number(l.amount) ? `(${fmt(l.amount)})` : fmt(l.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-gray-900 font-bold text-base">
                    <td className="py-3 px-3">New Control Balance</td>
                    <td />
                    <td className="py-3 px-3 text-right tabular-nums">{fmt(data.closing_balance)}</td>
                  </tr>
                </tfoot>
              </table>
              <p className="text-xs text-gray-500 mt-3">
                Net movement for the period: {fmt(data.net_movement)}. Opening balance is derived from
                the current supplier balances ({fmt(data.control_total_now)}) less all movements since{' '}
                {fmtDate(data.start_date)}.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Current Ageing</CardTitle>
            </CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <tbody>
                  {AGE_COLS.map((c) => (
                    <tr key={c.label} className="border-b">
                      <td className="py-2 text-gray-600">{c.label}</td>
                      <td className="py-2 text-right tabular-nums">{fmt(c.value(data.ageing))}</td>
                    </tr>
                  ))}
                  <tr className="font-bold">
                    <td className="py-2">Total</td>
                    <td className="py-2 text-right tabular-nums">{fmt(data.ageing.total)}</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-4 space-y-1 text-sm text-gray-600">
                <p>Suppliers: {data.statistics.total_suppliers}</p>
                <p>Active: {data.statistics.active_suppliers}</p>
                <p>With a balance: {data.statistics.suppliers_with_balance}</p>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}

// ─── Shared bits ─────────────────────────────────────────────────────────────

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'red' }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <p className="text-sm text-gray-600">{label}</p>
        <p className={`text-2xl font-bold tabular-nums ${tone === 'red' ? 'text-red-600' : ''}`}>{value}</p>
      </CardContent>
    </Card>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex gap-3">
      <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
      <p className="text-red-800">{message}</p>
    </div>
  );
}

function LoadingBox({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center py-12 text-gray-600">
      <Loader2 className="w-5 h-5 mr-2 animate-spin" /> {label}
    </div>
  );
}

function escapeHtml(value: unknown) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  );
}

function openPrintWindow(title: string, body: string) {
  const w = window.open('', '_blank', 'width=1000,height=700');
  if (!w) return;
  w.document.write(`<!doctype html><html><head><title>${escapeHtml(title)}</title>
    <style>
      body{font-family:Arial,sans-serif;font-size:11px;margin:24px;color:#111}
      h1{font-size:18px;margin:0 0 4px} .muted{color:#555;margin-bottom:12px}
      table{width:100%;border-collapse:collapse}
      th,td{padding:4px 6px;border-bottom:1px solid #ddd;text-align:left}
      th{border-bottom:2px solid #111} .r{text-align:right}
      tfoot td{font-weight:bold;border-top:2px solid #111}
    </style></head><body>${body}</body></html>`);
  w.document.close();
  w.focus();
  w.print();
}

function printAgeAnalysis(data: AgeAnalysisData) {
  const head = AGE_COLS.map((c) => `<th class="r">${c.label}</th>`).join('');
  const rows = data.rows
    .map(
      (r) => `<tr><td>${escapeHtml(r.account_number)}</td><td>${escapeHtml(r.name)}</td>
        ${AGE_COLS.map((c) => `<td class="r">${c.value(r.balances) ? fmt(c.value(r.balances)) : ''}</td>`).join('')}
        <td class="r">${fmt(r.balances.total)}</td>
        <td class="r">${Number(r.on_over_terms) ? fmt(r.on_over_terms) : ''}</td></tr>`
    )
    .join('');
  openPrintWindow(
    'Creditors Age Analysis',
    `<h1>Creditors Age Analysis</h1>
     <div class="muted">Sorted: ${escapeHtml(data.sort_label)} · Skip zero balances: ${data.skip_zero ? 'Yes' : 'No'} ·
       Accounts: ${data.accounts === 'over_terms' ? 'On / Over Terms' : 'All'} · Printed ${new Date().toLocaleDateString('en-ZA')}</div>
     <table><thead><tr><th>Acc No</th><th>Name</th>${head}<th class="r">Total</th><th class="r">On/Over Terms</th></tr></thead>
     <tbody>${rows}</tbody>
     <tfoot><tr><td colspan="2">Totals (${data.count})</td>
       ${AGE_COLS.map((c) => `<td class="r">${fmt(c.value(data.totals))}</td>`).join('')}
       <td class="r">${fmt(data.totals.total)}</td><td class="r">${fmt(data.totals.on_over_terms)}</td></tr></tfoot></table>`
  );
}

function printControl(data: ControlData) {
  const rows = data.lines
    .map(
      (l) => `<tr><td>${l.effect === 'increase' ? '+' : '−'} ${escapeHtml(l.label)}</td>
        <td class="r">${l.count}</td>
        <td class="r">${l.effect === 'decrease' && Number(l.amount) ? `(${fmt(l.amount)})` : fmt(l.amount)}</td></tr>`
    )
    .join('');
  openPrintWindow(
    'Creditors Control Enquiry',
    `<h1>Creditors Control Enquiry</h1>
     <div class="muted">Period ${fmtDate(data.start_date)} to ${fmtDate(data.end_date)}</div>
     <table style="max-width:520px"><thead><tr><th>Description</th><th class="r">Entries</th><th class="r">Amount</th></tr></thead>
     <tbody><tr><td><strong>Opening Balance</strong></td><td></td><td class="r"><strong>${fmt(data.opening_balance)}</strong></td></tr>${rows}</tbody>
     <tfoot><tr><td>New Control Balance</td><td></td><td class="r">${fmt(data.closing_balance)}</td></tr></tfoot></table>`
  );
}
