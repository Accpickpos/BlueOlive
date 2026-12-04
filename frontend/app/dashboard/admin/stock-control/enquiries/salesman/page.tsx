'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader, Users } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import { MonthlySalesTable } from '@/components/stock-control/enquiries/MonthlySalesTable';
import {
  EnquiryHeader,
  SalesmanSelect,
  ShareBar,
  YearField,
  money,
  pct,
  qty,
  td,
  th,
} from '@/components/stock-control/enquiries/EnquiryKit';

/**
 * Manual §3.3 [338.htm] — Salesman Enquiry. The salesman on a sale is the
 * logged-in user who processed it; the page opens on the current user.
 */
export default function SalesmanEnquiryPage() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [salesman, setSalesman] = useState('me');

  const { data, isLoading } = useQuery({
    queryKey: ['salesman-analysis', year, salesman],
    queryFn: () => stockControlApi.enquiries.salesmanAnalysis({ year, salesman: salesman || undefined }),
    staleTime: 30 * 1000,
  });

  return (
    <div className="space-y-6">
      <EnquiryHeader
        title="Salesman Enquiry"
        subtitle="Month-by-month and year-to-date stock sales per salesman"
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <YearField value={year} onChange={setYear} />
          <SalesmanSelect value={salesman} onChange={setSalesman} allLabel="Summary of all salesmen" />
        </div>
        <p className="text-xs text-gray-500 mt-3">
          A sale belongs to the user who was logged in when it was processed. Sales without a recorded user show
          as &quot;Unassigned&quot;.
        </p>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center h-32">
          <Loader className="w-6 h-6 animate-spin text-blue-600" />
        </div>
      ) : !data ? null : salesman && data.months && data.ytd ? (
        <MonthlySalesTable
          title={`${data.salesman_name || data.salesman} — ${data.year}`}
          months={data.months}
          ytd={data.ytd}
        />
      ) : (
        <Card className="p-6">
          <h2 className="text-xl font-semibold mb-4 flex items-center">
            <Users className="w-5 h-5 mr-2" />
            Year to date — {data.year}
          </h2>
          {data.salesmen.length === 0 ? (
            <p className="text-gray-500 text-center py-12">No sales in {data.year}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Salesman</th>
                    <th className={`text-right ${th}`}>Qty Sold</th>
                    <th className={`text-right ${th}`}>Sales Value</th>
                    <th className={`text-right ${th}`}>Gross Profit</th>
                    <th className={`text-right ${th}`}>GP %</th>
                    <th className={`text-right ${th}`}>% of Total Sales</th>
                  </tr>
                </thead>
                <tbody>
                  {data.salesmen.map((r) => (
                    <tr
                      key={r.salesman ?? 'none'}
                      className={`border-b hover:bg-gray-50 ${r.salesman ? 'cursor-pointer' : ''}`}
                      onClick={() => r.salesman && setSalesman(r.salesman)}
                    >
                      <td className={td}>
                        {r.name}
                        {r.salesman && r.name !== r.salesman && (
                          <span className="text-gray-500 text-sm ml-2">{r.salesman}</span>
                        )}
                      </td>
                      <td className={`text-right ${td}`}>{qty(r.total_quantity)}</td>
                      <td className={`text-right ${td} font-medium`}>{money(r.total_value)}</td>
                      <td className={`text-right ${td}`}>{money(r.gross_profit)}</td>
                      <td className={`text-right ${td}`}>{pct(r.gross_profit_pct)}</td>
                      <td className={`text-right ${td}`}>
                        <ShareBar value={r.pct_of_total_sales} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-gray-500 mt-3 print:hidden">Click a salesman for the monthly breakdown.</p>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
