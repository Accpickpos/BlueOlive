'use client';

import { useMemo, useState } from 'react';
import { Eye, Loader2, Mail, Printer } from 'lucide-react';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { fmtMoney } from '@/lib/reportExport';
import { SalesmanSelect, useSalesmen } from './SalesmanSelect';

type Output = 'email' | 'print';
type Layout = 'pdf' | 'standard';

interface RunAccount {
  dno: number;
  name: string;
  email: string;
  salesman: string;
  amount_due: string | number;
}

interface PreviewData {
  start_date: string;
  end_date: string;
  count: number;
  accounts: RunAccount[];
}

interface EmailResult {
  sent: { dno: number; name: string; email: string }[];
  skipped: { dno: number; name: string; reason: string }[];
  failed: { dno: number; name: string; reason: string }[];
}

const RUN_URL = `${ENDPOINTS.DEBTORS.ACCOUNTS}statements/run/`;

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The current month and the 11 before it, as { value: 'YYYY-MM', label }. */
const monthOptions = () => {
  const now = new Date();
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });
    return { value, label: i === 0 ? `${label} (current)` : label };
  });
};

/** Last day of a 'YYYY-MM' month, or today for the current month. */
const periodEnd = (period: string) => {
  const [y, m] = period.split('-').map(Number);
  const now = new Date();
  if (y === now.getFullYear() && m === now.getMonth() + 1) return toIso(now);
  return toIso(new Date(y, m, 0));
};

const errorMessage = apiErrorText;

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm disabled:bg-gray-100';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';

function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2 lg:col-span-3' : ''}>
      <label className={labelCls}>{label}</label>
      {children}
    </div>
  );
}

function YesNo({ value, onChange, disabled }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <select
      className={inputCls}
      value={value ? 'yes' : 'no'}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === 'yes')}
    >
      <option value="yes">Yes</option>
      <option value="no">No</option>
    </select>
  );
}

function Choice<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: [T, string][];
}) {
  return (
    <div className="flex flex-wrap gap-4 py-2">
      {options.map(([v, label]) => (
        <label key={v} className="flex items-center gap-2 text-sm">
          <input type="radio" checked={value === v} onChange={() => onChange(v)} />
          {label}
        </label>
      ))}
    </div>
  );
}

/** Open an HTML document in a hidden frame and print it. */
function printHtml(html: string) {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) throw new Error('Print frame unavailable');
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => iframe.remove(), 1000);
  }, 250);
}

