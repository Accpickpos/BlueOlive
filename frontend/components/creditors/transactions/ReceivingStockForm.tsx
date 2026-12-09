'use client';

import { useState, useMemo } from 'react';
import { AlertCircle, Plus, Trash2, Loader } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import { stockControlApi } from '@/lib/stockControlApi';
import type { CreditorAccount, GoodsReceivedNoteCreateData } from '@/lib/types/creditors';
import type { StockItem } from '@/lib/types/stockControl';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  todayISO,
  toExclusiveCost,
  useSupplierLedger,
  useTaxCodes,
} from './SupplierAccountStep';
import { InclExclToggle, NumberCell, TaxSelect, Totals } from './StockTxnFields';

/** Own = the system's stock codes; Supplier = the supplier's codes (StockItem.supplier_code). */
type CodeSource = 'own' | 'supplier';

interface LineItem {
  id: string;
  code: string;               // what the user typed (own or supplier code)
  stock_code: string;         // resolved system stock code
  description: string;
  quantity: number;
  unit_cost: number;
  tax_code: number | '';      // '' = use default tax code
  status: 'idle' | 'loading' | 'ok' | 'notfound';
}

interface ReceivingStockFormProps {
  onComplete: () => void;
}

const newLine = (): LineItem => ({
  id: `${Date.now()}-${Math.random()}`,
  code: '',
  stock_code: '',
  description: '',
  quantity: 0,
  unit_cost: 0,
  tax_code: '',
  status: 'idle',
});

