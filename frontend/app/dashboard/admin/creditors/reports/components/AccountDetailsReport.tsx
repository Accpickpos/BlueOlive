'use client';

import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ReportActions } from '@/components/reports/ReportActions';
import { apiRequest } from '@/lib/api';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import type { ReportDocument } from '@/lib/reportExport';

type AddressChoice = 'postal' | 'delivery' | 'none';
type SortChoice = 'alpha' | 'numeric';

interface Account {
  id: number;
  account_number: string;
  name: string;
  contact_person: string;
  telephone: string;
  fax: string;
  email: string;
  address?: string[];
  banking_details?: { bank_name: string; branch_code: string; account_number: string };
}

interface ReportData {
  address: AddressChoice;
  sort: SortChoice;
  include_banking: boolean;
  count: number;
  accounts: Account[];
}

const ADDRESS_LABELS: Record<AddressChoice, string> = {
  postal: 'Postal',
  delivery: 'Delivery',
  none: 'None',
};
const SORT_LABELS: Record<SortChoice, string> = { alpha: 'Alphabetic', numeric: 'Numeric' };

const inputCls =
  'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-2';

/** Columns follow the options the report was generated with, not the current selections. */
function buildTable(data: ReportData) {
  const columns = [
    'Account',
    'Name',
    'Contact',
    'Telephone',
    'Fax',
    'Email',
    ...(data.address !== 'none' ? [`${ADDRESS_LABELS[data.address]} Address`] : []),
    ...(data.include_banking ? ['Bank', 'Branch Code', 'Bank Account'] : []),
  ];
  const rows = data.accounts.map((a) => [
    a.account_number,
    a.name,
    a.contact_person,
    a.telephone,
    a.fax,
    a.email,
    ...(data.address !== 'none' ? [(a.address ?? []).join(', ')] : []),
    ...(data.include_banking
      ? [
          a.banking_details?.bank_name ?? '',
          a.banking_details?.branch_code ?? '',
          a.banking_details?.account_number ?? '',
        ]
      : []),
  ]);
  return { columns, rows };
}

export default function AccountDetailsReport({ onBack }: { onBack: () => void }) {
  const [address, setAddress] = useState<AddressChoice>('postal');
  const [sort, setSort] = useState<SortChoice>('alpha');
  const [banking, setBanking] = useState<'yes' | 'no'>('no');
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ address, sort, banking });
      const response = await apiRequest(`/api/creditors/reports/account_details/?${params}`);
      setData(response.data);
    } catch (err) {
      setData(null);
      setError(apiErrorText(err, 'Failed to load account details'));
    } finally {
      setLoading(false);
    }
  };

  const table = data && buildTable(data);

  const getReport = (): ReportDocument => {
    if (!data || !table) throw new Error('Report has not been generated');
    return {
      title: 'Creditors – Account Details',
      fileName: 'creditors-account-details',
      filters: [
        ['Address', ADDRESS_LABELS[data.address]],
        ['Order', SORT_LABELS[data.sort]],
        ['Include banking details', data.include_banking ? 'Yes' : 'No'],
      ],
      columns: table.columns.map((label) => ({ label })),
      rows: table.rows,
    };
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Account Details Report</h1>
          <p className="text-gray-600">Contact, address and banking details for active suppliers</p>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="address" className={labelCls}>
              Which address
            </label>
            <select
              id="address"
              className={inputCls}
              value={address}
              onChange={(e) => setAddress(e.target.value as AddressChoice)}
            >
              <option value="postal">Postal</option>
              <option value="delivery">Delivery</option>
              <option value="none">None</option>
            </select>
          </div>
          <div>
            <label htmlFor="sort" className={labelCls}>
              Order
            </label>
            <select
              id="sort"
              className={inputCls}
              value={sort}
              onChange={(e) => setSort(e.target.value as SortChoice)}
            >
              <option value="alpha">Alphabetic</option>
              <option value="numeric">Numeric</option>
            </select>
          </div>
          <div>
            <label htmlFor="banking" className={labelCls}>
              Include banking details
            </label>
            <select
              id="banking"
              className={inputCls}
              value={banking}
              onChange={(e) => setBanking(e.target.value as 'yes' | 'no')}
            >
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
          <Button onClick={run} disabled={loading}>
            {loading ? 'Loading…' : 'Generate Report'}
          </Button>
          {data && (
            <>
              <p className="text-sm text-gray-600">{data.count} account(s)</p>
              <ReportActions className="ml-auto" getReport={getReport} disabled={data.count === 0} />
            </>
          )}
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
            <p className="text-red-800 text-sm">{error}</p>
          </div>
        )}

        {data && table && (
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  {table.columns.map((label) => (
                    <th key={label} className="px-3 py-2 font-semibold whitespace-nowrap text-left">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.count === 0 && (
                  <tr>
                    <td colSpan={table.columns.length} className="px-3 py-8 text-center text-gray-500">
                      No active suppliers found
                    </td>
                  </tr>
                )}
                {table.rows.map((cells, i) => (
                  <tr key={data.accounts[i].id} className="border-b hover:bg-gray-50">
                    {cells.map((cell, j) => (
                      <td key={table.columns[j]} className="px-3 py-2 align-top">
                        {cell || <span className="text-gray-400">—</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
