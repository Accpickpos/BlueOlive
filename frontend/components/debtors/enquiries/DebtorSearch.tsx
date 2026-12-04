'use client';

import { User } from 'lucide-react';
import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { SearchCombobox, type SearchComboboxResults } from '@/components/ui/search-combobox';

/**
 * Shape returned by DebtorViewSet.lookup (DebtorLookupSerializer).
 * NOTE: `id` is Django's internal pk; detail routes (/debtors/{dno}/...) use
 * `account_number` (= dno), so always key selections off account_number.
 */
export interface DebtorLookup {
  id: number;
  account_number: number;
  name: string;
  acctype?: string;
  balance: number;
  credit_limit?: number;
  is_blocked?: boolean;
}

interface DebtorSearchProps {
  onSelect: (debtor: DebtorLookup) => void;
  onClear?: () => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}

/**
 * Debtor typeahead for enquiry flows. Suggests debtors as soon as the box is
 * focused and narrows the list as the user types an account number or name.
 */
export default function DebtorSearch({
  onSelect,
  onClear,
  label = 'Debtor Account',
  placeholder = 'Search by account number or name...',
  disabled = false,
}: DebtorSearchProps) {
  const search = async (query: string, offset: number): Promise<SearchComboboxResults<DebtorLookup>> => {
    const response = await api.get<{ results: DebtorLookup[]; count: number; has_more: boolean }>(
      `${ENDPOINTS.DEBTORS.ACCOUNTS}lookup/`,
      { params: { search: query, limit: 20, offset } }
    );
    return {
      results: response.data?.results || [],
      count: response.data?.count,
      hasMore: response.data?.has_more || false,
    };
  };

  return (
    <SearchCombobox<DebtorLookup>
      queryKeyPrefix="debtor-enquiry-lookup"
      searchFn={search}
      getId={(debtor) => debtor.account_number}
      getLabel={(debtor) => `${debtor.account_number} - ${debtor.name}`}
      onSelect={onSelect}
      onClear={onClear}
      label={label}
      placeholder={placeholder}
      disabled={disabled}
      renderOption={(debtor) => (
        <div className="flex items-center justify-between">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 text-gray-400 shrink-0" />
              <span className="font-medium text-gray-900 truncate">{debtor.name}</span>
              {debtor.is_blocked && (
                <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700">Blocked</span>
              )}
            </div>
            <p className="text-sm text-gray-500 ml-6">Account: {debtor.account_number}</p>
          </div>
          <div className="text-right ml-4 shrink-0">
            <div className="font-medium text-gray-900">R{Number(debtor.balance || 0).toFixed(2)}</div>
            <div className="text-xs text-gray-400">Balance</div>
          </div>
        </div>
      )}
    />
  );
}
