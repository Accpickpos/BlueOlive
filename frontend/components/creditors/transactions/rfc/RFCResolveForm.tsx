'use client';

import { useState } from 'react';
import { AlertCircle, Loader } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import type { CreditorAccount, RFCLineRow } from '@/lib/types/creditors';
import type { MaybeAxiosError } from '@/lib/types/errors';
import SupplierAccountStep, {
  money,
  round2,
  todayISO,
  toExclusiveCost,
  useSupplierLedger,
  useTaxCodes,
} from '../SupplierAccountStep';
import { InclExclToggle, NumberCell, TaxSelect, Totals } from '../StockTxnFields';
import { SuccessBar, SupplierBar, errorText, num } from './rfcShared';

type Mode = 'credit' | 'replace';

interface Pick {
  selected: boolean;
  quantity: number;
  cost: number;          // credit: per-unit cost in the chosen incl/excl basis
  tax_code: number | '';
}

/**
 * RFC - Update supplier returns.
 *   credit  = Credit Granted: supplier → confirm → credit date, incl/excl, doc number,
 *             additional ref → items (description, qty rec, net cost, tax code, tax, amount).
 *             Saved as a supplier credit note (no second stock movement).
 *   replace = Stock Replaced: supplier → confirm → replacement date, doc number → items/qty.
 *             Replacement stock comes back into normal stock.
 */
