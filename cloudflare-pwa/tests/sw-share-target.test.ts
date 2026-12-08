import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createApp } from '../worker/index';
import type { WorkerEnv } from '../worker/types';
import { SHARE_INBOX_CACHE, SHARE_LATEST_IMAGE_URL, SHARE_LATEST_TEXT_URL } from '../web/src/ui/quickActions';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

type Listener = (event: Record<string, unknown>) => void;

function loadServiceWorker(code: string) {
  const listeners = new Map<string, Listener[]>();
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (r: Request | string) => (typeof r === 'string' ? new URL(r, 'https://app.test').href : r.url);
  const openCache = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      put: async (r: Request | string, res: Response) => void store.set(keyOf(r), res),
      match: async (r: Request | string) => store.get(keyOf(r))?.clone(),
      delete: async (r: Request | string) => store.delete(keyOf(r)),
      keys: async () => Array.from(store.keys()).map((k) => new Request(k)),
    };
  };
  const caches = {
    open: openCache,
    keys: async () => Array.from(stores.keys()),
    delete: async (n: string) => stores.delete(n),
    match: async (r: Request | string) => {
      for (const s of stores.values()) {
        const hit = s.get(keyOf(r));
        if (hit) return hit.clone();
      }
      return undefined;
    },
  };
  const self: Record<string, unknown> = {
    location: new URL('https://app.test/sw.js'),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) || []), fn]),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
    __PRECACHE_MANIFEST__: ['/'],
  };
  const fakeFetch = async () => {
    const res = new Response('<!doctype html><title>app</title>', { headers: { 'content-type': 'text/html' } });
    Object.defineProperty(res, 'type', { value: 'basic' });
    return res;
  };
  const context = vm.createContext({
    self,
    caches,
    fetch: fakeFetch,
    URL,
    Request,
    Response,
    Promise,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Number,
    Set,
    Object,
  });
  new vm.Script(code.replace("'__BUILD_HASH__'", "'testhash'"), { filename: 'sw.js' }).runInContext(context);
  const dispatch = async (type: string, extra: Record<string, unknown> = {}) => {
    let waitFor = null as Promise<unknown> | null;
    let responded = null as Promise<Response> | null;
    const event = {
      ...extra,
      waitUntil: (p: Promise<unknown>) => void (waitFor = p),
      respondWith: (p: Promise<Response> | Response) => void (responded = Promise.resolve(p)),
    };
    for (const fn of listeners.get(type) || []) fn(event);
    if (waitFor) await waitFor;
    return responded ? await responded : null;
  };
  return { dispatch, stores };
}

function makeSharePost(formData: FormData): Request {
  return {
    url: 'https://app.test/share-target',
    method: 'POST',
    mode: 'navigate',
    formData: async () => formData,
  } as unknown as Request;
}

