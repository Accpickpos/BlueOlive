import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/lib/offline/db', () => ({
  STORES: { sales: 'sales', catalog: 'catalog' },
  isIndexedDBAvailable: () => true,
  idbGet: async (_s: string, key: string) => store.get(key),
  idbPut: async (_s: string, value: { key: string }) => {
    store.set(value.key, structuredClone(value));
  },
}));

const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get } }));

import {
  DEFAULT_TAX,
  defaultTaxCode,
  fetchTaxCodes,
  resolveTaxCode,
  vatFractionFor,
  type PosTaxCode,
} from './taxCodes';

const CODES: PosTaxCode[] = [
  { code: 1, description: 'Standard', rate: '15.00', is_default: false },
  { code: 2, description: 'Zero rated', rate: '0.00', is_default: false },
  { code: 4, description: 'Special', rate: '16.00', is_default: true },
];

beforeEach(() => {
  store.clear();
  get.mockReset();
  localStorage.setItem('tenant', 'acme');
});

describe('VAT from admin tax codes', () => {
  it('uses the rate configured on the code', () => {
    expect(vatFractionFor(CODES, 1)).toBeCloseTo(0.15);
    expect(vatFractionFor(CODES, '4')).toBeCloseTo(0.16);
    expect(vatFractionFor(CODES, 2)).toBe(0);
    expect(vatFractionFor(CODES, 0)).toBe(0); // no VAT
  });

  it('defaults to the code marked default in admin', () => {
    expect(defaultTaxCode(CODES)).toBe(4);
    expect(defaultTaxCode(CODES.map((c) => ({ ...c, is_default: false })))).toBe(1);
    expect(resolveTaxCode(DEFAULT_TAX, 4)).toBe(4);
    expect(resolveTaxCode(2, 4)).toBe(2);
  });

  it('prefers the base tax code from Settings over the flagged default', () => {
    expect(defaultTaxCode(CODES, 1)).toBe(1);
    expect(defaultTaxCode(CODES, 9)).toBe(4); // base code not active -> flagged default
    expect(defaultTaxCode(CODES, null)).toBe(4);
  });

  it('falls back to the codes saved on this device when offline', async () => {
    get.mockResolvedValueOnce({ data: { results: CODES, default_code: 1 } });
    expect(await fetchTaxCodes()).toEqual({ codes: CODES, defaultCode: 1 });

    get.mockRejectedValueOnce(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
    expect(await fetchTaxCodes()).toEqual({ codes: CODES, defaultCode: 1 });
  });

  it('fails when offline with nothing saved, rather than guessing a rate', async () => {
    get.mockRejectedValueOnce(new Error('Network Error'));
    await expect(fetchTaxCodes()).rejects.toThrow('Network Error');
  });
});
