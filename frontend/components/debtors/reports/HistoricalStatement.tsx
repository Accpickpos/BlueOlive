'use client';

import { useRef, useState } from 'react';
import { Eye, Loader2, Search } from 'lucide-react';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import DebtorSearch, { type DebtorLookup } from '@/components/debtors/enquiries/DebtorSearch';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, type CellValue, type ReportDocument } from '@/lib/reportExport';

interface StatementTransaction {
  id: number;
  transaction_date: string;
  transaction_time?: string | null;
  transaction_type: string;
  transaction_number: string;
  total_amount: string | number;
  /** Effect on the balance: credits negative. */
  amount?: string | number;
}

interface StatementData {
  opening_balance: string | number;
  closing_balance: string | number;
  start_date: string;
  end_date: string;
  transactions: StatementTransaction[];
}

interface Line {
  txn: StatementTransaction;
  debit: number;
  credit: number;
  balance: number;
}

const TYPE_LABELS: Record<string, string> = {
  IN: 'Invoice',
  CN: 'Credit Note',
  CS: 'Cash Sale',
  CR: 'Cash Return',
  PM: 'Payment',
  RCP: 'Receipt',
  INT: 'Interest Charge',
  JD: 'Journal Debit',
  JC: 'Journal Credit',
  RF: 'Refund',
};

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => toIso(new Date());
const monthStartIso = () => `${todayIso().slice(0, 7)}-01`;
const fmtDate = (d: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA') : '');
const fmtTime = (t?: string | null) => (t ? t.slice(0, 5) : '');
const errorMessage = apiErrorText;

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const th = 'px-3 py-2 whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap';

export default function HistoricalStatement() {
  const [debtor, setDebtor] = useState<DebtorLookup | null>(null);
  const [startDate, setStartDate] = useState(monthStartIso);
  const [endDate, setEndDate] = useState(todayIso);
  const [statement, setStatement] = useState<StatementData | null>(null);
  const [shownFor, setShownFor] = useState<DebtorLookup | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [locateBy, setLocateBy] = useState<'number' | 'date'>('number');
  const [locateValue, setLocateValue] = useState('');
  const [locatedId, setLocatedId] = useState<number | null>(null);
  const [locateMsg, setLocateMsg] = useState('');
  const rowRefs = useRef(new Map<number, HTMLTableRowElement>());

  const rangeError = startDate && endDate && startDate > endDate ? 'Start date must be on or before the end date.' : '';

  const view = async () => {
    if (!debtor) return setError('Select an account first.');
    if (!startDate || !endDate) return setError('Enter a start and end date.');
    if (rangeError) return setError(rangeError);
    setLoading(true);
    setError('');
    setLocatedId(null);
    setLocateMsg('');
    try {
      const { data } = await api.get<StatementData>(
        `${ENDPOINTS.DEBTORS.ACCOUNTS}${debtor.account_number}/statement/`,
        { params: { start_date: startDate, end_date: endDate } }
      );
      setStatement(data);
      setShownFor(debtor);
    } catch (err) {
      setError(errorMessage(err, 'Failed to load transactions'));
    } finally {
      setLoading(false);
    }
  };

  const opening = Number(statement?.opening_balance || 0);
  const lines = (statement?.transactions ?? []).reduce<Line[]>((acc, txn) => {
    const amount = Number(txn.amount ?? txn.total_amount ?? 0);
    const previous = acc.length ? acc[acc.length - 1].balance : opening;
    acc.push({
      txn,
      debit: amount > 0 ? amount : 0,
      credit: amount < 0 ? -amount : 0,
      balance: previous + amount,
    });
    return acc;
  }, []);
  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);

  const locate = () => {
    const q = locateValue.trim();
    if (!q) return;
    const hit =
      locateBy === 'number'
        ? lines.find((l) => (l.txn.transaction_number || '').toLowerCase() === q.toLowerCase()) ??
          lines.find((l) => (l.txn.transaction_number || '').toLowerCase().includes(q.toLowerCase()))
        : lines.find((l) => l.txn.transaction_date >= q);
    if (!hit) {
      setLocatedId(null);
      setLocateMsg(locateBy === 'number' ? `No transaction number matching “${q}”.` : `No transactions on or after ${fmtDate(q)}.`);
      return;
    }
    setLocatedId(hit.txn.id);
    setLocateMsg(
      locateBy === 'date' && hit.txn.transaction_date !== q
        ? `Nothing on ${fmtDate(q)}; showing the next transaction (${fmtDate(hit.txn.transaction_date)}).`
        : ''
    );
    rowRefs.current.get(hit.txn.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const getReport = (): ReportDocument => {
    const money = (n: number) => (n ? fmtMoney(n) : '');
    const rows: CellValue[][] = [
      ['', fmtDate(statement?.start_date ?? ''), '', 'Opening balance', '', '', fmtMoney(opening)],
      ...lines.map((l) => [
        l.txn.transaction_number,
        fmtDate(l.txn.transaction_date),
        fmtTime(l.txn.transaction_time),
        TYPE_LABELS[l.txn.transaction_type] || l.txn.transaction_type,
        money(l.debit),
        money(l.credit),
        fmtMoney(l.balance),
      ]),
    ];
    return {
      title: 'Debtor Statement – Historical Transactions',
      fileName: `debtor-${shownFor?.account_number ?? ''}-transactions`,
      filters: [
        ['Account', `${shownFor?.account_number ?? ''} – ${shownFor?.name ?? ''}`],
        ['Period', `${fmtDate(statement?.start_date ?? '')} to ${fmtDate(statement?.end_date ?? '')}`],
      ],
      summary: [
        ['Opening balance', fmtMoney(opening)],
        ['Closing balance', fmtMoney(statement?.closing_balance)],
        ['Transactions', String(lines.length)],
      ],
      columns: [
        { label: 'Trans No' },
        { label: 'Date' },
        { label: 'Time' },
        { label: 'Type' },
        { label: 'Debit', align: 'right' },
        { label: 'Credit', align: 'right' },
        { label: 'Balance', align: 'right' },
      ],
      rows,
      totals: ['', '', '', 'Closing balance', fmtMoney(totalDebit), fmtMoney(totalCredit), fmtMoney(statement?.closing_balance)],
    };
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg shadow p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Start date</label>
            <input type="date" className={inputCls} value={startDate} max={endDate || todayIso()} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>End date</label>
            <input type="date" className={inputCls} value={endDate} min={startDate} max={todayIso()} onChange={(e) => setEndDate(e.target.value)} />
          </div>
        </div>
        {rangeError && <p className="text-sm text-red-600">{rangeError}</p>}

        <div>
          <label className={labelCls}>Account</label>
          <DebtorSearch onSelect={(d) => setDebtor(d)} onClear={() => setDebtor(null)} />
        </div>

        <div className="pt-4 border-t">
          <button
            onClick={view}
            disabled={!debtor || loading || !!rangeError}
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white px-4 py-2 rounded font-medium"
          >
            {loading ? <Loader2 size={18} className="animate-spin" /> : <Eye size={18} />}
            Show transactions
          </button>
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-800">{error}</div>}

      {statement && shownFor && (
        <div className="bg-white rounded-lg shadow p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h3 className="text-lg font-semibold">{shownFor.name}</h3>
              <p className="text-sm text-gray-600">
                Account {shownFor.account_number} · {fmtDate(statement.start_date)} to {fmtDate(statement.end_date)} · {lines.length} transaction(s)
              </p>
            </div>
            <ReportActions getReport={getReport} />
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className={labelCls}>Locate by</label>
              <select
                className={inputCls}
                value={locateBy}
                onChange={(e) => {
                  setLocateBy(e.target.value as typeof locateBy);
                  setLocateValue('');
                  setLocateMsg('');
                }}
              >
                <option value="number">Transaction number</option>
                <option value="date">Date</option>
              </select>
            </div>
            <div className="w-56">
              {locateBy === 'date' ? (
                <input
                  type="date"
                  className={inputCls}
                  value={locateValue}
                  min={statement.start_date}
                  max={statement.end_date}
                  onChange={(e) => setLocateValue(e.target.value)}
                />
              ) : (
                <input
                  className={inputCls}
                  value={locateValue}
                  placeholder="e.g. 000123"
                  onChange={(e) => setLocateValue(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && locate()}
                />
              )}
            </div>
            <button
              onClick={locate}
              disabled={!locateValue.trim()}
              className="flex items-center gap-2 border border-gray-300 hover:bg-gray-50 disabled:text-gray-400 px-3 py-2 rounded text-sm"
            >
              <Search size={16} />
              Locate
            </button>
            {locateMsg && <p className="text-sm text-amber-700 self-center">{locateMsg}</p>}
          </div>

          <div className="overflow-x-auto max-h-128 overflow-y-auto border rounded">
            <table className="w-full text-sm">
              <thead className="bg-gray-100 sticky top-0">
                <tr>
                  <th className={`${th} text-left`}>Trans No</th>
                  <th className={`${th} text-left`}>Date</th>
                  <th className={`${th} text-left`}>Time</th>
                  <th className={`${th} text-left`}>Type</th>
                  <th className={`${th} text-right`}>Debit</th>
                  <th className={`${th} text-right`}>Credit</th>
                  <th className={`${th} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b bg-gray-50 font-medium">
                  <td className={td} />
                  <td className={td}>{fmtDate(statement.start_date)}</td>
                  <td className={td} />
                  <td className={td} colSpan={3}>Opening balance</td>
                  <td className={`${td} text-right`}>{fmtMoney(opening)}</td>
                </tr>
                {lines.map(({ txn, debit, credit, balance }) => (
                  <tr
                    key={txn.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(txn.id, el);
                      else rowRefs.current.delete(txn.id);
                    }}
                    className={`border-b ${locatedId === txn.id ? 'bg-yellow-100 ring-2 ring-yellow-400' : 'hover:bg-gray-50'}`}
                  >
                    <td className={td}>{txn.transaction_number}</td>
                    <td className={td}>{fmtDate(txn.transaction_date)}</td>
                    <td className={td}>{fmtTime(txn.transaction_time)}</td>
                    <td className={td}>{TYPE_LABELS[txn.transaction_type] || txn.transaction_type}</td>
                    <td className={`${td} text-right`}>{debit ? fmtMoney(debit) : ''}</td>
                    <td className={`${td} text-right`}>{credit ? fmtMoney(credit) : ''}</td>
                    <td className={`${td} text-right ${balance < 0 ? 'text-red-600' : ''}`}>{fmtMoney(balance)}</td>
                  </tr>
                ))}
                {lines.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-gray-500">
                      No transactions in this period
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-gray-100 font-semibold border-t-2">
                  <td className={td} colSpan={4}>Closing balance</td>
                  <td className={`${td} text-right`}>{fmtMoney(totalDebit)}</td>
                  <td className={`${td} text-right`}>{fmtMoney(totalCredit)}</td>
                  <td className={`${td} text-right`}>{fmtMoney(statement.closing_balance)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