describe('v2.49.0 Service Worker /share-target 與 Worker 後援', () => {
  const swCode = readFileSync(resolve(rootDir, 'web/public/sw.js'), 'utf8');

  it('合法圖片 → 303 同源絕對 URL 導向，並寫入獨立 finance-share-inbox cache（含時間戳）', async () => {
    const sw = loadServiceWorker(swCode);
    const fd = new FormData();
    fd.append('image', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'receipt.png', { type: 'image/png' }));

    const res = await sw.dispatch('fetch', { request: makeSharePost(fd) });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(303);
    expect(res!.headers.get('location')).toBe('https://app.test/?action=shared-image');

    const inbox = sw.stores.get(SHARE_INBOX_CACHE);
    expect(inbox).toBeDefined();
    const cached = inbox!.get(`https://app.test${SHARE_LATEST_IMAGE_URL}`);
    expect(cached).toBeDefined();
    expect(cached!.headers.get('content-type')).toBe('image/png');
    expect(Number(cached!.headers.get('x-shared-at'))).toBeGreaterThan(0);

    // activate 清理舊版 cache 時絕不可清掉 finance-share-inbox
    sw.stores.set('finance-pwa-oldhash', new Map());
    await sw.dispatch('activate');
    expect(sw.stores.has('finance-pwa-oldhash')).toBe(false);
    expect(sw.stores.has(SHARE_INBOX_CACHE)).toBe(true);
  });

  it('分享多張圖片 → 只存第一張並在 Location 附上 more=1', async () => {
    const sw = loadServiceWorker(swCode);
    const fd = new FormData();
    fd.append('image', new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' }));
    fd.append('image', new File([new Uint8Array([4, 5, 6])], 'b.jpg', { type: 'image/jpeg' }));

    const res = await sw.dispatch('fetch', { request: makeSharePost(fd) });
    expect(res!.status).toBe(303);
    const loc = new URL(res!.headers.get('location')!);
    expect(loc.origin).toBe('https://app.test');
    expect(loc.searchParams.get('action')).toBe('shared-image');
    expect(loc.searchParams.get('more')).toBe('1');
  });

  it('不支援的檔案型別與超過 15 MB 上限 → 303 帶對應 error 參數且不寫入 inbox', async () => {
    const sw = loadServiceWorker(swCode);

    const badType = new FormData();
    badType.append('image', new File(['<svg></svg>'], 'x.svg', { type: 'image/svg+xml' }));
    const resType = await sw.dispatch('fetch', { request: makeSharePost(badType) });
    expect(resType!.status).toBe(303);
    expect(resType!.headers.get('location')).toBe('https://app.test/?action=shared-image&error=type');
    expect(sw.stores.has(SHARE_INBOX_CACHE)).toBe(false);

    const fakeHuge = {
      type: 'image/jpeg',
      size: 16 * 1024 * 1024,
      arrayBuffer: async () => new ArrayBuffer(0),
    };
    const fakeFd = {
      getAll: (k: string) => (k === 'image' ? [fakeHuge] : []),
      get: () => null,
    } as unknown as FormData;
    const resSize = await sw.dispatch('fetch', { request: makeSharePost(fakeFd) });
    expect(resSize!.status).toBe(303);
    expect(resSize!.headers.get('location')).toBe('https://app.test/?action=shared-image&error=size');
    expect(sw.stores.has(SHARE_INBOX_CACHE)).toBe(false);
  });

  it('純文字分享（例如銀行扣款通知）→ 存至 /__share/latest-text 並 303 導向', async () => {
    const sw = loadServiceWorker(swCode);
    const fd = new FormData();
    fd.append('text', '刷卡消費 NT$350 全家便利商店');
    const res = await sw.dispatch('fetch', { request: makeSharePost(fd) });
    expect(res!.status).toBe(303);
    expect(res!.headers.get('location')).toBe('https://app.test/?action=shared-image');
    const cached = sw.stores.get(SHARE_INBOX_CACHE)?.get(`https://app.test${SHARE_LATEST_TEXT_URL}`);
    expect(cached).toBeDefined();
    expect(await cached!.text()).toBe('刷卡消費 NT$350 全家便利商店');
  });

  it('GET 請求與非 /share-target 的 POST 維持原有行為', async () => {
    const sw = loadServiceWorker(swCode);
    await sw.dispatch('install');
    const otherPost = await sw.dispatch('fetch', {
      request: { url: 'https://app.test/api/sync', method: 'POST', mode: 'cors' } as unknown as Request,
    });
    expect(otherPost).toBeNull();
    const nav = await sw.dispatch('fetch', {
      request: { url: 'https://app.test/', method: 'GET', mode: 'navigate' } as unknown as Request,
    });
    expect(await nav!.text()).toContain('<title>app</title>');
  });

  it('Worker POST /share-target 後援：回 303、不讀 body、0 次 D1 查詢', async () => {
    const app = createApp();
    let d1Calls = 0;
    const mockDb = {
      prepare: () => {
        d1Calls++;
        throw new Error('DB must not be queried on /share-target');
      },
      batch: () => {
        d1Calls++;
        throw new Error('DB must not be queried on /share-target');
      },
    } as unknown as D1Database;

    let bodyRead = false;
    const stream = new ReadableStream(
      {
        pull() {
          bodyRead = true;
        },
      },
      { highWaterMark: 0 }
    );
    const req = new Request('https://app.test/share-target', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: stream,
      // @ts-expect-error duplex required by Node undici for streaming Request body
      duplex: 'half',
    });

    const res = await app.fetch(req, { DB: mockDb } as WorkerEnv);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://app.test/?action=shared-image&error=offline-sw');
    expect(req.bodyUsed).toBe(false);
    expect(bodyRead).toBe(false);
    expect(d1Calls).toBe(0);
  });
});
