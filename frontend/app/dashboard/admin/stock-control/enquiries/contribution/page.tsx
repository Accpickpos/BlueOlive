'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader, TrendingUp } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import {
  DateRangeFields,
  EnquiryHeader,
  Field,
  ShareBar,
  Toggle,
  money,
  pct,
  qty,
  td,
  th,
} from '@/components/stock-control/enquiries/EnquiryKit';

type Option = 'holding' | 'department_units' | 'supplier_units' | 'item';

const OPTIONS: { value: Option; label: string }[] = [
  { value: 'holding', label: 'Dept Sales & Stock Holding' },
  { value: 'department_units', label: 'Sales Units by Department' },
  { value: 'supplier_units', label: 'Sales Units by Supplier' },
  { value: 'item', label: 'By Item' },
];

/** Column sets the manual lets you flip between on the Units listings. */
type UnitsView = 'gp' | 'value' | 'profit' | 'quantity';

const Loading = () => (
  <div className="flex items-center justify-center h-32">
    <Loader className="w-6 h-6 animate-spin text-blue-600" />
  </div>
);
const Empty = () => <p className="text-gray-500 text-center py-12">No sales in this period</p>;

/** Manual §3.3 [335.htm] — Stock Contribution. */
export default function StockContributionPage() {
  const [option, setOption] = useState<Option>('holding');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [valuation, setValuation] = useState<'C' | 'S'>('S');
  const [includeNegative, setIncludeNegative] = useState<'Y' | 'N'>('Y');
  const [unitsView, setUnitsView] = useState<UnitsView>('gp');

  const range = { date_from: dateFrom || undefined, date_to: dateTo || undefined };

  const holding = useQuery({
    queryKey: ['contribution-holding', valuation, includeNegative, dateFrom, dateTo],
    queryFn: () => stockControlApi.enquiries.departmentHolding({ valuation, include_negative: includeNegative, ...range }),
    enabled: option === 'holding',
    staleTime: 30 * 1000,
  });

  const units = useQuery({
    queryKey: ['contribution-units', option, dateFrom, dateTo],
    queryFn: () => stockControlApi.enquiries.contributionUnits(option as 'department_units' | 'supplier_units', range),
    enabled: option === 'department_units' || option === 'supplier_units',
    staleTime: 30 * 1000,
  });

  const byItem = useQuery({
    queryKey: ['stock-contribution', dateFrom, dateTo],
    queryFn: () => stockControlApi.enquiries.stockContribution(range),
    enabled: option === 'item',
    staleTime: 30 * 1000,
  });

  const unitsCols: Record<UnitsView, { key: string; label: string }[]> = {
    gp: [
      { key: 'total_value', label: 'Value' },
      { key: 'gross_profit', label: 'Gross Profit' },
      { key: 'gross_profit_pct', label: 'GP %' },
    ],
    value: [
      { key: 'total_value', label: 'Value' },
      { key: 'pct_of_value', label: '% of Total Value' },
    ],
    profit: [
      { key: 'gross_profit', label: 'Gross Profit' },
      { key: 'pct_of_profit', label: '% of Total GP' },
    ],
    quantity: [{ key: 'pct_of_quantity', label: '% of Total Qty' }],
  };
  const isPct = (k: string) => k.startsWith('pct_') || k === 'gross_profit_pct';

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Stock Contribution" subtitle="Departmental and supplier contribution to sales and stock holding" />

      <Card className="p-4 space-y-4">
        <Field label="Option">
          <Toggle value={option} onChange={setOption} options={OPTIONS} />
        </Field>
        <div className="flex flex-wrap items-end gap-4">
          <DateRangeFields
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f);
              setDateTo(t);
            }}
          />
          {option === 'holding' && (
            <>
              <Field label="Valuation">
                <Toggle
                  value={valuation}
                  onChange={setValuation}
                  options={[
                    { value: 'C', label: 'Cost' },
                    { value: 'S', label: 'Selling' },
                  ]}
                />
              </Field>
              <Field label="Negative quantities">
                <Toggle
                  value={includeNegative}
                  onChange={setIncludeNegative}
                  options={[
                    { value: 'Y', label: 'Include' },
                    { value: 'N', label: 'Ignore' },
                  ]}
                />
              </Field>
            </>
          )}
          {(option === 'department_units' || option === 'supplier_units') && (
            <Field label="View">
              <Toggle
                value={unitsView}
                onChange={setUnitsView}
                options={[
                  { value: 'gp', label: 'Value / GP' },
                  { value: 'value', label: '% Value' },
                  { value: 'profit', label: '% GP' },
                  { value: 'quantity', label: '% Qty' },
                ]}
              />
            </Field>
          )}
        </div>
      </Card>

      <Card className="p-6">
        <h2 className="text-xl font-semibold mb-4 flex items-center">
          <TrendingUp className="w-5 h-5 mr-2" />
          {OPTIONS.find((o) => o.value === option)?.label}
        </h2>

        {option === 'holding' &&
          (holding.isLoading ? (
            <Loading />
          ) : !holding.data || holding.data.rows.length === 0 ? (
            <Empty />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Department</th>
                    <th className={`text-right ${th}`}>Value Sold ({valuation === 'C' ? 'cost' : 'selling'})</th>
                    <th className={`text-right ${th}`}>% of Value Sold</th>
                    <th className={`text-right ${th}`}>Value on Hand</th>
                    <th className={`text-right ${th}`}>% of Value on Hand</th>
                  </tr>
                </thead>
                <tbody>
                  {holding.data.rows.map((r) => (
                    <tr key={r.id ?? 'none'} className="border-b hover:bg-gray-50">
                      <td className={td}>{r.name}</td>
                      <td className={`text-right ${td} font-medium`}>{money(r.value_sold)}</td>
                      <td className={`text-right ${td}`}>
                        <ShareBar value={r.pct_of_sold} />
                      </td>
                      <td className={`text-right ${td}`}>{money(r.value_on_hand)}</td>
                      <td className={`text-right ${td}`}>
                        <ShareBar value={r.pct_of_on_hand} color="bg-green-600" />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td}>TOTAL</td>
                    <td className={`text-right ${td}`}>{money(holding.data.totals.value_sold)}</td>
                    <td className={`text-right ${td}`}>100%</td>
                    <td className={`text-right ${td}`}>{money(holding.data.totals.value_on_hand)}</td>
                    <td className={`text-right ${td}`}>100%</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ))}

        {(option === 'department_units' || option === 'supplier_units') &&
          (units.isLoading ? (
            <Loading />
          ) : !units.data || units.data.rows.length === 0 ? (
            <Empty />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>{option === 'supplier_units' ? 'Supplier' : 'Department'}</th>
                    <th className={`text-right ${th}`}>Qty Sold</th>
                    {unitsCols[unitsView].map((c) => (
                      <th key={c.key} className={`text-right ${th}`}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {units.data.rows.map((r) => (
                    <tr key={r.id ?? 'none'} className="border-b hover:bg-gray-50">
                      <td className={td}>{r.name}</td>
                      <td className={`text-right ${td}`}>{qty(r.total_quantity)}</td>
                      {unitsCols[unitsView].map((c) => {
                        const v = (r as unknown as Record<string, number>)[c.key];
                        return (
                          <td key={c.key} className={`text-right ${td}`}>
                            {c.key.startsWith('pct_') ? <ShareBar value={v} /> : isPct(c.key) ? pct(v) : money(v)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td}>TOTAL</td>
                    <td className={`text-right ${td}`}>{qty(units.data.totals.total_quantity)}</td>
                    {unitsCols[unitsView].map((c) => {
                      const v = (units.data!.totals as unknown as Record<string, number>)[c.key];
                      return (
                        <td key={c.key} className={`text-right ${td}`}>
                          {c.key.startsWith('pct_') ? '100%' : isPct(c.key) ? pct(v) : money(v)}
                        </td>
                      );
                    })}
                  </tr>
                </tfoot>
              </table>
            </div>
          ))}

        {option === 'item' &&
          (byItem.isLoading ? (
            <Loading />
          ) : !byItem.data || byItem.data.length === 0 ? (
            <Empty />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Stock Code</th>
                    <th className={`text-left ${th}`}>Description</th>
                    <th className={`text-right ${th}`}>Qty Sold</th>
                    <th className={`text-right ${th}`}>Value</th>
                    <th className={`text-right ${th}`}>Gross Profit</th>
                    <th className={`text-right ${th}`}>GP %</th>
                    <th className={`text-right ${th}`}>Contribution</th>
                  </tr>
                </thead>
                <tbody>
                  {byItem.data.map((row) => (
                    <tr key={row.stock_item_id} className="border-b hover:bg-gray-50">
                      <td className={`${td} font-mono`}>{row.stock_item_id}</td>
                      <td className={td}>{row.stock_item__description}</td>
                      <td className={`text-right ${td}`}>{qty(row.total_quantity)}</td>
                      <td className={`text-right ${td}`}>{money(row.total_value)}</td>
                      <td className={`text-right ${td}`}>{money(row.gross_profit)}</td>
                      <td className={`text-right ${td}`}>{pct(row.gross_profit_pct)}</td>
                      <td className={`text-right ${td}`}>
                        <ShareBar value={row.contribution_pct} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </Card>
    </div>
  );
}
