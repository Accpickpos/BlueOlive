'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { ArrowLeft, Users, Percent, Loader } from 'lucide-react';
import Link from 'next/link';
import { ReportActions } from '@/components/reports/ReportActions';
import { fmtMoney, fmtNum, fmtPct, type ReportDocument } from '@/lib/reportExport';
import { stockControlApi } from '@/lib/stockControlApi';
import { num, money, fixed } from '@/lib/format';

const ALL = 'all';

export default function AreaSalesmanReportPage() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [selectedArea, setSelectedArea] = useState(ALL);

  const years = Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['area-analysis', year, selectedArea],
    queryFn: () =>
      stockControlApi.enquiries.areaAnalysis({
        year,
        area: selectedArea === ALL ? undefined : selectedArea,
      }),
    staleTime: 0,
    refetchInterval: 30 * 1000,
    refetchOnWindowFocus: true,
  });

  const rows = (data?.rows || []).map((r) => ({
    key: `${r.area ?? 'none'}-${r.salesman ?? 'unassigned'}`,
    area: r.area,
    areaName: r.area_name,
    salesman: r.salesman_name,
    sales: num(r.total_value),
    cost: num(r.total_cost),
    profit: num(r.gross_profit),
    quantity: num(r.total_quantity),
    margin: num(r.gross_profit_pct),
  }));

  const totals = rows.reduce(
    (acc, d) => ({
      sales: acc.sales + d.sales,
      profit: acc.profit + d.profit,
      quantity: acc.quantity + d.quantity,
    }),
    { sales: 0, profit: 0, quantity: 0 }
  );
  const totalMargin = totals.sales > 0 ? (totals.profit / totals.sales) * 100 : 0;
  const salesmanCount = new Set(rows.map((r) => r.salesman)).size;

  const areaSummary = Object.values(
    rows.reduce<Record<string, { key: string; name: string; sales: number; salesmen: number }>>(
      (acc, r) => {
        const key = String(r.area ?? 'none');
        acc[key] ??= { key, name: r.areaName, sales: 0, salesmen: 0 };
        acc[key].sales += r.sales;
        acc[key].salesmen += 1;
        return acc;
      },
      {}
    )
  ).sort((a, b) => b.sales - a.sales);


  const getReport = (): ReportDocument => ({
    title: 'Area / Salesman Report',
    fileName: `area-salesman-${year}`,
    filters: [
      ['Year', String(year)],
      ['Area', selectedArea === ALL ? 'All areas' : selectedArea === 'none' ? 'No area / cash' : (data?.areas.find((a) => String(a.area) === selectedArea)?.name ?? selectedArea)],
    ],
    summary: [
      ['Total sales', fmtMoney(totals.sales)],
      ['Gross profit', fmtMoney(totals.profit)],
      ['Margin', fmtPct(totalMargin)],
      ['Salesmen', String(salesmanCount)],
    ],
    columns: [
      { label: 'Area' }, { label: 'Salesman' }, { label: 'Qty Sold', align: 'right' },
      { label: 'Sales', align: 'right' }, { label: 'Gross Profit', align: 'right' }, { label: 'Margin', align: 'right' },
    ],
    rows: rows.map((r) => [r.areaName, r.salesman, fmtNum(r.quantity), fmtMoney(r.sales), fmtMoney(r.profit), fmtPct(r.margin)]),
    totals: ['TOTAL', '', fmtNum(totals.quantity), fmtMoney(totals.sales), fmtMoney(totals.profit), fmtPct(totalMargin)],
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/dashboard/admin/stock-control/reports">
          <Button variant="outline" size="sm">
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back
          </Button>
        </Link>
        <div>
          <h1 className="text-3xl font-bold">Area / Salesman Report</h1>
          <p className="text-gray-600 mt-1">
            Sales by debtor area and the user who processed the sale
          </p>
        </div>
        <ReportActions className="ml-auto" getReport={getReport} disabled={isLoading || rows.length === 0} />
      </div>

      {/* Filters */}
      <Card className="p-6">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="text-sm font-medium text-gray-700 mb-1 block">Year</label>
            <Select value={year.toString()} onValueChange={(v) => setYear(parseInt(v))}>
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {years.map((y) => (
                  <SelectItem key={y} value={y.toString()}>{y}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <label className="text-sm font-medium text-gray-700 mb-1 block">Area</label>
            <Select value={selectedArea} onValueChange={setSelectedArea}>
              <SelectTrigger className="w-48">
                <SelectValue placeholder="All Areas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All Areas</SelectItem>
                <SelectItem value="none">No area / cash</SelectItem>
                {(data?.areas || []).map((a) => (
                  <SelectItem key={a.area} value={String(a.area)}>
                    {a.area} - {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <Loader className="w-8 h-8 animate-spin text-blue-600" />
        </div>
      ) : isError ? (
        <Card className="p-6 text-center text-red-600">Failed to load area analysis.</Card>
      ) : (
        <>
          {/* Summary Stats */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Card className="p-4">
              <p className="text-xs text-gray-600 uppercase">Total Sales</p>
              <p className="text-xl font-bold">R {money(totals.sales)}</p>
            </Card>
            <Card className="p-4">
              <p className="text-xs text-gray-600 uppercase">Gross Profit</p>
              <p className="text-xl font-bold text-green-600">R {money(totals.profit)}</p>
            </Card>
            <Card className="p-4">
              <p className="text-xs text-gray-600 uppercase">Salesmen</p>
              <p className="text-xl font-bold">{salesmanCount}</p>
            </Card>
            <Card className="p-4 border-l-4 border-l-blue-500">
              <div className="flex items-center gap-2">
                <Percent className="w-5 h-5 text-blue-600" />
                <div>
                  <p className="text-xs text-gray-600 uppercase">Margin</p>
                  <p className="text-xl font-bold text-blue-600">{fixed(totalMargin, 1)}%</p>
                </div>
              </div>
            </Card>
          </div>

          {/* Area Summary */}
          <Card className="p-6">
            <h3 className="text-lg font-semibold mb-4">Sales by Area</h3>
            {areaSummary.length === 0 ? (
              <p className="text-gray-500 text-center py-4">No sales recorded for {year}</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {areaSummary.map((area) => (
                  <div key={area.key} className="p-4 border rounded-lg">
                    <div className="flex items-center gap-2 mb-2">
                      <Users className="w-5 h-5 text-gray-500" />
                      <h4 className="font-medium">{area.name}</h4>
                    </div>
                    <p className="text-2xl font-bold">R {money(area.sales)}</p>
                    <p className="text-sm text-gray-500">
                      {area.salesmen} {area.salesmen === 1 ? 'salesman' : 'salesmen'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Salesman Table */}
          <Card className="p-6">
            <h3 className="text-lg font-semibold mb-4">Salesman Performance</h3>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className="text-left py-3 px-3 font-medium text-gray-600">Area</th>
                    <th className="text-left py-3 px-3 font-medium text-gray-600">Salesman</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Qty Sold</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Sales</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Gross Profit</th>
                    <th className="text-right py-3 px-3 font-medium text-gray-600">Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-gray-500">No sales recorded</td>
                    </tr>
                  ) : (
                    rows.map((person) => (
                      <tr key={person.key} className="border-b hover:bg-gray-50">
                        <td className="py-3 px-3">
                          <span className="px-2 py-1 rounded text-xs bg-gray-100 text-gray-800">
                            {person.areaName}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-medium">{person.salesman}</td>
                        <td className="py-3 px-3 text-right">{fixed(person.quantity, 2)}</td>
                        <td className="py-3 px-3 text-right font-medium">R {money(person.sales)}</td>
                        <td className="py-3 px-3 text-right text-green-600">R {money(person.profit)}</td>
                        <td className="py-3 px-3 text-right">
                          <span className={`px-2 py-1 rounded text-xs font-medium ${
                            person.margin >= 28 ? 'bg-green-100 text-green-800' :
                            person.margin >= 25 ? 'bg-blue-100 text-blue-800' :
                            'bg-amber-100 text-amber-800'
                          }`}>
                            {fixed(person.margin, 1)}%
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {rows.length > 0 && (
                  <tfoot>
                    <tr className="font-bold bg-gray-50">
                      <td className="py-3 px-3" colSpan={2}>TOTAL</td>
                      <td className="py-3 px-3 text-right">{fixed(totals.quantity, 2)}</td>
                      <td className="py-3 px-3 text-right">R {money(totals.sales)}</td>
                      <td className="py-3 px-3 text-right">R {money(totals.profit)}</td>
                      <td className="py-3 px-3 text-right">{fixed(totalMargin, 1)}%</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