export default function ReceivingStockForm({ onComplete }: ReceivingStockFormProps) {
  const { suppliers, loading: suppliersLoading, error: suppliersError } = useSupplierLedger();
  const { taxCodes, defaultTaxCode, rateOf } = useTaxCodes();

  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const [header, setHeader] = useState({
    invoice_date: todayISO(),
    inclusive_exclusive: 'EXC' as 'INC' | 'EXC',
    invoice_number: '',
    additional_reference: '',
    surcharge: 0,
  });
  const [codeSource, setCodeSource] = useState<CodeSource>('own');
  const [lineItems, setLineItems] = useState<LineItem[]>([newLine()]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const effTax = (l: LineItem) => (l.tax_code === '' ? defaultTaxCode : l.tax_code);
  const inclusive = header.inclusive_exclusive === 'INC';

  // ── Stock code resolution ────────────────────────────────────────────────
  const findBySupplierCode = async (code: string, creditorId: number): Promise<StockItem | null> => {
    const match = (items: StockItem[]) =>
      items.find(i => (i.supplier_code || '').trim().toLowerCase() === code.toLowerCase()) || null;
    const own = await stockControlApi.stockItems.list({ search: code, supplier: creditorId, page_size: 50 });
    const hit = match(own.results || []);
    if (hit) return hit;
    // Item may be linked to a different main supplier but still carry this supplier code.
    const any = await stockControlApi.stockItems.list({ search: code, page_size: 50 });
    return match(any.results || []);
  };

  const resolveLine = async (lineId: string, code: string, source: CodeSource = codeSource) => {
    const trimmed = code.trim();
    if (!trimmed || !supplier) return;
    setLineItems(items => items.map(i => (i.id === lineId ? { ...i, status: 'loading' } : i)));
    let item: StockItem | null = null;
    try {
      item =
        source === 'own'
          ? await stockControlApi.stockItems
              .get(trimmed.toUpperCase())
              .catch(() => stockControlApi.stockItems.get(trimmed))
          : await findBySupplierCode(trimmed, supplier.id);
    } catch {
      item = null;
    }
    setLineItems(items =>
      items.map(i => {
        if (i.id !== lineId) return i;
        if (!item) return { ...i, stock_code: '', description: '', status: 'notfound' };
        const itemTax = Number(item.tax_code);
        return {
          ...i,
          stock_code: item.stock_code,
          description: item.description,
          unit_cost: i.unit_cost || Number(item.cost_price) || 0,
          tax_code: Number.isFinite(itemTax) && itemTax > 0 ? itemTax : i.tax_code,
          status: 'ok',
        };
      })
    );
  };

  const changeCodeSource = (source: CodeSource) => {
    if (source === codeSource) return;
    setCodeSource(source);
    // Re-resolve anything already entered against the new code set.
    lineItems.filter(l => l.code.trim()).forEach(l => resolveLine(l.id, l.code, source));
  };

  const updateLine = (id: string, patch: Partial<LineItem>) =>
    setLineItems(items => items.map(i => (i.id === id ? { ...i, ...patch } : i)));
  const addLineItem = () => setLineItems(items => [...items, newLine()]);
  const removeLineItem = (id: string) =>
    setLineItems(items => (items.length > 1 ? items.filter(i => i.id !== id) : items));

  // ── Totals ───────────────────────────────────────────────────────────────
  const totals = useMemo(() => {
    let excl = 0;
    let vat = 0;
    for (const l of lineItems) {
      const gross = (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0);
      const r = rateOf(l.tax_code === '' ? defaultTaxCode : l.tax_code) / 100;
      const net = inclusive && r ? gross / (1 + r) : gross;
      excl += net;
      vat += net * r;
    }
    const surcharge = Number(header.surcharge) || 0;
    return { excl, vat, surcharge, total: excl + vat + surcharge };
  }, [lineItems, rateOf, defaultTaxCode, inclusive, header.surcharge]);

  // ── Submit ───────────────────────────────────────────────────────────────
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!supplier) return setError('Please select a supplier');
    const lines = lineItems.filter(l => l.code.trim());
    if (lines.length === 0) return setError('Please enter at least one stock item');
    const unresolved = lines.find(l => l.status !== 'ok');
    if (unresolved) {
      return setError(
        `Stock code "${unresolved.code}" was not found in ${codeSource === 'own' ? 'the system codes' : "this supplier's codes"}`
      );
    }
    if (lines.some(l => !l.quantity)) return setError('Please enter a quantity for every line');
    if (lines.some(l => effTax(l) === '')) return setError('Please select a tax code for every line');

    const payload: GoodsReceivedNoteCreateData = {
      creditor: supplier.id,
      transaction_date: header.invoice_date,
      supplier_invoice_number: header.invoice_number,
      additional_reference: header.additional_reference,
      inclusive_exclusive: header.inclusive_exclusive,
      surcharge_amount: Number(header.surcharge) || 0,
      line_items: lines.map(l => ({
        stock_item: l.stock_code,
        quantity_received: Number(l.quantity),
        unit_cost: toExclusiveCost(Number(l.unit_cost), inclusive, rateOf(effTax(l))),
        tax_code: Number(effTax(l)),
      })),
    };

    setSubmitting(true);
    try {
      const grn = await creditorsApi.grns.create(payload);
      setSuccess(
        `Stock received for ${supplier.supplier_number} - ${supplier.name}` +
          (grn?.transaction_number ? ` (GRN ${grn.transaction_number})` : '')
      );
      setHeader(h => ({ ...h, invoice_number: '', additional_reference: '', surcharge: 0 }));
      setLineItems([newLine()]);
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
      <h2 className="text-2xl font-bold mb-6">Receiving - Stock Items (Goods Received Note)</h2>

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
              Another invoice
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
          onConfirm={s => {
            setSupplier(s);
            setConfirmed(true);
          }}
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
                value={header.invoice_date}
                onChange={e => setHeader({ ...header, invoice_date: e.target.value })}
                required
                className={inputCls}
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Prices are</label>
              <InclExclToggle value={header.inclusive_exclusive} onChange={v => setHeader({ ...header, inclusive_exclusive: v })} />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Invoice Number *</label>
              <input
                type="text"
                value={header.invoice_number}
                onChange={e => setHeader({ ...header, invoice_number: e.target.value })}
                required
                placeholder="Supplier's invoice number"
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

          {/* Code preference */}
          <div className="p-4 bg-gray-50 border rounded-lg flex flex-wrap items-center gap-4">
            <span className="text-sm font-medium text-gray-700">Which codes would you prefer to use?</span>
            <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
              {(
                [
                  ['own', 'Own (System) Codes'],
                  ['supplier', "Supplier's Codes"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => changeCodeSource(v)}
                  className={`px-4 py-2 text-sm font-medium ${
                    codeSource === v ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Line items */}
          <div>
            <h3 className="font-semibold text-gray-900 mb-3">Stock Items</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50">
                    <th className="px-3 py-2 text-left font-medium text-gray-700">
                      {codeSource === 'own' ? 'Stock Code' : 'Supplier Code'}
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-gray-700">Description</th>
                    <th className="px-3 py-2 text-left font-medium text-gray-700 w-24">Qty</th>
                    <th className="px-3 py-2 text-left font-medium text-gray-700 w-32">
                      Unit Cost ({inclusive ? 'Incl' : 'Excl'})
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-gray-700 w-40">Tax Code</th>
                    <th className="px-3 py-2 w-10" />
                  </tr>
                </thead>
                <tbody>
                  {lineItems.map(item => (
                    <tr key={item.id} className="border-b align-top">
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          value={item.code}
                          onChange={e => updateLine(item.id, { code: e.target.value, status: 'idle' })}
                          onBlur={e => resolveLine(item.id, e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              resolveLine(item.id, item.code);
                            }
                          }}
                          placeholder={codeSource === 'own' ? 'System code' : 'Supplier code'}
                          className={`w-full px-2 py-1 border rounded focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono ${
                            item.status === 'notfound' ? 'border-red-400' : 'border-gray-300'
                          }`}
                        />
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {item.status === 'loading' && <Loader className="w-4 h-4 animate-spin text-gray-400" />}
                        {item.status === 'notfound' && <span className="text-red-600">Code not found</span>}
                        {item.status === 'ok' && (
                          <>
                            {item.description}
                            {codeSource === 'supplier' && (
                              <span className="block text-xs text-gray-500 font-mono">{item.stock_code}</span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <NumberCell value={item.quantity} onChange={v => updateLine(item.id, { quantity: v })} />
                      </td>
                      <td className="px-3 py-2">
                        <NumberCell value={item.unit_cost} onChange={v => updateLine(item.id, { unit_cost: v })} />
                      </td>
                      <td className="px-3 py-2">
                        <TaxSelect
                          taxCodes={taxCodes}
                          value={effTax(item)}
                          onChange={v => updateLine(item.id, { tax_code: v })}
                        />
                      </td>
                      <td className="px-3 py-2 text-center">
                        {lineItems.length > 1 && (
                          <button type="button" onClick={() => removeLineItem(item.id)} className="text-red-600 hover:text-red-800">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              onClick={addLineItem}
              className="mt-3 flex items-center gap-2 px-4 py-2 text-blue-600 hover:text-blue-800 font-medium"
            >
              <Plus className="w-4 h-4" /> Add Line Item
            </button>
          </div>

          {/* Surcharge + totals */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Surcharge (Transport, etc.)</label>
              <input
                type="number"
                value={header.surcharge || ''}
                onChange={e => setHeader({ ...header, surcharge: parseFloat(e.target.value) || 0 })}
                placeholder="0.00"
                step="0.01"
                className={inputCls}
              />
            </div>
            <Totals rows={[['Total Excl VAT', totals.excl], ['VAT', totals.vat], ['Surcharge', totals.surcharge]]} total={['Invoice Total', totals.total]} />
          </div>

          <div className="flex gap-4 pt-6 border-t">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg transition-colors"
            >
              {submitting ? 'Processing...' : 'Receive Stock'}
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
