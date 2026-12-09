/**
 * Number helpers for API values. DRF serializes DecimalField as strings
 * ("12.5000"), so never call .toFixed()/.toLocaleString() or compare them directly.
 */

/** Coerce an API value (number, decimal string, null) to a finite number. */
export function num(value: unknown): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : 0;
}

/** Fixed decimals, e.g. fixed("12.5000", 2) -> "12.50". */
export function fixed(value: unknown, digits = 2): string {
  return num(value).toFixed(digits);
}

/** Rand amount without currency symbol, en-ZA grouping. */
export function money(value: unknown, digits = 0): string {
  return num(value).toLocaleString('en-ZA', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
