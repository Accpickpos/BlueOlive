'use client';

import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ReportActions } from '@/components/reports/ReportActions';
import { SelectField, TextField, YES_NO } from '@/components/reports/ReportFields';
import { apiRequest } from '@/lib/api';
import { fmtMoney, fmtNum, type ReportColumn, type ReportDocument } from '@/lib/reportExport';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';

type Amount = string | number;
type ReportType = 'tax_analysis' | 'ytd' | 'detailed' | 'by_date';

interface Category {
  number: number;
  name: string;
}

interface TaxAnalysisData {
  report: 'tax_analysis';
  report_date: string;
  rows: (Category & { mtd_value: Amount; mtd_tax: Amount; ytd_value: Amount })[];
  totals: { mtd_value: Amount; mtd_tax: Amount; ytd_value: Amount };
}

interface YtdData {
  report: 'ytd';
  year: number;
  months: string[];
  rows: (Category & { months: Amount[]; total: Amount })[];
  totals: { months: Amount[]; total: Amount };
}

interface Amounts {
  value: Amount;
  tax: Amount;
  total: Amount;
}

interface TransactionsData {
  report: 'detailed' | 'by_date';
  start_date: string;
  end_date: string;
  groups: (Amounts & {
    category: Category | null;
    transactions: (Amounts & {
      date: string;
      transaction_number: string;
      supplier_name: string;
      category_number: number;
      category_name: string;
    })[];
  })[];
  totals: Amounts;
}

type ReportData = TaxAnalysisData | YtdData | TransactionsData;

interface Table {
  columns: ReportColumn[];
  rows: { cells: string[]; subtotal?: boolean }[];
  totals: string[];
}

/** A generated report, with the options it was generated with. */
interface Result {
  data: ReportData;
  table: Table;
  title: string;
  filters: [string, string][];
}

const REPORTS: [ReportType, string][] = [
  ['tax_analysis', 'Expense tax analysis'],
  ['ytd', 'Expense analysis YTD'],
  ['detailed', 'Detailed transactions'],
  ['by_date', 'Categories by date'],
];
const SORTS: [string, string][] = [
  ['alpha', 'Alphabetic'],
  ['numeric', 'Numeric'],
];

const cellCls = 'px-3 py-2 whitespace-nowrap';
const alignCls = (c: ReportColumn) => (c.align === 'right' ? 'text-right' : 'text-left');

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => toIso(new Date());
const monthStart = () => `${today().slice(0, 7)}-01`;
const monthEnd = () => {
  const now = new Date();
  return toIso(new Date(now.getFullYear(), now.getMonth() + 1, 0));
};
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA');
const right = (label: string): ReportColumn => ({ label, align: 'right' });
const categoryLabel = (c: Category) => `${c.number} – ${c.name}`;
const amountCells = (a: Amounts) => [fmtMoney(a.value), fmtMoney(a.tax), fmtMoney(a.total)];

function buildTable(data: ReportData, totalsOnly: boolean): Table {
  if (data.report === 'tax_analysis') {
    const cells = (r: TaxAnalysisData['totals']) => [
      fmtMoney(r.mtd_value),
      fmtMoney(r.mtd_tax),
      fmtMoney(r.ytd_value),
    ];
    return {
      columns: [{ label: 'Expense Category' }, right('MTD Value'), right('MTD Tax'), right('YTD Value')],
      rows: data.rows.map((r) => ({ cells: [categoryLabel(r), ...cells(r)] })),
      totals: ['Total', ...cells(data.totals)],
    };
  }

  if (data.report === 'ytd') {
    // Plain numbers: up to 13 amount columns have to fit on a page.
    const cells = (r: YtdData['totals']) => [...r.months, r.total].map((v) => fmtNum(v));
    return {
      columns: [
        { label: 'Expense Category' },
        ...data.months.map((m) => right(m.slice(0, 3))),
        right('YTD'),
      ],
      rows: data.rows.map((r) => ({ cells: [categoryLabel(r), ...cells(r)] })),
      totals: ['Total', ...cells(data.totals)],
    };
  }

  const amountColumns = [right('Value'), right('Tax'), right('Total')];
  if (totalsOnly) {
    return {
      columns: [{ label: 'Expense Category' }, ...amountColumns],
      rows: data.groups.map((g) => ({
        cells: [g.category ? categoryLabel(g.category) : '', ...amountCells(g)],
      })),
      totals: ['Grand total', ...amountCells(data.totals)],
    };
  }
  return {
    columns: [
      { label: 'Date' },
      { label: 'Trans No' },
      { label: 'Supplier Name' },
      { label: 'Expense Category' },
      ...amountColumns,
    ],
    rows: data.groups.flatMap((g) => [
      ...g.transactions.map((t) => ({
        cells: [
          fmtDate(t.date),
          t.transaction_number,
          t.supplier_name,
          categoryLabel({ number: t.category_number, name: t.category_name }),
          ...amountCells(t),
        ],
      })),
      ...(g.category
        ? [{ cells: ['', '', '', `Sub-total ${g.category.name}`, ...amountCells(g)], subtotal: true }]
        : []),
    ]),
    totals: ['', '', '', 'Grand total', ...amountCells(data.totals)],
  };
}

