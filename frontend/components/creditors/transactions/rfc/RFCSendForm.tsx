'use client';

import { useMemo, useState } from 'react';
import { AlertCircle, Trash2 } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import type { CreditorAccount, RFCCreateData } from '@/lib/types/creditors';
import type { StockItem } from '@/lib/types/stockControl';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  round2,
  todayISO,
  toExclusiveCost,
  useSupplierLedger,
  useTaxCodes,
} from '../SupplierAccountStep';
import { NumberCell, TaxSelect, Totals } from '../StockTxnFields';
import StockItemSearch from '../StockItemSearch';
import { SuccessBar, SupplierBar, errorText } from './rfcShared';

interface SendLine {
  id: string;
  stock_code: string;
  description: string;
  on_hand: number;
  quantity: number;
  incl_cost: number;
  tax_code: number | '';
  comment: string;
  purchase_date: string;
  reference: string;
}

/**
 * RFC - Send stock to supplier. Supplier → confirm account → return date →
 * items (qty, tax code, incl unit cost, comment, purchase date & ref).
 * Saving moves the stock out of normal stock into the RFC bucket.
 */
export default function RFCSendForm({ onDone }: { onDone: () => void }) {
  const { suppliers, loading, error: suppliersError } = useSupplierLedger();
  const { taxCodes, defaultTaxCode, rateOf } = useTaxCodes();

  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [returnDate, setReturnDate] = useState(todayISO());
  const [lines, setLines] = useState<SendLine[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const effTax = (l: SendLine) => (l.tax_code === '' ? defaultTaxCode : l.tax_code);

  const addItem = (item: StockItem) => {
    const itemTax = Number(item.tax_code);
    const tax: number | '' = Number.isFinite(itemTax) && itemTax > 0 ? itemTax : '';
    const rate = rateOf(tax === '' ? defaultTaxCode : tax);
    setLines(ls => [
      ...ls,
      {
        id: `${Date.now()}-${Math.random()}`,
        stock_code: item.stock_code,
        description: item.description,
        on_hand: Number(item.quantity_on_hand) || 0,
        quantity: 1,
        incl_cost: round2((Number(item.cost_price) || 0) * (1 + rate / 100)),
        tax_code: tax,
        comment: '',
        purchase_date: '',
        reference: '',
      },
    ]);
  };

  const update = (id: string, patch: Partial<SendLine>) =>
    setLines(ls => ls.map(l => (l.id === id ? { ...l, ...patch } : l)));

  const totals = useMemo(() => {
    let excl = 0;
    let incl = 0;
    for (const l of lines) {
      const r = rateOf(l.tax_code === '' ? defaultTaxCode : l.tax_code);
      const gross = l.quantity * l.incl_cost;
      incl += gross;
      excl += r ? gross / (1 + r / 100) : gross;
    }
    return { excl, vat: incl - excl, incl };
  }, [lines, rateOf, defaultTaxCode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!supplier) return setError('Please select a supplier');
    if (lines.length === 0) return setError('Please add at least one stock item');
    if (lines.some(l => l.quantity <= 0)) return setError('Please enter a quantity for every line');
    if (lines.some(l => effTax(l) === '')) return setError('Please select a tax code for every line');

    const payload: RFCCreateData = {
      creditor: supplier.id,
      return_date: returnDate,
      date_sent: returnDate,
      status: 'PE',
      line_items: lines.map(l => ({
        stock_item: l.stock_code,
        quantity_returned: l.quantity,
        // Server derives unit cost = line_value / qty (VAT-exclusive).
        line_value: round2(l.quantity * toExclusiveCost(l.incl_cost, true, rateOf(effTax(l)))),
        tax_code: Number(effTax(l)),
        reason: l.comment,
        original_transaction_date: l.purchase_date || undefined,
        supplier_reference_number: l.reference,
      })),
    };

    setSubmitting(true);
    try {
      const rfc = await creditorsApi.rfc.create(payload);
      setSuccess(`RFC ${rfc.rfc_number} sent to ${supplier.supplier_number} - ${supplier.name}. Stock moved to RFC.`);
      setLines([]);
    } catch (err) {
      setError(errorText(err as MaybeAxiosError));
    } finally {
      setSubmitting(false);
    }
  };

  const shownError = error || suppliersError;

  return (
    <div className="space-y-6">
      {shownError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <p className="text-red-800 break-all">{shownError}</p>
        </div>
      )}
      {success && (
        <SuccessBar
          message={success}
          againLabel="Another RFC"
          onAgain={() => setSuccess('')}
          onChangeSupplier={() => {
            setSuccess('');
            setSupplier(null);
            setConfirmed(false);
          }}
          onDone={onDone}
        />
      )}

      {!confirmed || !supplier ? (
        <SupplierAccountStep
          key={supplier?.id ?? 'none'}
          suppliers={suppliers}
          loading={loading}
          initialSupplierId={supplier?.id}
          onConfirm={s => {
            if (s.id !== supplier?.id) setLines([]);
            setSupplier(s);
            setConfirmed(true);
          }}
          onCancel={onDone}
        />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <SupplierBar supplier={supplier} onChange={() => setConfirmed(false)} />

          <div className="max-w-xs">
            <label className="block text-sm font-medium text-gray-700 mb-1">Return Date *</label>
            <input
              type="date"
              value={returnDate}
              onChange={e => setReturnDate(e.target.value)}
              required
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <StockItemSearch key={supplier.id} supplierId={supplier.id} title="Insert Stock Item" onSelect={addItem} />

          {lines.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 text-left text-gray-700">
                    <th className="px-2 py-2 font-medium">Stock Item</th>
                    <th className="px-2 py-2 font-medium w-20">Qty</th>
                    <th className="px-2 py-2 font-medium w-40">Tax Code</th>
                    <th className="px-2 py-2 font-medium w-28">Incl Unit Cost</th>
                    <th className="px-2 py-2 font-medium">Comment</th>
                    <th className="px-2 py-2 font-medium w-36">Purchase Date</th>
                    <th className="px-2 py-2 font-medium w-28">Ref</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map(l => (
                    <tr key={l.id} className="border-b align-top">
                      <td className="px-2 py-2">
                        <span className="font-mono">{l.stock_code}</span>
                        <span className="block text-xs text-gray-600">{l.description}</span>
                        <span className="block text-xs text-gray-400">On hand: {l.on_hand}</span>
                      </td>
                      <td className="px-2 py-2">
                        <NumberCell value={l.quantity} onChange={v => update(l.id, { quantity: v })} />
                        {l.quantity > l.on_hand && <span className="block text-xs text-amber-600 mt-1">More than on hand</span>}
                      </td>
                      <td className="px-2 py-2">
                        <TaxSelect taxCodes={taxCodes} value={effTax(l)} onChange={v => update(l.id, { tax_code: v })} />
                      </td>
                      <td className="px-2 py-2">
                        <NumberCell value={l.incl_cost} onChange={v => update(l.id, { incl_cost: v })} />
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="text"
                          value={l.comment}
                          maxLength={30}
                          onChange={e => update(l.id, { comment: e.target.value })}
                          placeholder="e.g. Damaged"
                          className="w-full px-2 py-1 border border-gray-300 rounded"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="date"
                          value={l.purchase_date}
                          onChange={e => update(l.id, { purchase_date: e.target.value })}
                          className="w-full px-2 py-1 border border-gray-300 rounded"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="text"
                          value={l.reference}
                          maxLength={10}
                          onChange={e => update(l.id, { reference: e.target.value })}
                          placeholder="Invoice no."
                          className="w-full px-2 py-1 border border-gray-300 rounded"
                        />
                      </td>
                      <td className="px-2 py-2 text-center">
                        <button type="button" onClick={() => setLines(ls => ls.filter(x => x.id !== l.id))} className="text-red-600 hover:text-red-800">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
            <div />
            <Totals rows={[['Total Excl VAT', totals.excl], ['VAT', totals.vat]]} total={['RFC Value (Incl)', totals.incl]} />
          </div>

          <div className="flex gap-4 pt-4 border-t">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 bg-pink-600 hover:bg-pink-700 disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg"
            >
              {submitting ? 'Processing...' : 'Send Stock to Supplier'}
            </button>
            <button type="button" onClick={onDone} className="flex-1 bg-gray-300 hover:bg-gray-400 text-gray-900 font-bold py-2 px-4 rounded-lg">
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
