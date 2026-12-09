'use client';

import { Fragment, useState } from 'react';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { apiRequest } from '@/lib/api';
import { SalesmanSelect, appendSalesmanParams, useSalesmen } from './SalesmanSelect';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type CellValue, type ReportColumn, type ReportDocument } from '@/lib/reportExport';

type AddressChoice = 'postal' | 'delivery' | 'both' | 'none';
type SortChoice = 'alpha' | 'numeric';

interface AccountRow {
  id: number;
  dno: number;
  name: string;
  contact: string;
  telephone: string;
  vat: string;
  salesman: string;
  postal_address?: string[];
  delivery_address?: string[];
  credit_limit?: string | number;
}

interface AccountGroup {
  key: string;
  salesman: string | null;
  rows: AccountRow[];
  count: number;
  credit_limit_total: string | number | null;
}

interface AccountDetailsData {
  address: AddressChoice;
  include_credit_limit: boolean;
  by_salesman: boolean;
  groups: AccountGroup[];
  count: number;
  credit_limit_total: string | number | null;
}

const ADDRESS_LABELS: Record<AddressChoice, string> = {
  postal: 'Postal',
  delivery: 'Delivery',
  both: 'Both',
  none: 'None',
};

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const errorText = apiErrorText;

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-2';
const thCls = 'px-3 py-2 font-semibold whitespace-nowrap text-left';
const tdCls = 'px-3 py-2 align-top';

function Step({ n, label, children }: { n: number; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className={labelCls}>
        <span className="inline-flex items-center justify-center w-5 h-5 mr-2 rounded-full bg-blue-600 text-white text-xs">
          {n}
        </span>
        {label}
      </label>
      {children}
    </div>
  );
}

function YesNo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <select className={inputCls} value={value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === 'yes')}>
      <option value="yes">Yes</option>
      <option value="no">No</option>
    </select>
  );
}

function Address({ lines }: { lines?: string[] }) {
  return (
    <div className="whitespace-pre-line min-w-40">
      {(lines ?? []).join('\n') || <span className="text-gray-400">—</span>}
    </div>
  );
}

