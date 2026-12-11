/**
 * Local copy of the shop's active stock items so the POS item picker keeps
 * working when the server can't be reached. Refreshed in the background
 * while online (see useOfflineSync); one snapshot per tenant + shop.
 */

import { api } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import { idbGet, idbPut, isIndexedDBAvailable, STORES } from './db';

/** Row shape of GET /stock-items/offline-catalog/ (StockItemViewSet.offline_catalog). */
export interface CatalogItem {
  stock_code: string;
  description: string;
  barcode: string | null;
  selling_price_1: string | number;
  cost_price: string | number;
  average_cost: string | number;
  quantity_on_hand: string | number;
  allow_negative_quantities: boolean;
  tax_code: string | number | null;
  tax_code_number: number | null;
}

interface CatalogSnapshot {
  key: string;
  items: CatalogItem[];
  fetched_at: string;
}

/** Refresh the snapshot at most this often while online. */
export const CATALOG_MAX_AGE_MS = 30 * 60 * 1000;

let memory: CatalogSnapshot | null = null;

function scopeKey(): string {
  if (typeof window === 'undefined') return 'none';
  return `${localStorage.getItem('tenant') ?? ''}:${localStorage.getItem('currentShopId') ?? ''}`;
}

export async function getCatalog(): Promise<CatalogSnapshot | null> {
  const key = scopeKey();
  if (memory?.key === key) return memory;
  if (!isIndexedDBAvailable()) return null;
  memory = (await idbGet<CatalogSnapshot>(STORES.catalog, key)) ?? null;
  return memory;
}

export async function refreshCatalog(): Promise<CatalogSnapshot> {
  const key = scopeKey();
  const { data } = await api.get<{ results: CatalogItem[] }>(
    `${ENDPOINTS.STOCK_CONTROL.STOCK_ITEMS}offline-catalog/`,
    { timeout: 60_000 }
  );
  const snapshot: CatalogSnapshot = {
    key,
    items: data.results,
    fetched_at: new Date().toISOString(),
  };
  if (isIndexedDBAvailable()) await idbPut(STORES.catalog, snapshot);
  memory = snapshot;
  return snapshot;
}

export async function refreshCatalogIfStale(maxAgeMs = CATALOG_MAX_AGE_MS): Promise<void> {
  const current = await getCatalog();
  if (current && Date.now() - new Date(current.fetched_at).getTime() < maxAgeMs) return;
  await refreshCatalog();
}

/** Same contract as stockControlApi.stockItems.lookup, served from the snapshot. */
export async function searchCatalog(
  query: string,
  limit = 20,
  offset = 0
): Promise<{ results: CatalogItem[]; count: number; hasMore: boolean }> {
  const snapshot = await getCatalog();
  if (!snapshot) return { results: [], count: 0, hasMore: false };
  const q = query.trim().toLowerCase();
  const matches = q
    ? snapshot.items.filter(
        (i) =>
          i.stock_code.toLowerCase().includes(q) ||
          i.description.toLowerCase().includes(q) ||
          (i.barcode ?? '').toLowerCase() === q
      )
    : snapshot.items;
  // Exact code/barcode hits first, so a scanner lands on the right item.
  const ranked = q
    ? [...matches].sort((a, b) => rank(a, q) - rank(b, q))
    : matches;
  return {
    results: ranked.slice(offset, offset + limit),
    count: ranked.length,
    hasMore: offset + limit < ranked.length,
  };
}

function rank(item: CatalogItem, q: string): number {
  if (item.stock_code.toLowerCase() === q || (item.barcode ?? '').toLowerCase() === q) return 0;
  if (item.stock_code.toLowerCase().startsWith(q)) return 1;
  return 2;
}

/** Deduct sold quantities from the snapshot after an offline sale. */
export async function adjustCatalogStock(
  lines: { stock_code: string; quantity: number }[]
): Promise<void> {
  const snapshot = await getCatalog();
  if (!snapshot) return;
  const sold = new Map<string, number>();
  for (const l of lines) sold.set(l.stock_code, (sold.get(l.stock_code) ?? 0) + l.quantity);
  const items = snapshot.items.map((i) =>
    sold.has(i.stock_code)
      ? { ...i, quantity_on_hand: Number(i.quantity_on_hand) - (sold.get(i.stock_code) ?? 0) }
      : i
  );
  const updated = { ...snapshot, items };
  if (isIndexedDBAvailable()) await idbPut(STORES.catalog, updated);
  memory = updated;
}

/** Test hook. */
export function _resetCatalogMemoryForTests(): void {
  memory = null;
}
