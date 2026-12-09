'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { 
  Supplier, 
  OutstandingBalance, 
  useCreditorsAPI 
} from '@/lib/creditorsApi';
import OutstandingBalanceForm from './OutstandingBalanceForm';
import type { MaybeAxiosError } from '@/lib/types/errors';

export type TakeOnOrder = 'account' | 'name';

const TAKE_ON_ORDER_KEY = 'creditors.balanceTakeOnOrder';

const compareText = (a: string | undefined | null, b: string | undefined | null) =>
  (a || '').localeCompare(b || '', undefined, { numeric: true, sensitivity: 'base' });

export default function OutstandingBalanceMaintenance() {
  const api = useCreditorsAPI();
  const [takeOnOrder, setTakeOnOrder] = useState<TakeOnOrder>('account');
  const [defaultCreditorId, setDefaultCreditorId] = useState<number | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [balances, setBalances] = useState<OutstandingBalance[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedBalance, setSelectedBalance] = useState<OutstandingBalance | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [filterSupplier, setFilterSupplier] = useState<number | null>(null);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [totalOutstanding, setTotalOutstanding] = useState<string | number>('0.00');

  useEffect(() => {
    try {
      const saved = localStorage.getItem(TAKE_ON_ORDER_KEY);
      if (saved === 'account' || saved === 'name') setTakeOnOrder(saved);
    } catch {
      // storage unavailable - keep default order
    }
    loadSuppliers();
    loadBalances();
  }, []);

  const handleTakeOnOrderChange = (order: TakeOnOrder) => {
    setTakeOnOrder(order);
    try {
      localStorage.setItem(TAKE_ON_ORDER_KEY, order);
    } catch {
      // ignore
    }
  };

  const sortedSuppliers = useMemo(() => {
    const list = [...suppliers];
    list.sort((a, b) =>
      takeOnOrder === 'name'
        ? compareText(a.name, b.name) || compareText(a.supplier_number, b.supplier_number)
        : compareText(a.supplier_number, b.supplier_number) || compareText(a.name, b.name)
    );
    return list;
  }, [suppliers, takeOnOrder]);

  const sortedBalances = useMemo(() => {
    const numberById = new Map(suppliers.map(s => [s.id, s.supplier_number]));
    const accountNo = (b: OutstandingBalance) =>
      b.supplier_account_number || numberById.get(b.creditor) || '';
    const list = [...balances];
    list.sort((a, b) =>
      takeOnOrder === 'name'
        ? compareText(a.creditor_name, b.creditor_name) || compareText(accountNo(a), accountNo(b))
        : compareText(accountNo(a), accountNo(b)) || compareText(a.creditor_name, b.creditor_name)
    );
    return list;
  }, [balances, suppliers, takeOnOrder]);

  const supplierLabel = (s: Supplier) =>
    takeOnOrder === 'name' ? `${s.name} (${s.supplier_number})` : `${s.supplier_number} - ${s.name}`;

  /** Next supplier after `afterId` in take-on order that has no captured balance yet. */
  const nextSupplierId = (afterId: number | null, captured: Set<number>) => {
    const start = afterId ? sortedSuppliers.findIndex(s => s.id === afterId) + 1 : 0;
    for (let i = start; i < sortedSuppliers.length; i++) {
      if (!captured.has(sortedSuppliers[i].id)) return sortedSuppliers[i].id;
    }
    return null;
  };

  const loadSuppliers = async () => {
    try {
      const data = await api.listSuppliers({});
      setSuppliers(data.results || []);
    } catch (err: unknown) {
      console.error('Failed to load suppliers:', err);
    }
  };

  const loadBalances = async () => {
    setLoading(true);
    setError(null);
    try {
      console.log('Loading outstanding balances...');
      // The backend (OutstandingBalanceViewSet.filterset_fields) only
      // supports exact-match creditor/as_at_date/capture_date, not a date
      // range - creditor filtering happens server-side, the start/end date
      // range this screen offers is applied client-side against as_at_date.
      const data = await api.listOutstandingBalances({
        creditor: filterSupplier || undefined,
      });
      console.log('Outstanding balances response:', data);
      const results = data?.results || [];
      const balanceItems = results.filter((b: OutstandingBalance) => {
        if (startDate && b.as_at_date < startDate) return false;
        if (endDate && b.as_at_date > endDate) return false;
        return true;
      });
      setBalances(balanceItems);
      const total = balanceItems.reduce((sum: number, b: OutstandingBalance) => sum + (Number(b.balance) || 0), 0);
      setTotalOutstanding(total.toFixed(2));
      if (balanceItems.length === 0) {
        console.warn('No outstanding balance data returned');
      }
    } catch (err: unknown) {
      console.error('Failed to load balances:', err);
      if ((err as MaybeAxiosError)?.response?.status === 404) {
        setError('Outstanding Balance feature is not yet available. The backend endpoint is still being implemented.');
      } else if ((err as MaybeAxiosError).message?.includes('500') || (err as MaybeAxiosError).message?.includes('table')) {
        setError('Outstanding Balance feature is not yet available. The backend endpoint is still being implemented.');
      } else {
        setError('Failed to load outstanding balances');
      }
      setBalances([]);
      setTotalOutstanding('0.00');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: number | undefined) => {
    if (!id) return;
    if (!confirm('Are you sure you want to delete this outstanding balance record?')) return;

    try {
      await api.deleteOutstandingBalance(id);
      setBalances(balances.filter(b => b.id !== id));
      alert('Outstanding balance record deleted successfully');
    } catch (err: unknown) {
      console.error('Failed to delete record:', err);
      alert(`Failed to delete: ${(err as MaybeAxiosError).message}`);
    }
  };

  const handleFormSuccess = (savedCreditorId?: number) => {
    const wasNew = !selectedBalance;
    setSelectedBalance(null);
    loadBalances();
    if (wasNew && savedCreditorId) {
      // Continue the take-on: open the form on the next supplier in order.
      const captured = new Set(balances.map(b => b.creditor));
      captured.add(savedCreditorId);
      const next = nextSupplierId(savedCreditorId, captured);
      if (next) {
        setDefaultCreditorId(next);
        setFormKey(k => k + 1);
        setShowForm(true);
        return;
      }
    }
    setShowForm(false);
  };

  const handleEdit = (balance: OutstandingBalance) => {
    setSelectedBalance(balance);
    setShowForm(true);
  };

  const handleCreateNew = () => {
    setSelectedBalance(null);
    setDefaultCreditorId(nextSupplierId(null, new Set(balances.map(b => b.creditor))));
    setFormKey(k => k + 1);
    setShowForm(true);
  };

  const handleApplyFilters = () => {
    loadBalances();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Outstanding Balance Capture</h2>
        <button
          onClick={handleCreateNew}
          className="px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700"
        >
          + Capture Balance
        </button>
      </div>

      {/* Take-on order */}
      <div className="bg-white rounded-lg shadow p-4 flex flex-wrap items-center gap-4">
        <span className="text-sm font-medium text-gray-700">
          Which order would you like to do the take-on?
        </span>
        <div className="inline-flex rounded-md border border-gray-300 overflow-hidden">
          {([
            ['account', 'By Account Number'],
            ['name', 'By Name'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => handleTakeOnOrderChange(value)}
              className={`px-4 py-2 text-sm font-medium transition-colors ${
                takeOnOrder === value
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-xs text-gray-500">
          After each capture the next supplier in this order is selected automatically.
        </span>
      </div>

      {/* Summary Section */}
      <div className="bg-gradient-to-r from-blue-50 to-blue-100 border border-blue-200 rounded-lg p-4">
        <div className="text-sm font-semibold text-blue-600 uppercase tracking-wide mb-1">Total Outstanding</div>
        <div className="text-3xl font-bold text-blue-900">
          R{typeof totalOutstanding === 'number' ? totalOutstanding.toFixed(2) : parseFloat(totalOutstanding as string).toFixed(2)}
        </div>
        <div className="text-sm text-blue-700 mt-2">Across {balances.length} transaction(s)</div>
      </div>

      {/* Form Section */}
      {showForm && (
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-4">
          <h3 className="text-lg font-semibold mb-4">
            {selectedBalance ? 'Edit Outstanding Balance' : 'Capture Outstanding Balance'}
          </h3>
          <OutstandingBalanceForm
            key={selectedBalance?.id ? `edit-${selectedBalance.id}` : `new-${formKey}`}
            suppliers={sortedSuppliers}
            supplierLabel={supplierLabel}
            defaultCreditorId={defaultCreditorId ?? undefined}
            balance={selectedBalance || undefined}
            onSuccess={handleFormSuccess}
            onCancel={() => {
              setShowForm(false);
              setSelectedBalance(null);
            }}
          />
        </div>
      )}

      {/* Search and Filter */}
      <div className="bg-white rounded-lg shadow p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Supplier
            </label>
            <select
              value={filterSupplier || ''}
              onChange={(e) => setFilterSupplier(e.target.value ? parseInt(e.target.value) : null)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Suppliers</option>
              {sortedSuppliers.map(supplier => (
                <option key={supplier.id} value={supplier.id}>
                  {supplierLabel(supplier)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              From Date
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              To Date
            </label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-end">
            <button
              onClick={handleApplyFilters}
              className="w-full px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
            >
              Apply Filters
            </button>
          </div>
        </div>
      </div>

      {/* Balances List */}
      <div className="bg-white rounded-lg shadow overflow-hidden">
        {error && (
          <div className="bg-red-50 border-b border-red-200 text-red-700 px-4 py-3">
            {error}
          </div>
        )}

        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading outstanding balances...</div>
        ) : balances.length === 0 ? (
          <div className="p-8 text-center text-gray-500">
            No outstanding balance records found
          </div>
        ) : (
          <table className="w-full">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Supplier</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Transaction #</th>
                <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">Transaction Date</th>
                <th className="px-4 py-3 text-right text-sm font-semibold text-gray-700">Original Amount</th>
                <th className="px-4 py-3 text-right text-sm font-semibold text-gray-700">Balance Due</th>
                <th className="px-4 py-3 text-right text-sm font-semibold text-gray-700">Age Period</th>
                <th className="px-4 py-3 text-center text-sm font-semibold text-gray-700">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedBalances.map((balance) => (
                <tr key={balance.id} className="border-b border-gray-200 hover:bg-gray-50">
                  <td className="px-4 py-3 text-sm text-gray-900">
                    {balance.supplier_account_number
                      ? takeOnOrder === 'name'
                        ? `${balance.creditor_name} (${balance.supplier_account_number})`
                        : `${balance.supplier_account_number} - ${balance.creditor_name}`
                      : balance.creditor_name}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900">
                    {balance.transaction_number}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900">
                    {balance.transaction_date ? new Date(balance.transaction_date).toLocaleDateString() : '-'}
                  </td>
                  <td className="px-4 py-3 text-sm text-right text-gray-900">
                    R{(Number(balance.original_amount) || 0).toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-sm text-right font-semibold text-gray-900">
                    R{(Number(balance.balance_due) || 0).toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-sm text-right text-gray-900">
                    {balance.age_period === 0 ? 'Current' : `${balance.age_period} days`}
                  </td>
                  <td className="px-4 py-3 text-sm text-center">
                    <div className="flex gap-2 justify-center">
                      <button
                        onClick={() => handleEdit(balance)}
                        className="text-blue-600 hover:text-blue-800 font-medium"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDelete(balance.id)}
                        className="text-red-600 hover:text-red-800 font-medium"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
