'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, CloudOff, Loader2, RefreshCw } from 'lucide-react';
import { useOfflineSync } from '@/lib/offline/useOfflineSync';
import type { QueuedSale } from '@/lib/offline/saleQueue';

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Registers the service worker that keeps POS pages loadable without a
 * connection. Production only: in dev the bundles change on every edit and
 * a cached copy would just get in the way.
 */
function useServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (navigator.onLine) {
          registration.active?.postMessage({
            type: 'warm',
            urls: ['/dashboard/pos', '/dashboard/pos/cash-sales/create'],
          });
        }
      })
      .catch((error) => {
        console.warn('Service worker registration failed', error);
      });
  }, []);
}

/**
 * Connection and offline-queue status for the POS screens. Stays out of the
 * way while online with nothing waiting.
 */
export function OfflineStatusBar() {
  useServiceWorker();
  const { online, syncing, pending, failed, lastSync, catalogFetchedAt, syncNow, retry, discard } =
    useOfflineSync();
  const [showFailed, setShowFailed] = useState(false);

  const needsSignIn = lastSync?.outcome === 'auth' && pending.length > 0;

  if (online && !syncing && pending.length === 0 && failed.length === 0) return null;

  return (
    <div className="mb-3 space-y-2" role="status" aria-live="polite">
      {!online && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <CloudOff className="h-4 w-4 shrink-0" />
          <span className="font-semibold">Offline</span>
          <span>
            Cash sales are saved on this device and sent when the connection is back.
          </span>
          <span className="text-amber-700">
            {catalogFetchedAt
              ? `Item list from ${formatTime(catalogFetchedAt)}.`
              : 'No item list saved on this device yet. Items can only be found once it has been online.'}
          </span>
        </div>
      )}

      {(pending.length > 0 || syncing) && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700">
          {syncing ? (
            <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          ) : (
            <RefreshCw className="h-4 w-4 text-slate-500" />
          )}
          <span>
            {syncing
              ? `Sending ${plural(pending.length, 'sale')} to the server…`
              : needsSignIn
                ? `${plural(pending.length, 'sale')} waiting. Your session has expired; sign in again to send them.`
                : `${plural(pending.length, 'sale')} waiting to be sent.`}
          </span>
          {!syncing && online && (
            <button
              type="button"
              onClick={() => syncNow()}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-100"
            >
              Send now
            </button>
          )}
        </div>
      )}

      {failed.length > 0 && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          <div className="flex flex-wrap items-center gap-3">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {plural(failed.length, 'offline sale')} {failed.length === 1 ? 'was' : 'were'} rejected
              by the server and {failed.length === 1 ? 'needs' : 'need'} attention.
            </span>
            <button
              type="button"
              onClick={() => setShowFailed((v) => !v)}
              className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-red-100"
            >
              {showFailed ? 'Hide' : 'Review'}
            </button>
          </div>
          {showFailed && (
            <ul className="mt-2 divide-y divide-red-200 border-t border-red-200">
              {failed.map((sale) => (
                <FailedSaleRow key={sale.client_reference} sale={sale} retry={retry} discard={discard} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function FailedSaleRow({
  sale,
  retry,
  discard,
}: {
  sale: QueuedSale;
  retry: (s: QueuedSale) => Promise<void>;
  discard: (s: QueuedSale) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const lines = sale.payload.lines as { stock_code?: string; description?: string; quantity?: number }[];

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">
          {sale.sale_number} · R{sale.total.toFixed(2)} · {formatTime(sale.captured_at)}
        </span>
        <span className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await retry(sale);
              } finally {
                setBusy(false);
              }
            }}
            className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-red-100 disabled:opacity-50"
          >
            Try again
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const ok = window.confirm(
                `Discard ${sale.sale_number}? It will not be recorded on the server, so stock and ` +
                  `cash-up won't include it. Capture it again manually if the sale stands.`
              );
              if (ok) await discard(sale);
            }}
            className="rounded-md px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
          >
            Discard
          </button>
        </span>
      </div>
      <p className="mt-0.5 text-xs text-red-700">{sale.last_error}</p>
      <p className="mt-0.5 text-xs text-red-900/70">
        {lines.map((l) => `${l.quantity ?? ''} × ${l.stock_code ?? l.description ?? ''}`).join(', ')}
      </p>
    </li>
  );
}

export default OfflineStatusBar;
