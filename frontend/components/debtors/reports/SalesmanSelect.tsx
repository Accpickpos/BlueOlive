'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';

interface SalesmanUser {
  id: number;
  username: string;
  name: string;
  accounts: number;
}

interface SalesArea {
  number: number;
  name: string;
  accounts: number;
}

const unwrap = <T,>(res: unknown): T => ((res as { data?: T })?.data ?? res) as T;

/**
 * Salesmen a debtors report can be limited to: tenant users allocated as
 * salesmen, plus the legacy numbered salesmen still on accounts.
 *
 * Values: 'all', 'u:<user id>' or 'a:<sales area number>'.
 */
export function useSalesmen() {
  const [users, setUsers] = useState<SalesmanUser[]>([]);
  const [areas, setAreas] = useState<SalesArea[]>([]);

  useEffect(() => {
    apiRequest('/api/v1/debtors/salesman-users/')
      .then((res) => {
        const body = unwrap<SalesmanUser[]>(res);
        setUsers(Array.isArray(body) ? body : []);
      })
      .catch(() => setUsers([]));
    apiRequest('/api/v1/debtors/summary/salesmen/')
      .then((res) => {
        const body = unwrap<SalesArea[]>(res);
        setAreas(Array.isArray(body) ? body.filter((a) => a.accounts > 0) : []);
      })
      .catch(() => setAreas([]));
  }, []);

  const label = (value: string) => {
    if (value.startsWith('u:')) {
      const u = users.find((x) => String(x.id) === value.slice(2));
      return u ? (u.name !== u.username ? `${u.name} (${u.username})` : u.name) : value;
    }
    if (value.startsWith('a:')) {
      const a = areas.find((x) => String(x.number) === value.slice(2));
      return a ? `${a.number} – ${a.name}` : value;
    }
    return 'All salesmen';
  };

  return { users, areas, label };
}

/** Adds salesman_user / salesman query params for a selected value. */
export function appendSalesmanParams(params: URLSearchParams, value: string) {
  if (value.startsWith('u:')) params.append('salesman_user', value.slice(2));
  if (value.startsWith('a:')) params.append('salesman', value.slice(2));
}

const accountsLabel = (n: number) => ` (${n} account${n === 1 ? '' : 's'})`;

interface SalesmanSelectProps {
  value: string;
  onChange: (value: string) => void;
  salesmen: ReturnType<typeof useSalesmen>;
  className?: string;
  /** Show a disabled "Select salesman…" choice for value ''. */
  placeholder?: boolean;
}

export function SalesmanSelect({ value, onChange, salesmen, className = '', placeholder = false }: SalesmanSelectProps) {
  const { users, areas, label } = salesmen;
  return (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)}>
      {placeholder && (
        <option value="" disabled>
          Select salesman…
        </option>
      )}
      <option value="all">All salesmen</option>
      {users.length > 0 && (
        <optgroup label="Users">
          {users.map((u) => (
            <option key={`u${u.id}`} value={`u:${u.id}`}>
              {label(`u:${u.id}`)}
              {accountsLabel(u.accounts)}
            </option>
          ))}
        </optgroup>
      )}
      {areas.length > 0 && (
        <optgroup label="Salesman numbers (older accounts)">
          {areas.map((a) => (
            <option key={`a${a.number}`} value={`a:${a.number}`}>
              {label(`a:${a.number}`)}
              {accountsLabel(a.accounts)}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** Every salesman key a checklist offers: users, legacy areas, then 'none' (unallocated). */
export function salesmanKeys(salesmen: ReturnType<typeof useSalesmen>): [string, string][] {
  return [
    ...salesmen.users.map((u) => [`u:${u.id}`, salesmen.label(`u:${u.id}`)] as [string, string]),
    ...salesmen.areas.map((a) => [`a:${a.number}`, salesmen.label(`a:${a.number}`)] as [string, string]),
    ['none', 'Unallocated'],
  ];
}

interface SalesmanChecklistProps {
  salesmen: ReturnType<typeof useSalesmen>;
  value: Set<string>;
  onChange: (keys: Set<string>) => void;
}

/** Tick a few salesmen, or All. Pass the ticked keys as `salesmen=` (comma list) unless all are ticked. */
export function SalesmanChecklist({ salesmen, value, onChange }: SalesmanChecklistProps) {
  const options = salesmanKeys(salesmen);
  const allTicked = value.size === options.length;
  const toggle = (k: string) => {
    const next = new Set(value);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    onChange(next);
  };
  return (
    <div>
      <div className="flex items-center gap-4 mb-1">
        <span className="text-sm font-medium text-gray-700">Salesmen</span>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={allTicked}
            onChange={() => onChange(allTicked ? new Set() : new Set(options.map(([k]) => k)))}
          />
          All
        </label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1 max-h-48 overflow-y-auto border rounded p-2">
        {options.map(([k, label]) => (
          <label key={k} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={value.has(k)} onChange={() => toggle(k)} />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}
