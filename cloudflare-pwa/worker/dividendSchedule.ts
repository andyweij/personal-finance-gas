/**
 * Pkg J2 §4.4: 全市場共用的除權息預告 dividend_schedule 的抓取與寫入。
 * 上市（TWSE OpenAPI）由 Worker 直接抓；上櫃（TPEx）會擋 Workers，改經 Apps Script 中繼（dataset=tpex_exright_prepost）。
 */
import { addDaysYmd } from '../shared/dates';
import {
  classifyDividendSchedule, parseDividendSchedule, taiwanStockCode, UPCOMING_EX_DATE_DAYS,
  type DividendScheduleParseResult, type DividendScheduleSource, type UpcomingExDateResponse,
} from '../shared/dividendSchedule';
import type { FetchLike, TwseMisProxyConfig } from './market';

export const TWSE_EXRIGHT_URL = 'https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL';
export const TPEX_PROXY_DATASET = 'tpex_exright_prepost';
/** 過去的公告保留幾天，供「近期除息」與日誌查閱 */
const RETAIN_DAYS = 30;

export type DividendScheduleSourceStatus =
  | 'complete' | 'partial' | 'format_changed' | 'fetch_failed' | 'unsupported' | 'skipped';

export interface DividendScheduleSyncSummary {
  twse: DividendScheduleSourceStatus;
  tpex: DividendScheduleSourceStatus;
  rows: number;
}

async function fetchTwse(fetchImpl: FetchLike): Promise<unknown> {
  const res = await fetchImpl(TWSE_EXRIGHT_URL, { headers: { Accept: 'application/json' }, redirect: 'manual' });
  if (res.status !== 200) throw new Error(`twse_http_${res.status}`);
  return res.json();
}

/** 回傳 undefined 代表中繼不支援這個 dataset（舊版中繼或未設定）。 */
async function fetchTpexViaProxy(fetchImpl: FetchLike, proxy: TwseMisProxyConfig): Promise<unknown | undefined> {
  const sep = proxy.url.includes('?') ? '&' : '?';
  // 網址含中繼金鑰，不可寫入日誌
  const url = `${proxy.url}${sep}key=${encodeURIComponent(proxy.key)}&dataset=${TPEX_PROXY_DATASET}`;
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`proxy_http_${res.status}`);
  const json: unknown = await res.json();
  if (json && !Array.isArray(json) && typeof json === 'object' && (json as { ok?: unknown }).ok === false) {
    const error = String((json as { error?: unknown }).error || '');
    // 舊版中繼不認得 dataset 參數（把它當成缺少 ex_ch 的 MIS 查詢）→ 視為不支援上櫃
    if (error === 'bad_request') return undefined;
    throw new Error(`proxy_${error.replace(/[^a-z0-9_]/gi, '').slice(0, 40) || 'error'}`);
  }
  return json;
}

/** 寫入一個來源。完整清單：同一個 batch 先刪缺席的未來公告再 upsert；部分錯誤：只 upsert。 */
export async function writeDividendSchedule(
  db: D1Database, source: DividendScheduleSource, result: DividendScheduleParseResult,
  verdict: 'complete' | 'partial', todayYmd: string, nowIso: string
): Promise<void> {
  const payload = JSON.stringify(result.rows.map((r) => ({ code: r.code, exDate: r.exDate, cash: r.cashPerShare })));
  const upsert = db.prepare(
    `INSERT INTO dividend_schedule (code, ex_date, source, cash_per_share, fetched_at)
     SELECT json_extract(value, '$.code'), json_extract(value, '$.exDate'), ?, json_extract(value, '$.cash'), ?
     FROM json_each(?) WHERE true
     ON CONFLICT(code, ex_date) DO UPDATE SET source = excluded.source,
       cash_per_share = excluded.cash_per_share, fetched_at = excluded.fetched_at`
  ).bind(source, nowIso, payload);
  if (verdict === 'partial') {
    await upsert.run();
    return;
  }
  const prune = db.prepare(
    `DELETE FROM dividend_schedule WHERE source = ? AND ex_date >= ?
     AND (code || '|' || ex_date) NOT IN (
       SELECT json_extract(value, '$.code') || '|' || json_extract(value, '$.exDate') FROM json_each(?))`
  ).bind(source, todayYmd, payload);
  await db.batch([prune, upsert]);
}

