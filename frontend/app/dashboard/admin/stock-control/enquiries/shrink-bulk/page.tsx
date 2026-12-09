'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Layers, Loader } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import type { BulkSalesRow } from '@/lib/types/stockControl';
import {
  DateRangeFields,
  EnquiryHeader,
  Field,
  Toggle,
  money,
  pct,
  qty,
  td,
  th,
} from '@/components/stock-control/enquiries/EnquiryKit';

/** Manual §3.3 [3313.htm] — Shrink Wrap / Bulk: Relationship and Bulk Sales. */
export default function ShrinkBulkEnquiryPage() {
  const [option, setOption] = useState<'relationship' | 'bulk-sales'>('relationship');
  const [groupBy, setGroupBy] = useState<'supplier' | 'department'>('supplier');
  const [codeFrom, setCodeFrom] = useState('');
  const [codeTo, setCodeTo] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const { data: shrinks = [], isLoading: shrinksLoading } = useQuery({
    queryKey: ['enquiry-shrink-wraps'],
    queryFn: stockControlApi.enquiries.shrinkWraps,
    enabled: option === 'relationship',
    staleTime: 60 * 1000,
  });

  const { data: bulk, isLoading: bulkLoading } = useQuery({
    queryKey: ['enquiry-bulk-sales', groupBy, codeFrom, codeTo, dateFrom, dateTo],
    queryFn: () =>
      stockControlApi.enquiries.bulkSales({
        group_by: groupBy,
        code_from: codeFrom || undefined,
        code_to: codeTo || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      }),
    enabled: option === 'bulk-sales',
    staleTime: 30 * 1000,
  });

  // Relationship list honours the start/stop code range on the bulk code.
  const relationships = useMemo(
    () =>
      shrinks
        .filter((s) => (!codeFrom || s.bulk_pack_code >= codeFrom) && (!codeTo || s.bulk_pack_code <= codeTo))
        .sort((a, b) => a.bulk_pack_code.localeCompare(b.bulk_pack_code)),
    [shrinks, codeFrom, codeTo]
  );

  const groups = useMemo(() => {
    const map = new Map<string, BulkSalesRow[]>();
    for (const r of bulk?.rows || []) {
      const key = r.group_name;
      map.set(key, [...(map.get(key) || []), r]);
    }
    return [...map.entries()];
  }, [bulk]);

  const codeRange = (
    <>
      <Field label="Start Code">
        <input value={codeFrom} onChange={(e) => setCodeFrom(e.target.value.toUpperCase())} className="px-3 py-2 border rounded-lg w-36" />
      </Field>
      <Field label="Stop Code">
        <input value={codeTo} onChange={(e) => setCodeTo(e.target.value.toUpperCase())} className="px-3 py-2 border rounded-lg w-36" />
      </Field>
    </>
  );

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Shrink Wrap / Bulk" subtitle="Shrinks per bulk item and bulk item sales" />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Option">
            <Toggle
              value={option}
              onChange={setOption}
              options={[
                { value: 'relationship', label: '1. Relationship' },
                { value: 'bulk-sales', label: '2. Bulk Sales' },
              ]}
            />
          </Field>
          {codeRange}
          {option === 'bulk-sales' && (
            <>
              <Field label="Group by">
                <Toggle
                  value={groupBy}
                  onChange={setGroupBy}
                  options={[
                    { value: 'supplier', label: 'Supplier' },
                    { value: 'department', label: 'Department' },
                  ]}
                />
              </Field>
              <DateRangeFields
                from={dateFrom}
                to={dateTo}
                onChange={(f, t) => {
                  setDateFrom(f);
                  setDateTo(t);
                }}
              />
            </>
          )}
        </div>
      </Card>

      <Card className="p-6">
        <h2 className="text-xl font-semibold mb-4 flex items-center">
          <Layers className="w-5 h-5 mr-2" />
          {option === 'relationship' ? 'Shrinks in each bulk' : `Bulk sales by ${groupBy}`}
        </h2>

        {option === 'relationship' ? (
          shrinksLoading ? (
            <div className="flex justify-center py-8">
              <Loader className="w-6 h-6 animate-spin text-blue-600" />
            </div>
          ) : relationships.length === 0 ? (
            <p className="text-gray-500 text-center py-12">No shrink wrap / bulk relationships in this range</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Bulk Code</th>
                    <th className={`text-left ${th}`}>Bulk Description</th>
                    <th className={`text-right ${th}`}>Shrinks per Bulk</th>
                    <th className={`text-left ${th}`}>Shrink Code</th>
                    <th className={`text-left ${th}`}>Shrink Description</th>
                    <th className={`text-right ${th}`}>Bulk QOH</th>
                    <th className={`text-right ${th}`}>Shrink QOH</th>
                  </tr>
                </thead>
                <tbody>
                  {relationships.map((s) => (
                    <tr key={s.id} className="border-b hover:bg-gray-50">
                      <td className={`${td} font-mono`}>{s.bulk_pack_code}</td>
                      <td className={td}>{s.bulk_pack_code_detail?.description || '-'}</td>
                      <td className={`text-right ${td} font-medium`}>{qty(s.invoice_bulk_value)}</td>
                      <td className={`${td} font-mono`}>{s.shrink_pack_code}</td>
                      <td className={td}>{s.shrink_pack_code_detail?.description || '-'}</td>
                      <td className={`text-right ${td}`}>{qty(s.bulk_pack_code_detail?.quantity_on_hand)}</td>
                      <td className={`text-right ${td}`}>{qty(s.shrink_pack_code_detail?.quantity_on_hand)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : bulkLoading ? (
          <div className="flex justify-center py-8">
            <Loader className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : !bulk || bulk.rows.length === 0 ? (
          <p className="text-gray-500 text-center py-12">No bulk item sales for these filters</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className={`text-left ${th}`}>Stock Code</th>
                  <th className={`text-left ${th}`}>Description</th>
                  <th className={`text-right ${th}`}>Qty Sold</th>
                  <th className={`text-right ${th}`}>Sales Value</th>
                  <th className={`text-right ${th}`}>Gross Profit</th>
                  <th className={`text-right ${th}`}>GP %</th>
                </tr>
              </thead>
              <tbody>
                {groups.map(([name, rows]) => (
                  <GroupRows key={name} name={name} rows={rows} />
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-gray-100 font-bold">
                  <td className={td} colSpan={2}>
                    TOTAL
                  </td>
                  <td className={`text-right ${td}`}>{qty(bulk.totals.total_quantity)}</td>
                  <td className={`text-right ${td}`}>{money(bulk.totals.total_value)}</td>
                  <td className={`text-right ${td}`}>{money(bulk.totals.gross_profit)}</td>
                  <td className={`text-right ${td}`}>{pct(bulk.totals.gross_profit_pct)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function GroupRows({ name, rows }: { name: string; rows: BulkSalesRow[] }) {
  return (
    <>
      <tr className="bg-blue-50">
        <td className={`${td} font-semibold`} colSpan={6}>
          {name}
        </td>
      </tr>
      {rows.map((r) => (
        <tr key={r.stock_item_id} className="border-b hover:bg-gray-50">
          <td className={`${td} font-mono pl-8`}>{r.stock_item_id}</td>
          <td className={td}>{r.stock_item__description}</td>
          <td className={`text-right ${td}`}>{qty(r.total_quantity)}</td>
          <td className={`text-right ${td}`}>{money(r.total_value)}</td>
          <td className={`text-right ${td}`}>{money(r.gross_profit)}</td>
          <td className={`text-right ${td}`}>{pct(r.gross_profit_pct)}</td>
        </tr>
      ))}
    </>
  );
}
