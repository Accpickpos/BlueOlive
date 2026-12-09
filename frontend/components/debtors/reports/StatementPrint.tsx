'use client';

import { useState } from 'react';
import CurrentStatementRun from './CurrentStatementRun';
import HistoricalStatement from './HistoricalStatement';

export default function StatementPrint() {
  const [type, setType] = useState<'current' | 'historical'>('current');
  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg shadow p-4">
        <label className="block text-sm font-medium text-gray-700 mb-1">Statement type</label>
        <div className="flex flex-wrap gap-6 py-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={type === 'current'} onChange={() => setType('current')} />
            Current period (print or email, current or previous months)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={type === 'historical'} onChange={() => setType('historical')} />
            Historical transactions (one account, any date range)
          </label>
        </div>
      </div>
      {type === 'current' ? <CurrentStatementRun /> : <HistoricalStatement />}
    </div>
  );
}
