import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for the IndexedDB wrapper (jsdom has no IndexedDB).
const stores = vi.hoisted(() => new Map<string, Map<string, unknown>>());
vi.mock('./db', () => {
  const keyOf = (store: string, value: Record<string, unknown>) =>
    String(store === 'sales' ? value.client_reference : value.key);
  const s = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  return {
    STORES: { sales: 'sales', catalog: 'catalog' },
    isIndexedDBAvailable: () => true,
    idbGet: async (store: string, key: string) => s(store).get(key),
    idbGetAll: async (store: string) => [...s(store).values()],
    idbPut: async (store: string, value: Record<string, unknown>) => {
      s(store).set(keyOf(store, value), structuredClone(value));
    },
    idbDelete: async (store: string, key: string) => {
      s(store).delete(key);
    },
  };
});

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { post, get } };
});

import { _resetCatalogMemoryForTests, refreshCatalog, searchCatalog } from './catalog';
import { isConnectivityError } from './connectivity';
import { listQueuedSales, saleNumberFor } from './saleQueue';
import { submitCashSale, syncQueuedSales } from './sync';

const SALE = {
  sale_date: '2026-12-08',
  lines: [{ stock_code: 'SKU1', description: 'Item', quantity: 2, unit_price: 50, tax_code: 1 }],
  tenders: [{ tender_type: 'CASH' as const, amount: 114 }],
};

const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK', request: {} });
const httpError = (status: number, data: unknown = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { request: {}, response: { status, data } });

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => {
  stores.clear();
  post.mockReset();
  get.mockReset();
  setOnline(true);
  localStorage.setItem('tenant', 'acme');
  localStorage.setItem('currentShopId', '3');
  _resetCatalogMemoryForTests();
});

describe('isConnectivityError', () => {
  it('treats no-response and gateway errors as connectivity, 4xx as rejection', () => {
    expect(isConnectivityError(networkError())).toBe(true);
    expect(isConnectivityError(httpError(503))).toBe(true);
    expect(isConnectivityError(httpError(400))).toBe(false);
    expect(isConnectivityError(new Error('plain'))).toBe(false);
  });
});

describe('submitCashSale', () => {
  it('posts online with an idempotency key and matching sale number', async () => {
    post.mockResolvedValue({ data: { id: 7, sale_number: 'CS-X' } });

    const result = await submitCashSale(SALE, { cashierId: 5, total: 114 });

    expect(result.mode).toBe('online');
    const [, body, config] = post.mock.calls[0];
    expect(body.sale_number).toBe(saleNumberFor(body.client_reference));
    expect(body.cashier).toBe(5);
    expect(body.captured_offline).toBeUndefined();
    expect(config.headers).toEqual({ 'X-Tenant': 'acme', 'X-Shop-ID': '3' });
    expect(await listQueuedSales()).toHaveLength(0);
  });

  it('queues the sale with the same reference when the server is unreachable', async () => {
    post.mockRejectedValue(networkError());

    const result = await submitCashSale(SALE, { cashierId: 5, total: 114 });

    expect(result.mode).toBe('offline');
    const attempted = post.mock.calls[0][1];
    const [queued] = await listQueuedSales();
    expect(queued.client_reference).toBe(attempted.client_reference);
    expect(queued.payload.captured_offline).toBe(true);
    expect(queued.tenant).toBe('acme');
    expect(queued.shop_id).toBe('3');
    expect(queued.status).toBe('pending');
  });

  it('queues without trying the network when the browser is offline', async () => {
    setOnline(false);

    const result = await submitCashSale(SALE, { total: 114 });

    expect(result.mode).toBe('offline');
    expect(post).not.toHaveBeenCalled();
  });

  it('surfaces a server rejection instead of queuing it', async () => {
    post.mockRejectedValue(httpError(400, { error: 'Insufficient stock' }));

    await expect(submitCashSale(SALE, { total: 114 })).rejects.toThrow('Insufficient stock');
    expect(await listQueuedSales()).toHaveLength(0);
  });
});

describe('syncQueuedSales', () => {
  async function queueTwo() {
    setOnline(false);
    await submitCashSale(SALE, { total: 114 });
    await new Promise((r) => setTimeout(r, 2)); // distinct captured_at
    await submitCashSale(SALE, { total: 114 });
    setOnline(true);
    return listQueuedSales();
  }

  it('sends oldest first to the original tenant/shop and parks rejections', async () => {
    const [first, second] = await queueTwo();
    localStorage.setItem('currentShopId', '99'); // till switched shop since
    post
      .mockRejectedValueOnce(httpError(400, { error: 'Bad line' }))
      .mockResolvedValueOnce({ data: { id: 11, sale_number: second.sale_number } });

    const summary = await syncQueuedSales();

    expect(summary).toMatchObject({ outcome: 'done', synced: 1, failed: 1 });
    expect(post.mock.calls[0][1].client_reference).toBe(first.client_reference);
    expect(post.mock.calls[1][2].headers['X-Shop-ID']).toBe('3');
    const byRef = Object.fromEntries((await listQueuedSales()).map((s) => [s.client_reference, s]));
    expect(byRef[first.client_reference]).toMatchObject({ status: 'failed', last_error: 'Bad line' });
    expect(byRef[second.client_reference]).toMatchObject({ status: 'synced', server_id: 11 });
  });

  it('stops at the first connectivity failure and keeps the rest pending', async () => {
    await queueTwo();
    post.mockRejectedValue(networkError());

    const summary = await syncQueuedSales();

    expect(summary).toMatchObject({ outcome: 'offline', synced: 0, remaining: 2 });
    expect(post).toHaveBeenCalledTimes(1);
    const sales = await listQueuedSales();
    expect(sales.every((s) => s.status === 'pending')).toBe(true);
    expect(sales[0].attempts).toBe(1);
  });

  it('reports an expired session without discarding anything', async () => {
    await queueTwo();
    post.mockRejectedValue(httpError(401));

    const summary = await syncQueuedSales();

    expect(summary.outcome).toBe('auth');
    expect((await listQueuedSales()).filter((s) => s.status === 'pending')).toHaveLength(2);
  });
});

describe('offline catalogue', () => {
  it('searches code, description and exact barcode, exact hits first, and tracks offline sales', async () => {
    get.mockResolvedValue({
      data: {
        results: [
          { stock_code: 'ABC10', description: 'Bolt', barcode: '600100', quantity_on_hand: '5' },
          { stock_code: 'ABC1', description: 'Nut', barcode: null, quantity_on_hand: '5' },
          { stock_code: 'XYZ', description: 'abc washer', barcode: null, quantity_on_hand: '5' },
        ],
      },
    });
    await refreshCatalog();

    const abc = await searchCatalog('abc1');
    expect(abc.results.map((i) => i.stock_code)).toEqual(['ABC1', 'ABC10']);
    expect((await searchCatalog('600100')).results[0].stock_code).toBe('ABC10');
    expect((await searchCatalog('abc')).count).toBe(3);

    setOnline(false);
    await submitCashSale(
      { ...SALE, lines: [{ ...SALE.lines[0], stock_code: 'ABC1', quantity: 2 }] },
      { total: 114 }
    );
    const [nut] = (await searchCatalog('ABC1')).results;
    expect(Number(nut.quantity_on_hand)).toBe(3);
  });
});
