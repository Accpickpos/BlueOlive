'use client';

import { useState } from 'react';
import { BarChart3, ClipboardList, PackageCheck, Receipt, Send } from 'lucide-react';
import RFCSendForm from './rfc/RFCSendForm';
import RFCResolveForm from './rfc/RFCResolveForm';
import { RFCStatusView, RFCValueView } from './rfc/RFCReports';

type View = 'menu' | 'send' | 'credit' | 'replace' | 'status' | 'value';

const OPTIONS: { id: Exclude<View, 'menu'>; title: string; description: string; icon: typeof Send; group: string }[] = [
  { id: 'send', group: '1', title: 'Send Stock to Supplier', description: 'Return stock for credit - moves it out of normal stock into RFC', icon: Send },
  { id: 'credit', group: '2', title: 'Update Supplier Returns - Credit Granted', description: 'Supplier credited the RFC stock (posts a credit note)', icon: Receipt },
  { id: 'replace', group: '2', title: 'Update Supplier Returns - Stock Replaced', description: 'Supplier sent replacement stock (returns to normal stock)', icon: PackageCheck },
  { id: 'status', group: '3', title: 'View RFC Status', description: 'By stock item or per supplier', icon: ClipboardList },
  { id: 'value', group: '4', title: 'Value of Stock on RFC', description: 'Current or a month, all or one department', icon: BarChart3 },
];

interface RFCFormProps {
  onComplete: () => void;
}

/** RFC Controls (Return For Credit). */
export default function RFCForm({ onComplete }: RFCFormProps) {
  const [view, setView] = useState<View>('menu');
  const back = () => setView('menu');
  const current = OPTIONS.find(o => o.id === view);

  return (
    <div className="bg-white rounded-lg shadow-lg p-6 max-w-6xl">
      <div className="flex items-start justify-between mb-6 print:mb-2">
        <div>
          <h2 className="text-2xl font-bold">RFC Controls</h2>
          <p className="text-gray-600">{current ? current.title : 'Return for Credit - stock replacement or credit'}</p>
        </div>
        {view !== 'menu' && (
          <button type="button" onClick={back} className="text-sm text-blue-600 hover:text-blue-800 print:hidden">
            ← RFC menu
          </button>
        )}
      </div>

      {view === 'menu' && (
        <div className="space-y-3">
          {OPTIONS.map(o => {
            const Icon = o.icon;
            return (
              <button
                key={o.id}
                type="button"
                onClick={() => setView(o.id)}
                className="w-full text-left p-4 border rounded-lg hover:bg-pink-50 hover:border-pink-300 flex items-center gap-4"
              >
                <Icon className="w-6 h-6 text-pink-600 shrink-0" />
                <div>
                  <div className="font-semibold">
                    {o.group}. {o.title}
                  </div>
                  <div className="text-sm text-gray-600">{o.description}</div>
                </div>
              </button>
            );
          })}
          <div className="pt-2">
            <button type="button" onClick={onComplete} className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50">
              Close
            </button>
          </div>
        </div>
      )}

      {view === 'send' && <RFCSendForm onDone={back} />}
      {view === 'credit' && <RFCResolveForm key="credit" mode="credit" onDone={back} />}
      {view === 'replace' && <RFCResolveForm key="replace" mode="replace" onDone={back} />}
      {view === 'status' && <RFCStatusView onDone={back} />}
      {view === 'value' && <RFCValueView />}
    </div>
  );
}
