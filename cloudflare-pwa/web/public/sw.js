/*
 * M12 (v1.8.14) Service Worker.
 *
 * - The precache list and the build hash are injected at build time by the `sw-precache` plugin in
 *   vite.config.ts (dist/web/sw.js). The cache name follows the build hash, so it never has to be bumped by hand.
 *   This source file (served as-is by the dev server) falls back to the minimal app shell.
 * - A new version is installed in the background but only activated after the user confirms the in-app
 *   "有更新" prompt (the page posts { type: 'SKIP_WAITING' }).
 * - Only navigation requests fall back to the cached app shell; a failed script / style / image request is a
 *   network error, never an HTML page.
 * - URLs with a query string (e.g. /?reset=CODE, /?invite=CODE, /?joinLedger=CODE) are never written to the cache.
 */
const CACHE_PREFIX = 'finance-pwa';
const BUILD_HASH = '__BUILD_HASH__';
const CACHE_VERSION = `${CACHE_PREFIX}-${BUILD_HASH === '__BUILD' + '_HASH__' ? 'dev' : BUILD_HASH}`;
const SHELL_URL = '/';
const OPTIONAL_GUARDIAN_PREFIX = 'finance-theme-guardian-';
const OPTIONAL_GUARDIAN_CACHE = OPTIONAL_GUARDIAN_PREFIX + 'v2';
const CHEN_GUARDIAN_URL = '/pet/chen/lock-avatar.webp';
// Pkg LS1 (SDD §4.3): keep selected non-default App icons offline across app-shell updates.
const OPTIONAL_ICON_PREFIX = 'finance-app-icon-';
const OPTIONAL_ICON_CACHE = OPTIONAL_ICON_PREFIX + 'v1';
const OPTIONAL_ICON_PATH_RE = /^\/icons\/app\/[^/]+\/icon-192\.png$/;
// v2.49.0: Web Share Target inbox — NEVER prefix with CACHE_PREFIX ('finance-pwa'), otherwise activate() will delete it!
const SHARE_INBOX_CACHE = 'finance-share-inbox';
const SHARE_LATEST_IMAGE_URL = '/__share/latest';
const SHARE_LATEST_TEXT_URL = '/__share/latest-text';
const SHARE_ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/heic']);
const SHARE_MAX_BYTES = 15 * 1024 * 1024;
const SHARE_TEXT_MAX_CHARS = 2000;
const FALLBACK_PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon.svg',
];
const PRECACHE_URLS =
  Array.isArray(self.__PRECACHE_MANIFEST__) && self.__PRECACHE_MANIFEST__.length > 0
    ? self.__PRECACHE_MANIFEST__
    : FALLBACK_PRECACHE;

self.addEventListener('install', (event) => {
  // No skipWaiting() here: the page decides when the new version takes over.
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      for (const path of PRECACHE_URLS) {
        const url = new URL(path, self.location.origin);
        const res = await fetch(new Request(url.href, { cache: 'reload' }));
        if (!res.ok || looksLikeWrongType(url, res)) {
          throw new Error(`precache failed: ${path}`); // install fails → the current version keeps running
        }
        await cache.put(path, res);
      }
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) =>
            (key.startsWith(CACHE_PREFIX) && key !== CACHE_VERSION) ||
            (key.startsWith(OPTIONAL_GUARDIAN_PREFIX) && key !== OPTIONAL_GUARDIAN_CACHE) ||
            (key.startsWith(OPTIONAL_ICON_PREFIX) && key !== OPTIONAL_ICON_CACHE)
          ).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

const IS_DEV_BUILD = BUILD_HASH === '__BUILD' + '_HASH__';

/**
 * Review (M12): Workers Static Assets with single-page-application fallback answer a missing file with
 * index.html (200). Never store HTML under a script / style URL — that would turn a gradual deployment race
 * into a white screen for the whole version.
 */
function looksLikeWrongType(url, res) {
  const type = String((res.headers && res.headers.get('content-type')) || '');
  return /\.(js|mjs|css)$/.test(url.pathname) && type.includes('text/html');
}

function isCacheable(url, res) {
  return Boolean(res && res.status === 200 && res.type === 'basic' && !url.search && !looksLikeWrongType(url, res));
}

async function fromCache(request) {
  const cache = await caches.open(CACHE_VERSION);
  return cache.match(request);
}