export default function RFCResolveForm({ mode, onDone }: { mode: Mode; onDone: () => void }) {
  const isCredit = mode === 'credit';
  const { suppliers, loading, error: suppliersError } = useSupplierLedger();
  const { taxCodes, rateOf } = useTaxCodes();

  const [supplier, setSupplier] = useState<CreditorAccount | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [rows, setRows] = useState<RFCLineRow[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [picks, setPicks] = useState<Record<number, Pick>>({});

  const [header, setHeader] = useState({
    date: todayISO(),
    inclusive_exclusive: 'EXC' as 'INC' | 'EXC',
    document_number: '',
    additional_reference: '',
  });
  const inclusive = isCredit && header.inclusive_exclusive === 'INC';

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const costFor = (row: RFCLineRow, incl: boolean) =>
    round2(num(row.unit_cost) * (incl ? 1 + num(row.tax_rate) / 100 : 1));

  const loadRows = async (s: CreditorAccount, incl = inclusive) => {
    setRowsLoading(true);
    try {
      const data = await creditorsApi.rfc.outstandingLines(s.id);
      setRows(data);
      const p: Record<number, Pick> = {};
      for (const r of data) {
        p[r.rfc_line] = {
          selected: false,
          quantity: num(r.quantity_outstanding),
          cost: costFor(r, incl),
          tax_code: r.tax_code,
        };
      }
      setPicks(p);
    } catch (err) {
      setError(errorText(err as MaybeAxiosError));
    } finally {
      setRowsLoading(false);
    }
  };

  const confirmSupplier = (s: CreditorAccount) => {
    setSupplier(s);
    setConfirmed(true);
    loadRows(s);
  };

  const setInclExcl = (v: 'INC' | 'EXC') => {
    setHeader(h => ({ ...h, inclusive_exclusive: v }));
    // Re-express each cost in the new basis.
    setPicks(p => {
      const next = { ...p };
      for (const r of rows) {
        const cur = next[r.rfc_line];
        if (!cur) continue;
        const rate = rateOf(cur.tax_code);
        const excl = toExclusiveCost(cur.cost, header.inclusive_exclusive === 'INC', rate);
        next[r.rfc_line] = { ...cur, cost: v === 'INC' ? round2(excl * (1 + rate / 100)) : excl };
      }
      return next;
    });
  };

  const updatePick = (id: number, patch: Partial<Pick>) =>
    setPicks(p => ({ ...p, [id]: { ...p[id], ...patch } }));

  const lineCalc = (pick: Pick) => {
    const rate = rateOf(pick.tax_code);
    const exclUnit = toExclusiveCost(pick.cost, inclusive, rate);
    const net = round2(exclUnit * pick.quantity);
    const tax = round2((net * rate) / 100);
    return { exclUnit, net, tax, amount: round2(net + tax) };
  };

  const selected = rows.filter(r => picks[r.rfc_line]?.selected);
  const totals = selected.reduce(
    (acc, r) => {
      const c = lineCalc(picks[r.rfc_line]);
      return { net: acc.net + c.net, tax: acc.tax + c.tax, total: acc.total + c.amount };
    },
    { net: 0, tax: 0, total: 0 }
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!supplier) return setError('Please select a supplier');
    if (selected.length === 0) return setError('Tick at least one RFC item');
    for (const r of selected) {
      const p = picks[r.rfc_line];
      if (p.quantity <= 0) return setError(`${r.stock_code}: enter a quantity`);
      if (p.quantity > num(r.quantity_outstanding))
        return setError(`${r.stock_code}: only ${num(r.quantity_outstanding)} outstanding on RFC ${r.rfc_number}`);
      if (isCredit && p.tax_code === '') return setError(`${r.stock_code}: select a tax code`);
    }

    setSubmitting(true);
    try {
      if (isCredit) {
        const cn = await creditorsApi.rfc.creditReceived({
          creditor: supplier.id,
          credit_date: header.date,
          document_number: header.document_number,
          inclusive_exclusive: header.inclusive_exclusive,
          additional_reference: header.additional_reference,
          lines: selected.map(r => {
            const p = picks[r.rfc_line];
            return {
              rfc_line: r.rfc_line,
              quantity: p.quantity,
              unit_cost: lineCalc(p).exclUnit,
              tax_code: Number(p.tax_code),
            };
          }),
        });
        setSuccess(`Credit of ${money(cn.total_amount)} recorded (${cn.transaction_number}) for ${supplier.name}.`);
      } else {
        await creditorsApi.rfc.replacementReceived({
          creditor: supplier.id,
          replacement_date: header.date,
          document_number: header.document_number,
          lines: selected.map(r => ({ rfc_line: r.rfc_line, quantity: picks[r.rfc_line].quantity })),
        });
        setSuccess(`Replacement stock received from ${supplier.name} and returned to stock.`);
      }
      setHeader(h => ({ ...h, document_number: '', additional_reference: '' }));
      await loadRows(supplier);
    } catch (err) {
      setError(errorText(err as MaybeAxiosError));
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';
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
          againLabel={isCredit ? 'Another credit' : 'Another replacement'}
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
          onConfirm={confirmSupplier}
          onCancel={onDone}
        />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <SupplierBar supplier={supplier} onChange={() => setConfirmed(false)} />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {isCredit ? 'Credit Date *' : 'Replacement Date *'}
              </label>
              <input
                type="date"
                value={header.date}
                onChange={e => setHeader({ ...header, date: e.target.value })}
                required
                className={inputCls}
              />
            </div>
            {isCredit && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Costs are</label>
                <InclExclToggle value={header.inclusive_exclusive} onChange={setInclExcl} />
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Doc Number *</label>
              <input
                type="text"
                value={header.document_number}
                onChange={e => setHeader({ ...header, document_number: e.target.value })}
                required
                maxLength={isCredit ? 50 : 20}
                placeholder={isCredit ? "Supplier's credit note number" : 'Delivery / replacement note number'}
                className={inputCls}
              />
            </div>
            {isCredit && (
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
            )}
          </div>

          <div>
            <h3 className="font-semibold text-gray-900 mb-3">RFC Items With This Supplier</h3>
            {rowsLoading ? (
              <div className="flex justify-center p-6 text-gray-500">
                <Loader className="w-5 h-5 animate-spin" />
              </div>
            ) : rows.length === 0 ? (
              <p className="text-sm text-gray-500 border rounded-lg p-4 text-center">
                No outstanding RFC stock with this supplier.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-700">
                      <th className="px-2 py-2 w-8" />
                      <th className="px-2 py-2 font-medium">Item</th>
                      <th className="px-2 py-2 font-medium">Description</th>
                      <th className="px-2 py-2 font-medium">RFC / Sent</th>
                      <th className="px-2 py-2 font-medium text-right">Outstanding</th>
                      <th className="px-2 py-2 font-medium w-24">{isCredit ? 'Qty Rec' : 'Qty Replaced'}</th>
                      {isCredit && (
                        <>
                          <th className="px-2 py-2 font-medium w-28">{inclusive ? 'Incl Cost' : 'Net Cost'}</th>
                          <th className="px-2 py-2 font-medium w-40">Tax Code</th>
                          <th className="px-2 py-2 font-medium text-right">Tax</th>
                          <th className="px-2 py-2 font-medium text-right">Amount</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(r => {
                      const p = picks[r.rfc_line];
                      if (!p) return null;
                      const c = lineCalc(p);
                      return (
                        <tr key={r.rfc_line} className={`border-b align-top ${p.selected ? 'bg-blue-50' : ''}`}>
                          <td className="px-2 py-2">
                            <input
                              type="checkbox"
                              checked={p.selected}
                              onChange={e => updatePick(r.rfc_line, { selected: e.target.checked })}
                              className="rounded"
                            />
                          </td>
                          <td className="px-2 py-2 font-mono">{r.stock_code}</td>
                          <td className="px-2 py-2">
                            {r.description}
                            {r.reason && <span className="block text-xs text-gray-500">{r.reason}</span>}
                          </td>
                          <td className="px-2 py-2 text-gray-600">
                            {r.rfc_number}
                            <span className="block text-xs">{r.date_sent || '-'}</span>
                          </td>
                          <td className="px-2 py-2 text-right">{num(r.quantity_outstanding)}</td>
                          <td className="px-2 py-2">
                            <NumberCell
                              value={p.quantity}
                              onChange={v => updatePick(r.rfc_line, { quantity: v, selected: v > 0 || p.selected })}
                            />
                          </td>
                          {isCredit && (
                            <>
                              <td className="px-2 py-2">
                                <NumberCell value={p.cost} onChange={v => updatePick(r.rfc_line, { cost: v })} />
                              </td>
                              <td className="px-2 py-2">
                                <TaxSelect taxCodes={taxCodes} value={p.tax_code} onChange={v => updatePick(r.rfc_line, { tax_code: v })} />
                              </td>
                              <td className="px-2 py-2 text-right">{money(c.tax)}</td>
                              <td className="px-2 py-2 text-right font-medium">{money(c.amount)}</td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {isCredit && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-6">
              <div />
              <Totals rows={[['Net', totals.net], ['Tax', totals.tax]]} total={['Credit Total', totals.total]} />
            </div>
          )}

          <div className="flex gap-4 pt-4 border-t">
            <button
              type="submit"
              disabled={submitting || selected.length === 0}
              className="flex-1 bg-pink-600 hover:bg-pink-700 disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded-lg"
            >
              {submitting ? 'Processing...' : isCredit ? 'Record Credit Granted' : 'Record Stock Replaced'}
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
