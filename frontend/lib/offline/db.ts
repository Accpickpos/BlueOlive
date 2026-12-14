/**
 * Minimal promise wrapper over IndexedDB for POS offline mode.
 *
 * IndexedDB (not localStorage) because queued sales must survive a browser
 * crash or a power cut mid-shift, and the stock catalogue can be several MB.
 */

const DB_NAME = 'blueolive-offline';
const DB_VERSION = 1;

export const STORES = {
  /** Cash sales rung up while offline, keyed by client_reference. */
  sales: 'sales',
  /** Stock catalogue snapshots, keyed by `${tenant}:${shopId}`. */
  catalog: 'catalog',
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

let dbPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDBAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.sales)) {
        db.createObjectStore(STORES.sales, { keyPath: 'client_reference' });
      }
      if (!db.objectStoreNames.contains(STORES.catalog)) {
        db.createObjectStore(STORES.catalog, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading the schema: let go so it isn't blocked.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

function run<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const request = fn(tx.objectStore(store));
        // Resolve on commit, not on request success, so a caller never sees
        // a write as done before it is durable.
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

export function idbGet<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return run<T | undefined>(store, 'readonly', (s) => s.get(key));
}

export function idbGetAll<T>(store: StoreName): Promise<T[]> {
  return run<T[]>(store, 'readonly', (s) => s.getAll());
}

export function idbPut<T>(store: StoreName, value: T): Promise<IDBValidKey> {
  return run(store, 'readwrite', (s) => s.put(value));
}

export function idbDelete(store: StoreName, key: IDBValidKey): Promise<undefined> {
  return run(store, 'readwrite', (s) => s.delete(key));
}

/** Test hook: forget the cached connection (e.g. after deleting the DB). */
export function _resetDBForTests(): void {
  dbPromise = null;
}
