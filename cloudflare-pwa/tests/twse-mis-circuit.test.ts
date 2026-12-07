/**
 * v2.43.1: TWSE MIS 失敗原因寫入 log，以及同一次刷新內 MIS 整體失敗時直接改用 Yahoo（circuit breaker）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTwseMisCircuit, fetchStockQuote, type FetchLike } from '../worker/market';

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
            timestamp: [
              Math.floor(Date.UTC(2026, 11, 4, 1, 0, 0) / 1000),
              Math.floor(Date.UTC(2026, 11, 7, 1, 0, 0) / 1000),
            ],
            indicators: { quote: [{ close: [price - 1, price] }] },
          },
        ],
      },
    }),
    { status: 200 }
  );
}

/** MIS 回應由 `mis` 決定；Yahoo 一律回 100 元 */
function mkFetch(mis: () => Response | Promise<Response>, seen: string[]): FetchLike {
  return async (url) => {
    seen.push(url);
    if (url.includes('mis.twse.com.tw')) return mis();
    if (url.includes('finance.yahoo.com/v8/finance/chart/')) return yahooChart(100);
    return new Response('not found', { status: 404 });
  };
}

const misCalls = (seen: string[]) => seen.filter((u) => u.includes('mis.twse.com.tw')).length;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TWSE MIS 失敗原因', () => {
  it('log 帶出 HTTP 狀態、空資料（含 rtcode）、盤前、收盤集合競價等原因', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: string[] = [];

    await fetchStockQuote('2317', mkFetch(() => new Response('blocked', { status: 403 }), seen), TW_HINT);
    expect(warn.mock.calls.at(-1)?.[0]).toContain('2317: TWSE MIS returned no usable quote (reason=http_403)');

    await fetchStockQuote(
      '2881',
      mkFetch(() => new Response(JSON.stringify({ msgArray: [], rtcode: '0000', rtmessage: 'OK' }), { status: 200 }), seen),
      TW_HINT
    );
    expect(warn.mock.calls.at(-1)?.[0]).toContain('(reason=empty_msgArray(rtcode=0000 OK))');

    await fetchStockQuote(
      '2330',
      mkFetch(() => new Response(JSON.stringify({ msgArray: [{ z: '1000', y: '990', t: '08:45:00' }] }), { status: 200 }), seen),
      TW_HINT
    );
    expect(warn.mock.calls.at(-1)?.[0]).toContain('(reason=pre_market)');

    await fetchStockQuote(
      '2330',
      mkFetch(
        () => new Response(JSON.stringify({ msgArray: [{ z: '-', y: '990', b: '995_', a: '996_', t: '13:26:00', v: '1200' }] }), { status: 200 }),
        seen
      ),
      TW_HINT
    );
    expect(warn.mock.calls.at(-1)?.[0]).toContain('(reason=closing_auction_no_trade)');

    await fetchStockQuote('2330', mkFetch(() => new Response('<html>', { status: 200 }), seen), TW_HINT);
    expect(warn.mock.calls.at(-1)?.[0]).toContain('(reason=invalid_json)');

    await fetchStockQuote(
      '2330',
      mkFetch(() => Promise.reject(new DOMException('timed out', 'TimeoutError')), seen),
      TW_HINT
    );
    expect(warn.mock.calls.at(-1)?.[0]).toContain('(reason=network_error(TimeoutError))');
  });
});

describe('TWSE MIS circuit breaker（同一次刷新）', () => {
  it('第一檔遇到 HTTP 錯誤即停用 MIS，其餘台股直接走 Yahoo 且不再逐檔警告', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: string[] = [];
    const fetchImpl = mkFetch(() => new Response('blocked', { status: 403 }), seen);
    const circuit = createTwseMisCircuit();

    for (const code of ['2317', '3231', '2881', '2884', '006208']) {
      const q = await fetchStockQuote(code, fetchImpl, TW_HINT, circuit);
      expect(q?.price).toBe(100);
    }

    expect(misCalls(seen)).toBe(1);
    expect(circuit).toMatchObject({ open: true, reason: 'http_403', skipped: 4 });
    // 1 則個股警告 + 1 則停用通知
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1][0]).toContain('TWSE MIS disabled for the rest of this refresh (reason=http_403)');
  });

  it('連續兩檔回空資料才停用；單一檔空資料或個股層級略過不會停用', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // 空資料 -> 正常報價 -> 空資料：連續次數被正常報價重置，不會停用
    const responses = [
      { msgArray: [] },
      { msgArray: [{ z: '200', y: '198', t: '09:47:00', v: '5000' }] },
      { msgArray: [] },
      { msgArray: [{ z: '-', y: '198', t: '08:59:00' }] }, // 盤前：個股層級略過
    ];
    let i = 0;
    const seen: string[] = [];
    const fetchImpl = mkFetch(() => new Response(JSON.stringify(responses[i++]), { status: 200 }), seen);
    const circuit = createTwseMisCircuit();
    for (const code of ['2887', '2330', '2884', '2317']) {
      await fetchStockQuote(code, fetchImpl, TW_HINT, circuit);
    }
    expect(circuit.open).toBe(false);
    expect(misCalls(seen)).toBe(4);

    // 連續兩檔空資料 -> 停用，第三檔不再呼叫 MIS
    const seen2: string[] = [];
    const circuit2 = createTwseMisCircuit();
    const emptyFetch = mkFetch(() => new Response(JSON.stringify({ msgArray: [] }), { status: 200 }), seen2);
    for (const code of ['2317', '3231', '2881']) {
      const q = await fetchStockQuote(code, emptyFetch, TW_HINT, circuit2);
      expect(q?.price).toBe(100);
    }
    expect(circuit2).toMatchObject({ open: true, reason: 'empty_msgArray', skipped: 1 });
    expect(misCalls(seen2)).toBe(2);
  });

  it('不傳 circuit 時維持原本逐檔查詢 MIS 的行為', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: string[] = [];
    const fetchImpl = mkFetch(() => new Response('blocked', { status: 403 }), seen);
    await fetchStockQuote('2317', fetchImpl, TW_HINT);
    await fetchStockQuote('3231', fetchImpl, TW_HINT);
    expect(misCalls(seen)).toBe(2);
  });
});