async function handleNavigation(request) {
  // App shell first (offline-first, and consistent with the precached bundle of this version)
  const shell = await fromCache(SHELL_URL);
  if (shell) return shell;
  try {
    const res = await fetch(request);
    const url = new URL(request.url);
    if (url.pathname === SHELL_URL && isCacheable(url, res)) {
      const copy = res.clone();
      caches.open(CACHE_VERSION).then((cache) => cache.put(SHELL_URL, copy));
    }
    return res;
  } catch (err) {
    const anyShell = await caches.match(SHELL_URL);
    if (anyShell) return anyShell;
    throw err;
  }
}

async function handleAsset(request) {
  const url = new URL(request.url);
  const cached = url.search ? null : await fromCache(request);
  if (cached) return cached;
  const res = await fetch(request); // a failure stays a failure — never an HTML fallback
  if (isCacheable(url, res)) {
    const copy = res.clone();
    caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
  }
  return res;
}

async function handleOptionalGuardian(request) {
  // Only a selected theme requests this; keep it available offline across app-shell updates.
  const cache = await caches.open(OPTIONAL_GUARDIAN_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  // The portrait URL is stable, so bypass any HTTP-cached copy when populating a new cache version.
  const response = await fetch(request, { cache: 'reload' });
  if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
    try { await cache.put(request, response.clone()); } catch { /* display even if caching fails */ }
  }
  return response;
}

async function handleOptionalIcon(request) {
  // Only a chosen non-default App icon requests this; keep it available offline across app-shell updates.
  const cache = await caches.open(OPTIONAL_ICON_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request, { cache: 'reload' });
  if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
    try { await cache.put(request, response.clone()); } catch { /* display even if caching fails */ }
  }
  return response;
}

function shareRedirect(request, params) {
  const target = new URL('/', request.url);
  target.searchParams.set('action', 'shared-image');
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') target.searchParams.set(k, String(v));
    }
  }
  return Response.redirect(target.href, 303);
}

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const files = formData
      .getAll('image')
      .filter((item) => typeof item === 'object' && item !== null && typeof item.arrayBuffer === 'function');
    if (files.length > 0) {
      const file = files[0];
      const mime = String(file.type || '').toLowerCase().split(';')[0].trim();
      if (!SHARE_ALLOWED_MIME.has(mime)) {
        return shareRedirect(request, { error: 'type' });
      }
      if (!Number.isFinite(file.size) || file.size <= 0 || file.size > SHARE_MAX_BYTES) {
        return shareRedirect(request, { error: 'size' });
      }
      const cache = await caches.open(SHARE_INBOX_CACHE);
      await cache.delete(SHARE_LATEST_TEXT_URL).catch(() => undefined);
      await cache.put(
        SHARE_LATEST_IMAGE_URL,
        new Response(file, {
          headers: {
            'content-type': mime,
            'x-shared-at': String(Date.now()),
          },
        })
      );
      return shareRedirect(request, files.length > 1 ? { more: '1' } : null);
    }

    const rawTitle = formData.get('title');
    const rawText = formData.get('text');
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    const combined = [title, text].filter(Boolean).join(' ').slice(0, SHARE_TEXT_MAX_CHARS).trim();
    if (combined) {
      const cache = await caches.open(SHARE_INBOX_CACHE);
      await cache.delete(SHARE_LATEST_IMAGE_URL).catch(() => undefined);
      await cache.put(
        SHARE_LATEST_TEXT_URL,
        new Response(combined, {
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'x-shared-at': String(Date.now()),
          },
        })
      );
      return shareRedirect(request, null);
    }

    return shareRedirect(request, { error: 'empty' });
  } catch {
    return shareRedirect(request, { error: 'read' });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (IS_DEV_BUILD) return; // unbuilt sw.js (dev server): never intercept
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(handleShareTarget(req));
    return;
  }
  if (req.method !== 'GET') return;
  // API 請求一律走網路（由前端 IndexedDB SyncEngine 掌控離線存取，不經 SW 快取）
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/sw.js') return;

  if (req.mode === 'navigate') {
    event.respondWith(handleNavigation(req));
    return;
  }
  if (url.pathname === CHEN_GUARDIAN_URL && !url.search) {
    event.respondWith(handleOptionalGuardian(req));
    return;
  }
  if (OPTIONAL_ICON_PATH_RE.test(url.pathname) && !url.search) {
    event.respondWith(handleOptionalIcon(req));
    return;
  }
  event.respondWith(handleAsset(req));
});

/*
 * v2.13.0 推播通知：伺服器送來的內容是 { title, body, tag, url }（shared/pushNotifications.ts）。
 * 點通知時，已開著的 App 就切過去，沒開就打開 url（只接受同源路徑）。
 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : '金流嶼';
  const url = typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//') ? data.url : '/';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' && data.tag ? data.tag : undefined,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(target.href);
    })
  );
});
