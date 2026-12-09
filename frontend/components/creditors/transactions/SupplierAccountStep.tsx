'use client';

/**
 * Shared pieces for the creditor stock transactions (Receiving / Returns):
 *   - useSupplierLedger(): all active suppliers in account-number order
 *   - useTaxCodes():       active tax codes + a sensible default
 *   - <SupplierAccountStep>: "select supplier" → "Is this the correct account?"
 *     with Yes / No / Previous / Next / View Acc Balance.
 */

import { useEffect, useMemo, useState } from 'react';
import { Check, X, ChevronLeft, ChevronRight, Wallet, Loader } from 'lucide-react';
import { creditorsApi } from '@/lib/creditorsApi';
import { settingsApi, type TaxCode } from '@/lib/settingsApi';
import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import type { CreditorAccount } from '@/lib/types/creditors';
import { toLocalISODate } from '@/lib/localDate';

export const money = (n: number | string | undefined | null) =>
  `R ${(Number(n) || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const todayISO = () => toLocalISODate();

/**
 * The backend line models always treat unit_cost as VAT-exclusive and add VAT
 * on top, so an inclusive price has to be converted before it is sent.
 */
export const toExclusiveCost = (cost: number, inclusive: boolean, ratePercent: number) => {
  if (!inclusive || !ratePercent) return round2(cost);
  return round2(cost / (1 + ratePercent / 100));
};

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function useSupplierLedger() {
  const [suppliers, setSuppliers] = useState<CreditorAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const all: CreditorAccount[] = [];
        for (let page = 1; page <= 50; page++) {
          const data = await creditorsApi.accounts.list({ ordering: 'supplier_number', page, page_size: 100 });
          all.push(...(data.results || []));
          if (!data.next) break;
        }
        if (!cancelled) setSuppliers(all.filter(s => s.is_active !== false));
      } catch (err) {
        console.error('Error fetching suppliers:', err);
        if (!cancelled) setError('Failed to load suppliers');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  return { suppliers, loading, error };
}

/**
 * Active tax codes plus the system's base tax code. Default resolution:
 * System Configuration "default tax code" → tax code flagged is_default →
 * first tax code with a rate → first tax code. Nothing is hard-coded.
 */
export function useTaxCodes() {
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);
  const [systemDefaultId, setSystemDefaultId] = useState<number | null>(null);

  useEffect(() => {
    settingsApi.taxCodes
      .list({ page_size: 100 })
      .then(data => setTaxCodes((data?.results || []).filter(t => t.is_active !== false)))
      .catch(err => console.error('Failed to load tax codes:', err));
    api
      .get<{ default_tax_code?: number | null }>(ENDPOINTS.SETTINGS.SYSTEM_CONFIG)
      .then(({ data }) => setSystemDefaultId(data?.default_tax_code ?? null))
      .catch(() => setSystemDefaultId(null)); // not permitted / not configured → fall back
  }, []);

  const defaultTaxCode: number | '' =
    taxCodes.find(t => t.id === systemDefaultId)?.id ??
    taxCodes.find(t => t.is_default === true)?.id ??
    taxCodes.find(t => Number(t.rate) > 0)?.id ??
    taxCodes[0]?.id ??
    '';
  const rateOf = (id: number | '') => Number(taxCodes.find(t => t.id === id)?.rate) || 0;

  return { taxCodes, defaultTaxCode, rateOf };
}

export type AgePeriod = '0' | '1' | '2' | '3' | '4' | '5' | '6';

/** Ageing buckets, mapped to the backend age_period codes and the creditor balance fields. */
export const AGE_BUCKETS: { period: AgePeriod; label: string; field: keyof CreditorAccount }[] = [
  { period: '0', label: 'Current', field: 'balance_current' },
  { period: '1', label: '30 Days', field: 'balance_30_days' },
  { period: '2', label: '60 Days', field: 'balance_60_days' },
  { period: '3', label: '90 Days', field: 'balance_90_days' },
  { period: '4', label: '120 Days', field: 'balance_120_days' },
  { period: '5', label: '150 Days', field: 'balance_150_days' },
  { period: '6', label: '180+ Days', field: 'balance_180_days' },
];

export const bucketBalance = (acc: CreditorAccount | null, period: AgePeriod) => {
  const b = AGE_BUCKETS.find(x => x.period === period);
  return acc && b ? Number(acc[b.field]) || 0 : 0;
};

/** Current … 150 days (180+ only when non-zero), so pickers and the balance panel match. */
export const visibleBuckets = (acc: CreditorAccount | null) =>
  AGE_BUCKETS.filter(b => b.period !== '6' || bucketBalance(acc, '6') !== 0);

/** Balance details panel: Current … 150 days + Total, with the chosen period highlighted. */
export function BalanceDetails({
  account,
  loading,
  highlight,
}: {
  account: CreditorAccount | null;
  loading?: boolean;
  highlight?: AgePeriod;
}) {
  return (
    <div className="border rounded-lg p-4">
      <h3 className="text-sm font-semibold text-gray-700 mb-3">Balance Details</h3>
      {loading && !account ? (
        <div className="flex justify-center text-gray-500">
          <Loader className="w-5 h-5 animate-spin" />
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 text-sm">
          {visibleBuckets(account).map(b => (
            <div
              key={b.period}
              className={`rounded p-2 ${highlight === b.period ? 'bg-blue-100 ring-1 ring-blue-400' : 'bg-gray-50'}`}
            >
              <div className="text-xs text-gray-500">{b.label}</div>
              <div className="font-medium">{money(bucketBalance(account, b.period))}</div>
            </div>
          ))}
          <div className="rounded p-2 bg-gray-800 text-white">
            <div className="text-xs text-gray-300">Total</div>
            <div className="font-bold">{money(account?.total_outstanding_balance)}</div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Ageing period picker (Current … 150 days). */
export function AgePeriodPicker({
  account,
  value,
  onChange,
}: {
  account: CreditorAccount | null;
  value: AgePeriod;
  onChange: (p: AgePeriod) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {visibleBuckets(account).map(b => (
        <button
          key={b.period}
          type="button"
          onClick={() => onChange(b.period)}
          className={`px-4 py-2 text-sm font-medium rounded-lg border ${
            value === b.period
              ? 'bg-blue-600 text-white border-blue-600'
              : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
          }`}
        >
          {b.label}
        </button>
      ))}
    </div>
  );
}

const accountType = (s: CreditorAccount) =>
  s.account_category === 'B' ? 'BBF' : s.account_category === 'O' ? 'Open Item' : '-';

interface SupplierAccountStepProps {
  suppliers: CreditorAccount[];
  loading: boolean;
  /** Land straight on the confirm step for this supplier (e.g. after "Change"). */
  initialSupplierId?: number | null;
  onConfirm: (supplier: CreditorAccount) => void;
  onCancel: () => void;
}

export default function SupplierAccountStep({
  suppliers,
  loading,
  initialSupplierId,
  onConfirm,
  onCancel,
}: SupplierAccountStepProps) {
  const initialIndex = initialSupplierId ? suppliers.findIndex(s => s.id === initialSupplierId) : -1;
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [step, setStep] = useState<'select' | 'confirm'>(initialIndex >= 0 ? 'confirm' : 'select');
  const [search, setSearch] = useState('');
  const [showBalance, setShowBalance] = useState(false);
  const [balanceDetail, setBalanceDetail] = useState<CreditorAccount | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);

  const supplier = currentIndex >= 0 ? suppliers[currentIndex] : null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      s => s.supplier_number?.toLowerCase().includes(q) || s.name?.toLowerCase().includes(q)
    );
  }, [suppliers, search]);

  const goTo = (index: number) => {
    if (index < 0 || index >= suppliers.length) return;
    setCurrentIndex(index);
    setShowBalance(false);
    setBalanceDetail(null);
    setStep('confirm');
  };

  const pick = (s: CreditorAccount) => goTo(suppliers.findIndex(x => x.id === s.id));

  const toggleBalance = async () => {
    if (showBalance) return setShowBalance(false);
    setShowBalance(true);
    if (!supplier || balanceDetail?.id === supplier.id) return;
    setBalanceLoading(true);
    try {
      setBalanceDetail(await creditorsApi.accounts.get(supplier.id));
    } catch (err) {
      console.error('Failed to load account balance:', err);
    } finally {
      setBalanceLoading(false);
    }
  };

  if (step === 'select' || !supplier) {
    return (
      <div className="space-y-3">
        <label className="block text-sm font-medium text-gray-700">Select Supplier</label>
        <input
          autoFocus
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && filtered.length > 0) {
              e.preventDefault();
              pick(filtered[0]);
            }
          }}
          placeholder="Search by account number or name..."
          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <div className="border rounded-lg max-h-96 overflow-y-auto divide-y">
          {loading ? (
            <div className="p-6 flex justify-center text-gray-500">
              <Loader className="w-5 h-5 animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="p-6 text-center text-gray-500">No suppliers found</p>
          ) : (
            filtered.map(s => (
              <button
                key={s.id}
                type="button"
                onClick={() => pick(s)}
                className="w-full text-left px-4 py-2 hover:bg-blue-50 flex justify-between"
              >
                <span>
                  <span className="font-mono font-medium">{s.supplier_number}</span> - {s.name}
                </span>
                <span className="text-sm text-gray-500">{money(s.total_outstanding_balance)}</span>
              </button>
            ))
          )}
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const b = balanceDetail ?? supplier;
  const buckets: [string, number | undefined][] = [
    ['Current', b.balance_current],
    ['30 Days', b.balance_30_days],
    ['60 Days', b.balance_60_days],
    ['90 Days', b.balance_90_days],
    ['120 Days', b.balance_120_days],
    ['150 Days', b.balance_150_days],
    ['180 Days', b.balance_180_days],
  ];

  return (
    <div className="space-y-4">
      <div className="p-5 bg-blue-50 border border-blue-200 rounded-lg">
        <p className="text-sm text-gray-600">
          Account {currentIndex + 1} of {suppliers.length}
        </p>
        <p className="text-xl font-bold mt-1">
          <span className="font-mono">{supplier.supplier_number}</span> - {supplier.name}
        </p>
        <p className="text-sm text-gray-600 mt-1">
          Type: {accountType(supplier)}
          {supplier.telephone ? ` | Tel: ${supplier.telephone}` : ''}
        </p>
        <p className="mt-3 font-medium text-gray-800">Is this the correct account?</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          autoFocus
          onClick={() => onConfirm(supplier)}
          className="flex items-center gap-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700"
        >
          <Check className="w-4 h-4" /> Yes - Correct
        </button>
        <button
          type="button"
          onClick={() => setStep('select')}
          className="flex items-center gap-1 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
        >
          <X className="w-4 h-4" /> No - Incorrect
        </button>
        <button
          type="button"
          onClick={() => goTo(currentIndex - 1)}
          disabled={currentIndex <= 0}
          className="flex items-center gap-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-40"
        >
          <ChevronLeft className="w-4 h-4" /> Previous Acc
        </button>
        <button
          type="button"
          onClick={() => goTo(currentIndex + 1)}
          disabled={currentIndex >= suppliers.length - 1}
          className="flex items-center gap-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-40"
        >
          Skip to Next Acc <ChevronRight className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={toggleBalance}
          className="flex items-center gap-1 px-4 py-2 border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-50"
        >
          <Wallet className="w-4 h-4" /> {showBalance ? 'Hide' : 'View'} Acc Balance
        </button>
      </div>

      {showBalance && (
        <div className="border rounded-lg p-4">
          {balanceLoading ? (
            <div className="flex justify-center text-gray-500">
              <Loader className="w-5 h-5 animate-spin" />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex justify-between items-baseline">
                <span className="text-sm font-medium text-gray-600">Total Outstanding</span>
                <span className="text-2xl font-bold">{money(b.total_outstanding_balance)}</span>
              </div>
              {balanceDetail && (
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 text-sm">
                  {buckets.map(([label, v]) => (
                    <div key={label} className="bg-gray-50 rounded p-2">
                      <div className="text-xs text-gray-500">{label}</div>
                      <div className="font-medium">{money(v)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
