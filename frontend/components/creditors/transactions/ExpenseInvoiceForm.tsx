'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import { settingsApi, type ExpenseCategory } from '@/lib/settingsApi';
import type {
  CreditorAccount,
  CreditorCreditNoteCreateData,
  CreditorInvoiceCreateData,
} from '@/lib/types/creditors';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  todayISO,
  toExclusiveCost,
  useSupplierLedger,
  useTaxCodes,
} from './SupplierAccountStep';
import { InclExclToggle, NumberCell, TaxSelect, Totals } from './StockTxnFields';

interface ExpenseLine {
  id: string;
  categoryText: string;          // what the user typed / picked
  category: number | null;       // resolved ExpenseCategory id
  amount: number;
  tax_code: number | '';         // '' = system default tax code
}

interface ExpenseInvoiceFormProps {
  onComplete: () => void;
  /** 'invoice' = Invoice Capture - Expense; 'return' = Returns - Expense Categories (credit note). */
  mode?: 'invoice' | 'return';
}

const newLine = (): ExpenseLine => ({
  id: `${Date.now()}-${Math.random()}`,
  categoryText: '',
  category: null,
  amount: 0,
  tax_code: '',
});

const catNumber = (c: ExpenseCategory) => String(c.number ?? c.category_number ?? '');
const catLabel = (c: ExpenseCategory) => `${catNumber(c)} - ${c.name}`;

/**
 * Invoice Capture - Expense (e.g. Telkom, stationery) and, with mode="return",
 * Returns - Expense Categories (supplier credit note against expense categories).
 * Supplier → confirm account → invoice header → expense category lines.
 * Tax defaults to the system base tax code (Settings), never hard-coded.
 */
