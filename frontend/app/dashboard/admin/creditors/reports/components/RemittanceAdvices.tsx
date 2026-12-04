'use client';

import { useState } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CreditorPicker } from '@/components/creditors/CreditorPicker';
import { SelectField, TextField, YES_NO } from '@/components/reports/ReportFields';
import { apiRequest } from '@/lib/api';
import { fmtMoney } from '@/lib/reportExport';
import {
  AGEING_LABELS,
  fmtDate,
  moneyOrBlank,
  printRemittances,
  type RemittanceAdvice,
  type RemittanceData,
} from '@/lib/remittancePrint';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';

type RemittanceType = RemittanceData['type'];
type YesNoValue = 'yes' | 'no';

const TYPES: [RemittanceType, string][] = [
  ['current', 'Current period'],
  ['historical', 'Historical transactions'],
  ['monthly', 'Monthly remittance advices'],
];

const cellCls = 'px-3 py-2 whitespace-nowrap';

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => toIso(new Date());
const monthStart = () => `${today().slice(0, 7)}-01`;
/** The last completed month, as YYYY-MM. */
const lastMonth = () => {
  const now = new Date();
  return toIso(new Date(now.getFullYear(), now.getMonth() - 1, 1)).slice(0, 7);
};

function AdvicePreview({ advice, additional }: { advice: RemittanceAdvice; additional: boolean }) {
  const { supplier, sections, ageing } = advice;
  const labelSpan = additional ? 5 : 4;
  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {supplier.account_number} – {supplier.name}
        </h2>
        {supplier.our_account_number && (
          <p className="text-sm text-gray-600">Our account: {supplier.our_account_number}</p>
        )}
      </div>
      {sections.map((section) => (
        <div key={section.label} className="overflow-x-auto border rounded-lg">
          <table className="w-full text-sm">
            <caption className="text-left px-3 py-2 font-semibold">{section.label}</caption>
            <thead className="bg-gray-50 border-y text-left">
              <tr>
                <th className={cellCls}>Date</th>
                <th className={cellCls}>Type</th>
                <th className={cellCls}>Number</th>
                <th className={cellCls}>Reference</th>
                {additional && <th className={cellCls}>Additional Reference</th>}
                <th className={`${cellCls} text-right`}>Charges</th>
                <th className={`${cellCls} text-right`}>Payments / Credits</th>
                <th className={`${cellCls} text-right`}>Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b font-medium">
                <td className={cellCls} colSpan={labelSpan + 2}>
                  Opening balance
                </td>
                <td className={`${cellCls} text-right`}>{fmtMoney(section.opening_balance)}</td>
              </tr>
              {section.lines.map((line, i) => (
                <tr key={i} className="border-b hover:bg-gray-50">
                  <td className={cellCls}>{fmtDate(line.date)}</td>
                  <td className={cellCls}>{line.type_label}</td>
                  <td className={cellCls}>{line.transaction_number}</td>
                  <td className={cellCls}>{line.reference}</td>
                  {additional && <td className="px-3 py-2">{line.additional_reference}</td>}
                  <td className={`${cellCls} text-right`}>{moneyOrBlank(line.charges)}</td>
                  <td className={`${cellCls} text-right`}>{moneyOrBlank(line.credits)}</td>
                  <td className={`${cellCls} text-right`}>{fmtMoney(line.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-gray-100 font-bold">
              <tr>
                <td className={cellCls} colSpan={labelSpan}>
                  Closing balance
                </td>
                <td className={`${cellCls} text-right`}>{moneyOrBlank(section.total_charges)}</td>
                <td className={`${cellCls} text-right`}>{moneyOrBlank(section.total_credits)}</td>
                <td className={`${cellCls} text-right`}>{fmtMoney(section.closing_balance)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ))}
      {ageing && (
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {AGEING_LABELS.map(([key, label]) => (
            <div key={key}>
              <p className="text-gray-600">{label}</p>
              <p className="font-semibold">{fmtMoney(ageing[key])}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function RemittanceAdvices({ onBack }: { onBack: () => void }) {
  const [type, setType] = useState<RemittanceType>('current');
  // Current period
  const [remittanceDate, setRemittanceDate] = useState(today);
  const [additionalRef, setAdditionalRef] = useState<YesNoValue>('no');
  const [includeZero, setIncludeZero] = useState<YesNoValue>('no');
  const [sort, setSort] = useState('alpha');
  const [startAccount, setStartAccount] = useState('');
  const [stopAccount, setStopAccount] = useState('');
  // Historical and monthly
  const [supplier, setSupplier] = useState<{ id: number; account_number: string; name: string } | null>(null);
  const [startDate, setStartDate] = useState(monthStart);
  const [endDate, setEndDate] = useState(today);
  const [startMonth, setStartMonth] = useState(lastMonth);
  const [endMonth, setEndMonth] = useState(lastMonth);
  const [includeCurrent, setIncludeCurrent] = useState<YesNoValue>('no');

  const [data, setData] = useState<RemittanceData | null>(null);
  const [busy, setBusy] = useState<'load' | 'print' | null>(null);
  const [error, setError] = useState('');

  const options = (): Record<string, string> => {
    if (type === 'current') {
      return {
        remittance_date: remittanceDate,
        additional_reference: additionalRef,
        include_zero: includeZero,
        sort,
        start_account: startAccount.trim(),
        stop_account: stopAccount.trim(),
      };
    }
    const supplier_id = String(supplier?.id ?? '');
    return type === 'historical'
      ? { supplier_id, start_date: startDate, end_date: endDate }
      : { supplier_id, start_month: startMonth, end_month: endMonth, include_current: includeCurrent };
  };

  const changeType = (next: RemittanceType) => {
    setType(next);
    setData(null);
    setError('');
  };

  const run = async () => {
    setBusy('load');
    setError('');
    try {
      const params = new URLSearchParams({ type, ...options() });
      const response = await apiRequest(`/api/creditors/reports/remittance_advices/?${params}`);
      setData(response.data);
    } catch (err) {
      setData(null);
      setError(apiErrorText(err, 'Failed to load remittance advices'));
    } finally {
      setBusy(null);
    }
  };

  const print = async () => {
    if (!data) return;
    setBusy('print');
    setError('');
    try {
      await printRemittances(data);
    } catch (err) {
      setError(apiErrorText(err, 'Failed to print remittance advices'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Remittance Advices</h1>
          <p className="text-gray-600">Print remittance advices for suppliers</p>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-6 space-y-4">
        <div className="flex flex-wrap gap-6">
          {TYPES.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-sm font-medium">
              <input
                type="radio"
                name="remittance-type"
                checked={type === value}
                onChange={() => changeType(value)}
              />
              {label}
            </label>
          ))}
        </div>

        {type !== 'current' && (
          <div>
            <CreditorPicker
              label="Creditor account"
              placeholder="Search by supplier number or name..."
              onSelect={(c) => {
                setSupplier(c);
                setData(null);
              }}
            />
            {supplier && (
              <p className="mt-2 text-sm text-gray-600">
                Selected: {supplier.account_number} – {supplier.name}
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {type === 'current' && (
            <>
              <TextField
                id="remittance-date"
                label="Date on remittance"
                type="date"
                value={remittanceDate}
                onChange={setRemittanceDate}
              />
              <SelectField
                id="additional-ref"
                label="Print additional reference"
                value={additionalRef}
                onChange={(v) => setAdditionalRef(v as YesNoValue)}
                options={YES_NO}
              />
              <SelectField
                id="include-zero"
                label="Include zero balances"
                value={includeZero}
                onChange={(v) => setIncludeZero(v as YesNoValue)}
                options={YES_NO}
              />
              <SelectField
                id="sort"
                label="Order"
                value={sort}
                onChange={setSort}
                options={[
                  ['alpha', 'Alphabetic'],
                  ['numeric', 'Numeric'],
                ]}
              />
              <TextField
                id="start-account"
                label="Start account"
                placeholder="First"
                maxLength={4}
                value={startAccount}
                onChange={setStartAccount}
              />
              <TextField
                id="stop-account"
                label="Stop account"
                placeholder="Last"
                maxLength={4}
                value={stopAccount}
                onChange={setStopAccount}
              />
            </>
          )}
          {type === 'historical' && (
            <>
              <TextField id="start-date" label="Start date" type="date" value={startDate} onChange={setStartDate} />
              <TextField id="end-date" label="End date" type="date" value={endDate} onChange={setEndDate} />
            </>
          )}
          {type === 'monthly' && (
            <>
              <TextField
                id="start-month"
                label="Start month"
                type="month"
                placeholder="YYYY-MM"
                max={lastMonth()}
                value={startMonth}
                onChange={setStartMonth}
              />
              <TextField
                id="end-month"
                label="End month"
                type="month"
                placeholder="YYYY-MM"
                max={lastMonth()}
                value={endMonth}
                onChange={setEndMonth}
              />
              <SelectField
                id="include-current"
                label="Include current period at bottom of ledger"
                value={includeCurrent}
                onChange={(v) => setIncludeCurrent(v as YesNoValue)}
                options={YES_NO}
              />
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
          <Button onClick={run} disabled={busy !== null || (type !== 'current' && !supplier)}>
            {busy === 'load' ? 'Loading…' : 'Generate'}
          </Button>
          {data && (
            <>
              <p className="text-sm text-gray-600">{data.count} remittance advice(s)</p>
              <Button
                variant="outline"
                className="ml-auto"
                onClick={print}
                disabled={busy !== null || data.count === 0}
              >
                <Printer className="w-4 h-4 mr-2" />
                Print
              </Button>
            </>
          )}
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
            <p className="text-red-800 text-sm">{error}</p>
          </div>
        )}
        {data?.count === 0 && <p className="text-sm text-gray-500">No accounts match these options</p>}
      </div>

      {data?.advices.map((advice) => (
        <AdvicePreview
          key={advice.supplier.id}
          advice={advice}
          additional={data.include_additional_reference}
        />
      ))}
    </div>
  );
}
