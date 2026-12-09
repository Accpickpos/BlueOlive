'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Layers, Loader } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import { MonthlySalesTable } from '@/components/stock-control/enquiries/MonthlySalesTable';
import { SalesPurchaseStatsTable } from '@/components/stock-control/enquiries/SalesPurchaseStatsTable';
import {
  DateRangeFields,
  DepartmentSelect,
  EnquiryHeader,
  Field,
  ShareBar,
  Toggle,
  YearField,
  money,
  pct,
  qty,
  shareOf,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

/**
 * Manual §3.3 [337.htm] — Sales Departments: monthly sales values for a
 * department, sales + purchase statistics for all departments, and a
 * period summary.
 */
export default function SalesByDepartmentPage() {
  const [view, setView] = useState<'monthly' | 'stats' | 'period'>('monthly');
  const [year, setYear] = useState(new Date().getFullYear());
  const [department, setDepartment] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const { data: departments = [] } = useQuery({
    queryKey: ['enquiry-departments'],
    queryFn: stockControlApi.enquiries.departments,
    staleTime: 10 * 60 * 1000,
  });

  const monthly = useQuery({
    queryKey: ['sales-by-department-monthly', year, department],
    queryFn: () =>
      stockControlApi.enquiries.salesByDepartmentMonthly({
        year,
        department: department ? Number(department) : undefined,
      }),
    enabled: view === 'monthly',
    staleTime: 30 * 1000,
  });

  const stats = useQuery({
    queryKey: ['sales-purchase-statistics', year],
    queryFn: () => stockControlApi.enquiries.salesPurchaseStatistics({ year }),
    enabled: view === 'stats',
    staleTime: 30 * 1000,
  });

  const period = useQuery({
    queryKey: ['sales-by-department', dateFrom, dateTo],
    queryFn: () =>
      stockControlApi.enquiries.salesByDepartment({
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      }),
    enabled: view === 'period',
    staleTime: 30 * 1000,
  });

  const rows = period.data || [];
  const totalValue = rows.reduce((s, r) => s + toNum(r.total_value), 0);
  const totalProfit = rows.reduce((s, r) => s + toNum(r.gross_profit), 0);
  const deptName = departments.find((d) => String(d.id) === department)?.name;

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Sales Departments" subtitle="Monthly sales analysis and year-to-date performance per department" />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="View">
            <Toggle
              value={view}
              onChange={setView}
              options={[
                { value: 'monthly', label: 'Monthly sales values' },
                { value: 'stats', label: 'Sales + purch statistics' },
                { value: 'period', label: 'All departments (period)' },
              ]}
            />
          </Field>
          {view === 'monthly' ? (
            <>
              <YearField value={year} onChange={setYear} />
              <DepartmentSelect value={department} onChange={setDepartment} allLabel="ALL departments" />
            </>
          ) : view === 'stats' ? (
            <YearField value={year} onChange={setYear} />
          ) : (
            <DateRangeFields
              from={dateFrom}
              to={dateTo}
              onChange={(f, t) => {
                setDateFrom(f);
                setDateTo(t);
              }}
            />
          )}
        </div>
      </Card>

      {view === 'monthly' ? (
        monthly.isLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : monthly.data ? (
          <MonthlySalesTable
            title={`${deptName || 'All departments'} — ${monthly.data.year}`}
            months={monthly.data.months}
            ytd={monthly.data.ytd}
          />
        ) : null
      ) : view === 'stats' ? (
        stats.isLoading ? (
          <div className="flex items-center justify-center h-32">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : stats.data ? (
          <div className="space-y-6">
            <SalesPurchaseStatsTable
              title={`ALL departments — ${stats.data.year}`}
              series={stats.data.all_departments}
              highlight
            />
            {stats.data.departments.length === 0 ? (
              <p className="text-gray-500 text-center py-12">No department activity in {stats.data.year}</p>
            ) : (
              stats.data.departments.map((d) => (
                <SalesPurchaseStatsTable
                  key={d.department_id ?? 'none'}
                  title={`${d.number != null ? `${d.number} — ` : ''}${d.name}`}
                  series={d}
                />
              ))
            )}
            <p className="text-xs text-gray-500 print:hidden">
              Opening stock is the quantity on hand and its value at cost price on the 1st of each month; the
              year total uses January&apos;s. Quantities are net of returns. Sales % of total is the department&apos;s share of all departments&apos; sales.
            </p>
          </div>
        ) : null
      ) : (
        <Card className="p-6">
          <h2 className="text-xl font-semibold mb-4 flex items-center">
            <Layers className="w-5 h-5 mr-2" />
            By Department
          </h2>
          {period.isLoading ? (
            <div className="flex items-center justify-center h-32">
              <Loader className="w-6 h-6 animate-spin text-blue-600" />
            </div>
          ) : rows.length === 0 ? (
            <p className="text-gray-500 text-center py-12">No sales in this period</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Department</th>
                    <th className={`text-right ${th}`}>Qty Sold</th>
                    <th className={`text-right ${th}`}>Value</th>
                    <th className={`text-right ${th}`}>Gross Profit</th>
                    <th className={`text-right ${th}`}>GP %</th>
                    <th className={`text-right ${th}`}>% of Total</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.department_id ?? 'none'}
                      className={`border-b hover:bg-gray-50 ${row.department_id ? 'cursor-pointer' : ''}`}
                      onClick={() => {
                        if (!row.department_id) return;
                        setDepartment(String(row.department_id));
                        setView('monthly');
                      }}
                    >
                      <td className={td}>{row.department__name || 'Unassigned'}</td>
                      <td className={`text-right ${td}`}>{qty(row.total_quantity)}</td>
                      <td className={`text-right ${td} font-medium`}>{money(row.total_value)}</td>
                      <td className={`text-right ${td}`}>{money(row.gross_profit)}</td>
                      <td className={`text-right ${td}`}>{pct(row.gross_profit_pct)}</td>
                      <td className={`text-right ${td}`}>
                        <ShareBar value={shareOf(row.total_value, totalValue)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td}>TOTAL</td>
                    <td className={`text-right ${td}`}>{qty(rows.reduce((s, r) => s + toNum(r.total_quantity), 0))}</td>
                    <td className={`text-right ${td}`}>{money(totalValue)}</td>
                    <td className={`text-right ${td}`}>{money(totalProfit)}</td>
                    <td className={`text-right ${td}`}>{pct(shareOf(totalProfit, totalValue))}</td>
                    <td className={`text-right ${td}`}>100%</td>
                  </tr>
                </tfoot>
              </table>
              <p className="text-xs text-gray-500 mt-3 print:hidden">Click a department for its monthly analysis.</p>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
