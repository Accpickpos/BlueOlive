/**
 * Ringing up a cash sale with an offline fallback, and replaying the queue
 * once the connection is back.
 */

import { api, getApiErrorMessage } from '@/lib/api';
import { ENDPOINTS } from '@/lib/api-config';
import type { CashSaleCreateData, TransactionResponse } from '@/lib/posApi';
import { adjustCatalogStock } from './catalog';
import { browserReportsOffline, isAuthError, isConnectivityError } from './connectivity';
import {
  enqueueSale,
  listQueuedSales,
  newClientReference,
  pruneSyncedSales,
  saleNumberFor,
  saveQueuedSale,
  type QueuedSale,
} from './saleQueue';

/**
 * How long the cashier waits on a live submit before the sale is queued
 * instead. The shared axios client allows 3 minutes (tenant creation runs
 * migrations), which is far too long with a customer at the counter.
 */
const ONLINE_SUBMIT_TIMEOUT_MS = 15_000;
const SYNC_TIMEOUT_MS = 30_000;

export type CashSaleSubmitResult =
  | { mode: 'online'; sale: TransactionResponse }
  | { mode: 'offline'; queued: QueuedSale };

export interface SubmitContext {
  cashierId?: number;
  /** Sale total incl. VAT, for the offline slip and queue list. */
  total: number;
}

function currentTenantAndShop(): { tenant: string | null; shop_id: string | null } {
  if (typeof window === 'undefined') return { tenant: null, shop_id: null };
  return {
    tenant: localStorage.getItem('tenant'),
    shop_id: localStorage.getItem('currentShopId'),
  };
}

function scopeHeaders(sale: Pick<QueuedSale, 'tenant' | 'shop_id'>): Record<string, string> {
  const headers: Record<string, string> = {};
  if (sale.tenant) headers['X-Tenant'] = sale.tenant;
  if (sale.shop_id) headers['X-Shop-ID'] = sale.shop_id;
  return headers;
}

/**
 * Submit a cash sale; if the server can't be reached, store it on this
 * device and report it as captured offline. Throws only when the server
 * answered and rejected the sale (the cashier needs to fix something).
 */
export async function submitCashSale(
  data: CashSaleCreateData,
  ctx: SubmitContext
): Promise<CashSaleSubmitResult> {
  // Generated up front for every sale, online or not: if the live request
  // times out after reaching the server, the queued replay carries the same
  // reference and the server recognises it.
  const client_reference = newClientReference();
  const sale_number = saleNumberFor(client_reference);
  const scope = currentTenantAndShop();
  const base = {
    ...data,
    client_reference,
    sale_number,
    ...(ctx.cashierId ? { cashier: ctx.cashierId } : {}),
  };

  if (!browserReportsOffline()) {
    try {
      const response = await api.post<TransactionResponse>(ENDPOINTS.POS.CASH_SALES, base, {
        timeout: ONLINE_SUBMIT_TIMEOUT_MS,
        headers: scopeHeaders(scope),
      });
      return { mode: 'online', sale: response.data };
    } catch (error) {
      if (!isConnectivityError(error)) {
        throw new Error(getApiErrorMessage(error, 'Failed to create cash sale'));
      }
      // Fall through and queue it.
    }
  }

  const capturedAt = new Date().toISOString();
  const queued = await enqueueSale({
    client_reference,
    sale_number,
    ...scope,
    payload: {
      ...base,
      lines: data.lines,
      tenders: data.tenders,
      captured_offline: true,
      offline_captured_at: capturedAt,
    },
    total: ctx.total,
    captured_at: capturedAt,
  });
  // Keep the cached on-hand figures honest for the rest of the outage.
  await adjustCatalogStock(
    data.lines.map((l) => ({ stock_code: l.stock_code, quantity: Number(l.quantity) || 0 }))
  ).catch(() => undefined);
  return { mode: 'offline', queued };
}

export type SyncOutcome =
  /** Ran through the queue (some may have been rejected — see `failed`). */
  | 'done'
  /** Lost the connection part way; the rest stay queued. */
  | 'offline'
  /** Session expired; the cashier must sign in again before syncing. */
  | 'auth'
  /** Another tab is already syncing. */
  | 'busy';

export interface SyncSummary {
  outcome: SyncOutcome;
  synced: number;
  failed: number;
  remaining: number;
}

let inFlight: Promise<SyncSummary> | null = null;

/**
 * Send every pending sale, oldest first. Safe to call often: concurrent
 * calls share one run, and other tabs are excluded with a Web Lock.
 */
export function syncQueuedSales(): Promise<SyncSummary> {
  if (inFlight) return inFlight;
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  const run: Promise<SyncSummary> = locks
    ? (locks.request('blueolive-offline-sync', { ifAvailable: true }, (lock) =>
        lock ? flushQueue() : busy()
      ) as unknown as Promise<SyncSummary>)
    : flushQueue();
  inFlight = run.finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function busy(): Promise<SyncSummary> {
  const pending = (await listQueuedSales()).filter((s) => s.status === 'pending').length;
  return { outcome: 'busy', synced: 0, failed: 0, remaining: pending };
}

async function flushQueue(): Promise<SyncSummary> {
  const pending = (await listQueuedSales()).filter((s) => s.status === 'pending');
  let synced = 0;
  let failed = 0;

  for (let i = 0; i < pending.length; i++) {
    const sale = pending[i];
    const attempt: QueuedSale = {
      ...sale,
      attempts: sale.attempts + 1,
      last_attempt_at: new Date().toISOString(),
    };
    try {
      const response = await api.post<TransactionResponse>(
        ENDPOINTS.POS.CASH_SALES,
        sale.payload,
        { timeout: SYNC_TIMEOUT_MS, headers: scopeHeaders(sale) }
      );
      await saveQueuedSale({
        ...attempt,
        status: 'synced',
        last_error: undefined,
        synced_at: new Date().toISOString(),
        server_id: response.data.id,
        sale_number: String(response.data.sale_number ?? sale.sale_number),
      });
      synced++;
    } catch (error) {
      const remaining = pending.length - i;
      if (isConnectivityError(error)) {
        await saveQueuedSale({ ...attempt, last_error: 'Server not reachable' });
        return { outcome: 'offline', synced, failed, remaining };
      }
      if (isAuthError(error)) {
        await saveQueuedSale({ ...attempt, last_error: 'Sign in again to sync' });
        return { outcome: 'auth', synced, failed, remaining };
      }
      // The server looked at it and said no. Don't block the sales behind
      // it — park it for a person to review.
      await saveQueuedSale({
        ...attempt,
        status: 'failed',
        last_error: getApiErrorMessage(error, 'Rejected by the server'),
      });
      failed++;
    }
  }

  await pruneSyncedSales();
  return { outcome: 'done', synced, failed, remaining: 0 };
}
