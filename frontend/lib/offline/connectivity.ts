import type { MaybeAxiosError } from '@/lib/types/errors';

/**
 * True when a request failed because the server couldn't be reached, as
 * opposed to the server answering "no". Covers: no network at all, DNS/
 * router down (load shedding), timeouts, and a gateway that is up while
 * the backend behind it is not (502/503/504).
 *
 * Only these failures are safe to queue and retry blindly; a 4xx means the
 * server looked at the sale and rejected it.
 */
export function isConnectivityError(error: unknown): boolean {
  const err = error as MaybeAxiosError & { code?: string };
  if (!err || typeof err !== 'object') return false;
  const status = err.response?.status;
  if (status === undefined) {
    // axios sets `request` but no `response` when nothing came back.
    return (
      err.code === 'ERR_NETWORK' ||
      err.code === 'ECONNABORTED' ||
      err.code === 'ETIMEDOUT' ||
      (err.code !== 'ERR_CANCELED' && 'request' in err) ||
      err.message === 'Network Error'
    );
  }
  return status === 502 || status === 503 || status === 504;
}

export function isAuthError(error: unknown): boolean {
  const status = (error as MaybeAxiosError)?.response?.status;
  return status === 401 || status === 403;
}

/** Best-effort: navigator.onLine is only reliable when it says false. */
export function browserReportsOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}
