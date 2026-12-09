'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Boxes, Loader } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { stockControlApi } from '@/lib/stockControlApi';
import {
  EnquiryHeader,
  Field,
  StockCodePicker,
  Toggle,
  money,
  qty,
  td,
  th,
  toNum,
} from '@/components/stock-control/enquiries/EnquiryKit';

/** Manual §3.3 [3312.htm] — Packs / Bundles: Composition and Where Used. */
export default function PacksBundlesEnquiryPage() {
  const [option, setOption] = useState<'composition' | 'where-used'>('composition');
  const [filter, setFilter] = useState('');
  const [selectedBundle, setSelectedBundle] = useState<string | null>(null);
  const [ingredient, setIngredient] = useState<{ stock_code: string; description: string } | null>(null);

  const { data: bundles = [], isLoading: bundlesLoading } = useQuery({
    queryKey: ['enquiry-pack-bundles'],
    queryFn: stockControlApi.enquiries.packBundles,
    enabled: option === 'composition',
    staleTime: 60 * 1000,
  });

  const { data: whereUsed = [], isLoading: whereUsedLoading } = useQuery({
    queryKey: ['enquiry-where-used', ingredient?.stock_code],
    queryFn: () => stockControlApi.stockItems.usedInBundles(ingredient!.stock_code),
    enabled: option === 'where-used' && Boolean(ingredient),
  });

  const filtered = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return bundles;
    return bundles.filter(
      (b) => b.stock_item.toLowerCase().includes(f) || (b.stock_item_detail?.description || '').toLowerCase().includes(f)
    );
  }, [bundles, filter]);

  const bundle = bundles.find((b) => b.stock_item === selectedBundle) || null;
  const ingredients = bundle?.ingredients || [];
  const ingredientsCost = ingredients.reduce((s, i) => s + toNum(i.ingredient_value ?? toNum(i.quantity) * toNum(i.cost_at_creation)), 0);

  return (
    <div className="space-y-6">
      <EnquiryHeader title="Packs / Bundles" subtitle="What a pack is made of, or where an item is used" />

      <Card className="p-4">
        <Field label="Option">
          <Toggle
            value={option}
            onChange={setOption}
            options={[
              { value: 'composition', label: '1. Composition' },
              { value: 'where-used', label: '2. Where Used' },
            ]}
          />
        </Field>
      </Card>

      {option === 'composition' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="p-4 lg:col-span-1">
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter packs / bundles..."
              className="w-full px-3 py-2 border rounded-lg mb-3"
            />
            {bundlesLoading ? (
              <div className="flex justify-center py-8">
                <Loader className="w-6 h-6 animate-spin text-blue-600" />
              </div>
            ) : filtered.length === 0 ? (
              <p className="text-gray-500 text-center py-8 text-sm">No packs / bundles defined</p>
            ) : (
              <div className="divide-y border rounded-lg max-h-[28rem] overflow-y-auto">
                {filtered.map((b) => (
                  <button
                    key={b.stock_item}
                    onClick={() => setSelectedBundle(b.stock_item)}
                    className={`w-full text-left px-3 py-2 hover:bg-gray-50 ${selectedBundle === b.stock_item ? 'bg-blue-50' : ''}`}
                  >
                    <div className="font-mono font-medium">{b.stock_item}</div>
                    <div className="text-sm text-gray-500">
                      {b.stock_item_detail?.description || '-'} · {b.ingredients?.length || 0} items
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-6 lg:col-span-2">
            <h2 className="text-xl font-semibold mb-4 flex items-center">
              <Boxes className="w-5 h-5 mr-2" />
              {bundle ? `${bundle.stock_item} - ${bundle.stock_item_detail?.description || ''}` : 'Select a pack / bundle'}
            </h2>
            {!bundle ? (
              <p className="text-gray-500 text-center py-12">Pick a pack / bundle to see its ingredient items.</p>
            ) : ingredients.length === 0 ? (
              <p className="text-gray-500 text-center py-12">This pack / bundle has no ingredient items.</p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-gray-50">
                    <th className={`text-left ${th}`}>Stock Code</th>
                    <th className={`text-left ${th}`}>Description</th>
                    <th className={`text-right ${th}`}>Qty per Pack</th>
                    <th className={`text-right ${th}`}>Unit Cost</th>
                    <th className={`text-right ${th}`}>Value</th>
                    <th className={`text-right ${th}`}>QOH</th>
                  </tr>
                </thead>
                <tbody>
                  {ingredients.map((i) => (
                    <tr key={i.id} className="border-b hover:bg-gray-50">
                      <td className={`${td} font-mono`}>{i.ingredient_stock}</td>
                      <td className={td}>{i.ingredient_stock_detail?.description || '-'}</td>
                      <td className={`text-right ${td}`}>{qty(i.quantity)}</td>
                      <td className={`text-right ${td}`}>{money(i.cost_at_creation)}</td>
                      <td className={`text-right ${td}`}>
                        {money(i.ingredient_value ?? toNum(i.quantity) * toNum(i.cost_at_creation))}
                      </td>
                      <td className={`text-right ${td}`}>{qty(i.ingredient_stock_detail?.quantity_on_hand)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-100 font-bold">
                    <td className={td} colSpan={4}>
                      Pack cost
                    </td>
                    <td className={`text-right ${td}`}>{money(ingredientsCost)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            )}
          </Card>
        </div>
      ) : (
        <Card className="p-6 space-y-4">
          <div className="max-w-xl">
            <StockCodePicker label="Ingredient Stock Code" onSelect={(i) => setIngredient(i)} />
          </div>
          {!ingredient ? (
            <p className="text-gray-500 text-center py-12">Pick an ingredient stock item to list the packs that use it.</p>
          ) : whereUsedLoading ? (
            <div className="flex justify-center py-8">
              <Loader className="w-6 h-6 animate-spin text-blue-600" />
            </div>
          ) : whereUsed.length === 0 ? (
            <p className="text-gray-500 text-center py-12">
              {ingredient.stock_code} is not used in any pack / bundle.
            </p>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className={`text-left ${th}`}>Pack / Bundle</th>
                  <th className={`text-left ${th}`}>Description</th>
                  <th className={`text-right ${th}`}>Qty Required</th>
                  <th className={`text-right ${th}`}>Cost at Creation</th>
                </tr>
              </thead>
              <tbody>
                {whereUsed.map((r) => (
                  <tr key={r.pack_bundle_stock_code} className="border-b hover:bg-gray-50">
                    <td className={`${td} font-mono`}>{r.pack_bundle_stock_code}</td>
                    <td className={td}>{r.pack_bundle_description}</td>
                    <td className={`text-right ${td}`}>{qty(r.quantity_required)}</td>
                    <td className={`text-right ${td}`}>{money(r.cost_at_creation)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}