export default function ExpenseTaxReport({ onBack }: { onBack: () => void }) {
  const [report, setReport] = useState<ReportType>('tax_analysis');
  const [reportDate, setReportDate] = useState(today);
  const [sort, setSort] = useState('alpha');
  const [includeZero, setIncludeZero] = useState('no');
  const [order, setOrder] = useState('chronological');
  const [period, setPeriod] = useState('current');
  const [output, setOutput] = useState('detailed');
  const [startDate, setStartDate] = useState(monthStart);
  const [endDate, setEndDate] = useState(today);
  const [startCategory, setStartCategory] = useState('');
  const [stopCategory, setStopCategory] = useState('');

  const [categories, setCategories] = useState<Category[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest('/api/creditors/expense-categories/')
      .then((res) => {
        const list: { number: number; category_name: string }[] = res.data.results;
        setCategories(
          list.map((c) => ({ number: c.number, name: c.category_name })).sort((a, b) => a.number - b.number)
        );
      })
      .catch((err) => setError(apiErrorText(err, 'Failed to load expense categories')));
  }, []);

  const isSummary = report === 'tax_analysis' || report === 'ytd';
  const hasDates = report === 'by_date' || (report === 'detailed' && order === 'chronological');
  const hasCategories =
    report === 'tax_analysis' || report === 'by_date' || (report === 'detailed' && order === 'category');
  const currentOnly = report === 'by_date' && period === 'current';

  const changeReport = (next: ReportType) => {
    setReport(next);
    setResult(null);
    setError('');
  };

  const changePeriod = (next: string) => {
    setPeriod(next);
    if (next === 'current') {
      setStartDate(monthStart());
      setEndDate(today());
    }
  };

  const run = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ report });
      if (report === 'tax_analysis') params.set('report_date', reportDate);
      if (isSummary) {
        params.set('sort', sort);
        params.set('include_zero', includeZero);
      }
      if (report === 'detailed') params.set('order', order);
      if (report === 'by_date') {
        params.set('period', period);
        params.set('output', output);
      }
      if (hasDates) {
        params.set('start_date', startDate);
        params.set('end_date', endDate);
      }
      if (hasCategories) {
        params.set('start_category', startCategory);
        params.set('stop_category', stopCategory);
      }
      const data: ReportData = (await apiRequest(`/api/creditors/reports/expense_tax/?${params}`)).data;

      const filters: [string, string][] = [];
      if (data.report === 'tax_analysis') filters.push(['Date', fmtDate(data.report_date)]);
      else if (data.report === 'ytd') filters.push(['Year', String(data.year)]);
      else filters.push(['Period', `${fmtDate(data.start_date)} to ${fmtDate(data.end_date)}`]);
      if (hasCategories) filters.push(['Categories', `${startCategory || 'First'} to ${stopCategory || 'Last'}`]);
      if (isSummary) {
        filters.push(['Order', sort === 'numeric' ? 'Numeric' : 'Alphabetic']);
        filters.push(['Include zero expenses', includeZero === 'yes' ? 'Yes' : 'No']);
      }
      setResult({
        data,
        table: buildTable(data, report === 'by_date' && output === 'totals'),
        title: REPORTS.find(([value]) => value === report)?.[1] ?? '',
        filters,
      });
    } catch (err) {
      setResult(null);
      setError(apiErrorText(err, 'Failed to load the expense report'));
    } finally {
      setLoading(false);
    }
  };

  const getReport = (): ReportDocument => {
    if (!result) throw new Error('Report has not been generated');
    return {
      title: `Creditors – ${result.title}`,
      fileName: `creditors-${result.data.report.replace('_', '-')}-expenses`,
      filters: result.filters,
      columns: result.table.columns,
      rows: result.table.rows.map((r) => r.cells),
      totals: result.table.totals,
    };
  };

  const categoryOptions = (blank: string): [string, string][] => [
    ['', blank],
    ...categories.map((c): [string, string] => [String(c.number), categoryLabel(c)]),
  ];
  const table = result?.table;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-3xl font-bold">Expense & Tax Report</h1>
          <p className="text-gray-600">Expense analysis and tax details</p>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-6 space-y-4">
        <div className="flex flex-wrap gap-6">
          {REPORTS.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-sm font-medium">
              <input
                type="radio"
                name="expense-report"
                checked={report === value}
                onChange={() => changeReport(value)}
              />
              {label}
            </label>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {report === 'tax_analysis' && (
            <TextField
              id="report-date"
              label="Date on report"
              type="date"
              value={reportDate}
              onChange={setReportDate}
            />
          )}
          {isSummary && (
            <>
              <SelectField id="sort" label="Order" value={sort} onChange={setSort} options={SORTS} />
              <SelectField
                id="include-zero"
                label="Include zero expenses"
                value={includeZero}
                onChange={setIncludeZero}
                options={YES_NO}
              />
            </>
          )}
          {report === 'detailed' && (
            <SelectField
              id="order"
              label="Order"
              value={order}
              onChange={setOrder}
              options={[
                ['chronological', 'Chronological'],
                ['category', 'Expense category (current month)'],
              ]}
            />
          )}
          {report === 'by_date' && (
            <>
              <SelectField
                id="period"
                label="Period"
                value={period}
                onChange={changePeriod}
                options={[
                  ['current', 'Current'],
                  ['historical', 'Historical'],
                ]}
              />
              <SelectField
                id="output"
                label="Detailed or totals"
                value={output}
                onChange={setOutput}
                options={[
                  ['detailed', 'Detailed'],
                  ['totals', 'Totals'],
                ]}
              />
            </>
          )}
          {hasDates && (
            <>
              <TextField
                id="start-date"
                label="Start date"
                type="date"
                min={currentOnly ? monthStart() : undefined}
                max={currentOnly ? monthEnd() : undefined}
                value={startDate}
                onChange={setStartDate}
              />
              <TextField
                id="end-date"
                label="Stop date"
                type="date"
                min={currentOnly ? monthStart() : undefined}
                max={currentOnly ? monthEnd() : undefined}
                value={endDate}
                onChange={setEndDate}
              />
            </>
          )}
          {hasCategories && (
            <>
              <SelectField
                id="start-category"
                label="Start at category"
                value={startCategory}
                onChange={setStartCategory}
                options={categoryOptions('First')}
              />
              <SelectField
                id="stop-category"
                label="Stop at category"
                value={stopCategory}
                onChange={setStopCategory}
                options={categoryOptions('Last')}
              />
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
          <Button onClick={run} disabled={loading}>
            {loading ? 'Loading…' : 'Generate Report'}
          </Button>
          {table && (
            <ReportActions className="ml-auto" getReport={getReport} disabled={table.rows.length === 0} />
          )}
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
            <p className="text-red-800 text-sm">{error}</p>
          </div>
        )}

        {result && table && (
          <>
            <p className="text-sm text-gray-600">
              {result.filters.map(([label, value]) => `${label}: ${value}`).join(' · ')}
            </p>
            <div className="overflow-x-auto border rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b">
                  <tr>
                    {table.columns.map((c) => (
                      <th key={c.label} className={`${cellCls} font-semibold ${alignCls(c)}`}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.length === 0 && (
                    <tr>
                      <td colSpan={table.columns.length} className="px-3 py-8 text-center text-gray-500">
                        No expenses match these options
                      </td>
                    </tr>
                  )}
                  {table.rows.map((row, i) => (
                    <tr key={i} className={`border-b ${row.subtotal ? 'bg-gray-50 font-semibold' : 'hover:bg-gray-50'}`}>
                      {row.cells.map((cell, j) => (
                        <td key={table.columns[j].label} className={`${cellCls} ${alignCls(table.columns[j])}`}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {table.rows.length > 0 && (
                  <tfoot className="bg-gray-100 font-bold border-t-2">
                    <tr>
                      {table.totals.map((cell, j) => (
                        <td key={table.columns[j].label} className={`${cellCls} ${alignCls(table.columns[j])}`}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