export default function ExpenseInvoiceForm({ onComplete, mode = 'invoice' }: ExpenseInvoiceFormProps) {
  const isReturn = mode === 'return';
  const { suppliers, loading: suppliersLoading, error: suppliersError } = useSupplierLedger();
  const { taxCodes, defaultTaxCode, rateOf } = useTaxCodes();

  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const [header, setHeader] = useState({
    invoice_date: todayISO(),
    inclusive_exclusive: 'INC' as 'INC' | 'EXC',
    invoice_number: '',
    additional_reference: '',
  });
  const [lines, setLines] = useState<ExpenseLine[]>([newLine()]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const inclusive = header.inclusive_exclusive === 'INC';
  const effTax = (l: ExpenseLine) => (l.tax_code === '' ? defaultTaxCode : l.tax_code);

  // Expense categories usable in Creditors (BOTH / CREDITORS), in number order.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const all: ExpenseCategory[] = [];
        for (let page = 1; page <= 50; page++) {
          const data = await settingsApi.expenseCategories.list({ is_active: true, page, page_size: 100 });
          all.push(...(data?.results || []));
          if (!data?.next) break;
        }
        const usable = all
          .filter(c => c.is_active !== false && (!c.category_type || c.category_type !== 'CASHBOOK'))
          .sort((a, b) => Number(catNumber(a)) - Number(catNumber(b)));
        if (!cancelled) setCategories(usable);
      } catch (err) {
        console.error('Error fetching expense categories:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** Match typed text to a category: by number, "number - name" label, or name. */
  const findCategory = (text: string) => {
    const t = text.trim().toLowerCase();
    if (!t) return null;
    return (
      categories.find(c => catNumber(c) === t) ||
      categories.find(c => catLabel(c).toLowerCase() === t) ||
      categories.find(c => c.name.toLowerCase() === t) ||
      null
    );
  };

  const setCategoryText = (id: string, text: string) => {
    const match = findCategory(text);
    setLines(ls =>
      ls.map(l =>
        l.id === id
          ? { ...l, categoryText: match ? catLabel(match) : text, category: match ? match.id : null }
          : l
      )
    );
  };

  const updateLine = (id: string, patch: Partial<ExpenseLine>) =>
    setLines(ls => ls.map(l => (l.id === id ? { ...l, ...patch } : l)));
  const addLine = () => setLines(ls => [...ls, newLine()]);
  const removeLine = (id: string) => setLines(ls => (ls.length > 1 ? ls.filter(l => l.id !== id) : ls));

  const totals = useMemo(() => {
    let excl = 0;
    let vat = 0;
    for (const l of lines) {
      const gross = Number(l.amount) || 0;
      const r = rateOf(l.tax_code === '' ? defaultTaxCode : l.tax_code) / 100;
      const net = inclusive && r ? gross / (1 + r) : gross;
      excl += net;
      vat += net * r;
    }
    return { excl, vat, total: excl + vat };
  }, [lines, rateOf, defaultTaxCode, inclusive]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!supplier) return setError('Please select a supplier');
    const used = lines.filter(l => l.categoryText.trim() || l.amount);
    if (used.length === 0) return setError('Please enter at least one expense line');
    const badCat = used.find(l => !l.category);
    if (badCat) return setError(`Expense category "${badCat.categoryText || '(blank)'}" was not found`);
    if (used.some(l => !l.amount)) return setError('Please enter a cost for every line');
    if (used.some(l => effTax(l) === '')) return setError('Please select a tax code for every line');

    // Backend treats amounts as VAT-exclusive and adds tax on top.
    const exclAmount = (l: ExpenseLine) => toExclusiveCost(Number(l.amount), inclusive, rateOf(effTax(l)));
    const common = {
      creditor: supplier.id,
      transaction_date: header.invoice_date,
      additional_reference: header.additional_reference,
      inclusive_exclusive: header.inclusive_exclusive,
    };

    setSubmitting(true);
    try {
      let doc: { transaction_number?: string } | undefined;
      if (isReturn) {
        const payload: CreditorCreditNoteCreateData = {
          ...common,
          supplier_credit_note_number: header.invoice_number,
          line_items: used.map(l => ({
            expense_category: l.category as number,
            quantity_returned: 1,
            unit_cost: exclAmount(l),
            tax_code: Number(effTax(l)),
          })),
        };
        doc = await creditorsApi.creditNotes.create(payload);
      } else {
        const payload: CreditorInvoiceCreateData = {
          ...common,
          supplier_invoice_number: header.invoice_number,
          line_items: used.map(l => ({
            expense_category: l.category as number,
            amount: exclAmount(l),
            tax_code: Number(effTax(l)),
          })),
        };
        doc = await creditorsApi.invoices.create(payload);
      }
      setSuccess(
        `${isReturn ? 'Expense return' : 'Expense invoice'} captured for ${supplier.supplier_number} - ${supplier.name}` +
          (doc?.transaction_number ? ` (${doc.transaction_number})` : '')
      );
      setHeader(h => ({ ...h, invoice_number: '', additional_reference: '' }));
      setLines([newLine()]);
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

  return (
    <div className="bg-white rounded-lg shadow-lg p-6 max-w-5xl">
      <h2 className="text-2xl font-bold mb-1">{isReturn ? 'Returns - Expense Categories' : 'Invoice Capture - Expense'}</h2>
      <p className="text-gray-600 mb-6">
        {isReturn ? 'Credit notes received for expense accounts' : 'E.g. Telkom, Stationery Accounts'}
      </p>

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
              {isReturn ? 'Another return' : 'Another invoice'}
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
              <label className="block text-sm font-medium text-gray-700 mb-1">Amounts are</label>
              <InclExclToggle value={header.inclusive_exclusive} onChange={v => setHeader({ ...header, inclusive_exclusive: v })} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {isReturn ? 'Credit Note / Invoice Number *' : 'Invoice Number *'}
              </label>
              <input
                type="text"
                value={header.invoice_number}
                onChange={e => setHeader({ ...header, invoice_number: e.target.value })}
                required
                maxLength={50}
                placeholder={isReturn ? "Supplier's credit note number" : "Supplier's invoice number"}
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

          {/* Lines */}
          <div>
            <h3 className="font-semibold text-gray-900 mb-3">Expense Categories</h3>
            <datalist id="expense-category-options">
              {categories.map(c => (
                <option key={c.id} value={catLabel(c)} />
              ))}
            </datalist>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50">
                    <th className="px-3 py-2 text-left font-medium text-gray-700">Category</th>
                    <th className="px-3 py-2 text-left font-medium text-gray-700 w-36">
                      Cost ({inclusive ? 'Incl' : 'Excl'})
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-gray-700 w-48">Tax Code</th>
                    <th className="px-3 py-2 w-10" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map(l => {
                    const invalid = !!l.categoryText.trim() && !l.category;
                    return (
                      <tr key={l.id} className="border-b align-top">
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            list="expense-category-options"
                            value={l.categoryText}
                            onChange={e => setCategoryText(l.id, e.target.value)}
                            placeholder="Type category number or name..."
                            className={`w-full px-2 py-1 border rounded focus:outline-none focus:ring-1 focus:ring-blue-500 ${
                              invalid ? 'border-red-400' : 'border-gray-300'
                            }`}
                          />
                          {invalid && <span className="block text-xs text-red-600 mt-1">Category not found</span>}
                        </td>
                        <td className="px-3 py-2">
                          <NumberCell value={l.amount} onChange={v => updateLine(l.id, { amount: v })} />
                        </td>
                        <td className="px-3 py-2">
                          <TaxSelect taxCodes={taxCodes} value={effTax(l)} onChange={v => updateLine(l.id, { tax_code: v })} />
                        </td>
                        <td className="px-3 py-2 text-center">
                          {lines.length > 1 && (
                            <button type="button" onClick={() => removeLine(l.id)} className="text-red-600 hover:text-red-800">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              onClick={addLine}
              className="mt-3 flex items-center gap-2 px-4 py-2 text-blue-600 hover:text-blue-800 font-medium"
            >
              <Plus className="w-4 h-4" /> Add Category Line
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
            <div />
            <Totals rows={[['Total Excl VAT', totals.excl], ['VAT', totals.vat]]} total={[isReturn ? 'Return Total' : 'Invoice Total', totals.total]} />
          </div>

          <div className="flex gap-4 pt-6 border-t">
            <button
              type="submit"
              disabled={submitting}
              className={`flex-1 ${isReturn ? 'bg-orange-600 hover:bg-orange-700' : 'bg-blue-600 hover:bg-blue-700'} disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg transition-colors`}
            >
              {submitting ? 'Processing...' : isReturn ? 'Record Expense Return' : 'Record Expense Invoice'}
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