export async function syncDividendSchedule(
  db: D1Database, fetchImpl: FetchLike, todayYmd: string, nowIso: string,
  opts: { proxy?: TwseMisProxyConfig | null; shouldStop?: (need: number) => boolean } = {}
): Promise<DividendScheduleSyncSummary> {
  const summary: DividendScheduleSyncSummary = { twse: 'skipped', tpex: 'skipped', rows: 0 };
  const sources: Array<{ source: DividendScheduleSource; load: () => Promise<unknown | undefined>; enabled: boolean }> = [
    { source: 'twse', load: () => fetchTwse(fetchImpl), enabled: true },
    { source: 'tpex', load: () => fetchTpexViaProxy(fetchImpl, opts.proxy as TwseMisProxyConfig), enabled: Boolean(opts.proxy) },
  ];
  for (const { source, load, enabled } of sources) {
    if (!enabled) continue; // 沒有設定中繼時不抓上櫃，也不直接連 TPEx
    // 一個來源最多 1 個 D1 查詢（batch 算 1 個）；預算不夠就留給下一次
    if (opts.shouldStop?.(1)) break;
    try {
      const json = await load();
      if (json === undefined) { summary[source] = 'unsupported'; continue; }
      const result = parseDividendSchedule(source, json, todayYmd);
      const verdict = classifyDividendSchedule(result);
      if (verdict === 'format_changed') {
        // 保留上次成功的資料，不刪也不改
        console.error(`[dividend-schedule] ${source} format changed: malformed ${result.malformedCount}/${result.total}`);
        summary[source] = 'format_changed';
        continue;
      }
      if (verdict === 'partial') {
        console.warn(`[dividend-schedule] ${source} partial: malformed ${result.malformedCount}/${result.total}, upsert only`);
      }
      await writeDividendSchedule(db, source, result, verdict, todayYmd, nowIso);
      summary[source] = verdict;
      summary.rows += result.rows.length;
    } catch (err) {
      console.error(`[dividend-schedule] ${source} failed:`, err instanceof Error ? err.message : err);
      summary[source] = 'fetch_failed';
    }
  }
  if (!opts.shouldStop?.(1)) {
    await db.prepare('DELETE FROM dividend_schedule WHERE ex_date < ?').bind(addDaysYmd(todayYmd, -RETAIN_DAYS)).run();
  }
  return summary;
}

export interface UpcomingExDate {
  code: string;
  exDate: string;
  source: DividendScheduleSource;
  cashPerShare: number | null;
}

/** 單一查詢最多放幾個代號（D1 綁定變數上限 100，扣掉兩個日期） */
export const MAX_CODES_PER_QUERY = 90;

/** 讀取指定代號、日期區間內的除息預告（1 個查詢）。 */
export async function readUpcomingExDates(
  db: D1Database, codes: string[], fromYmd: string, throughYmd: string
): Promise<UpcomingExDate[]> {
  // SQLite 單一查詢的綁定變數有上限（D1 為 100），扣掉兩個日期後最多放 90 個代號；超過的部分不查並記一行警告
  const all = [...new Set(codes)];
  const unique = all.slice(0, MAX_CODES_PER_QUERY);
  if (all.length > unique.length) {
    console.warn(`[dividend-schedule] ${all.length} codes held; only the first ${MAX_CODES_PER_QUERY} are checked`);
  }
  if (!unique.length) return [];
  const rows = await db.prepare(
    `SELECT code, ex_date, source, cash_per_share FROM dividend_schedule
     WHERE ex_date >= ? AND ex_date <= ? AND code IN (${unique.map(() => '?').join(',')})
     ORDER BY ex_date, code`
  ).bind(fromYmd, throughYmd, ...unique).all<{ code: string; ex_date: string; source: string; cash_per_share: number | null }>();
  return (rows.results || []).map((r) => ({
    code: r.code, exDate: r.ex_date, source: r.source === 'tpex' ? 'tpex' : 'twse', cashPerShare: r.cash_per_share,
  }));
}

/** 使用者持有的台股代號（不含觀察清單與已刪除；上市、上櫃代號不重複，不需要市場別）。1 個 D1 查詢。 */
export async function readHeldTaiwanCodes(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db.prepare(
    `SELECT ticker, sub_category, currency FROM asset_items
     WHERE user_id = ? AND deleted_at IS NULL AND major_type = '資產' AND COALESCE(is_watchlist, 0) = 0
       AND COALESCE(ticker, '') != ''`
  ).bind(userId).all<{ ticker: string; sub_category: string | null; currency: string | null }>();
  const codes = new Set<string>();
  for (const r of rows.results || []) {
    const code = taiwanStockCode(r.ticker, { subCategory: r.sub_category, currency: r.currency });
    if (code) codes.add(code);
  }
  return [...codes];
}

/** GET /api/dividend-schedule：最多 3 個 D1 查詢。資料表尚未建立（未套用 0041）時回傳空結果。 */
export async function loadUpcomingExDatesForUser(
  db: D1Database, userId: string, todayYmd: string
): Promise<UpcomingExDateResponse> {
  const empty: UpcomingExDateResponse = { items: [], tpexDataPresent: false, holdsTaiwanStocks: false };
  const codes = await readHeldTaiwanCodes(db, userId);
  if (!codes.length) return empty;
  try {
    const [items, tpex] = await Promise.all([
      readUpcomingExDates(db, codes, todayYmd, addDaysYmd(todayYmd, UPCOMING_EX_DATE_DAYS)),
      db.prepare("SELECT 1 AS hit FROM dividend_schedule WHERE source = 'tpex' LIMIT 1").first<{ hit: number }>(),
    ]);
    return { items, tpexDataPresent: Boolean(tpex), holdsTaiwanStocks: true };
  } catch (err) {
    if (err instanceof Error && /no such table.*dividend_schedule/i.test(err.message)) return { ...empty, holdsTaiwanStocks: true };
    throw err;
  }
}
