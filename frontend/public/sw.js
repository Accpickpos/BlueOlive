/*
 * BlueOlive service worker: keeps the POS screens loadable when the till
 * has no connection (internet outage, load shedding taking the router
 * down), so a reload or a browser restart mid-outage doesn't stop sales.
 *
 * Sales themselves are queued in IndexedDB by the page (lib/offline); this
 * worker only serves the app's own files. API calls go to a different
 * origin and are never touched here.
 *
 * - /_next/static/*   cache-first (content-hashed, immutable)
 * - /dashboard/pos/*  network-first, falling back to the last good copy
 *   (page navigations and the RSC payloads behind client-side navigation)
 */

const VERSION = 'v1';
const STATIC_CACHE = `blueolive-static-${VERSION}`;
const PAGE_CACHE = `blueolive-pages-${VERSION}`;
const NETWORK_TIMEOUT_MS = 4000;
const POS_PREFIX = '/dashboard/pos';
const FALLBACK_PAGE = '/dashboard/pos/cash-sales/create';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC_CACHE, PAGE_CACHE]);
      for (const name of await caches.keys()) {
        if (name.startsWith('blueolive-') && !keep.has(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })()
  );
});

/**
 * The page asks for key POS screens to be cached up front, so the cash sale
 * screen opens offline even if the cashier never visited it directly today.
 */
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'warm' || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PAGE_CACHE);
      for (const path of data.urls) {
        const url = new URL(path, self.location.origin);
        if (url.origin !== self.location.origin || !url.pathname.startsWith(POS_PREFIX)) continue;
        try {
          const response = await fetch(url, { credentials: 'include' });
          if (response.ok && !response.redirected) {
            await cache.put(pageCacheKey(url, false), response);
          }
        } catch {
          // Offline right now; try again next time.
        }
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (!url.pathname.startsWith(POS_PREFIX)) return;

  const isRsc = request.headers.get('RSC') === '1' || url.searchParams.has('_rsc');
  if (request.mode === 'navigate' || isRsc) {
    event.respondWith(networkFirst(request, pageCacheKey(url, isRsc), request.mode === 'navigate'));
  }
});

/** RSC requests carry a varying ?_rsc= hash; store one copy per page. */
function pageCacheKey(url, isRsc) {
  const key = new URL(url.pathname, url.origin);
  url.searchParams.forEach((value, name) => {
    if (name !== '_rsc') key.searchParams.set(name, value);
  });
  if (isRsc) key.searchParams.set('__sw', 'rsc');
  return key.toString();
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function networkFirst(request, cacheKey, isNavigation) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const response = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
    // Only keep real pages: never a login redirect or an error page.
    if (response.ok && !response.redirected && response.type === 'basic') {
      cache.put(cacheKey, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    if (isNavigation) {
      const fallback = await cache.match(new URL(FALLBACK_PAGE, self.location.origin).toString());
      if (fallback) return fallback;
      return offlinePage();
    }
    return Response.error();
  }
}

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(request).then(
      (r) => {
        clearTimeout(timer);
        resolve(r);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function offlinePage() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Offline</title><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:32rem">' +
      '<h1>No connection</h1><p>This page hasn\'t been opened on this device while online, so it isn\'t ' +
      'available offline. Open <a href="' + FALLBACK_PAGE + '">Cash Sale</a> instead. ' +
      'It works offline once it has been opened online.</p></body>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}
