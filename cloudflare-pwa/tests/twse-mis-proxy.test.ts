/**
 * v2.44.0: 證交所即時行情透過 Google Apps Script 轉接（scripts/twse-mis-proxy.gs）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTwseMisCircuit,
  fetchStockQuote,
  prefetchTwseMisQuotes,
  refreshMarketData,
  resolveTwseMisProxy,
  type FetchLike,
} from '../worker/market';
import { createTestD1 } from './helpers/mockD1';

const PROXY = { url: 'https://script.google.com/macros/s/TEST_DEPLOYMENT/exec', key: 'k'.repeat(32) };
const TW_HINT = { subCategory: '台股', currency: 'TWD' };

function yahooChart(price: number): Response {
  return new Response(
    JSON.stringify({
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: price,
              regularMarketTime: Math.floor(Date.UTC(2026, 11, 7, 1, 47, 0) / 1000),
              gmtoffset: 28800,
            },
            timestamp: [Math.floor(Date.UTC(2026, 11, 4, 1, 0, 0) / 1000), Math.floor(Date.UTC(2026, 11, 7, 1, 0, 0) / 1000)],
            indicators: { quote: [{ close: [price - 1, price] }] },
          },
        ],
      },
    }),
    { status: 200 }
  );
}

function proxyJson(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveTwseMisProxy', () => {
  it('兩個 secret 都有、且網址是 script.google.com 的 https 才啟用', () => {
    expect(resolveTwseMisProxy({ TWSE_MIS_PROXY_URL: PROXY.url, TWSE_MIS_PROXY_KEY: PROXY.key })).toEqual(PROXY);
    expect(resolveTwseMisProxy({ TWSE_MIS_PROXY_URL: PROXY.url })).toBeNull();
    expect(resolveTwseMisProxy({ TWSE_MIS_PROXY_KEY: PROXY.key })).toBeNull();
    expect(resolveTwseMisProxy({ TWSE_MIS_PROXY_URL: 'http://script.google.com/macros/s/x/exec', TWSE_MIS_PROXY_KEY: 'k' })).toBeNull();
    expect(resolveTwseMisProxy({ TWSE_MIS_PROXY_URL: 'https://evil.example.com/exec', TWSE_MIS_PROXY_KEY: 'k' })).toBeNull();
    expect(resolveTwseMisProxy({ TWSE_MIS_PROXY_URL: 'not a url', TWSE_MIS_PROXY_KEY: 'k' })).toBeNull();
  });
});

describe('轉接批次查詢', () => {
  it('一次請求查多檔，依代號拆開；單檔走轉接時也帶金鑰', async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(url);
      if (url.startsWith(PROXY.url)) {
        return proxyJson({
          ok: true,
          msgArray: [
            { c: '2330', ex: 'tse', z: '1085.0000', y: '1070.0000', t: '10:15:00', v: '12000' },
            { c: '6488', ex: 'otc', z: '520.0000', y: '515.0000', t: '10:15:00', v: '800' },
            { c: '2317', ex: 'tse', z: '-', y: '210.0000', t: '08:58:00' },
          ],
        });
      }
      if (url.includes('finance.yahoo.com/v8/finance/chart/')) return yahooChart(100);
      return new Response('not found', { status: 404 });
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const circuit = createTwseMisCircuit(PROXY);
    await prefetchTwseMisQuotes(
      [{ code: '2330' }, { code: '6488', exchange: 'otc' }, { code: '2317', exchange: 'tse' }, { code: '9999' }],
      fetchImpl,
      circuit
    );
    expect(seen).toHaveLength(1);
    const u = new URL(seen[0]);
    expect(u.searchParams.get('key')).toBe(PROXY.key);
    expect(u.searchParams.get('ex_ch')).toBe('tse_2330.tw|otc_2330.tw|otc_6488.tw|tse_2317.tw|tse_9999.tw|otc_9999.tw');

    expect(await fetchStockQuote('2330', fetchImpl, TW_HINT, circuit)).toEqual({ price: 1085, previousClose: 1070 });
    expect(await fetchStockQuote('6488', fetchImpl, TW_HINT, circuit)).toEqual({ price: 520, previousClose: 515 });
    // 盤前：個股層級略過，改用 Yahoo；不會停用轉接
    expect((await fetchStockQuote('2317', fetchImpl, TW_HINT, circuit))?.price).toBe(100);
    // 不在回應中：改用 Yahoo
    expect((await fetchStockQuote('9999', fetchImpl, TW_HINT, circuit))?.price).toBe(100);
    expect(circuit.open).toBe(false);
    expect(seen.filter((x) => x.startsWith(PROXY.url))).toHaveLength(1);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('2317') && String(c[0]).includes('pre_market'))).toBe(true);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('not_in_batch'))).toBe(true);
    // 日誌絕不能出現金鑰
    expect(warn.mock.calls.some((c) => c.join(' ').includes(PROXY.key))).toBe(false);

    // 沒有預先查到的代號：單檔查詢也走轉接
    const seen2: string[] = [];
    const single: FetchLike = async (url) => {
      seen2.push(url);
      return url.startsWith(PROXY.url)
        ? proxyJson({ ok: true, msgArray: [{ c: '2412', ex: 'tse', z: '125.5', y: '125', t: '11:00:00', v: '300' }] })
        : new Response('not found', { status: 404 });
    };
    expect(await fetchStockQuote('2412', single, TW_HINT, createTwseMisCircuit(PROXY))).toEqual({ price: 125.5, previousClose: 125 });
    expect(seen2[0].startsWith(PROXY.url)).toBe(true);
    expect(seen2.some((x) => x.includes('mis.twse.com.tw'))).toBe(false);
  });

  it('轉接回 ok:false（例如金鑰錯誤）時停用並全部改用 Yahoo', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(url);
      if (url.startsWith(PROXY.url)) return proxyJson({ ok: false, error: 'unauthorized' });
      if (url.includes('finance.yahoo.com/v8/finance/chart/')) return yahooChart(100);
      return new Response('not found', { status: 404 });
    };
    const circuit = createTwseMisCircuit(PROXY);
    await prefetchTwseMisQuotes([{ code: '2330' }, { code: '2317' }], fetchImpl, circuit);
    expect(circuit).toMatchObject({ open: true, reason: 'proxy_unauthorized' });
    expect((await fetchStockQuote('2330', fetchImpl, TW_HINT, circuit))?.price).toBe(100);
    expect((await fetchStockQuote('2317', fetchImpl, TW_HINT, circuit))?.price).toBe(100);
    expect(seen.filter((x) => x.startsWith(PROXY.url))).toHaveLength(1);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('reason=proxy_unauthorized'))).toBe(true);
  });

  it('轉接網路錯誤也會停用（reason=proxy_network_error）', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const circuit = createTwseMisCircuit(PROXY);
    await prefetchTwseMisQuotes(
      [{ code: '2330' }],
      async () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
      circuit
    );
    expect(circuit).toMatchObject({ open: true, reason: 'proxy_network_error(TimeoutError)' });
  });

  it('超過 50 個 ex_ch 時分批，同一代號的 tse/otc 不拆開', async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(url);
      return proxyJson({ ok: true, msgArray: [] });
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const codes = Array.from({ length: 30 }, (_, i) => ({ code: String(1101 + i) })); // 每檔 2 個 ex_ch -> 60 個
    const circuit = createTwseMisCircuit(PROXY);
    await prefetchTwseMisQuotes(codes, fetchImpl, circuit);
    // 第一批空資料、批次多檔 -> 停用，不再送第二批
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0]).searchParams.get('ex_ch')!.split('|')).toHaveLength(50);
    expect(circuit.open).toBe(true);
  });
});

describe('refreshMarketData 使用轉接', () => {
  it('整次刷新只打一次轉接，並寫入即時價', async () => {
    const db = createTestD1();
    const uid = 'owner-proxy';
    await db
      .prepare(
        `INSERT INTO users
          (id, username, display_name, role, password_hash, password_salt, pin_enabled, show_utility_tab, is_active, created_at, updated_at)
         VALUES (?, 'owner', 'Owner', 'admin', 'h', 's', 0, 1, 1, '2026-11-25T00:00:00.000Z', '2026-11-25T00:00:00.000Z')`
      )
      .bind(uid)
      .run();
    for (const [id, ticker, name] of [
      ['tw-2330', '2330', '台積電'],
      ['tw-2317', '2317', '鴻海'],
      ['tw-0050', '0050', '元大台灣50'],
    ]) {
      await db
        .prepare(
          `INSERT INTO asset_items
            (user_id, id, update_mode, major_type, sub_category, liquidity, item_name, ticker, quantity_or_amount, currency, unit_price, previous_close, price_updated_at, note, created_at, updated_at, deleted_at, version)
           VALUES (?, ?, '自動更新', '資產', '台股', '高流動', ?, ?, 1000, 'TWD', 1, 1, '2026-11-25T15:00:00.000Z', '', '2026-11-25T00:00:00.000Z', '2026-11-25T15:00:00.000Z', NULL, 1)`
        )
        .bind(uid, id, name, ticker)
        .run();
    }

    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(url);
      if (url.includes('open.er-api.com')) return new Response(JSON.stringify({ rates: { TWD: 32.1 } }), { status: 200 });
      if (url.startsWith(PROXY.url)) {
        return proxyJson({
          ok: true,
          msgArray: [
            { c: '2330', ex: 'tse', z: '1085', y: '1070', t: '10:15:00', v: '12000' },
            { c: '2317', ex: 'tse', z: '212.5', y: '210', t: '10:15:00', v: '9000' },
            { c: '0050', ex: 'tse', z: '195.3', y: '194', t: '10:15:00', v: '5000' },
          ],
        });
      }
      return new Response('not found', { status: 404 });
    };

    const res = await refreshMarketData(db, fetchImpl, uid, { marketScope: 'tw', twseMisProxy: PROXY });
    expect(seen.filter((x) => x.startsWith(PROXY.url))).toHaveLength(1);
    expect(seen.some((x) => x.includes('mis.twse.com.tw') || x.includes('finance.yahoo.com'))).toBe(false);
    expect(res.failedTickers).toEqual([]);
    const byTicker = Object.fromEntries(res.updatedTickers.map((t) => [t.ticker, t.price]));
    expect(byTicker).toEqual({ '2330': 1085, '2317': 212.5, '0050': 195.3 });
  });
});

describe('沒有成交價時用最佳買價（v2.44.1）', () => {
  it('不再用買賣價中間值，價格一定落在跳動單位上；沒有買價時才用賣價', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const circuit = createTwseMisCircuit(PROXY);
    const fetchImpl: FetchLike = async () =>
      proxyJson({
        ok: true,
        msgArray: [
          { c: '2330', ex: 'tse', z: '-', y: '2260', b: '2180.0000_2175.0000_', a: '2185.0000_2190.0000_', o: '2215', t: '11:10:55', v: '16038' },
          { c: '2317', ex: 'tse', z: '-', y: '223', b: '216.0000_215.5000_', a: '216.5000_', o: '220', t: '11:10:55', v: '9000' },
          { c: '2888', ex: 'tse', z: '-', y: '28.8', b: '28.7000_', a: '28.7500_', o: '28.9', t: '11:10:55', v: '500' },
          { c: '1101', ex: 'tse', z: '-', y: '30', b: '-', a: '27.0000_', o: '29', t: '11:10:55', v: '800' },
        ],
      });
    await prefetchTwseMisQuotes([{ code: '2330' }, { code: '2317' }, { code: '2888' }, { code: '1101' }], fetchImpl, circuit);
    expect(await fetchStockQuote('2330', fetchImpl, TW_HINT, circuit)).toEqual({ price: 2180, previousClose: 2260 });
    expect(await fetchStockQuote('2317', fetchImpl, TW_HINT, circuit)).toEqual({ price: 216, previousClose: 223 });
    expect(await fetchStockQuote('2888', fetchImpl, TW_HINT, circuit)).toEqual({ price: 28.7, previousClose: 28.8 });
    // 跌停鎖死、沒有買價：用最佳賣價
    expect(await fetchStockQuote('1101', fetchImpl, TW_HINT, circuit)).toEqual({ price: 27, previousClose: 30 });
  });
});

describe('中繼指令碼 dataset 模式（v2.58.0，Pkg J2）', () => {
  async function loadProxy(fetchResult: { status: number; body: string } | Error) {
    const { readFileSync } = await import('node:fs');
    const vm = await import('node:vm');
    const fetched: Array<{ url: string; options: Record<string, unknown> }> = [];
    const store = new Map<string, string>();
    const sandbox: Record<string, unknown> = {
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'k'.repeat(32) }) },
      CacheService: { getScriptCache: () => ({ get: (k: string) => store.get(k) ?? null, put: (k: string, v: string) => void store.set(k, v) }) },
      ContentService: {
        MimeType: { JSON: 'json' },
        createTextOutput: (text: string) => ({ getContent: () => text, setMimeType: () => ({ getContent: () => text }) }),
      },
      UrlFetchApp: {
        fetch: (url: string, options: Record<string, unknown>) => {
          fetched.push({ url, options });
          if (fetchResult instanceof Error) throw fetchResult;
          return { getResponseCode: () => fetchResult.status, getContentText: () => fetchResult.body };
        },
      },
      Utilities: { base64EncodeWebSafe: () => 'x', computeDigest: () => [], DigestAlgorithm: { SHA_256: 0 }, Charset: { UTF_8: 0 } },
      Logger: { log: () => {} },
    };
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(new URL('../scripts/twse-mis-proxy.gs', import.meta.url), 'utf8'), sandbox);
    const call = (parameter: Record<string, string>) =>
      JSON.parse(((sandbox.doGet as (e: unknown) => { getContent(): string })({ parameter }).getContent()) || 'null');
    return { call, fetched };
  }
  const key = 'k'.repeat(32);

  it('固定網址、不跟隨轉址、原樣回傳 JSON 陣列', async () => {
    const rows = [{ SecuritiesCompanyCode: '6488' }];
    const { call, fetched } = await loadProxy({ status: 200, body: JSON.stringify(rows) });
    expect(call({ key, dataset: 'tpex_exright_prepost' })).toEqual(rows);
    expect(fetched).toHaveLength(1);
    expect(fetched[0].url).toBe('https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost');
    expect(fetched[0].options.followRedirects).toBe(false);
  });

  it('白名單以外的 dataset、錯誤金鑰一律拒絕，不發出請求', async () => {
    const { call, fetched } = await loadProxy({ status: 200, body: '[]' });
    expect(call({ key, dataset: 'https://evil.example.com' })).toEqual({ ok: false, error: 'bad_request' });
    expect(call({ key, dataset: 'constructor' })).toEqual({ ok: false, error: 'bad_request' });
    expect(call({ key: 'wrong', dataset: 'tpex_exright_prepost' })).toEqual({ ok: false, error: 'unauthorized' });
    expect(fetched).toHaveLength(0);
  });

  it('上游轉址、非陣列或連線錯誤時回報 ok:false', async () => {
    expect(await (await loadProxy({ status: 302, body: '' })).call({ key, dataset: 'tpex_exright_prepost' }))
      .toEqual({ ok: false, error: 'upstream_http_302' });
    expect(await (await loadProxy({ status: 200, body: '{"a":1}' })).call({ key, dataset: 'tpex_exright_prepost' }))
      .toEqual({ ok: false, error: 'upstream_invalid_json' });
    expect(await (await loadProxy(new Error('boom'))).call({ key, dataset: 'tpex_exright_prepost' }))
      .toEqual({ ok: false, error: 'upstream_error' });
  });
});