export default function AccountDetailsReport() {
  const [address, setAddress] = useState<AddressChoice>('both');
  const [sort, setSort] = useState<SortChoice>('alpha');
  const [creditLimit, setCreditLimit] = useState(true);
  const [bySalesman, setBySalesman] = useState(false);
  // '' = not chosen yet, 'all' = every salesman, 'u:<id>' = user, 'a:<n>' = legacy number
  const [salesman, setSalesman] = useState('');
  const salesmen = useSalesmen();
  const salesmanLabel = salesmen.label;
  const [data, setData] = useState<AccountDetailsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Options the shown report was generated with (print/CSV headers use these).
  const [ranWith, setRanWith] = useState<{ sort: SortChoice; salesman: string }>({ sort: 'alpha', salesman: '' });

  const needsSalesman = bySalesman && !salesman;

  const run = async () => {
    if (needsSalesman) {
      setError('Select a salesman, or choose All salesmen.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        address,
        sort,
        credit_limit: creditLimit ? 'yes' : 'no',
        by_salesman: bySalesman ? 'yes' : 'no',
      });
      if (bySalesman) appendSalesmanParams(params, salesman);
      setData(unwrap<AccountDetailsData>(await apiRequest(`/api/v1/debtors/account-details/?${params}`)));
      setRanWith({ sort, salesman: bySalesman ? salesman : '' });
    } catch (err) {
      setError(errorText(err, 'Failed to load account details'));
    } finally {
      setLoading(false);
    }
  };

  // Columns follow the options the report was generated with.
  const showPostal = data?.address === 'postal' || data?.address === 'both';
  const showDelivery = data?.address === 'delivery' || data?.address === 'both';
  const showCredit = !!data?.include_credit_limit;
  const grouped = !!data?.by_salesman;

  const columns: ReportColumn[] = [
    { label: 'Account' },
    { label: 'Name' },
    { label: 'Contact' },
    { label: 'Telephone' },
    { label: 'VAT No.' },
    ...(grouped ? [] : [{ label: 'Salesman' }]),
    ...(showPostal ? [{ label: 'Postal Address' }] : []),
    ...(showDelivery ? [{ label: 'Delivery Address' }] : []),
    ...(showCredit ? [{ label: 'Credit Limit', align: 'right' as const }] : []),
  ];
  const cols = columns.length;

  const rowCells = (r: AccountRow, sep: string): CellValue[] => [
    r.dno,
    r.name,
    r.contact,
    r.telephone,
    r.vat,
    ...(grouped ? [] : [r.salesman]),
    ...(showPostal ? [(r.postal_address ?? []).join(sep)] : []),
    ...(showDelivery ? [(r.delivery_address ?? []).join(sep)] : []),
    ...(showCredit ? [fmtMoney(r.credit_limit)] : []),
  ];
  const labelRow = (text: string, credit?: string | number | null): CellValue[] => {
    const row: CellValue[] = Array(cols).fill('');
    row[1] = text;
    if (showCredit) row[cols - 1] = credit == null ? '' : fmtMoney(credit);
    return row;
  };

  const getReport = (): ReportDocument => {
    const rows: CellValue[][] = [];
    for (const g of data?.groups ?? []) {
      if (grouped) rows.push(labelRow(`Salesman: ${g.salesman}`));
      for (const r of g.rows) rows.push(rowCells(r, ', '));
      if (grouped) rows.push(labelRow(`Subtotal – ${g.salesman} (${g.count})`, g.credit_limit_total));
    }
    return {
      title: 'Debtors – Account Details',
      fileName: 'debtors-account-details',
      filters: [
        ['Address', data ? ADDRESS_LABELS[data.address] : ''],
        ['Order', ranWith.sort === 'alpha' ? 'Alphabetic' : 'Numeric'],
        ['Include credit limit', showCredit ? 'Yes' : 'No'],
        ['By salesman', grouped ? 'Yes' : 'No'],
        ...(grouped ? [['Salesman', salesmanLabel(ranWith.salesman)] as [string, string]] : []),
      ],
      summary: [
        ['Accounts', String(data?.count ?? 0)],
        ...(showCredit ? [['Total credit limit', fmtMoney(data?.credit_limit_total)] as [string, string]] : []),
      ],
      columns,
      rows,
      totals: data ? labelRow(`Total (${data.count} accounts)`, data.credit_limit_total) : undefined,
    };
  };

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <Step n={1} label="Address to print">
          <select className={inputCls} value={address} onChange={(e) => setAddress(e.target.value as AddressChoice)}>
            <option value="postal">Postal</option>
            <option value="delivery">Delivery</option>
            <option value="both">Both</option>
            <option value="none">None</option>
          </select>
        </Step>
        <Step n={2} label="Print order">
          <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as SortChoice)}>
            <option value="alpha">Alphabetic</option>
            <option value="numeric">Numeric</option>
          </select>
        </Step>
        <Step n={3} label="Include credit limit">
          <YesNo value={creditLimit} onChange={setCreditLimit} />
        </Step>
        <Step n={4} label="Report by salesman">
          <YesNo
            value={bySalesman}
            onChange={(v) => {
              setBySalesman(v);
              if (!v) setSalesman('');
            }}
          />
        </Step>
        {bySalesman && (
          <Step n={5} label="Salesman">
            <SalesmanSelect
              className={`${inputCls} ${needsSalesman ? 'border-amber-400' : ''}`}
              value={salesman}
              onChange={setSalesman}
              salesmen={salesmen}
              placeholder
            />
          </Step>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={run}
          disabled={loading || needsSalesman}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Loading…' : 'Generate Report'}
        </button>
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

      {data && (
        <div className="overflow-x-auto max-h-128 overflow-y-auto border rounded-lg">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b sticky top-0">
              <tr>
                {columns.map((c) => (
                  <th key={c.label} className={`${thCls} ${c.align === 'right' ? 'text-right' : ''}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.count === 0 ? (
                <tr>
                  <td colSpan={cols} className="px-3 py-8 text-center text-gray-500">
                    No accounts match these options
                  </td>
                </tr>
              ) : (
                data.groups.map((g) => (
                  <Fragment key={g.key}>
                    {grouped && (
                      <tr className="bg-blue-50 border-b">
                        <td colSpan={cols} className={`${tdCls} font-semibold text-blue-900`}>
                          Salesman: {g.salesman}
                        </td>
                      </tr>
                    )}
                    {g.rows.map((r) => (
                      <tr key={r.id} className="border-b hover:bg-gray-50">
                        <td className={tdCls}>{r.dno}</td>
                        <td className={tdCls}>{r.name}</td>
                        <td className={tdCls}>{r.contact}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>{r.telephone}</td>
                        <td className={tdCls}>{r.vat}</td>
                        {!grouped && <td className={tdCls}>{r.salesman}</td>}
                        {showPostal && (
                          <td className={tdCls}>
                            <Address lines={r.postal_address} />
                          </td>
                        )}
                        {showDelivery && (
                          <td className={tdCls}>
                            <Address lines={r.delivery_address} />
                          </td>
                        )}
                        {showCredit && <td className={`${tdCls} text-right`}>{fmtMoney(r.credit_limit)}</td>}
                      </tr>
                    ))}
                    {grouped && (
                      <tr className="bg-gray-50 border-b-2 font-semibold">
                        <td colSpan={showCredit ? cols - 1 : cols} className={tdCls}>
                          Subtotal – {g.salesman} ({g.count})
                        </td>
                        {showCredit && <td className={`${tdCls} text-right`}>{fmtMoney(g.credit_limit_total)}</td>}
                      </tr>
                    )}
                  </Fragment>
                ))
              )}
            </tbody>
            {data.count > 0 && (
              <tfoot className="bg-gray-100 font-bold border-t-2">
                <tr>
                  <td colSpan={showCredit ? cols - 1 : cols} className={tdCls}>
                    Total ({data.count} accounts)
                  </td>
                  {showCredit && <td className={`${tdCls} text-right`}>{fmtMoney(data.credit_limit_total)}</td>}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