export default function CurrentStatementRun() {
  const [months] = useState(monthOptions);
  const salesmen = useSalesmen();

  const [output, setOutput] = useState<Output>('print');
  const [layout, setLayout] = useState<Layout>('pdf');
  const [period, setPeriod] = useState(months[0].value);
  const [statementDate, setStatementDate] = useState(() => periodEnd(months[0].value));
  const [remittance, setRemittance] = useState(true);
  const [footer, setFooter] = useState('');
  const [accounts, setAccounts] = useState<'all' | 'exclude_zero' | 'exclude_zero_negative'>('exclude_zero');
  const [sort, setSort] = useState<'alpha' | 'numeric'>('alpha');
  const [specificSalesman, setSpecificSalesman] = useState(false);
  const [salesman, setSalesman] = useState('');
  const [outputFormat, setOutputFormat] = useState<'open_item' | 'bbf'>('bbf');
  const [dnoFrom, setDnoFrom] = useState('');
  const [dnoTo, setDnoTo] = useState('');
  const [startAt, setStartAt] = useState('');
  const [bypassEmail, setBypassEmail] = useState(false);
  const [includeCodZero, setIncludeCodZero] = useState(false);
  const [address, setAddress] = useState<'postal' | 'delivery'>('postal');

  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<'load' | 'print' | 'email' | null>(null);
  const [error, setError] = useState('');
  const [emailResult, setEmailResult] = useState<EmailResult | null>(null);

  const isEmail = output === 'email';
  const isStandard = !isEmail && layout === 'standard';
  const isPdf = !isEmail && layout === 'pdf';
  const needsSalesman = specificSalesman && !salesman;

  // Only send the options that apply to the chosen output.
  const options = useMemo(() => {
    const o: Record<string, unknown> = {
      period,
      statement_date: statementDate,
      layout: isEmail ? 'pdf' : layout,
      output_format: outputFormat,
      accounts: !isEmail && accounts === 'exclude_zero_negative' ? 'exclude_zero' : accounts,
      sort,
      footer,
    };
    if (specificSalesman && salesman.startsWith('u:')) o.salesman_user = salesman.slice(2);
    if (specificSalesman && salesman.startsWith('a:')) o.salesman = salesman.slice(2);
    if (isEmail) {
      o.only_with_email = true;
      o.remittance = remittance;
    }
    if (isPdf) {
      o.remittance = remittance;
      o.dno_from = dnoFrom || null;
      o.dno_to = dnoTo || null;
      o.bypass_email = bypassEmail;
    }
    if (isStandard) {
      o.address = address;
      o.start_at = startAt || null;
      o.include_cod_zero = includeCodZero;
      o.bypass_email = bypassEmail;
    }
    return o;
  }, [
    period, statementDate, layout, outputFormat, accounts, sort, footer, specificSalesman, salesman,
    isEmail, isPdf, isStandard, remittance, dnoFrom, dnoTo, bypassEmail, address, startAt, includeCodZero,
  ]);
  const optionsKey = JSON.stringify({ output, ...options });
  const stale = !!preview && loadedKey !== optionsKey;

  const loadAccounts = async () => {
    if (needsSalesman) return setError('Select a salesman.');
    setBusy('load');
    setError('');
    setEmailResult(null);
    try {
      const { data } = await api.post<PreviewData>(RUN_URL, { ...options, mode: 'preview' });
      setPreview(data);
      setLoadedKey(optionsKey);
      setSelected(new Set(data.accounts.map((a) => a.dno)));
      setFilter('');
    } catch (err) {
      setError(errorMessage(err, 'Failed to load accounts'));
    } finally {
      setBusy(null);
    }
  };

  // The selection was made from the previewed list, which already applied
  // "start at"; send the chosen accounts instead of re-applying it.
  const runBody = (mode: 'print' | 'email') => ({
    ...options,
    start_at: null,
    mode,
    dnos: Array.from(selected),
  });

  const printSelected = async () => {
    setBusy('print');
    setError('');
    try {
      const { data: html } = await api.post<string>(RUN_URL, runBody('print'), { responseType: 'text' });
      printHtml(html);
    } catch (err) {
      setError(errorMessage(err, 'Failed to prepare statements for printing'));
    } finally {
      setBusy(null);
    }
  };

  const emailSelected = async () => {
    const n = selected.size;
    if (!window.confirm(`Email ${n} statement${n === 1 ? '' : 's'} to the address on each account?`)) return;
    setBusy('email');
    setError('');
    setEmailResult(null);
    try {
      const { data } = await api.post<EmailResult>(RUN_URL, runBody('email'));
      setEmailResult(data);
    } catch (err) {
      setError(errorMessage(err, 'Failed to email statements'));
    } finally {
      setBusy(null);
    }
  };

  const visible = (preview?.accounts ?? []).filter((a) => {
    const q = filter.trim().toLowerCase();
    return !q || String(a.dno).includes(q) || a.name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q);
  });
  const toggle = (dno: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(dno)) next.delete(dno);
      else next.add(dno);
      return next;
    });
  const setVisible = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const a of visible) {
        if (on) next.add(a.dno);
        else next.delete(a.dno);
      }
      return next;
    });

  const accountChoices: [typeof accounts, string][] = isEmail
    ? [
        ['all', 'All accounts'],
        ['exclude_zero', 'Exclude zero balances'],
        ['exclude_zero_negative', 'Exclude zero and negative balances'],
      ]
    : [
        ['all', 'All accounts'],
        ['exclude_zero', 'Exclude zero balances'],
      ];

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg shadow p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Output">
            <Choice<Output>
              value={output}
              onChange={setOutput}
              options={[
                ['print', 'Print'],
                ['email', 'Email to debtors'],
              ]}
            />
          </Field>
          {!isEmail && (
            <Field label="Print type">
              <Choice<Layout>
                value={layout}
                onChange={setLayout}
                options={[
                  ['pdf', 'PDF statements'],
                  ['standard', 'Standard statements (blank paper)'],
                ]}
              />
            </Field>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 border-t pt-4">
          <Field label="Statement month">
            <select
              className={inputCls}
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                setStatementDate(periodEnd(e.target.value));
              }}
            >
              {months.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date on statements">
            <input type="date" className={inputCls} value={statementDate} onChange={(e) => setStatementDate(e.target.value)} />
          </Field>
          {isStandard && (
            <Field label="Statement address">
              <select className={inputCls} value={address} onChange={(e) => setAddress(e.target.value as typeof address)}>
                <option value="postal">Postal address</option>
                <option value="delivery">Delivery address</option>
              </select>
            </Field>
          )}
          {!isStandard && (
            <Field label="Remittance box">
              <YesNo value={remittance} onChange={setRemittance} />
            </Field>
          )}
          <Field label={isStandard ? 'Accounts to print' : 'Which accounts'}>
            <select className={inputCls} value={accounts} onChange={(e) => setAccounts(e.target.value as typeof accounts)}>
              {accountChoices.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={isStandard ? 'Sequence' : 'Order'}>
            <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="alpha">Alphabetic</option>
              <option value="numeric">Numeric</option>
            </select>
          </Field>
          <Field label="Output o/item">
            <select
              className={inputCls}
              value={outputFormat}
              onChange={(e) => setOutputFormat(e.target.value as typeof outputFormat)}
            >
              <option value="open_item">Open item details</option>
              <option value="bbf">Balance b/fwd</option>
            </select>
          </Field>
          <Field label="Specific salesman">
            <YesNo
              value={specificSalesman}
              onChange={(v) => {
                setSpecificSalesman(v);
                if (!v) setSalesman('');
              }}
            />
          </Field>
          {specificSalesman && (
            <Field label="Salesman">
              <SalesmanSelect
                className={`${inputCls} ${needsSalesman ? 'border-amber-400' : ''}`}
                value={salesman}
                onChange={setSalesman}
                salesmen={salesmen}
                placeholder
              />
            </Field>
          )}
          {isPdf && (
            <>
              <Field label="Account number from">
                <input className={inputCls} inputMode="numeric" value={dnoFrom} onChange={(e) => setDnoFrom(e.target.value.replace(/\D/g, ''))} placeholder="First account" />
              </Field>
              <Field label="Account number to">
                <input className={inputCls} inputMode="numeric" value={dnoTo} onChange={(e) => setDnoTo(e.target.value.replace(/\D/g, ''))} placeholder="Last account" />
              </Field>
            </>
          )}
          {isStandard && (
            <>
              <Field label="Start statements at account">
                <input className={inputCls} inputMode="numeric" value={startAt} onChange={(e) => setStartAt(e.target.value.replace(/\D/g, ''))} placeholder="Account number (optional)" />
              </Field>
              <Field label="Print COD accounts with zero balance">
                <YesNo value={includeCodZero} onChange={setIncludeCodZero} disabled={accounts === 'all'} />
              </Field>
            </>
          )}
          {!isEmail && (
            <Field label={isStandard ? 'Bypass debtors with email address' : 'Ignore accounts with email addresses'}>
              <YesNo value={bypassEmail} onChange={setBypassEmail} />
            </Field>
          )}
          <Field label={isStandard ? 'Statement message' : 'Statement footer message'} wide>
            <textarea
              className={inputCls}
              rows={2}
              value={footer}
              onChange={(e) => setFooter(e.target.value)}
              placeholder="Printed at the bottom of every statement (optional)"
            />
          </Field>
        </div>

        <div className="flex flex-wrap gap-3 pt-4 border-t">
          <button
            onClick={loadAccounts}
            disabled={!!busy || needsSalesman}
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white px-4 py-2 rounded font-medium"
          >
            {busy === 'load' ? <Loader2 size={18} className="animate-spin" /> : <Eye size={18} />}
            Load accounts
          </button>
          {isEmail && (
            <p className="text-xs text-gray-500 self-center">Only accounts with an email address on file are listed.</p>
          )}
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-800">{error}</div>}

      {emailResult && (
        <div className="bg-white rounded-lg shadow p-4 space-y-2 text-sm">
          <p className="text-green-700 font-medium">
            {emailResult.sent.length} statement{emailResult.sent.length === 1 ? '' : 's'} emailed.
          </p>
          {[...emailResult.skipped, ...emailResult.failed].length > 0 && (
            <ul className="text-red-700 list-disc pl-5">
              {[...emailResult.skipped, ...emailResult.failed].map((r) => (
                <li key={r.dno}>
                  {r.dno} {r.name}: {r.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {preview && (
        <div className="bg-white rounded-lg shadow p-6 space-y-3">
          {stale && (
            <div className="bg-amber-50 border border-amber-200 rounded p-3 text-sm text-amber-800">
              Options have changed. Load accounts again before printing or emailing.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-gray-600">
              Period {preview.start_date} to {preview.end_date} · {selected.size} of {preview.count} account(s) selected
            </p>
            <input
              className="px-3 py-1.5 border border-gray-300 rounded-md text-sm"
              placeholder="Find account…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button className="text-sm text-blue-700 hover:underline" onClick={() => setVisible(true)}>
              Select all
            </button>
            <button className="text-sm text-blue-700 hover:underline" onClick={() => setVisible(false)}>
              Select none
            </button>
            <div className="ml-auto">
              {isEmail ? (
                <button
                  onClick={emailSelected}
                  disabled={!!busy || stale || selected.size === 0}
                  className="flex items-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white px-4 py-2 rounded font-medium"
                >
                  {busy === 'email' ? <Loader2 size={18} className="animate-spin" /> : <Mail size={18} />}
                  Email {selected.size} statement{selected.size === 1 ? '' : 's'}
                </button>
              ) : (
                <button
                  onClick={printSelected}
                  disabled={!!busy || stale || selected.size === 0}
                  className="flex items-center gap-2 bg-gray-700 hover:bg-gray-800 disabled:bg-gray-400 text-white px-4 py-2 rounded font-medium"
                >
                  {busy === 'print' ? <Loader2 size={18} className="animate-spin" /> : <Printer size={18} />}
                  {layout === 'pdf' ? 'Print / Save PDF' : 'Print'} {selected.size} statement{selected.size === 1 ? '' : 's'}
                </button>
              )}
            </div>
          </div>
          <div className="overflow-x-auto max-h-112 overflow-y-auto border rounded">
            <table className="w-full text-sm">
              <thead className="bg-gray-100 sticky top-0">
                <tr>
                  <th className="px-3 py-2 w-8" />
                  <th className="px-3 py-2 text-left">Account</th>
                  <th className="px-3 py-2 text-left">Name</th>
                  <th className="px-3 py-2 text-left">Email</th>
                  <th className="px-3 py-2 text-left">Salesman</th>
                  <th className="px-3 py-2 text-right">Amount due</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((a) => (
                  <tr key={a.dno} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => toggle(a.dno)}>
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={selected.has(a.dno)} onChange={() => toggle(a.dno)} onClick={(e) => e.stopPropagation()} />
                    </td>
                    <td className="px-3 py-2">{a.dno}</td>
                    <td className="px-3 py-2">{a.name}</td>
                    <td className="px-3 py-2">{a.email}</td>
                    <td className="px-3 py-2">{a.salesman}</td>
                    <td className={`px-3 py-2 text-right ${Number(a.amount_due) < 0 ? 'text-red-600' : ''}`}>{fmtMoney(a.amount_due)}</td>
                  </tr>
                ))}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                      No accounts match these options
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
