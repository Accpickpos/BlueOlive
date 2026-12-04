'use client';

import { useMemo, useState } from 'react';
import { AlertCircle, Trash2 } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import type { CreditorAccount, CreditorCreditNoteCreateData } from '@/lib/types/creditors';
import type { StockItem } from '@/lib/types/stockControl';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  todayISO,
  toExclusiveCost,
  useSupplierLedger,
  useTaxCodes,
} from './SupplierAccountStep';
import { InclExclToggle, NumberCell, TaxSelect, Totals } from './StockTxnFields';
import StockItemSearch from './StockItemSearch';

interface ReturnLine {
  id: string;
  stock_code: string;
  description: string;
  supplier_code: string;
  on_hand: number;
  quantity: number;
  unit_cost: number;
  tax_code: number | ''; // '' = use default tax code
}

interface ReturnsStockFormProps {
  onComplete: () => void;
}

/**
 * Returns - Stock Items (Goods Returned Note / supplier credit note).
 * Supplier → confirm account → document header → select items.
 * Saved as a CreditorCreditNote; each line moves stock back out to the supplier.
 */
export default function ReturnsStockForm({ onComplete }: ReturnsStockFormProps) {
  const { suppliers, loading: suppliersLoading, error: suppliersError } = useSupplierLedger();
  const { taxCodes, defaultTaxCode, rateOf } = useTaxCodes();

  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const [header, setHeader] = useState({
    document_date: todayISO(),
    inclusive_exclusive: 'EXC' as 'INC' | 'EXC',
    document_number: '',
    additional_reference: '',
  });
  const [lines, setLines] = useState<ReturnLine[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const inclusive = header.inclusive_exclusive === 'INC';
  const effTax = (l: ReturnLine) => (l.tax_code === '' ? defaultTaxCode : l.tax_code);

  const addItem = (item: StockItem) => {
    const itemTax = Number(item.tax_code);
    setLines(ls => [
      ...ls,
      {
        id: `${Date.now()}-${Math.random()}`,
        stock_code: item.stock_code,
        description: item.description,
        supplier_code: item.supplier_code || '',
        on_hand: Number(item.quantity_on_hand) || 0,
        quantity: 1,
        unit_cost: Number(item.cost_price) || 0,
        tax_code: Number.isFinite(itemTax) && itemTax > 0 ? itemTax : '',
      },
    ]);
  };

  const updateLine = (id: string, patch: Partial<ReturnLine>) =>
    setLines(ls => ls.map(l => (l.id === id ? { ...l, ...patch } : l)));
  const removeLine = (id: string) => setLines(ls => ls.filter(l => l.id !== id));

  // ── Totals ───────────────────────────────────────────────────────────────
  const totals = useMemo(() => {
    let excl = 0;
    let vat = 0;
    for (const l of lines) {
      const gross = (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0);
      const r = rateOf(l.tax_code === '' ? defaultTaxCode : l.tax_code) / 100;
      const net = inclusive && r ? gross / (1 + r) : gross;
      excl += net;
      vat += net * r;
    }
    return { excl, vat, total: excl + vat };
  }, [lines, rateOf, defaultTaxCode, inclusive]);

  // ── Submit ───────────────────────────────────────────────────────────────
  const confirmSupplier = (s: CreditorAccount) => {
    const changed = s.id !== supplier?.id;
    setSupplier(s);
    setConfirmed(true);
    if (changed) setLines([]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!supplier) return setError('Please select a supplier');
    if (lines.length === 0) return setError('Please select at least one item to return');
    if (lines.some(l => !l.quantity || l.quantity <= 0)) return setError('Please enter a quantity for every line');
    if (lines.some(l => effTax(l) === '')) return setError('Please select a tax code for every line');

    const payload: CreditorCreditNoteCreateData = {
      creditor: supplier.id,
      transaction_date: header.document_date,
      supplier_credit_note_number: header.document_number,
      additional_reference: header.additional_reference,
      inclusive_exclusive: header.inclusive_exclusive,
      line_items: lines.map(l => ({
        stock_item: l.stock_code,
        quantity_returned: Number(l.quantity),
        unit_cost: toExclusiveCost(Number(l.unit_cost), inclusive, rateOf(effTax(l))),
        tax_code: Number(effTax(l)),
      })),
    };

    setSubmitting(true);
    try {
      const cn = await creditorsApi.creditNotes.create(payload);
      setSuccess(
        `Goods returned to ${supplier.supplier_number} - ${supplier.name}` +
          (cn?.transaction_number ? ` (${cn.transaction_number})` : '')
      );
      setHeader(h => ({ ...h, document_number: '', additional_reference: '' }));
      setLines([]);
    } catch (err) {
      const e2 = err as MaybeAxiosError;
      const data = e2?.response?.data;
      setError(data ? (typeof data === 'string' ? data : JSON.stringify(data)) : e2?.message || 'An error occurred');
    } finally {
      setSubmitting(false);
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────
  const inputCls =
    'w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';
  const shownError = error || suppliersError;

  return (
    <div className="bg-white rounded-lg shadow-lg p-6 max-w-5xl">
      <h2 className="text-2xl font-bold mb-1">Returns - Stock Items</h2>
      <p className="text-gray-600 mb-6">Goods Returned Note to Supplier</p>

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
              Another return
            </button>
            <button
              type="button"
              onClick={() => {
                setSuccess('');
                setSupplier(null);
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

          {/* Header */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Invoice Date *</label>
              <input
                type="date"
                value={header.document_date}
                onChange={e => setHeader({ ...header, document_date: e.target.value })}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Prices are</label>
              <InclExclToggle value={header.inclusive_exclusive} onChange={v => setHeader({ ...header, inclusive_exclusive: v })} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Document Number *</label>
              <input
                type="text"
                value={header.document_number}
                onChange={e => setHeader({ ...header, document_number: e.target.value })}
                required
                maxLength={50}
                placeholder="Credit note / goods returned note number"
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Additional Reference</label>
              <input
                type="text"
                value={header.additional_reference}
                onChange={e => setHeader({ ...header, additional_reference: e.target.value })}
                placeholder="Optional"
                className={inputCls}
              />
            </div>
          </div>

          {/* Select item */}
          <StockItemSearch key={supplier.id} supplierId={supplier.id} onSelect={addItem} />

          {/* Lines */}
          <div>
            <h3 className="font-semibold text-gray-900 mb-3">Items Being Returned</h3>
            {lines.length === 0 ? (
              <p className="text-sm text-gray-500 border rounded-lg p-4 text-center">No items selected yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className="px-3 py-2 text-left font-medium text-gray-700">Stock Code</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700">Description</th>
                      <th className="px-3 py-2 text-right font-medium text-gray-700 w-20">On Hand</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 w-24">Qty Returned</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 w-32">
                        Unit Cost ({inclusive ? 'Incl' : 'Excl'})
                      </th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 w-40">Tax Code</th>
                      <th className="px-3 py-2 w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map(l => (
                      <tr key={l.id} className="border-b align-top">
                        <td className="px-3 py-2 font-mono">
                          {l.stock_code}
                          {l.supplier_code && <span className="block text-xs text-gray-500">{l.supplier_code}</span>}
                        </td>
                        <td className="px-3 py-2">{l.description}</td>
                        <td className="px-3 py-2 text-right">{l.on_hand}</td>
                        <td className="px-3 py-2">
                          <NumberCell value={l.quantity} onChange={v => updateLine(l.id, { quantity: v })} />
                          {l.quantity > l.on_hand && (
                            <span className="block text-xs text-amber-600 mt-1">More than on hand</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <NumberCell value={l.unit_cost} onChange={v => updateLine(l.id, { unit_cost: v })} />
                        </td>
                        <td className="px-3 py-2">
                          <TaxSelect taxCodes={taxCodes} value={effTax(l)} onChange={v => updateLine(l.id, { tax_code: v })} />
                        </td>
                        <td className="px-3 py-2 text-center">
                          <button type="button" onClick={() => removeLine(l.id)} className="text-red-600 hover:text-red-800">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
            <div />
            <Totals rows={[['Total Excl VAT', totals.excl], ['VAT', totals.vat]]} total={['Return Total', totals.total]} />
          </div>

          <div className="flex gap-4 pt-6 border-t">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 bg-orange-600 hover:bg-orange-700 disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg transition-colors"
            >
              {submitting ? 'Processing...' : 'Return Stock'}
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
