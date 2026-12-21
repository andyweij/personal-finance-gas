// M12 (v1.8.14) end-to-end check: install → offline → reopen, query-string URLs not cached, update prompt.
// Usage: npm run build:web && node tests/e2e/pwa-offline.e2e.mjs   (uses the pre-installed Playwright Chromium)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/web');
if (!existsSync(resolve(root, 'sw.js'))) throw new Error('run `npm run build:web` first');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
let swSuffix = '';
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/ai/status') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ available: true, configured: true, usedToday: 0, dailyLimit: 20 }));
  }
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(503, { 'content-type': 'application/json' });
    return res.end('{"error":"offline test"}');
  }
  let file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = resolve(root, 'index.html');
  let body = readFileSync(file);
  if (url.pathname === '/sw.js' && swSuffix) body = Buffer.concat([body, Buffer.from(swSuffix)]);
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': url.pathname === '/sw.js' ? 'no-cache' : 'max-age=0' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
const results = {};
const suppressAuthOverlay = (page) => page.addStyleTag({
  content: '#authScreen,#lockScreen,.loading-bar{display:none!important}',
});
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base + '/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    }
  });
  // visiting a URL with a secret query string while online
  await page.goto(base + '/?invite=SECRET-INVITE');
  results.cachedUrls = await page.evaluate(async () => {
    const out = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(r.url);
    return out;
  });
  results.queryCached = results.cachedUrls.some((u) => u.includes('?'));
  const lazyChunkNames = ['chunk-stocks', 'chunk-tools-extra', 'chunk-ai-modals'];
  results.featureChunksPrecached = lazyChunkNames.every((name) => results.cachedUrls.some((url) => url.includes(`/assets/${name}-`)));
  results.featureChunksAbsentAtStartup = await page.evaluate((names) =>
    !performance.getEntriesByType('resource').some((entry) => names.some((name) => entry.name.includes(`/assets/${name}-`))),
  lazyChunkNames);

  // Leave the invitation sign-in screen and retain the online key status before going offline.
  await page.goto(base + '/');
  await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: 5000 });
  await suppressAuthOverlay(page);
  // Pkg LS1 (SDD §4.3): verify non-default App icon is stored in persistent cache and served offline
  results.optionalIconCached = await page.evaluate(async () => {
    const res = await fetch('/icons/app/pug/icon-192.png');
    if (!res.ok) return false;
    const cache = await caches.open('finance-app-icon-v1');
    return Boolean(await cache.match('/icons/app/pug/icon-192.png'));
  });
  await page.click('#logSubtabBar [data-log-sub="ledger"]');
  const ask = page.locator('#ledgerAiAskBtn');
  await ask.waitFor();
  await context.setOffline(true);
  results.optionalIconOffline = await page.evaluate(async () => {
    const res = await fetch('/icons/app/pug/icon-192.png');
    return res.ok;
  });
  await ask.click();
  await page.locator('#aiAskInput').waitFor();
  results.offlineAiDialog = true;
  await page.click('#closeModalBtn');

  // first offline launch after install
  await context.setOffline(true);
  await page.goto(base + '/');
  results.offlineTitle = await page.title();
  // evidence that the hashed bundle executed offline: the app fills today's date into the entry form
  await page.waitForFunction(() => Boolean(document.getElementById('dateInput')?.value));
  results.offlineScriptRan = true;
  const missing = await page.evaluate(async () => {
    try {
      const r = await fetch('/assets/does-not-exist.js');
      return r.headers.get('content-type');
    } catch {
      return 'network-error';
    }
  });
  results.missingAssetOffline = missing;
  await suppressAuthOverlay(page);
  await page.click('#entryAffordabilityBtn');
  await page.locator('#affordabilityForm').waitFor();
  results.offlineAffordability = true;
  await page.click('#closeModalBtn');

  await page.click('#bottomNav [data-tab="assets"]');
  await page.waitForFunction(() => document.querySelector('#netWorthHero')?.textContent !== 'NT$ --');
  results.offlineAssets = await page.locator('#netWorthHero').isVisible();

  await page.click('#bottomNav [data-tab="stocks"]');
  await page.waitForFunction(() => document.querySelector('#stocksMarketValueHero')?.textContent !== 'NT$ --');
  results.offlineStocks = await page.locator('#stocksMarketValueHero').isVisible();

  await page.click('#bottomNav [data-tab="tools"]');
  await page.click('#toolsSubtabBar [data-tools-sub="memo"]');
  await page.click('#memoAddBtn');
  await page.locator('#memoSheet').waitFor();
  results.offlineMemo = true;
  await page.click('#memoBackBtn');

  // The utility area is account-gated, so expose the test fixture's button locally.
  await page.evaluate(() => {
    document.querySelector('#toolsSubtabBar [data-tools-sub="utility"]').style.display = '';
  });
  await page.click('#toolsSubtabBar [data-tools-sub="utility"]');
  await page.waitForFunction(() => document.querySelector('#utSyncStatus')?.textContent.includes('尚無水電紀錄'));
  await page.evaluate(() => {
    const values = {
      utPeriod: '11509', utPrevTotal: '59341', utCurTotal: '61261', utPrev6F: '6607', utCur6F: '7762',
      utTotalElec: '8214', utTotalWater: '494', utF6People: '2', utF5People: '3',
      utPrevA: '9826', utCurA: '105', utPrevB: '5732', utCurB: '5852', utPrevC: '6295', utCurC: '6374',
    };
    for (const [id, value] of Object.entries(values)) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await page.click('#utImg6FBtn');
  await page.waitForFunction(() => document.querySelector('.ut-sheet-img')?.naturalWidth === 1440);
  results.offlineUtilityImage = true;
  await page.click('#closeModalBtn');
  await page.evaluate(() => {
    localStorage.setItem('finance_pet_skin', 'shiba');
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      if (this.canvas.closest('.monthly-wrapped')) this.canvas.dataset.drawnCompanion = new URL(image.src).pathname;
      return drawImage.call(this, image, ...args);
    };
  });
  await page.click('#bottomNav [data-tab="overview"]');
  await page.click('#overviewMonthlyWrappedBtn');
  const review = page.locator('.monthly-wrapped canvas');
  await review.waitFor();
  const companion = await review.getAttribute('data-drawn-companion');
  results.offlineReviewUsesDefaultCompanion = /^\/pet\/[^/]+\.webp$/.test(companion || '')
    && await page.getByRole('button', { name: '下載 PNG' }).isEnabled();

  await context.setOffline(false);

  // update flow: a new sw.js → banner → confirm → reload into the new worker
  swSuffix = '\n// new build ' + Date.now();
  await page.goto(base + '/');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.waitForSelector('#swUpdateBanner', { timeout: 15000 });
  results.updateBannerShown = true;
  const nav = page.waitForNavigation({ timeout: 15000 });
  await page.click('#swUpdateBanner .btn-tinted');
  await nav;
  results.reloadedAfterConfirm = true;

  // two tabs: B confirms the update; A (still on the old bundle) is asked to reload instead of being left stale
  const pageA = page;
  const pageB = await context.newPage();
  await pageB.goto(base + '/');
  swSuffix = '\n// newer build ' + Date.now();
  for (const p of [pageA, pageB]) {
    await p.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  }
  await pageB.waitForSelector('#swUpdateBanner', { timeout: 15000 });
  await pageA.waitForSelector('#swUpdateBanner', { timeout: 15000 });
  const navB = pageB.waitForNavigation({ timeout: 15000 });
  await pageB.click('#swUpdateBanner .btn-tinted');
  await navB;
  await pageA.waitForFunction(
    () => (document.getElementById('swUpdateBanner')?.textContent || '').includes('其他分頁'),
    null,
    { timeout: 15000 }
  );
  results.otherTabAskedToReload = true;
  await context.close();

  // An old tab that asks for a missing hashed chunk gets a skeleton and a reload control.
  const staleContext = await browser.newContext({ serviceWorkers: 'block' });
  const stale = await staleContext.newPage();
  let navigations = 0;
  stale.on('framenavigated', (frame) => { if (frame === stale.mainFrame()) navigations++; });
  let failRequest;
  const chunkFailure = new Promise((resolve) => { failRequest = resolve; });
  await stale.route('**/assets/chunk-stocks-*.js', async (route) => {
    await chunkFailure;
    await route.abort('failed');
  });
  await stale.goto(base + '/');
  await suppressAuthOverlay(stale);
  await stale.click('#bottomNav [data-tab="stocks"]');
  await stale.locator('#tab-stocks .deferred-ui-placeholder').waitFor();
  results.featureSkeletonVisible = await stale.locator('#tab-stocks .deferred-ui-placeholder').textContent() === '載入中…';
  failRequest();
  const reload = stale.locator('#swUpdateBanner[data-reason="chunk"] .btn-tinted');
  await reload.waitFor();
  results.failedChunkAsksToReload = navigations === 1;
  await stale.unroute('**/assets/chunk-stocks-*.js');
  await Promise.all([stale.waitForNavigation(), reload.click()]);
  await suppressAuthOverlay(stale);
  await stale.click('#bottomNav [data-tab="stocks"]');
  await stale.waitForFunction(() => document.querySelector('#stocksMarketValueHero')?.textContent !== 'NT$ --');
  results.failedChunkRecovered = navigations === 2 && await stale.locator('#stocksMarketValueHero').isVisible();
  await staleContext.close();
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(results, null, 2));
const ok =
  !results.queryCached &&
  results.offlineScriptRan &&
  results.featureChunksPrecached &&
  results.featureChunksAbsentAtStartup &&
  results.offlineAiDialog &&
  results.optionalIconCached &&
  results.optionalIconOffline &&
  results.offlineAffordability &&
  results.offlineAssets &&
  results.offlineStocks &&
  results.offlineMemo &&
  results.offlineUtilityImage &&
  results.offlineReviewUsesDefaultCompanion &&
  results.featureSkeletonVisible &&
  results.failedChunkAsksToReload &&
  results.failedChunkRecovered &&
  results.missingAssetOffline !== 'text/html' &&
  results.updateBannerShown &&
  results.reloadedAfterConfirm &&
  results.otherTabAskedToReload;
if (!ok) {
  console.error('PWA e2e FAILED');
  process.exit(1);
}
console.log('PWA e2e OK');
