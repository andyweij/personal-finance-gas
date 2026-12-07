/**
 * ⚠️ 暫時的診斷模組（TEMPORARY DIAGNOSTIC）— 確認結果後請連同 GET /api/market/diag-twse 路由與
 * tests/twse-mis-diag.test.ts 一起刪除。
 *
 * 目的：正式環境中 fetchTwseMisQuote 盤中一律拿到 HTTP 520，要判斷證交所 MIS 是擋 Cloudflare 的 IP，
 * 還是需要瀏覽器標頭 / Referer / cookie。這裡在部署後的 Worker 上依序打幾種請求並回報結果。
 *
 * 安全：
 * - 不讀取、不轉送任何來自使用者請求的標頭（包含登入 cookie），也不讀取任何環境變數或金鑰。
 * - 回傳的 set-cookie 只列 cookie 名稱，不列值；C 測試拿到的 cookie 值只在記憶體中轉送給 mis.twse.com.tw。
 * - 日誌只記錄測試名稱、狀態碼與耗時。
 * - 不寫入資料庫。
 */
import { MARKET_USER_AGENT, type FetchLike } from './market';

export const DIAG_TIMEOUT_MS = 8000;
const BODY_PREVIEW_CHARS = 300;
const DIAG_CODE = '2330';

const MIS_HTTPS_URL = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(`tse_${DIAG_CODE}.tw`)}&json=1&delay=0`;
const MIS_HTTP_URL = MIS_HTTPS_URL.replace(/^https:/, 'http:');
const MIS_INDEX_URL = 'https://mis.twse.com.tw/stock/index.jsp';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BROWSER_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'User-Agent': CHROME_UA,
  Referer: MIS_INDEX_URL,
  'Accept-Language': 'zh-TW,zh;q=0.9',
};

export interface DiagMisInfo {
  msgArrayCount: number;
  rtcode: string | null;
  rtmessage: string | null;
  first: { z: string | null; y: string | null; t: string | null } | null;
  validQuote: boolean;
  parseError?: string;
}

export interface DiagResult {
  name: string;
  url: string;
  status: number | null;
  ok: boolean;
  error: { name: string; message: string } | null;
  elapsedMs: number;
  redirected: boolean;
  finalUrl: string | null;
  headers: {
    server: string | null;
    contentType: string | null;
    cfRay: string | null;
    location: string | null;
    setCookieNames: string[];
  };
  bodyPreview: string | null;
  mis?: DiagMisInfo;
  note?: string;
}

export interface TwseDiagReport {
  summary: string;
  validQuoteMethods: string[];
  checkedAt: string;
  timeoutMs: number;
  results: DiagResult[];
}

/** 取出所有 Set-Cookie 原始字串（Workers 與 Node 都有 getSetCookie；沒有時退回單一標頭）。 */
function readSetCookies(headers: Headers): string[] {
  const h = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === 'function') return h.getSetCookie();
  const raw = headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[^;,=\s]+=)/) : [];
}

/** "JSESSIONID=abc; Path=/; HttpOnly" → "JSESSIONID=abc" */
function cookiePair(setCookie: string): string | null {
  const pair = setCookie.split(';')[0]?.trim() ?? '';
  return pair.includes('=') ? pair : null;
}

function cookieName(pair: string): string {
  return pair.slice(0, pair.indexOf('=')).trim();
}

function str(v: unknown): string | null {
  return v === undefined || v === null ? null : String(v);
}

function positivePrice(v: string | null): boolean {
  if (v === null || v.trim() === '' || v.trim() === '-') return false;
  const n = Number(v);
  return Number.isFinite(n) && n > 0;
}

export function parseMisBody(text: string): DiagMisInfo {
  let json: { rtcode?: unknown; rtmessage?: unknown; msgArray?: unknown };
  try {
    json = JSON.parse(text);
  } catch (err) {
    return {
      msgArrayCount: 0,
      rtcode: null,
      rtmessage: null,
      first: null,
      validQuote: false,
      parseError: err instanceof Error ? err.message.slice(0, 120) : 'invalid_json',
    };
  }
  const arr = Array.isArray(json?.msgArray) ? (json.msgArray as Array<Record<string, unknown>>) : [];
  const f = arr[0];
  const first = f ? { z: str(f.z), y: str(f.y), t: str(f.t) } : null;
  return {
    msgArrayCount: arr.length,
    rtcode: str(json?.rtcode),
    rtmessage: str(json?.rtmessage),
    first,
    validQuote: !!first && (positivePrice(first.z) || positivePrice(first.y)),
  };
}

interface ProbeOptions {
  name: string;
  url: string;
  headers: Record<string, string>;
  isMis: boolean;
  note?: string;
}

async function probe(fetchImpl: FetchLike, opts: ProbeOptions): Promise<{ result: DiagResult; setCookies: string[] }> {
  const started = Date.now();
  const base: DiagResult = {
    name: opts.name,
    url: opts.url,
    status: null,
    ok: false,
    error: null,
    elapsedMs: 0,
    redirected: false,
    finalUrl: null,
    headers: { server: null, contentType: null, cfRay: null, location: null, setCookieNames: [] },
    bodyPreview: null,
    ...(opts.note ? { note: opts.note } : {}),
  };
  let setCookies: string[] = [];
  try {
    const res = await fetchImpl(opts.url, { headers: opts.headers, signal: AbortSignal.timeout(DIAG_TIMEOUT_MS) });
    base.status = res.status;
    base.ok = res.ok;
    base.redirected = !!res.redirected;
    base.finalUrl = res.url || null;
    setCookies = readSetCookies(res.headers);
    base.headers = {
      server: res.headers.get('server'),
      contentType: res.headers.get('content-type'),
      cfRay: res.headers.get('cf-ray'),
      location: res.headers.get('location'),
      setCookieNames: setCookies
        .map(cookiePair)
        .filter((p): p is string => !!p)
        .map(cookieName),
    };
    let text = '';
    try {
      text = await res.text();
    } catch (err) {
      base.error = {
        name: err instanceof Error ? err.name : 'BodyReadError',
        message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
      };
    }
    base.bodyPreview = text.slice(0, BODY_PREVIEW_CHARS);
    if (opts.isMis && res.status === 200) base.mis = parseMisBody(text);
  } catch (err) {
    base.error = {
      name: err instanceof Error ? err.name : 'FetchError',
      message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    };
  }
  base.elapsedMs = Date.now() - started;
  // 日誌只記錄名稱、狀態碼與耗時
  console.log(`[diag-twse] ${opts.name} status=${base.status ?? base.error?.name ?? 'error'} ms=${base.elapsedMs}`);
  return { result: base, setCookies };
}

/**
 * 依序執行 A–E 測試；每項各自 8 秒逾時、各自 try/catch，一項失敗不影響下一項。
 */
export async function runTwseMisDiagnostics(fetchImpl: FetchLike): Promise<TwseDiagReport> {
  const results: DiagResult[] = [];

  // A. 現況：與 fetchTwseMisQuote 完全相同的請求
  results.push(
    (
      await probe(fetchImpl, {
        name: 'A_current',
        url: MIS_HTTPS_URL,
        headers: { Accept: 'application/json', 'User-Agent': MARKET_USER_AGENT },
        isMis: true,
      })
    ).result
  );

  // B. 瀏覽器標頭 + Referer + Accept-Language
  results.push((await probe(fetchImpl, { name: 'B_browser_headers', url: MIS_HTTPS_URL, headers: BROWSER_HEADERS, isMis: true })).result);

  // C. 先 GET index.jsp 取 cookie，再帶 cookie 查詢
  const c0 = await probe(fetchImpl, {
    name: 'C0_get_cookie',
    url: MIS_INDEX_URL,
    headers: { ...BROWSER_HEADERS, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    isMis: false,
  });
  results.push(c0.result);
  const cookieHeader = c0.setCookies
    .map(cookiePair)
    .filter((p): p is string => !!p)
    .join('; ');
  results.push(
    (
      await probe(fetchImpl, {
        name: 'C_with_cookie',
        url: MIS_HTTPS_URL,
        headers: cookieHeader ? { ...BROWSER_HEADERS, Cookie: cookieHeader } : BROWSER_HEADERS,
        isMis: true,
        note: cookieHeader
          ? `帶入 cookie：${c0.result.headers.setCookieNames.join(', ')}`
          : 'C0 沒有拿到任何 cookie，本項等同 B',
      })
    ).result
  );

  // D. http:// 版本（B 的標頭）
  results.push((await probe(fetchImpl, { name: 'D_http_scheme', url: MIS_HTTP_URL, headers: BROWSER_HEADERS, isMis: true })).result);

  // E. 對照組
  const controlHeaders = { Accept: '*/*', 'User-Agent': CHROME_UA };
  for (const [name, url] of [
    ['E1_twse_www', 'https://www.twse.com.tw/'],
    ['E2_twse_openapi', 'https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL'],
    ['E3_yahoo_chart', `https://query1.finance.yahoo.com/v8/finance/chart/${DIAG_CODE}.TW`],
  ] as const) {
    results.push((await probe(fetchImpl, { name, url, headers: controlHeaders, isMis: false })).result);
  }

  const validQuoteMethods = results.filter((r) => r.mis?.validQuote).map((r) => r.name);
  const summary = validQuoteMethods.length
    ? `有效報價：${validQuoteMethods.join(', ')}`
    : '沒有任何 MIS 方法拿到有效報價（msgArray 非空且 z 或 y 有值）';

  return {
    summary,
    validQuoteMethods,
    checkedAt: new Date().toISOString(),
    timeoutMs: DIAG_TIMEOUT_MS,
    results,
  };
}
