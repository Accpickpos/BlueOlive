'use client';

/**
 * VAT rates for every screen that shows VAT (POS, purchase orders, cash book,
 * stock maintenance), from the tax codes set up under Admin > Settings > Tax
 * Codes. Document lines carry the admin tax code number (TaxCode.code); 0
 * means "no VAT". Nothing here assumes a rate.
 *
 * Fetched from the read-only tax-rates endpoint (users entering documents may
 * lack Settings access) and kept on the device so POS totals still show
 * correctly during an outage.
 */

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { idbGet, idbPut, isIndexedDBAvailable, STORES } from '@/lib/offline/db';

export interface PosTaxCode {
  /** TaxCode row id, for fields that reference the row (stock items). */
  id?: number;
  code: number;
  description: string;
  rate: string | number;
  is_default: boolean;
}

export const NO_VAT_CODE = 0;

/**
 * Placeholder for "the admin default tax code" on a line created before the
 * codes have loaded. Resolve it with resolveTaxCode before calculating or
 * sending the line.
 */
export const DEFAULT_TAX = 'default';

export function resolveTaxCode(code: number | string | null | undefined, defaultCode: number): number {
  if (code === DEFAULT_TAX || code === null || code === undefined || code === '') return defaultCode;
  return Number(code);
}

function cacheKey(): string {
  const tenant = typeof window !== 'undefined' ? localStorage.getItem('tenant') ?? '' : '';
  return `taxcodes:${tenant}`;
}

export interface PosTaxCodes {
  codes: PosTaxCode[];
  /** Base tax code from Settings > System Configuration, resolved by the server. */
  defaultCode: number | null;
}

export async function fetchTaxCodes(): Promise<PosTaxCodes> {
  try {
    const { data } = await api.get<{ results: PosTaxCode[]; default_code?: number | null }>(
      ENDPOINTS.SETTINGS.TAX_RATES,
      { timeout: 10_000 }
    );
    const result = { codes: data.results, defaultCode: data.default_code ?? null };
    if (isIndexedDBAvailable()) {
      await idbPut(STORES.catalog, { key: cacheKey(), items: result.codes, defaultCode: result.defaultCode }).catch(
        () => undefined
      );
    }
    return result;
  } catch (error) {
    if (!isIndexedDBAvailable()) throw error;
    const cached = await idbGet<{ items: PosTaxCode[]; defaultCode?: number | null }>(
      STORES.catalog,
      cacheKey()
    ).catch(() => undefined);
    if (cached) return { codes: cached.items, defaultCode: cached.defaultCode ?? null };
    throw error;
  }
}

/** VAT for a line tax code as a fraction (0.15 for 15%); 0 if unknown or "no VAT". */
export function vatFractionFor(codes: PosTaxCode[], code: number | string | null | undefined): number {
  const n = Number(code);
  if (!Number.isFinite(n) || n === NO_VAT_CODE) return 0;
  const match = codes.find((c) => c.code === n);
  return match ? Number(match.rate) / 100 : 0;
}

/**
 * The base tax code from Settings (when the server sent one that is still
 * active), else the code flagged default, else the lowest active code,
 * else "no VAT".
 */
export function defaultTaxCode(codes: PosTaxCode[], baseCode?: number | null): number {
  if (baseCode != null && codes.some((c) => c.code === baseCode)) return baseCode;
  return codes.find((c) => c.is_default)?.code ?? codes[0]?.code ?? NO_VAT_CODE;
}

export function taxCodeLabel(c: PosTaxCode): string {
  return `${c.code} - ${c.description} (${Number(c.rate)}%)`;
}

// Stable while loading, so effects keyed on `codes` don't re-run every render.
const NO_CODES: PosTaxCode[] = [];

export function useTaxCodes() {
  const query = useQuery({
    queryKey: ['pos-tax-codes'],
    queryFn: fetchTaxCodes,
    staleTime: 5 * 60_000,
  });
  const codes = query.data?.codes ?? NO_CODES;
  return {
    codes,
    isLoading: query.isLoading,
    /** Set when the codes couldn't be loaded at all (none cached either). */
    error: query.error,
    defaultCode: defaultTaxCode(codes, query.data?.defaultCode),
    rateFor: (code: number | string | null | undefined) => vatFractionFor(codes, code),
  };
}
