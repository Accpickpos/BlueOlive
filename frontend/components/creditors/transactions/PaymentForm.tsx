'use client';

import { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import type { CreditorAccount, CreditorPaymentCreateData } from '@/lib/types/creditors';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  AGE_BUCKETS,
  AgePeriodPicker,
  BalanceDetails,
  bucketBalance,
  money,
  round2,
  todayISO,
  useSupplierLedger,
  type AgePeriod,
} from './SupplierAccountStep';

interface PaymentFormProps {
  onComplete: () => void;
}

/**
 * Post Payment(s).
 * Supplier → confirm account → payment date / payment ref / additional ref →
 * choose the ageing period being paid → amount due, settlement discount
 * (amount or %), payment amount. Balance details (Current … 150 days + Total)
 * stay on screen throughout.
 *
 * Backend semantics: amount_due = what is being settled; amount_paid = cash;
 * settlement discount = amount_due - amount_paid. The supplier balance in
 * the chosen period is reduced by amount_due.
 */
export default function PaymentForm({ onComplete }: PaymentFormProps) {
  const { suppliers, loading: suppliersLoading, error: suppliersError } = useSupplierLedger();

  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [account, setAccount] = useState<CreditorAccount | null>(null); // full detail with ageing
  const [accountLoading, setAccountLoading] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const [header, setHeader] = useState({
    payment_date: todayISO(),
    payment_reference: '',
    additional_reference: '',
  });
  const [agePeriod, setAgePeriod] = useState<AgePeriod>('0');
  const [amountDue, setAmountDue] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [discountPct, setDiscountPct] = useState(0);
  const [payment, setPayment] = useState(0);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  /** Amount due / discount / payment all hang off each other. */
  const applyAmounts = (due: number, pct: number) => {
    const d = round2(Math.max(due, 0));
    const disc = round2((d * pct) / 100);
    setAmountDue(d);
    setDiscountPct(pct);
    setDiscount(disc);
    setPayment(round2(d - disc));
  };

  const loadAccount = async (s: CreditorAccount, period: AgePeriod = agePeriod) => {
    setAccountLoading(true);
    try {
      const detail = await creditorsApi.accounts.get(s.id);
      setAccount(detail);
      applyAmounts(bucketBalance(detail, period), 0);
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
    setAgePeriod('0');
    loadAccount(s, '0');
  };

  const chooseAgePeriod = (p: AgePeriod) => {
    setAgePeriod(p);
    applyAmounts(bucketBalance(account, p), discountPct);
  };

  const onDiscountAmount = (v: number) => {
    const disc = round2(v);
    setDiscount(disc);
    setDiscountPct(amountDue > 0 ? round2((disc / amountDue) * 100) : 0);
    setPayment(round2(amountDue - disc));
  };

  const onPaymentAmount = (v: number) => {
    const paid = round2(v);
    setPayment(paid);
    // Paying more than the period's balance just raises what is being settled.
    const due = Math.max(amountDue, paid);
    if (due !== amountDue) setAmountDue(due);
    const disc = round2(due - paid);
    setDiscount(disc);
    setDiscountPct(due > 0 ? round2((disc / due) * 100) : 0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!supplier) return setError('Please select a supplier');
    if (payment <= 0) return setError('Please enter a payment amount');
    if (discount < 0) return setError('Settlement discount cannot be negative');

    const payload: CreditorPaymentCreateData = {
      creditor: supplier.id,
      transaction_date: header.payment_date,
      transaction_reference: header.payment_reference,
      additional_reference: header.additional_reference,
      amount_due: round2(payment + discount),
      amount_paid: payment,
      age_period: agePeriod,
    };

    setSubmitting(true);
    try {
      const pay = await creditorsApi.payments.create(payload);
      setSuccess(
        `Payment of ${money(payment)}${discount ? ` (+ ${money(discount)} discount)` : ''} posted to ` +
          `${supplier.supplier_number} - ${supplier.name}` +
          (pay?.transaction_number ? ` (${pay.transaction_number})` : '')
      );
      setHeader(h => ({ ...h, payment_reference: '', additional_reference: '' }));
      await loadAccount(supplier, agePeriod); // refresh balance details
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
  const total = Number(account?.total_outstanding_balance) || 0;
  const supplierDiscPct = Number(account?.prompt_payment_discount_percent) || 0;

  return (
    <div className="bg-white rounded-lg shadow-lg p-6 max-w-5xl">
      <h2 className="text-2xl font-bold mb-1">Post Payment(s)</h2>
      <p className="text-gray-600 mb-6">Record supplier payments</p>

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
              Another payment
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

          {/* Header */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Payment Date *</label>
              <input
                type="date"
                value={header.payment_date}
                onChange={e => setHeader({ ...header, payment_date: e.target.value })}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Payment Reference</label>
              <input
                type="text"
                value={header.payment_reference}
                onChange={e => setHeader({ ...header, payment_reference: e.target.value })}
                maxLength={20}
                placeholder="Cheque / EFT reference"
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Additional Reference</label>
              <input
                type="text"
                value={header.additional_reference}
                onChange={e => setHeader({ ...header, additional_reference: e.target.value })}
                maxLength={200}
                placeholder="Optional"
                className={inputCls}
              />
            </div>
          </div>

          {/* Payment ageing */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Payment Ageing - which period is being paid?</label>
            <AgePeriodPicker account={account} value={agePeriod} onChange={chooseAgePeriod} />
          </div>

          {/* Amounts */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Amount Due</label>
                <input
                  type="number"
                  step="0.01"
                  value={amountDue || ''}
                  onChange={e => applyAmounts(parseFloat(e.target.value) || 0, discountPct)}
                  className={inputCls}
                />
                <p className="text-xs text-gray-500 mt-1">
                  Balance in {AGE_BUCKETS.find(b => b.period === agePeriod)?.label}: {money(bucketBalance(account, agePeriod))}
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Payment Amount *</label>
                <input
                  type="number"
                  step="0.01"
                  value={payment || ''}
                  onChange={e => onPaymentAmount(parseFloat(e.target.value) || 0)}
                  required
                  className={`${inputCls} text-lg font-semibold`}
                />
              </div>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Settle Disc.</label>
                  <input
                    type="number"
                    step="0.01"
                    value={discount || ''}
                    onChange={e => onDiscountAmount(parseFloat(e.target.value) || 0)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Settle Disc. %</label>
                  <input
                    type="number"
                    step="0.01"
                    value={discountPct || ''}
                    onChange={e => applyAmounts(amountDue, parseFloat(e.target.value) || 0)}
                    className={inputCls}
                  />
                </div>
              </div>
              {supplierDiscPct > 0 && (
                <button
                  type="button"
                  onClick={() => applyAmounts(amountDue, supplierDiscPct)}
                  className="text-sm text-blue-600 hover:text-blue-800"
                >
                  Apply supplier&apos;s settlement discount ({supplierDiscPct}%)
                </button>
              )}
              <div className="text-sm space-y-1 bg-gray-50 rounded-lg p-3">
                <div className="flex justify-between"><span>Payment</span><span>{money(payment)}</span></div>
                <div className="flex justify-between"><span>Settlement discount</span><span>{money(discount)}</span></div>
                <div className="flex justify-between font-bold border-t pt-1">
                  <span>Settled off account</span><span>{money(payment + discount)}</span>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>Balance after payment</span><span>{money(total - payment - discount)}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex gap-4 pt-6 border-t">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 bg-purple-600 hover:bg-purple-700 disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg transition-colors"
            >
              {submitting ? 'Processing...' : 'Post Payment'}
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
