'use client';

import { useState } from 'react';
import { AlertCircle, ArrowDownCircle, ArrowUpCircle } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import type { CreditorAccount, CreditorJournalCreateData } from '@/lib/types/creditors';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  AgePeriodPicker,
  BalanceDetails,
  bucketBalance,
  money,
  round2,
  todayISO,
  useSupplierLedger,
  type AgePeriod,
} from './SupplierAccountStep';

type JournalType = 'DJ' | 'CJ';

interface JournalFormProps {
  onComplete: () => void;
}

const TYPE_INFO: Record<JournalType, { label: string; effect: string; examples: string }> = {
  DJ: {
    label: 'Debit Journal',
    effect: 'Increases the amount you owe this supplier.',
    examples: 'e.g. invoice under-captured, reversing a payment or credit note posted in error.',
  },
  CJ: {
    label: 'Credit Journal',
    effect: 'Reduces the amount you owe this supplier.',
    examples: 'e.g. invoice over-captured, rebate / discount received, writing off a small balance.',
  },
};

/**
 * Journal Entries (Debit / Credit).
 * Debit or credit → supplier → confirm account → journal date, journal no,
 * amount, ageing period, creditor note. The full value is pinned to ONE
 * ageing period (manual's single-ageing-period rule).
 */
export default function JournalForm({ onComplete }: JournalFormProps) {
  const { suppliers, loading: suppliersLoading, error: suppliersError } = useSupplierLedger();

  const [journalType, setJournalType] = useState<JournalType>('DJ');
  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [account, setAccount] = useState<CreditorAccount | null>(null);
  const [accountLoading, setAccountLoading] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const [form, setForm] = useState({
    journal_date: todayISO(),
    journal_number: '',
    amount: 0,
    note: '',
  });
  const [agePeriod, setAgePeriod] = useState<AgePeriod>('0');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadAccount = async (s: CreditorAccount) => {
    setAccountLoading(true);
    try {
      setAccount(await creditorsApi.accounts.get(s.id));
    } catch (err) {
      console.error('Failed to load account balances:', err);
      setAccount(s);
    } finally {
      setAccountLoading(false);
    }
  };

  const confirmSupplier = (s: CreditorAccount) => {
    setSupplier(s);
    setConfirmed(true);
    loadAccount(s);
  };

  const signed = journalType === 'DJ' ? form.amount : -form.amount;
  const total = Number(account?.total_outstanding_balance) || 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!supplier) return setError('Please select a supplier');
    if (!form.amount || form.amount <= 0) return setError('Please enter a journal amount');
    if (!form.note.trim()) return setError('Please enter a creditor note explaining the journal');

    const payload: CreditorJournalCreateData = {
      creditor: supplier.id,
      journal_type: journalType,
      transaction_date: form.journal_date,
      transaction_reference: form.journal_number,
      additional_reference: form.note.trim(),
      journal_amount: round2(form.amount),
      age_period: agePeriod,
    };

    setSubmitting(true);
    try {
      const jnl = await creditorsApi.journals.create(payload);
      setSuccess(
        `${TYPE_INFO[journalType].label} of ${money(form.amount)} posted to ${supplier.supplier_number} - ${supplier.name}` +
          (jnl?.transaction_number ? ` (${jnl.transaction_number})` : '')
      );
      setForm(f => ({ ...f, journal_number: '', amount: 0, note: '' }));
      await loadAccount(supplier);
    } catch (err) {
      const e2 = err as MaybeAxiosError;
      const data = e2?.response?.data;
      setError(data ? (typeof data === 'string' ? data : JSON.stringify(data)) : e2?.message || 'An error occurred');
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';
  const shownError = error || suppliersError;
  const info = TYPE_INFO[journalType];

  return (
    <div className="bg-white rounded-lg shadow-lg p-6 max-w-5xl">
      <h2 className="text-2xl font-bold mb-1">Journal Entries</h2>
      <p className="text-gray-600 mb-6">Debit / Credit journal adjustments to a supplier account</p>

      {shownError && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <p className="text-red-800 break-all">{shownError}</p>
        </div>
      )}
      {success && (
        <div className="mb-4 p-4 bg-green-50 border border-green-200 rounded flex flex-wrap items-center justify-between gap-3">
          <p className="text-green-800">{success}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => setSuccess('')} className="px-3 py-1 text-sm bg-green-600 text-white rounded hover:bg-green-700">
              Another journal
            </button>
            <button
              type="button"
              onClick={() => {
                setSuccess('');
                setSupplier(null);
                setAccount(null);
                setConfirmed(false);
              }}
              className="px-3 py-1 text-sm border border-green-600 text-green-700 rounded hover:bg-green-100"
            >
              Change supplier
            </button>
            <button type="button" onClick={onComplete} className="px-3 py-1 text-sm border border-gray-300 text-gray-700 rounded hover:bg-gray-50">
              Done
            </button>
          </div>
        </div>
      )}

      {/* Debit or credit */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-gray-700 mb-2">Journal Type</label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(['DJ', 'CJ'] as const).map(t => (
            <button
              key={t}
              type="button"
              onClick={() => setJournalType(t)}
              className={`text-left p-4 rounded-lg border-2 transition-colors ${
                journalType === t
                  ? t === 'DJ'
                    ? 'border-red-500 bg-red-50'
                    : 'border-green-500 bg-green-50'
                  : 'border-gray-200 hover:bg-gray-50'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {t === 'DJ' ? (
                  <ArrowUpCircle className="w-5 h-5 text-red-600" />
                ) : (
                  <ArrowDownCircle className="w-5 h-5 text-green-600" />
                )}
                {TYPE_INFO[t].label}
              </div>
              <p className="text-sm text-gray-700 mt-1">{TYPE_INFO[t].effect}</p>
              <p className="text-xs text-gray-500 mt-1">{TYPE_INFO[t].examples}</p>
            </button>
          ))}
        </div>
      </div>

      {!confirmed || !supplier ? (
        <SupplierAccountStep
          key={supplier?.id ?? 'none'}
          suppliers={suppliers}
          loading={suppliersLoading}
          initialSupplierId={supplier?.id}
          onConfirm={confirmSupplier}
          onCancel={onComplete}
        />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="flex items-center justify-between p-3 bg-blue-50 border border-blue-200 rounded-lg">
            <p className="font-semibold">
              <span className="font-mono">{supplier.supplier_number}</span> - {supplier.name}
            </p>
            <button type="button" onClick={() => setConfirmed(false)} className="text-sm text-blue-600 hover:text-blue-800">
              Change
            </button>
          </div>

          <BalanceDetails account={account} loading={accountLoading} highlight={agePeriod} />

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Journal Date *</label>
              <input
                type="date"
                value={form.journal_date}
                onChange={e => setForm({ ...form, journal_date: e.target.value })}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Journal No.</label>
              <input
                type="text"
                value={form.journal_number}
                onChange={e => setForm({ ...form, journal_number: e.target.value })}
                maxLength={20}
                placeholder="Your journal / document number"
                className={inputCls}
              />
              <p className="text-xs text-gray-500 mt-1">The system also assigns its own number on save.</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Amount *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.amount || ''}
                onChange={e => setForm({ ...form, amount: parseFloat(e.target.value) || 0 })}
                required
                className={`${inputCls} text-lg font-semibold`}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Ageing Period - the full journal value goes into one period
            </label>
            <AgePeriodPicker account={account} value={agePeriod} onChange={setAgePeriod} />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Creditor Note *</label>
            <textarea
              value={form.note}
              onChange={e => setForm({ ...form, note: e.target.value })}
              maxLength={200}
              rows={2}
              placeholder={`Why is this journal being passed? ${info.examples.replace(/^e\.g\. /, 'E.g. ')}`}
              className={inputCls}
            />
            <p className="text-xs text-gray-500 mt-1">
              The reason for the adjustment. It is kept with the journal on the supplier&apos;s account history for
              audit purposes. ({form.note.length}/200)
            </p>
          </div>

          <div className="text-sm bg-gray-50 rounded-lg p-3 space-y-1 max-w-md ml-auto">
            <div className="flex justify-between">
              <span>{info.label}</span>
              <span className={journalType === 'DJ' ? 'text-red-600' : 'text-green-700'}>
                {journalType === 'DJ' ? '+' : '-'} {money(form.amount)}
              </span>
            </div>
            <div className="flex justify-between text-gray-600">
              <span>Period balance after</span>
              <span>{money(bucketBalance(account, agePeriod) + signed)}</span>
            </div>
            <div className="flex justify-between font-bold border-t pt-1">
              <span>Total balance after</span>
              <span>{money(total + signed)}</span>
            </div>
          </div>

          <div className="flex gap-4 pt-6 border-t">
            <button
              type="submit"
              disabled={submitting}
              className={`flex-1 ${journalType === 'DJ' ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'} disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg transition-colors`}
            >
              {submitting ? 'Processing...' : `Post ${info.label}`}
            </button>
            <button
              type="button"
              onClick={onComplete}
              className="flex-1 bg-gray-300 hover:bg-gray-400 text-gray-900 font-bold py-2 px-4 rounded-lg transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
