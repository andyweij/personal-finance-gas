/**
 * ⚠️ TEMPORARY：GET /api/market/diag-twse 診斷端點的測試。確認結果後連同 worker/twseDiag.ts 與路由一起刪除。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../worker/market';
import { createApp } from '../worker/index';
import type { WorkerEnv } from '../worker/types';
import { parseMisBody, runTwseMisDiagnostics } from '../worker/twseDiag';
import { createTestD1 } from './helpers/mockD1';

const MIS_OK = JSON.stringify({
  msgArray: [{ c: '2330', z: '1085.0000', y: '1070.0000', t: '10:31:25' }],
  rtcode: '0000',
  rtmessage: 'OK',
});
const MIS_EMPTY = JSON.stringify({ msgArray: [], rtcode: '0000', rtmessage: 'OK' });

interface Seen {
  url: string;
  headers: Record<string, string>;
}

/** 依網址回應；MIS 的回應由 mis() 決定，其餘對照組一律 200 */
function mkFetch(mis: (url: string, headers: Record<string, string>) => Response, seen: Seen[]): FetchLike {
  return async (url, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    seen.push({ url, headers });
    expect(init?.signal).toBeDefined(); // 每項都有 AbortSignal.timeout
    if (url.includes('/stock/index.jsp')) {
      const h = new Headers({ 'content-type': 'text/html', server: 'nginx' });
      h.append('set-cookie', 'JSESSIONID=SECRET123; Path=/; HttpOnly');
      h.append('set-cookie', 'TS01=SECRET456; Path=/');
      return new Response('<html></html>', { status: 200, headers: h });
    }
    if (url.includes('mis.twse.com.tw/stock/api/')) return mis(url, headers);
    return new Response('ok-control', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TWSE MIS 診斷（暫時）', () => {
  it('MIS 一律 520：每項都記錄狀態碼，summary 顯示沒有有效報價，對照組照常執行', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const seen: Seen[] = [];
    const report = await runTwseMisDiagnostics(
      mkFetch(() => new Response('<html>520</html>', { status: 520, headers: { 'cf-ray': 'abc-TPE', server: 'cloudflare' } }), seen)
    );

    expect(report.validQuoteMethods).toEqual([]);
    expect(report.summary).toContain('沒有任何 MIS 方法');
    expect(report.results.map((r) => r.name)).toEqual([
      'A_current',
      'B_browser_headers',
      'C0_get_cookie',
      'C_with_cookie',
      'D_http_scheme',
      'E1_twse_www',
      'E2_twse_openapi',
      'E3_yahoo_chart',
    ]);
    const a = report.results[0];
    expect(a.status).toBe(520);
    expect(a.headers.cfRay).toBe('abc-TPE');
    expect(a.mis).toBeUndefined();
    expect(report.results.find((r) => r.name === 'E3_yahoo_chart')?.status).toBe(200);

    // A 與 fetchTwseMisQuote 完全相同的標頭
    expect(seen[0].url).toBe('https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_2330.tw&json=1&delay=0');
    expect(seen[0].headers['user-agent']).toBe('Mozilla/5.0 (compatible; PersonalFinancePWA/1.5)');
    // B 帶瀏覽器標頭
    expect(seen[1].headers.referer).toBe('https://mis.twse.com.tw/stock/index.jsp');
    expect(seen[1].headers['accept-language']).toBe('zh-TW,zh;q=0.9');
    expect(seen[1].headers['user-agent']).toContain('Chrome/');
    // C 帶 index.jsp 拿到的 cookie；回傳只列名稱不列值
    expect(seen[3].headers.cookie).toBe('JSESSIONID=SECRET123; TS01=SECRET456');
    expect(report.results[2].headers.setCookieNames).toEqual(['JSESSIONID', 'TS01']);
    // D 用 http://
    expect(seen[4].url.startsWith('http://mis.twse.com.tw/')).toBe(true);

    const json = JSON.stringify(report);
    expect(json).not.toContain('SECRET123');
    expect(json).not.toContain('SECRET456');
    // 日誌只有名稱、狀態碼、耗時
    for (const call of log.mock.calls) expect(String(call[0])).toMatch(/^\[diag-twse\] \S+ status=\S+ ms=\d+$/);
  });

  it('MIS 回 200 但 msgArray 為空：回報筆數 0 與 rtcode，不算有效報價', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await runTwseMisDiagnostics(mkFetch(() => new Response(MIS_EMPTY, { status: 200 }), []));
    const b = report.results.find((r) => r.name === 'B_browser_headers')!;
    expect(b.status).toBe(200);
    expect(b.mis).toMatchObject({ msgArrayCount: 0, rtcode: '0000', rtmessage: 'OK', first: null, validQuote: false });
    expect(report.validQuoteMethods).toEqual([]);
  });

  it('只有帶瀏覽器標頭時回有效報價：summary 列出 B/C/D，並回報 z、y、t', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const report = await runTwseMisDiagnostics(
      mkFetch(
        (_url, headers) =>
          headers.referer ? new Response(MIS_OK, { status: 200 }) : new Response('reset', { status: 520 }),
        []
      )
    );
    expect(report.validQuoteMethods).toEqual(['B_browser_headers', 'C_with_cookie', 'D_http_scheme']);
    expect(report.summary).toBe('有效報價：B_browser_headers, C_with_cookie, D_http_scheme');
    const b = report.results.find((r) => r.name === 'B_browser_headers')!;
    expect(b.mis).toMatchObject({ msgArrayCount: 1, first: { z: '1085.0000', y: '1070.0000', t: '10:31:25' }, validQuote: true });
    expect(b.bodyPreview?.length).toBeLessThanOrEqual(300);
  });

  it('單項 fetch 丟例外（例如逾時）不影響後面的測試', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let n = 0;
    const report = await runTwseMisDiagnostics(async (url, init) => {
      n += 1;
      if (n === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return mkFetch(() => new Response(MIS_OK, { status: 200 }), [])(url, init);
    });
    expect(report.results[0]).toMatchObject({ status: null, error: { name: 'TimeoutError' } });
    expect(report.results).toHaveLength(8);
    expect(report.validQuoteMethods).toContain('B_browser_headers');
  });

  it('parseMisBody：z 為 "-" 但 y 有值仍算有效；非 JSON 回報 parseError', () => {
    expect(parseMisBody(JSON.stringify({ msgArray: [{ z: '-', y: '1070', t: '13:30:00' }] })).validQuote).toBe(true);
    expect(parseMisBody(JSON.stringify({ msgArray: [{ z: '-', y: '-' }] })).validQuote).toBe(false);
    expect(parseMisBody('<html>').parseError).toBeTruthy();
  });

  it('路由需要登入；登入後回 JSON 報告', async () => {
    const app = createApp();
    const env: WorkerEnv = { DB: createTestD1(), SETUP_SECRET: 'test-bootstrap-secret-123', APP_TIMEZONE: 'Asia/Taipei' };

    const anon = await app.request('https://finance.example.com/api/market/diag-twse', {}, env);
    expect(anon.status).toBe(401);

    const setup = await app.request(
      'https://finance.example.com/api/auth/setup',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ setupSecret: 'test-bootstrap-secret-123', password: 'StrongPassword!2026' }),
      },
      env
    );
    expect(setup.status).toBe(200);
    const cookie = (setup.headers.get('set-cookie') || '').split(';')[0];

    vi.spyOn(console, 'log').mockImplementation(() => {});
    const seen: Seen[] = [];
    vi.stubGlobal('fetch', mkFetch(() => new Response(MIS_OK, { status: 200 }), seen));
    const res = await app.request('https://finance.example.com/api/market/diag-twse', { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { summary: string; results: unknown[] };
    expect(body.summary).toContain('A_current');
    expect(body.results).toHaveLength(8);
    // 使用者的登入 cookie 絕不能被轉送到外部
    for (const s of seen) expect(s.headers.cookie ?? '').not.toContain('pf_session');
  });
});
