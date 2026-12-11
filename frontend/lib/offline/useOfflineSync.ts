'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getCatalog, refreshCatalogIfStale } from './catalog';
import { isConnectivityError } from './connectivity';
import {
  listQueuedSales,
  removeQueuedSale,
  retryQueuedSale,
  subscribeToQueue,
  type QueuedSale,
} from './saleQueue';
import { syncQueuedSales, type SyncSummary } from './sync';

function subscribeOnline(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

/** While sales are waiting, re-try this often even without an 'online' event. */
const RETRY_INTERVAL_MS = 30_000;

export interface OfflineSyncState {
  /** False when the browser is offline or the server didn't answer last time. */
  online: boolean;
  syncing: boolean;
  pending: QueuedSale[];
  failed: QueuedSale[];
  lastSync: SyncSummary | null;
  catalogFetchedAt: string | null;
  syncNow: () => Promise<void>;
  retry: (sale: QueuedSale) => Promise<void>;
  discard: (sale: QueuedSale) => Promise<void>;
}

/**
 * Drives POS offline mode: watches connectivity, replays queued sales when
 * the connection returns, and keeps the offline stock catalogue fresh.
 * Mount once per page (the POS layout does).
 */
export function useOfflineSync(): OfflineSyncState {
  const queryClient = useQueryClient();
  const browserOnline = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true
  );
  const [serverReachable, setServerReachable] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [sales, setSales] = useState<QueuedSale[]>([]);
  const [lastSync, setLastSync] = useState<SyncSummary | null>(null);
  const [catalogFetchedAt, setCatalogFetchedAt] = useState<string | null>(null);
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    try {
      const all = await listQueuedSales();
      if (mounted.current) setSales(all);
    } catch {
      // IndexedDB unavailable (private mode on some browsers) — nothing queued.
    }
  }, []);

  const refreshCatalog = useCallback(async () => {
    try {
      await refreshCatalogIfStale();
      if (mounted.current) setServerReachable(true);
    } catch (error) {
      if (isConnectivityError(error) && mounted.current) setServerReachable(false);
    }
    const snapshot = await getCatalog().catch(() => null);
    if (mounted.current) setCatalogFetchedAt(snapshot?.fetched_at ?? null);
  }, []);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await syncQueuedSales();
      if (!mounted.current) return;
      setLastSync(result);
      if (result.outcome === 'offline') setServerReachable(false);
      else if (result.outcome === 'done') setServerReachable(true);
      if (result.synced > 0) {
        // Synced sales just moved stock and till totals on the server.
        queryClient.invalidateQueries({ queryKey: ['stock-on-hand'] });
        queryClient.invalidateQueries({ queryKey: ['stock-items'] });
      }
    } catch (error) {
      console.warn('Offline sync failed', error);
    } finally {
      if (mounted.current) setSyncing(false);
      reload();
    }
  }, [queryClient, reload]);

  // Connectivity events + initial sync/catalogue refresh.
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeToQueue(reload);

    const goOnline = () => {
      setServerReachable(true);
      syncNow();
      refreshCatalog();
    };
    window.addEventListener('online', goOnline);

    // Deferred so the first render commits before any state changes.
    const kickoff = setTimeout(() => {
      reload();
      if (navigator.onLine) {
        syncNow();
        refreshCatalog();
      } else {
        getCatalog()
          .then((s) => mounted.current && setCatalogFetchedAt(s?.fetched_at ?? null))
          .catch(() => undefined);
      }
    }, 0);

    return () => {
      mounted.current = false;
      clearTimeout(kickoff);
      unsubscribe();
      window.removeEventListener('online', goOnline);
    };
  }, [reload, syncNow, refreshCatalog]);

  const pending = sales.filter((s) => s.status === 'pending');
  const failed = sales.filter((s) => s.status === 'failed');

  // Keep retrying while anything is waiting: the 'online' event doesn't fire
  // when the router comes back but the browser never noticed it was gone.
  useEffect(() => {
    if (pending.length === 0) return;
    const id = setInterval(() => {
      if (navigator.onLine) syncNow();
    }, RETRY_INTERVAL_MS);
    return () => clearInterval(id);
  }, [pending.length, syncNow]);

  const retry = useCallback(
    async (sale: QueuedSale) => {
      await retryQueuedSale(sale);
      await syncNow();
    },
    [syncNow]
  );

  const discard = useCallback(async (sale: QueuedSale) => {
    await removeQueuedSale(sale.client_reference);
  }, []);

  return {
    online: browserOnline && serverReachable,
    syncing,
    pending,
    failed,
    lastSync,
    catalogFetchedAt,
    syncNow,
    retry,
    discard,
  };
}
