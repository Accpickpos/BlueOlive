/**
 * Durable queue of cash sales rung up while the till couldn't reach the
 * server (internet outage, load shedding taking the router down, backend
 * restarting).
 *
 * Every sale carries a till-generated client_reference. The backend treats
 * it as an idempotency key (CashSaleViewSet.create), so replaying a sale
 * whose first attempt did reach the server returns the existing sale rather
 * than deducting stock and cash twice. That is what makes it safe to queue
 * on *any* connectivity failure, including a timeout after the request was
 * sent.
 */

import { idbDelete, idbGetAll, idbPut, isIndexedDBAvailable, STORES } from './db';

export type QueuedSaleStatus =
  /** Waiting to be sent. */
  | 'pending'
  /** The server rejected it (validation/business rule); needs a person. */
  | 'failed'
  /** Accepted by the server; kept for a few days as a record. */
  | 'synced';

export interface QueuedSalePayload {
  client_reference: string;
  sale_number: string;
  sale_date: string;
  lines: unknown[];
  tenders: unknown[];
  notes?: string;
  cashier?: number;
  captured_offline: true;
  offline_captured_at: string;
}

export interface QueuedSale {
  client_reference: string;
  sale_number: string;
  /** Tenant and shop the sale belongs to, captured at sale time. */
  tenant: string | null;
  shop_id: string | null;
  payload: QueuedSalePayload;
  total: number;
  captured_at: string;
  status: QueuedSaleStatus;
  attempts: number;
  last_error?: string;
  last_attempt_at?: string;
  synced_at?: string;
  server_id?: number | string;
}

/** Synced sales are kept this long so the cashier can see what went through. */
const SYNCED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// ---- change notification (this tab + other tabs) ----

type Listener = () => void;
const listeners = new Set<Listener>();
const CHANNEL_NAME = 'blueolive-offline-queue';
let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = () => listeners.forEach((l) => l());
  return channel;
}

export function subscribeToQueue(listener: Listener): () => void {
  listeners.add(listener);
  getChannel();
  return () => listeners.delete(listener);
}

function notify(): void {
  listeners.forEach((l) => l());
  getChannel()?.postMessage('changed');
}

// ---- ids ----

export function newClientReference(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // RFC 4122 v4 from getRandomValues (randomUUID needs a secure context).
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Sale number in the server's own format (CS-XXXXXXXX), derived from the
 * reference so the printed slip matches the record once it syncs.
 */
export function saleNumberFor(clientReference: string): string {
  return `CS-${clientReference.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

// ---- queue operations ----

export async function listQueuedSales(): Promise<QueuedSale[]> {
  if (!isIndexedDBAvailable()) return [];
  const all = await idbGetAll<QueuedSale>(STORES.sales);
  return all.sort((a, b) => a.captured_at.localeCompare(b.captured_at));
}

export async function enqueueSale(
  sale: Omit<QueuedSale, 'status' | 'attempts'>
): Promise<QueuedSale> {
  if (!isIndexedDBAvailable()) {
    throw new Error('This browser cannot store sales offline.');
  }
  const queued: QueuedSale = { ...sale, status: 'pending', attempts: 0 };
  await idbPut(STORES.sales, queued);
  notify();
  return queued;
}

export async function saveQueuedSale(sale: QueuedSale): Promise<void> {
  await idbPut(STORES.sales, sale);
  notify();
}

/** Put a failed sale back in line (e.g. after fixing stock on the server). */
export async function retryQueuedSale(sale: QueuedSale): Promise<void> {
  await saveQueuedSale({ ...sale, status: 'pending', last_error: undefined });
}

export async function removeQueuedSale(clientReference: string): Promise<void> {
  await idbDelete(STORES.sales, clientReference);
  notify();
}

export async function pruneSyncedSales(now: number = Date.now()): Promise<void> {
  const sales = await listQueuedSales();
  const stale = sales.filter(
    (s) =>
      s.status === 'synced' &&
      s.synced_at &&
      now - new Date(s.synced_at).getTime() > SYNCED_RETENTION_MS
  );
  for (const s of stale) await idbDelete(STORES.sales, s.client_reference);
  if (stale.length) notify();
}
