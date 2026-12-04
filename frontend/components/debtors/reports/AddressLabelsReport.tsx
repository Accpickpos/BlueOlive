'use client';

import { useState } from 'react';
import { Printer } from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { apiErrorText } from '@/lib/utils/apiErrorHandler';
import { SalesmanChecklist, salesmanKeys, useSalesmen } from './SalesmanSelect';

interface Label {
  dno: number;
  name: string;
  contact: string;
  lines: string[];
}

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;
const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';

/** A4 sheet, 3 x 8 labels of 70 x 37 mm. */
function labelsHtml(labels: Label[], copies: number) {
  const cells = labels
    .flatMap((l) => Array(copies).fill(l) as Label[])
    .map(
      (l) => `<div class="label"><strong>${esc(l.name)}</strong>${
        l.contact ? `<br>Attn: ${esc(l.contact)}` : ''
      }${l.lines.map((line) => `<br>${esc(line)}`).join('')}<div class="acc">${l.dno}</div></div>`
    )
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Address Labels</title><style>
@page { size: A4; margin: 15mm 0 0 0; }
body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 10pt; }
.sheet { display: grid; grid-template-columns: repeat(3, 70mm); grid-auto-rows: 37mm; }
.label { box-sizing: border-box; padding: 4mm 5mm; overflow: hidden; position: relative; line-height: 1.25; page-break-inside: avoid; }
.acc { position: absolute; right: 4mm; bottom: 2mm; font-size: 7pt; color: #555; }
</style></head><body><div class="sheet">${cells}</div></body></html>`;
}

function printHtml(html: string) {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) throw new Error('Print frame unavailable');
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => iframe.remove(), 1000);
  }, 250);
}

export default function AddressLabelsReport() {
  const salesmen = useSalesmen();
  const [sort, setSort] = useState<'alpha' | 'numeric'>('alpha');
  const [specificSalesman, setSpecificSalesman] = useState(false);
  const [keys, setKeys] = useState<Set<string>>(new Set());
  const [startAccount, setStartAccount] = useState('');
  const [stopAccount, setStopAccount] = useState('');
  const [copies, setCopies] = useState(1);
  const [labels, setLabels] = useState<Label[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const allTicked = keys.size === salesmanKeys(salesmen).length;
  const needsSalesman = specificSalesman && keys.size === 0;

  const load = async () => {
    if (needsSalesman) return setError('Select at least one salesman.');
    setLoading(true);
    setError('');
    try {
      const p = new URLSearchParams({ sort });
      if (specificSalesman && !allTicked) p.set('salesmen', Array.from(keys).join(','));
      if (startAccount) p.set('start_account', startAccount);
      if (stopAccount) p.set('stop_account', stopAccount);
      const data = unwrap<{ labels: Label[] }>(await apiRequest(`/api/v1/debtors/address-labels/?${p}`));
      setLabels(data.labels);
    } catch (err) {
      setLabels(null);
      setError(apiErrorText(err, 'Failed to load the address labels'));
    } finally {
      setLoading(false);
    }
  };

  const total = (labels?.length ?? 0) * copies;

  return (
    <div className="bg-white rounded-lg shadow p-6 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div>
          <label className={labelCls}>Order</label>
          <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="alpha">Alphabetic</option>
            <option value="numeric">Numeric</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Start account</label>
          <input
            className={inputCls}
            inputMode="numeric"
            value={startAccount}
            placeholder="First account"
            onChange={(e) => setStartAccount(e.target.value.replace(/\D/g, ''))}
          />
        </div>
        <div>
          <label className={labelCls}>Stop account</label>
          <input
            className={inputCls}
            inputMode="numeric"
            value={stopAccount}
            placeholder="Last account"
            onChange={(e) => setStopAccount(e.target.value.replace(/\D/g, ''))}
          />
        </div>
        <div>
          <label className={labelCls}>Specific salesman</label>
          <select
            className={inputCls}
            value={specificSalesman ? 'yes' : 'no'}
            onChange={(e) => setSpecificSalesman(e.target.value === 'yes')}
          >
            <option value="no">No</option>
            <option value="yes">Yes</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Copies per account</label>
          <input
            type="number"
            min={1}
            max={24}
            className={inputCls}
            value={copies}
            onChange={(e) => setCopies(Math.min(24, Math.max(1, parseInt(e.target.value) || 1)))}
          />
        </div>
      </div>

      {specificSalesman && <SalesmanChecklist salesmen={salesmen} value={keys} onChange={setKeys} />}
      <p className="text-xs text-gray-500">
        Start and stop follow the chosen order. Labels use the postal address and print on A4 sheets of 3 × 8 (70 × 37 mm).
      </p>

      <div className="flex flex-wrap items-center gap-3 pt-4 border-t">
        <button
          onClick={load}
          disabled={loading || needsSalesman}
          className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {loading ? 'Loading…' : 'Generate Labels'}
        </button>
        {labels && (
          <>
            <p className="text-sm text-gray-600">
              {labels.length} account(s) · {total} label(s) · {Math.ceil(total / 24)} sheet(s)
            </p>
            <button
              onClick={() => printHtml(labelsHtml(labels, copies))}
              disabled={labels.length === 0}
              className="ml-auto flex items-center gap-2 bg-gray-700 hover:bg-gray-800 disabled:bg-gray-400 text-white px-4 py-2 rounded font-medium"
            >
              <Printer size={18} />
              Print labels
            </button>
          </>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 p-4 rounded-lg">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {labels && (
        <div className="max-h-128 overflow-y-auto border rounded-lg p-3 bg-gray-50">
          {labels.length === 0 ? (
            <p className="py-6 text-center text-gray-500 text-sm">No accounts match these options</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {labels.map((l) => (
                <div key={l.dno} className="bg-white border rounded p-3 text-sm leading-snug relative min-h-24">
                  <div className="font-semibold">{l.name}</div>
                  {l.contact && <div>Attn: {l.contact}</div>}
                  {l.lines.length ? l.lines.map((line, i) => <div key={i}>{line}</div>) : <div className="text-amber-600">No postal address</div>}
                  <div className="absolute right-2 bottom-1 text-xs text-gray-400">{l.dno}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
